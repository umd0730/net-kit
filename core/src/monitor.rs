//! 常時の通信監視。画面を閉じても、アプリが動いている間は続ける。
use crate::os::{self, Reply};
use crate::scan::{probe_port, source_for};
use crate::store::{Outage, Sample, Store, Watch};
use crate::{Error, Result, now_ms};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;

/// 通信断の判定。続けて fails 回失敗したら断とし、最初に失敗した時刻から断だったとみなす
#[derive(Debug, Default)]
pub struct Judge { failed: u32, since: i64, reason: String, pub down: bool }
#[derive(Debug, PartialEq)]
pub enum Turn { None, Down { at: i64, reason: String }, Up { at: i64 } }
impl Judge {
    pub fn next(&mut self, at: i64, failure: Option<&str>, fails: u32) -> Turn {
        let Some(reason) = failure else {
            self.failed = 0;
            return if std::mem::take(&mut self.down) { Turn::Up { at } } else { Turn::None };
        };
        if self.failed == 0 { (self.since, self.reason) = (at, reason.into()) }
        self.failed = self.failed.saturating_add(1);
        if self.down || self.failed < fails.max(1) { return Turn::None }
        self.down = true;
        Turn::Down { at: self.since, reason: self.reason.clone() }
    }
}

/// 一覧に出す今の状態
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State { pub watch: Watch, /** waiting、up、down、stopped */ pub state: &'static str, pub since: Option<i64>, pub last: Option<Sample>, pub reason: Option<String> }
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event { Sample { state: State }, Outage { outage: Outage }, /** 記録に失敗している理由。直ると None */ Storage { message: Option<String> } }

type Emit = Arc<dyn Fn(Event) + Send + Sync>;
struct Running { state: State, task: Option<JoinHandle<()>>, outage: Option<Outage> }
struct Shared { store: Arc<Store>, emit: Emit, list: Mutex<HashMap<i64, Running>>, samples: mpsc::UnboundedSender<Sample>, /** 保存できていない通信断。直るまで書き直す */ unsaved: Mutex<Vec<Outage>>, nics: Mutex<(i64, Vec<os::Nic>)> }
#[derive(Clone)]
pub struct Monitor(Arc<Shared>);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

impl Shared {
    /// NIC の状態は、監視の数だけ読まずに2秒ごとに読み直す
    fn nic(&self, guid: &str) -> Option<os::Nic> {
        let mut n = lock(&self.nics);
        if now_ms() - n.0 > 2000 { *n = (now_ms(), os::nics().unwrap_or_default()) }
        n.1.iter().find(|x| x.guid == guid).cloned()
    }
    async fn probe(self: &Arc<Self>, w: &Watch) -> std::result::Result<u32, String> {
        let mut from = None;
        if !w.nic.is_empty() {
            let (me, guid) = (self.clone(), w.nic.clone());
            let nic = tokio::task::spawn_blocking(move || me.nic(&guid)).await.ok().flatten().filter(|n| n.up).ok_or("PCのNIC切断")?;
            from = Some(source_for(&nic, w.host).ok_or("PCのIPなし")?);
        }
        let (host, timeout) = (w.host, w.timeout_ms);
        if w.method == "tcp" {
            let e = probe_port(host, w.port, from, Duration::from_millis(timeout as u64)).await;
            return match e.state { "open" => Ok(e.took.unwrap_or(0)), "refused" => Err("接続拒否".into()), "unreachable" => Err("経路なし".into()), "timeout" => Err("応答なし".into()), _ => Err(e.message.unwrap_or_default()) };
        }
        match tokio::task::spawn_blocking(move || os::ping(host, from, timeout, 32)).await {
            Ok(Reply::Ok { rtt, .. }) => Ok(rtt),
            Ok(Reply::Timeout) => Err("応答なし".into()),
            Ok(Reply::Unreachable { .. }) => Err("経路なし".into()),
            Ok(Reply::Failed { message }) => Err(message),
            Err(_) => Err("監視の処理が止まりました".into()),
        }
    }
    /// 通信断を保存する。失敗したら預かり、1秒ごとの書き込みでやり直す。保存できたものを返す
    fn keep(&self, mut o: Outage) -> Option<Outage> {
        let mut unsaved = lock(&self.unsaved);
        unsaved.retain(|x| (x.watch, x.down_at) != (o.watch, o.down_at));
        if self.store.save_outage(&mut o).is_ok() { return Some(o) }
        unsaved.push(o);
        None
    }
    fn retry(&self) -> (Vec<Outage>, Option<Error>) {
        let (mut unsaved, mut done) = (lock(&self.unsaved), vec![]);
        while let Some(o) = unsaved.first_mut() {
            if let Err(e) = self.store.save_outage(o) { return (done, Some(e)) }
            done.push(unsaved.remove(0));
        }
        (done, None)
    }
    fn record(&self, w: &Watch, judge: &mut Judge, at: i64, result: std::result::Result<u32, String>) {
        let sample = Sample { watch: w.id, at, rtt: result.as_ref().ok().copied() };
        let _ = self.samples.send(sample);
        let turn = judge.next(at, result.as_ref().err().map(String::as_str), w.fails);
        let mut outage = None;
        let state = {
            let mut list = lock(&self.list);
            let Some(r) = list.get_mut(&w.id) else { return };
            // 測っている間に止められた
            if r.task.is_none() { return }
            match turn {
                Turn::Down { at, reason } => {
                    let o = Outage { id: 0, watch: w.id, name: w.name.clone(), host: w.host.to_string(), down_at: at, up_at: None, stopped_at: None, reason };
                    outage = self.keep(o.clone());
                    r.outage = Some(o);
                    (r.state.state, r.state.since) = ("down", Some(at));
                }
                Turn::Up { at } => {
                    if let Some(mut o) = r.outage.take() {
                        o.up_at = Some(at);
                        outage = self.keep(o);
                    }
                    (r.state.state, r.state.since) = ("up", Some(at));
                }
                Turn::None if r.state.state == "waiting" && sample.rtt.is_some() => (r.state.state, r.state.since) = ("up", Some(at)),
                Turn::None => {}
            }
            r.state.reason = result.err();
            r.state.last = Some(sample);
            r.state.clone()
        };
        (self.emit)(Event::Sample { state });
        if let Some(outage) = outage { (self.emit)(Event::Outage { outage }) }
    }
}

impl Monitor {
    /// tokio の中で呼ぶ。前回動いていた監視を再開する
    pub fn start(store: Arc<Store>, emit: Emit) -> Result<Self> {
        store.close_open_outages()?;
        let (samples, mut rx) = mpsc::unbounded_channel::<Sample>();
        let m = Self(Arc::new(Shared { store: store.clone(), emit: emit.clone(), list: Mutex::new(HashMap::new()), samples, unsaved: Mutex::default(), nics: Mutex::new((0, vec![])) }));
        // 1件ずつ書くとディスクを使い続けるので、1秒分をまとめる
        let me = Arc::downgrade(&m.0);
        tokio::spawn(async move {
            let (mut kept, mut failing, mut purged) = (Vec::new(), false, 0);
            loop {
                // 監視が止まっていても、保存できなかった通信断は書き直す
                let closed = tokio::time::timeout(Duration::from_secs(1), rx.recv_many(&mut kept, 10_000)).await == Ok(0);
                let (done, mut error) = me.upgrade().map(|s| s.retry()).unwrap_or_default();
                for outage in done { emit(Event::Outage { outage }) }
                if !kept.is_empty() {
                    match store.add_samples(&kept) {
                        Ok(()) => kept.clear(),
                        Err(e) => {
                            error = Some(e);
                            // 直るまで手元に残す。残しすぎてメモリを使い切らない
                            if kept.len() > 200_000 { kept.drain(..100_000); }
                        }
                    }
                }
                match error {
                    Some(e) => { failing = true; emit(Event::Storage { message: Some(e.message) }) }
                    None if std::mem::take(&mut failing) => emit(Event::Storage { message: None }),
                    None => {}
                }
                if closed { break }
                if now_ms() - purged > 3_600_000 { purged = now_ms(); let _ = store.purge(purged); }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        for w in m.0.store.watches()? { m.put(w) }
        Ok(m)
    }
    fn put(&self, w: Watch) {
        self.halt(w.id);
        let (id, enabled) = (w.id, w.enabled);
        let mut list = lock(&self.0.list);
        let last = list.remove(&id).and_then(|r| r.state.last);
        let state = State { watch: w.clone(), state: if enabled { "waiting" } else { "stopped" }, since: Some(now_ms()), last, reason: None };
        let task = enabled.then(|| {
            let s = self.0.clone();
            tokio::spawn(async move {
                let mut judge = Judge::default();
                let mut tick = tokio::time::interval(Duration::from_millis(w.interval_ms as u64));
                tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
                // 全台へ同じ瞬間に送らないよう、始まりをずらす
                tokio::time::sleep(Duration::from_millis((w.id as u64 * 37) % 1000)).await;
                loop {
                    tick.tick().await;
                    let at = now_ms();
                    let result = s.probe(&w).await;
                    s.record(&w, &mut judge, at, result);
                }
            })
        });
        list.insert(id, Running { state, task, outage: None });
    }
    fn halt(&self, id: i64) {
        let mut list = lock(&self.0.list);
        let Some(r) = list.get_mut(&id) else { return };
        if let Some(t) = r.task.take() { t.abort() }
        r.state.state = "stopped";
        if let Some(mut o) = r.outage.take() {
            o.stopped_at = Some(now_ms());
            if let Some(outage) = self.0.keep(o) { (self.0.emit)(Event::Outage { outage }) }
        }
    }
    pub fn states(&self) -> Vec<State> {
        let mut v: Vec<State> = lock(&self.0.list).values().map(|r| r.state.clone()).collect();
        v.sort_by_key(|s| s.watch.id);
        v
    }
    pub fn running(&self) -> usize { lock(&self.0.list).values().filter(|r| r.task.is_some()).count() }
    pub fn save(&self, list: Vec<Watch>) -> Result<Vec<State>> {
        for w in &list {
            if w.host.is_unspecified() || w.host.is_multicast() || w.host.is_broadcast() { return Err(Error::invalid(format!("{} は監視できないアドレスです", w.host))) }
            if !(matches!(w.method.as_str(), "ping") || w.method == "tcp" && w.port > 0) { return Err(Error::invalid("監視するポートを1〜65535で入力してください")) }
            if !(500..=3_600_000).contains(&w.interval_ms) || !(100..=60_000).contains(&w.timeout_ms) || !(1..=100).contains(&w.fails) {
                return Err(Error::invalid("間隔は0.5秒〜1時間、待ち時間は0.1〜60秒、回数は1〜100で入力してください"));
            }
        }
        for mut w in list {
            w.id = self.0.store.save_watch(&w)?;
            self.put(w);
        }
        Ok(self.states())
    }
    /// 監視をすぐに始める、または止める。もうその状態のものには触れない
    pub fn enable(&self, ids: &[i64], enabled: bool) -> Result<Vec<State>> {
        let list: Vec<Watch> = lock(&self.0.list).values().map(|r| &r.state.watch).filter(|w| ids.contains(&w.id) && w.enabled != enabled).cloned().collect();
        self.0.store.enable_watches(&list.iter().map(|w| w.id).collect::<Vec<_>>(), enabled)?;
        for w in list { self.put(Watch { enabled, ..w }) }
        Ok(self.states())
    }
    pub fn remove(&self, ids: &[i64]) -> Result<Vec<State>> {
        for id in ids {
            self.halt(*id);
            lock(&self.0.list).remove(id);
            self.0.store.remove_watch(*id)?;
        }
        Ok(self.states())
    }
    /// 終了の前に呼び、通信断の記録を閉じる
    pub fn shutdown(&self) {
        let ids: Vec<i64> = lock(&self.0.list).keys().copied().collect();
        for id in ids { self.halt(id) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn judge_uses_first_failure() {
        let mut j = Judge::default();
        assert_eq!(j.next(0, None, 3), Turn::None);
        assert_eq!(j.next(1, Some("応答なし"), 3), Turn::None);
        assert_eq!(j.next(2, None, 3), Turn::None);
        for t in [3, 4] { assert_eq!(j.next(t, Some("経路なし"), 3), Turn::None) }
        assert_eq!(j.next(5, Some("応答なし"), 3), Turn::Down { at: 3, reason: "経路なし".into() });
        assert_eq!(j.next(6, Some("応答なし"), 3), Turn::None);
        assert_eq!(j.next(7, None, 3), Turn::Up { at: 7 });
        assert_eq!(j.next(8, None, 3), Turn::None);
    }

    /// 保存先に書けない間に始まり、終わった通信断も、書けるようになれば残る
    #[tokio::test]
    async fn outage_is_saved_after_storage_recovers() {
        let store = Arc::new(Store::memory().unwrap());
        let messages = Arc::new(Mutex::new(vec![]));
        let m2 = messages.clone();
        let m = Monitor::start(store.clone(), Arc::new(move |e| if let Event::Storage { message } = e { m2.lock().unwrap().push(message.is_some()) })).unwrap();
        let mut o = Outage { id: 0, watch: 1, name: "検査機".into(), host: "192.168.3.39".into(), down_at: 5_000, up_at: None, stopped_at: None, reason: "応答なし".into() };
        store.break_outages(true);
        assert!(m.0.keep(o.clone()).is_none());
        o.up_at = Some(8_000);
        assert!(m.0.keep(o).is_none());
        tokio::time::sleep(Duration::from_millis(1500)).await;
        store.break_outages(false);
        tokio::time::sleep(Duration::from_millis(2500)).await;
        let list = store.outages(0, 10_000).unwrap();
        assert_eq!((list.len(), list[0].up_at), (1, Some(8_000)));
        let messages = messages.lock().unwrap();
        assert!(messages.contains(&true) && messages.last() == Some(&false));
    }

    /// 選んだ監視だけを止め、また始める。止めた監視は、次の起動でも止まったままにする
    #[tokio::test]
    async fn stops_and_starts_only_the_chosen_watches() {
        let store = Arc::new(Store::memory().unwrap());
        let m = Monitor::start(store.clone(), Arc::new(|_| {})).unwrap();
        let w = Watch { id: 0, name: "検査機".into(), host: std::net::Ipv4Addr::LOCALHOST, method: "tcp".into(), port: 9, nic: "".into(), interval_ms: 500, timeout_ms: 100, fails: 1, enabled: true };
        let ids: Vec<i64> = m.save(vec![w.clone(), w.clone(), Watch { enabled: false, ..w }]).unwrap().iter().map(|s| s.watch.id).collect();
        let enabled = || store.watches().unwrap().iter().map(|w| w.enabled).collect::<Vec<_>>();
        assert_eq!(m.running(), 2);
        for _ in 0..100 { if m.states()[0].state == "down" { break } tokio::time::sleep(Duration::from_millis(50)).await }
        let states = m.enable(&ids[..1], false).unwrap();
        assert_eq!((states[0].state, m.running(), enabled()), ("stopped", 1, vec![false, true, false]));
        assert!(store.outages(0, now_ms() + 1).unwrap().iter().any(|o| o.watch == ids[0] && o.stopped_at.is_some()));
        assert_eq!(m.enable(&ids, true).unwrap()[0].state, "waiting");
        assert_eq!((m.running(), enabled()), (3, vec![true; 3]));
        m.enable(&ids, false).unwrap();
        assert_eq!((m.running(), enabled()), (0, vec![false; 3]));
    }

    /// 本物の TCP の待ち受けを閉じて開き、断と復旧が記録されるまでを確かめる
    #[tokio::test]
    async fn records_outage_and_recovery() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let store = Arc::new(Store::memory().unwrap());
        let events = Arc::new(Mutex::new(vec![]));
        let e2 = events.clone();
        let m = Monitor::start(store.clone(), Arc::new(move |e| if let Event::Outage { outage } = e { e2.lock().unwrap().push(outage) })).unwrap();
        let w = Watch { id: 0, name: "検査機".into(), host: std::net::Ipv4Addr::LOCALHOST, method: "tcp".into(), port, nic: "".into(), interval_ms: 500, timeout_ms: 400, fails: 2, enabled: true };
        assert!(m.save(vec![Watch { port: 0, ..w.clone() }]).is_err());
        let id = m.save(vec![w]).unwrap()[0].watch.id;
        let wait = async |what: &'static str| for i in 0.. { assert!(i < 100, "{what} にならない"); if m.states()[0].state == what { break } tokio::time::sleep(Duration::from_millis(100)).await };
        wait("up").await;
        drop(l);
        wait("down").await;
        let l = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        wait("up").await;
        drop(l);
        wait("down").await;
        m.shutdown();
        tokio::time::sleep(Duration::from_millis(1200)).await;
        let list = store.outages(0, now_ms() + 1).unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[1].up_at.unwrap() > list[1].down_at && list[0].up_at.is_none() && list[0].stopped_at.is_some());
        assert_eq!(events.lock().unwrap().len(), 4);
        assert!(!store.buckets(id, 0, now_ms() + 1, 60_000).unwrap().is_empty());
        assert_eq!(m.remove(&[id]).unwrap().len(), 0);
    }
}
