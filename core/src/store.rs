//! ローカルの保存先（SQLite）。台帳、IP設定、監視の記録を1つのファイルに持つ。
use crate::ipconfig::IpConfig;
use crate::{Error, Result, now_ms};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use std::fs::{File, OpenOptions, TryLockError};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

const MIGRATIONS: &[&str] = &["
CREATE TABLE groups(name TEXT PRIMARY KEY, sort INTEGER NOT NULL);
CREATE TABLE devices(
  id TEXT PRIMARY KEY, sort INTEGER NOT NULL, grp TEXT NOT NULL, name TEXT NOT NULL, ip TEXT NOT NULL, mac TEXT NOT NULL,
  maker TEXT NOT NULL, model TEXT NOT NULL, place TEXT NOT NULL, note TEXT NOT NULL);
CREATE TABLE ip_profiles(id INTEGER PRIMARY KEY, grp TEXT NOT NULL, name TEXT NOT NULL, config TEXT NOT NULL);
CREATE TABLE ip_history(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, nic TEXT NOT NULL, nic_name TEXT NOT NULL, label TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL);
CREATE TABLE watch(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, method TEXT NOT NULL, port INTEGER NOT NULL, nic TEXT NOT NULL,
  interval_ms INTEGER NOT NULL, timeout_ms INTEGER NOT NULL, fails INTEGER NOT NULL, enabled INTEGER NOT NULL);
CREATE TABLE samples(watch INTEGER NOT NULL, at INTEGER NOT NULL, rtt INTEGER, PRIMARY KEY(watch, at)) WITHOUT ROWID;
CREATE TABLE minutes(watch INTEGER NOT NULL, at INTEGER NOT NULL, sent INTEGER NOT NULL, ok INTEGER NOT NULL, sum INTEGER NOT NULL, min INTEGER, max INTEGER, PRIMARY KEY(watch, at)) WITHOUT ROWID;
CREATE TABLE outages(id INTEGER PRIMARY KEY, watch INTEGER NOT NULL, name TEXT NOT NULL, host TEXT NOT NULL, down_at INTEGER NOT NULL, up_at INTEGER, stopped_at INTEGER, reason TEXT NOT NULL);
CREATE INDEX outages_at ON outages(down_at);
"];

/// 1回ごとの応答時間を残す期間と、1分ごとの集計を残す期間
const KEEP_SAMPLES: i64 = 24 * 3_600_000;
const KEEP_MINUTES: i64 = 90 * 24 * 3_600_000;

pub struct Store {
    connection: Mutex<Connection>,
    // 接続を閉じるまで別のプロセスから同じ保存先を開かせない。
    _lock: Option<File>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Device {
    pub id: String,
    pub group: String,
    pub name: String,
    pub ip: String,
    pub mac: String,
    pub maker: String,
    pub model: String,
    pub place: String,
    pub note: String,
}
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Ledger {
    pub groups: Vec<String>,
    pub devices: Vec<Device>,
}
/// 台帳の変更分。order は全機器の並び順
#[derive(Debug, Deserialize)]
pub struct LedgerChange {
    pub groups: Vec<String>,
    pub upsert: Vec<Device>,
    pub remove: Vec<String>,
    pub order: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    /// 0 は新規
    pub id: i64,
    pub group: String,
    pub name: String,
    pub config: IpConfig,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IpChange {
    pub id: i64,
    pub at: i64,
    pub nic: String,
    pub nic_name: String,
    pub label: String,
    pub before: IpConfig,
    pub after: IpConfig,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Watch {
    pub id: i64,
    pub name: String,
    pub host: std::net::Ipv4Addr,
    /// ping か tcp
    pub method: String,
    pub port: u16,
    /// 使う NIC の GUID。空なら Windows の経路に任せる
    pub nic: String,
    pub interval_ms: u32,
    pub timeout_ms: u32,
    /// 続けて何回失敗したら通信断とするか
    pub fails: u32,
    pub enabled: bool,
}
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Sample {
    pub watch: i64,
    pub at: i64,
    /// 応答時間（マイクロ秒）。応答がなければ None
    pub rtt: Option<u32>,
}
/// グラフの1区間
#[derive(Debug, PartialEq, Serialize)]
pub struct Bucket {
    pub at: i64,
    pub sent: u32,
    pub ok: u32,
    pub avg: Option<f64>,
    pub min: Option<u32>,
    pub max: Option<u32>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outage {
    pub id: i64,
    pub watch: i64,
    pub name: String,
    pub host: String,
    pub down_at: i64,
    pub up_at: Option<i64>,
    /// 復旧する前に監視を止めた時刻
    pub stopped_at: Option<i64>,
    pub reason: String,
}

fn json<T: serde::de::DeserializeOwned>(r: &Row, i: usize) -> rusqlite::Result<T> {
    let s: String = r.get(i)?;
    serde_json::from_str(&s).map_err(|e| rusqlite::Error::FromSqlConversionFailure(i, rusqlite::types::Type::Text, Box::new(e)))
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut lock_path = path.as_os_str().to_os_string();
        lock_path.push(".lock");
        let lock = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(lock_path)?;
        // ファイルは残す。ロックはプロセスの終了時にも OS が解放する。
        lock.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => Error::new("db_busy", "同じ保存先を使用中です。もう一方の Net-Kit を閉じてください"),
            TryLockError::Error(error) => error.into(),
        })?;
        Self::init(Connection::open(path)?, Some(lock))
    }
    pub fn memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?, None)
    }
    fn init(mut c: Connection, lock: Option<File>) -> Result<Self> {
        c.busy_timeout(std::time::Duration::from_secs(5))?;
        c.query_row("PRAGMA journal_mode=WAL", [], |_| Ok(()))?;
        c.execute_batch("PRAGMA synchronous=NORMAL;")?;
        let version: usize = c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? as usize;
        if version > MIGRATIONS.len() {
            return Err(Error::new("db", "新しい版の Net-Kit で作ったデータです。Net-Kit を更新してください"));
        }
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(version) {
            let t = c.transaction()?;
            t.execute_batch(sql)?;
            t.pragma_update(None, "user_version", i as i64 + 1)?;
            t.commit()?;
        }
        Ok(Self { connection: Mutex::new(c), _lock: lock })
    }
    fn db(&self) -> MutexGuard<'_, Connection> {
        self.connection.lock().unwrap_or_else(|e| e.into_inner())
    }

    /* ---------- 台帳 ---------- */
    pub fn ledger(&self) -> Result<Ledger> {
        let c = self.db();
        let groups = c.prepare("SELECT name FROM groups ORDER BY sort")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        let devices = c.prepare("SELECT id, grp, name, ip, mac, maker, model, place, note FROM devices ORDER BY sort")?
            .query_map([], |r| Ok(Device { id: r.get(0)?, group: r.get(1)?, name: r.get(2)?, ip: r.get(3)?, mac: r.get(4)?, maker: r.get(5)?, model: r.get(6)?, place: r.get(7)?, note: r.get(8)? }))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Ledger { groups, devices })
    }
    pub fn save_ledger(&self, ch: &LedgerChange) -> Result<()> {
        let mut c = self.db();
        let t = c.transaction()?;
        t.execute("DELETE FROM groups", [])?;
        for (i, g) in ch.groups.iter().enumerate() {
            t.execute("INSERT INTO groups VALUES(?1, ?2)", params![g, i as i64])?;
        }
        for id in &ch.remove {
            t.execute("DELETE FROM devices WHERE id = ?1", [id])?;
        }
        for d in &ch.upsert {
            t.execute(
                "INSERT INTO devices VALUES(?1, 0, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) ON CONFLICT(id) DO UPDATE SET
                 grp = excluded.grp, name = excluded.name, ip = excluded.ip, mac = excluded.mac, maker = excluded.maker, model = excluded.model, place = excluded.place, note = excluded.note",
                params![d.id, d.group, d.name, d.ip, d.mac, d.maker, d.model, d.place, d.note],
            )?;
        }
        {
            let mut s = t.prepare("UPDATE devices SET sort = ?2 WHERE id = ?1")?;
            for (i, id) in ch.order.iter().enumerate() {
                s.execute(params![id, i as i64])?;
            }
        }
        Ok(t.commit()?)
    }

    /* ---------- IP設定 ---------- */
    pub fn profiles(&self) -> Result<Vec<Profile>> {
        let c = self.db();
        let mut s = c.prepare("SELECT id, grp, name, config FROM ip_profiles ORDER BY grp, name, id")?;
        Ok(s.query_map([], |r| Ok(Profile { id: r.get(0)?, group: r.get(1)?, name: r.get(2)?, config: json(r, 3)? }))?.collect::<rusqlite::Result<_>>()?)
    }
    pub fn save_profile(&self, p: &Profile) -> Result<i64> {
        if p.name.trim().is_empty() {
            return Err(Error::invalid("設定の名前を入力してください"));
        }
        p.config.validate()?;
        let (c, config) = (self.db(), serde_json::to_string(&p.config)?);
        let id = (p.id != 0).then_some(p.id);
        c.execute("INSERT INTO ip_profiles VALUES(?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET grp = excluded.grp, name = excluded.name, config = excluded.config", params![id, p.group, p.name.trim(), config])?;
        Ok(id.unwrap_or_else(|| c.last_insert_rowid()))
    }
    pub fn remove_profile(&self, id: i64) -> Result<()> {
        self.db().execute("DELETE FROM ip_profiles WHERE id = ?1", [id])?;
        Ok(())
    }
    pub fn add_ip_change(&self, nic: &str, nic_name: &str, label: &str, before: &IpConfig, after: &IpConfig) -> Result<()> {
        self.db().execute(
            "INSERT INTO ip_history(at, nic, nic_name, label, before, after) VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![now_ms(), nic, nic_name, label, serde_json::to_string(before)?, serde_json::to_string(after)?],
        )?;
        Ok(())
    }
    pub fn ip_changes(&self) -> Result<Vec<IpChange>> {
        let c = self.db();
        let mut s = c.prepare("SELECT id, at, nic, nic_name, label, before, after FROM ip_history ORDER BY id DESC LIMIT 200")?;
        Ok(s.query_map([], |r| Ok(IpChange { id: r.get(0)?, at: r.get(1)?, nic: r.get(2)?, nic_name: r.get(3)?, label: r.get(4)?, before: json(r, 5)?, after: json(r, 6)? }))?.collect::<rusqlite::Result<_>>()?)
    }

    /* ---------- 監視 ---------- */
    pub fn watches(&self) -> Result<Vec<Watch>> {
        let c = self.db();
        let mut s = c.prepare("SELECT id, name, host, method, port, nic, interval_ms, timeout_ms, fails, enabled FROM watch ORDER BY id")?;
        let rows = s.query_map([], |r| {
            let host: String = r.get(2)?;
            Ok(Watch { id: r.get(0)?, name: r.get(1)?, host: host.parse().unwrap_or(std::net::Ipv4Addr::UNSPECIFIED), method: r.get(3)?, port: r.get(4)?, nic: r.get(5)?, interval_ms: r.get(6)?, timeout_ms: r.get(7)?, fails: r.get(8)?, enabled: r.get(9)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    pub fn save_watch(&self, w: &Watch) -> Result<i64> {
        let c = self.db();
        // 通信断の記録は監視を消した後も残る。別の機器の記録と混ざらないよう、使った番号は二度と使わない
        let id = if w.id != 0 { w.id } else {
            c.query_row("SELECT 1 + MAX(COALESCE((SELECT MAX(id) FROM watch), 0), COALESCE((SELECT MAX(watch) FROM outages), 0), COALESCE((SELECT MAX(watch) FROM samples), 0))", [], |r| r.get(0))?
        };
        c.execute(
            "INSERT INTO watch VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) ON CONFLICT(id) DO UPDATE SET name = excluded.name, host = excluded.host, method = excluded.method,
             port = excluded.port, nic = excluded.nic, interval_ms = excluded.interval_ms, timeout_ms = excluded.timeout_ms, fails = excluded.fails, enabled = excluded.enabled",
            params![id, w.name, w.host.to_string(), w.method, w.port, w.nic, w.interval_ms, w.timeout_ms, w.fails, w.enabled],
        )?;
        Ok(id)
    }
    /// 監視の開始と停止をまとめて書く。途中で失敗したら、どれも変えない
    pub fn enable_watches(&self, ids: &[i64], enabled: bool) -> Result<()> {
        let mut c = self.db();
        let t = c.transaction()?;
        for id in ids { t.execute("UPDATE watch SET enabled = ?2 WHERE id = ?1", params![id, enabled])?; }
        Ok(t.commit()?)
    }
    /// 応答時間の記録も消す。通信断の記録は、後で調べるために残す
    pub fn remove_watch(&self, id: i64) -> Result<()> {
        let mut c = self.db();
        let t = c.transaction()?;
        for sql in ["DELETE FROM watch WHERE id = ?1", "DELETE FROM samples WHERE watch = ?1", "DELETE FROM minutes WHERE watch = ?1"] {
            t.execute(sql, [id])?;
        }
        Ok(t.commit()?)
    }
    pub fn add_samples(&self, list: &[Sample]) -> Result<()> {
        let mut c = self.db();
        let t = c.transaction()?;
        {
            let mut one = t.prepare_cached("INSERT OR REPLACE INTO samples VALUES(?1, ?2, ?3)")?;
            let mut min = t.prepare_cached(
                "INSERT INTO minutes VALUES(?1, ?2, 1, ?3, ?4, ?5, ?5) ON CONFLICT(watch, at) DO UPDATE SET sent = sent + 1, ok = ok + excluded.ok, sum = sum + excluded.sum,
                 min = CASE WHEN excluded.min IS NULL THEN min WHEN min IS NULL THEN excluded.min ELSE min(min, excluded.min) END,
                 max = CASE WHEN excluded.max IS NULL THEN max WHEN max IS NULL THEN excluded.max ELSE max(max, excluded.max) END",
            )?;
            for s in list {
                one.execute(params![s.watch, s.at, s.rtt])?;
                min.execute(params![s.watch, s.at - s.at.rem_euclid(60_000), s.rtt.is_some(), s.rtt.unwrap_or(0), s.rtt])?;
            }
        }
        Ok(t.commit()?)
    }
    /// 期間を step ミリ秒ごとに区切って集計する。1分以上の区切りでは、長く残る1分ごとの記録を使う
    pub fn buckets(&self, watch: i64, from: i64, to: i64, step: i64) -> Result<Vec<Bucket>> {
        let step = step.max(1);
        let sql = if step >= 60_000 {
            "SELECT at / ?4 * ?4 AS b, SUM(sent), SUM(ok), SUM(sum) * 1.0 / NULLIF(SUM(ok), 0), MIN(min), MAX(max) FROM minutes WHERE watch = ?1 AND at >= ?2 AND at < ?3 GROUP BY b ORDER BY b"
        } else {
            "SELECT at / ?4 * ?4 AS b, COUNT(*), COUNT(rtt), AVG(rtt), MIN(rtt), MAX(rtt) FROM samples WHERE watch = ?1 AND at >= ?2 AND at < ?3 GROUP BY b ORDER BY b"
        };
        let c = self.db();
        let mut s = c.prepare_cached(sql)?;
        Ok(s.query_map(params![watch, from, to, step], |r| Ok(Bucket { at: r.get(0)?, sent: r.get(1)?, ok: r.get(2)?, avg: r.get(3)?, min: r.get(4)?, max: r.get(5)? }))?.collect::<rusqlite::Result<_>>()?)
    }
    /// 通信断の今の状態を書く。同じ監視の同じ始まりなら上書きするので、失敗したら何度でもやり直せる
    pub fn save_outage(&self, o: &mut Outage) -> Result<()> {
        let mut c = self.db();
        let t = c.transaction()?;
        let old: Option<i64> = t.query_row("SELECT id FROM outages WHERE watch = ?1 AND down_at = ?2", params![o.watch, o.down_at], |r| r.get(0)).optional()?;
        t.execute(
            "INSERT INTO outages(id, watch, name, host, down_at, up_at, stopped_at, reason) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET up_at = excluded.up_at, stopped_at = excluded.stopped_at",
            params![old, o.watch, o.name, o.host, o.down_at, o.up_at, o.stopped_at, o.reason],
        )?;
        let id = old.unwrap_or_else(|| t.last_insert_rowid());
        t.commit()?;
        o.id = id;
        Ok(())
    }
    /// 試験で、通信断を書けない状態にする
    #[cfg(test)]
    pub fn break_outages(&self, on: bool) {
        let sql = if on { "ALTER TABLE outages RENAME TO outages_away" } else { "ALTER TABLE outages_away RENAME TO outages" };
        self.db().execute_batch(sql).unwrap();
    }
    pub fn outages(&self, from: i64, to: i64) -> Result<Vec<Outage>> {
        let c = self.db();
        let mut s = c.prepare("SELECT id, watch, name, host, down_at, up_at, stopped_at, reason FROM outages WHERE down_at < ?2 AND COALESCE(up_at, stopped_at, ?2) >= ?1 ORDER BY down_at DESC LIMIT 5000")?;
        Ok(s.query_map(params![from, to], |r| Ok(Outage { id: r.get(0)?, watch: r.get(1)?, name: r.get(2)?, host: r.get(3)?, down_at: r.get(4)?, up_at: r.get(5)?, stopped_at: r.get(6)?, reason: r.get(7)? }))?.collect::<rusqlite::Result<_>>()?)
    }
    /// 前回、記録の途中で終わった通信断を閉じる。止めた時刻は、最後に記録できた時刻とみなす
    pub fn close_open_outages(&self) -> Result<()> {
        self.db().execute("UPDATE outages SET stopped_at = MAX(down_at, COALESCE((SELECT MAX(at) FROM samples s WHERE s.watch = outages.watch), down_at)) WHERE up_at IS NULL AND stopped_at IS NULL", [])?;
        Ok(())
    }
    pub fn purge(&self, now: i64) -> Result<()> {
        let c = self.db();
        c.execute("DELETE FROM samples WHERE at < ?1", [now - KEEP_SAMPLES])?;
        c.execute("DELETE FROM minutes WHERE at < ?1", [now - KEEP_MINUTES])?;
        Ok(())
    }
    pub fn has_watch(&self, id: i64) -> Result<bool> {
        Ok(self.db().query_row("SELECT 1 FROM watch WHERE id = ?1", [id], |_| Ok(())).optional()?.is_some())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn device(id: &str, name: &str) -> Device {
        Device { id: id.into(), group: "搬送".into(), name: name.into(), ip: "192.168.3.39".into(), mac: "".into(), maker: "".into(), model: "".into(), place: "".into(), note: "".into() }
    }
    fn watch() -> Watch {
        Watch { id: 0, name: "PLC".into(), host: [192, 168, 3, 39].into(), method: "ping".into(), port: 0, nic: "".into(), interval_ms: 1000, timeout_ms: 1000, fails: 3, enabled: true }
    }

    #[test]
    fn ledger_keeps_order() {
        let s = Store::memory().unwrap();
        s.save_ledger(&LedgerChange { groups: vec!["搬送".into(), "検査".into()], upsert: vec![device("a", "A"), device("b", "B")], remove: vec![], order: vec!["b".into(), "a".into()] }).unwrap();
        s.save_ledger(&LedgerChange { groups: vec!["検査".into(), "搬送".into()], upsert: vec![device("b", "B2"), device("c", "C")], remove: vec!["a".into()], order: vec!["c".into(), "b".into()] }).unwrap();
        let l = s.ledger().unwrap();
        assert_eq!(l.groups, ["検査", "搬送"]);
        assert_eq!(l.devices.iter().map(|d| d.name.as_str()).collect::<Vec<_>>(), ["C", "B2"]);
    }
    #[test]
    fn reopens_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub/net-kit.db");
        let id = Store::open(&path).unwrap().save_watch(&watch()).unwrap();
        let s = Store::open(&path).unwrap();
        assert_eq!(s.watches().unwrap()[0], Watch { id, ..watch() });
    }
    #[test]
    fn refuses_a_second_open_and_releases_the_lock_on_close() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("net-kit.db");
        let first = Store::open(&path).unwrap();
        let id = first.save_watch(&watch()).unwrap();

        let denied = Store::open(&dir.path().join(".").join("net-kit.db")).err().unwrap();
        assert_eq!(denied.code, "db_busy");
        assert!(Store::open(&dir.path().join("other").join("net-kit.db")).is_ok());

        drop(first);
        let reopened = Store::open(&path).unwrap();
        assert_eq!(reopened.watches().unwrap()[0].id, id);
    }

    #[test]
    fn buckets_from_both_tables() {
        let s = Store::memory().unwrap();
        let base = 1_800_000_000_000 - 1_800_000_000_000 % 60_000;
        let list: Vec<Sample> = (0..120).map(|i| Sample { watch: 1, at: base + i * 1000, rtt: (i % 10 != 0).then_some(1000 + i as u32) }).collect();
        s.add_samples(&list).unwrap();
        let fine = s.buckets(1, base, base + 120_000, 10_000).unwrap();
        assert_eq!((fine.len(), fine[0].sent, fine[0].ok, fine[0].min, fine[0].max), (12, 10, 9, Some(1001), Some(1009)));
        let coarse = s.buckets(1, base, base + 120_000, 60_000).unwrap();
        assert_eq!((coarse.len(), coarse[1].sent, coarse[1].ok, coarse[1].max), (2, 60, 54, Some(1119)));
        s.add_samples(&[Sample { watch: 2, at: base, rtt: None }]).unwrap();
        assert_eq!(s.buckets(2, base, base + 1, 60_000).unwrap()[0].avg, None);
        s.purge(base + KEEP_SAMPLES + 60_000).unwrap();
        assert_eq!(s.buckets(1, base, base + 120_000, 10_000).unwrap().len(), 6);
        assert_eq!(s.buckets(1, base, base + 120_000, 60_000).unwrap().len(), 2);
    }
    fn outage(watch: i64, down_at: i64) -> Outage {
        Outage { id: 0, watch, name: "検査機".into(), host: "192.168.3.39".into(), down_at, up_at: None, stopped_at: None, reason: "応答なし".into() }
    }
    #[test]
    fn removed_watch_id_is_not_reused() {
        let s = Store::memory().unwrap();
        let id = s.save_watch(&watch()).unwrap();
        s.save_outage(&mut outage(id, 5_000)).unwrap();
        s.remove_watch(id).unwrap();
        assert!(s.save_watch(&watch()).unwrap() > id);
        assert_eq!(s.outages(0, 10_000).unwrap().len(), 1);
    }
    #[test]
    fn saving_outage_again_updates_it() {
        let s = Store::memory().unwrap();
        let mut o = outage(1, 5_000);
        s.save_outage(&mut o).unwrap();
        let id = o.id;
        (o.id, o.up_at) = (0, Some(8_000));
        s.save_outage(&mut o).unwrap();
        let list = s.outages(0, 10_000).unwrap();
        assert_eq!((list.len(), list[0].id, list[0].up_at), (1, id, Some(8_000)));
    }
    #[test]
    fn unfinished_outage_is_closed() {
        let s = Store::memory().unwrap();
        let id = s.save_watch(&watch()).unwrap();
        s.save_outage(&mut outage(id, 5_000)).unwrap();
        s.add_samples(&[Sample { watch: id, at: 9_000, rtt: None }]).unwrap();
        s.close_open_outages().unwrap();
        let o = &s.outages(0, 10_000).unwrap()[0];
        assert_eq!((o.up_at, o.stopped_at), (None, Some(9_000)));
        assert!(s.outages(9_500, 10_000).unwrap().is_empty());
    }
    #[test]
    fn profile_is_checked() {
        let s = Store::memory().unwrap();
        let config = IpConfig { dhcp: true, addresses: vec![], gateways: vec![], dns_auto: true, dns: vec![] };
        let p = Profile { id: 0, group: "搬送".into(), name: "調整用".into(), config: config.clone() };
        let id = s.save_profile(&p).unwrap();
        s.save_profile(&Profile { id, name: "調整用2".into(), ..p.clone() }).unwrap();
        assert_eq!(s.profiles().unwrap().len(), 1);
        assert!(s.save_profile(&Profile { name: " ".into(), ..p }).is_err());
        s.add_ip_change("{g}", "イーサネット", "手入力", &config, &config).unwrap();
        assert_eq!(s.ip_changes().unwrap()[0].before, config);
    }
}
