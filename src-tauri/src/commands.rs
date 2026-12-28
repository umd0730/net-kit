//! 画面から呼ぶ命令。
use crate::elevate;
use netkit_core::capture::{self, Detail, Filter, PageOf, Session, Status};
use netkit_core::comm::{Comm, Spec};
use netkit_core::ipconfig::IpConfig;
use netkit_core::monitor::{Monitor, State as WatchState};
use netkit_core::os::{self, Nic};
use netkit_core::scan::{self, ArpEvent, ArpSpec, PingEvent, PingSpec, PortEvent, PortSpec};
use netkit_core::store::{Bucket, IpChange, Ledger, LedgerChange, Outage, Profile, Store, Watch};
use netkit_core::{Error, Result, addr, csvio, oui, pcap};
use serde::Serialize;
use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::ipc::Channel;
use tauri::{AppHandle, State, Window};
use tauri_plugin_dialog::DialogExt;
use tokio_util::sync::CancellationToken;

pub struct App {
    pub store: Arc<Store>,
    pub monitor: Monitor,
    pub comm: Comm,
    pub dir: PathBuf,
    pub runs: Mutex<HashMap<u32, CancellationToken>>,
    pub captures: Mutex<HashMap<u32, Arc<Session>>>,
}
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
impl App {
    pub fn busy(&self) -> bool {
        self.monitor.running() > 0 || self.comm.running() > 0 || !lock(&self.runs).is_empty() || lock(&self.captures).values().any(|c| c.status().running || c.status().packets > 0)
    }
    pub fn end(&self) {
        self.monitor.shutdown();
        lock(&self.captures).drain().for_each(|(_, c)| c.stop());
    }
    fn capture(&self, id: u32) -> Result<Arc<Session>> {
        lock(&self.captures).get(&id).cloned().ok_or_else(|| Error::invalid("このキャプチャは閉じられています"))
    }
}
/// 時間のかかる処理を、画面を止めずに動かす
async fn work<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| Error::new("internal", "処理が途中で止まりました"))?
}

/* ---------- アプリ ---------- */
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info { version: &'static str, admin: bool, npcap: Option<String>, data: String, oui_date: &'static str }
#[tauri::command]
pub async fn app_info(app: State<'_, App>) -> Result<Info> {
    let data = app.dir.display().to_string();
    work(move || Ok(Info { version: env!("CARGO_PKG_VERSION"), admin: os::is_admin(), npcap: pcap::version(), data, oui_date: oui::date() })).await
}
#[tauri::command]
pub async fn restart_as_admin(handle: AppHandle, app: State<'_, App>) -> Result<()> {
    let args = ["--restarted".into(), std::process::id().to_string(), app.dir.display().to_string()];
    work(move || os::restart_elevated(&args)).await?;
    handle.exit(0);
    Ok(())
}
#[tauri::command]
pub fn quit(handle: AppHandle) {
    handle.exit(0);
}
#[tauri::command]
pub async fn nics() -> Result<Vec<Nic>> {
    work(os::nics).await
}

/* ---------- 台帳と CSV ---------- */
#[tauri::command]
pub async fn ledger_load(app: State<'_, App>) -> Result<Ledger> {
    app.store.ledger()
}
#[tauri::command]
pub async fn ledger_save(app: State<'_, App>, change: LedgerChange) -> Result<()> {
    app.store.save_ledger(&change)
}
#[derive(Serialize)]
pub struct Csv { name: String, rows: Vec<Vec<String>> }
#[tauri::command]
pub async fn csv_open(window: Window) -> Result<Option<Csv>> {
    work(move || {
        let Some(path) = window.dialog().file().set_parent(&window).add_filter("CSV", &["csv", "txt", "tsv"]).blocking_pick_file() else { return Ok(None) };
        let path = path.into_path().map_err(|e| Error::new("io", e.to_string()))?;
        if std::fs::metadata(&path)?.len() > 20 << 20 {
            return Err(Error::invalid("20 MBを超えるCSVは読み込めません"));
        }
        Ok(Some(Csv { name: path.file_name().unwrap_or_default().to_string_lossy().into(), rows: csvio::parse(&std::fs::read(&path)?)? }))
    }).await
}
fn ask_save(window: &Window, name: &str, kind: &str, ext: &str) -> Result<Option<PathBuf>> {
    let p = window.dialog().file().set_parent(window).add_filter(kind, &[ext]).set_file_name(name).blocking_save_file();
    p.map(|p| p.into_path().map_err(|e| Error::new("io", e.to_string()))).transpose()
}
/// 保存した場所。取り消したら None
#[tauri::command]
pub async fn csv_save(window: Window, name: String, rows: Vec<Vec<String>>) -> Result<Option<String>> {
    work(move || {
        let Some(path) = ask_save(&window, &name, "CSV", "csv")? else { return Ok(None) };
        std::fs::write(&path, csvio::write(&rows)?)?;
        Ok(Some(path.display().to_string()))
    }).await
}

/* ---------- IP設定 ---------- */
#[tauri::command]
pub async fn ip_apply(app: State<'_, App>, guid: String, config: IpConfig, label: String) -> Result<Vec<Nic>> {
    let store = app.store.clone();
    work(move || {
        let nic = scan::find_nic(&guid)?;
        let before = nic.config.ok_or_else(|| Error::new("nic", "今の設定を読み取れないため、変えるのをやめました"))?;
        elevate::apply(&guid, &config)?;
        store.add_ip_change(&guid, &nic.name, &label, &before, &config)?;
        // 重複の確認が終わるまで待ち、使えるようになった状態を返す
        for _ in 0..25 {
            let list = os::nics()?;
            let settled = list.iter().find(|n| n.guid == guid).is_none_or(|n| !n.up || (!n.addresses.is_empty() && n.addresses.iter().all(|a| a.state != "checking")));
            if settled { return Ok(list) }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        os::nics()
    }).await
}
#[tauri::command]
pub async fn ip_changes(app: State<'_, App>) -> Result<Vec<IpChange>> {
    app.store.ip_changes()
}
#[tauri::command]
pub async fn profiles(app: State<'_, App>) -> Result<Vec<Profile>> {
    app.store.profiles()
}
#[tauri::command]
pub async fn profile_save(app: State<'_, App>, profile: Profile) -> Result<i64> {
    app.store.save_profile(&profile)
}
#[tauri::command]
pub async fn profile_remove(app: State<'_, App>, id: i64) -> Result<()> {
    app.store.remove_profile(id)
}

/* ---------- 調査 ---------- */
#[tauri::command]
pub fn parse_targets(text: String) -> Result<Vec<Ipv4Addr>> {
    addr::parse_targets(&text)
}
#[tauri::command]
pub fn parse_ports(text: String) -> Result<Vec<u16>> {
    addr::parse_ports(&text)
}
/// 止めるための札。処理が終わると外れる
struct Ticket<'a>(&'a App, u32, CancellationToken);
impl<'a> Ticket<'a> {
    fn new(app: &'a App, id: u32) -> Self {
        let t = CancellationToken::new();
        lock(&app.runs).insert(id, t.clone());
        Self(app, id, t)
    }
}
impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        lock(&self.0.runs).remove(&self.1);
    }
}
#[tauri::command]
pub async fn ping(app: State<'_, App>, run: u32, spec: PingSpec, on: Channel<PingEvent>) -> Result<()> {
    let t = Ticket::new(&app, run);
    scan::ping(spec, t.2.clone(), move |e| { let _ = on.send(e); }).await
}
#[tauri::command]
pub async fn ports(app: State<'_, App>, run: u32, spec: PortSpec, on: Channel<PortEvent>) -> Result<()> {
    let t = Ticket::new(&app, run);
    scan::ports(spec, t.2.clone(), move |e| { let _ = on.send(e); }).await
}
#[tauri::command]
pub async fn arp(app: State<'_, App>, run: u32, spec: ArpSpec, on: Channel<ArpEvent>) -> Result<()> {
    let t = Ticket::new(&app, run);
    scan::arp(spec, t.2.clone(), move |e| { let _ = on.send(e); }).await
}
#[tauri::command]
pub fn run_stop(app: State<'_, App>, run: u32) {
    if let Some(t) = lock(&app.runs).get(&run) {
        t.cancel();
    }
}
#[tauri::command]
pub fn vendors(macs: Vec<String>) -> Vec<oui::Lookup> {
    macs.iter().map(|m| oui::lookup(m)).collect()
}

/* ---------- 監視 ---------- */
#[tauri::command]
pub async fn monitor_states(app: State<'_, App>) -> Result<Vec<WatchState>> {
    Ok(app.monitor.states())
}
#[tauri::command]
pub async fn monitor_save(app: State<'_, App>, list: Vec<Watch>) -> Result<Vec<WatchState>> {
    app.monitor.save(list)
}
#[tauri::command]
pub async fn monitor_remove(app: State<'_, App>, ids: Vec<i64>) -> Result<Vec<WatchState>> {
    app.monitor.remove(&ids)
}
#[tauri::command]
pub async fn monitor_buckets(app: State<'_, App>, ids: Vec<i64>, from: i64, to: i64, step: i64) -> Result<HashMap<i64, Vec<Bucket>>> {
    let store = app.store.clone();
    work(move || ids.into_iter().map(|id| Ok((id, store.buckets(id, from, to, step)?))).collect()).await
}
#[tauri::command]
pub async fn monitor_outages(app: State<'_, App>, from: i64, to: i64) -> Result<Vec<Outage>> {
    app.store.outages(from, to)
}

/* ---------- キャプチャ ---------- */
#[tauri::command]
pub async fn capture_start(app: State<'_, App>, id: u32, nic: String, filter: Filter, promiscuous: bool) -> Result<Status> {
    let path = app.dir.join("captures").join(format!("{id}.pcap"));
    let s = work(move || {
        let n = scan::find_nic(&nic)?;
        if pcap::version().is_some() {
            return capture::start_pcap(&path, &n.guid, &filter, promiscuous);
        }
        scan::need_address(&n)?;
        let ip = scan::source_for(&n, Ipv4Addr::UNSPECIFIED).ok_or_else(|| Error::new("nic", "NICにIPアドレスがありません"))?;
        capture::start_raw(&path, ip, &filter)
    }).await?;
    let status = s.status();
    lock(&app.captures).insert(id, s);
    Ok(status)
}
#[tauri::command]
pub fn capture_stop(app: State<'_, App>, id: u32) -> Result<()> {
    app.capture(id)?.stop();
    Ok(())
}
#[tauri::command]
pub fn capture_close(app: State<'_, App>, id: u32) {
    if let Some(c) = lock(&app.captures).remove(&id) {
        c.stop();
    }
}
#[tauri::command]
pub fn capture_status(app: State<'_, App>, id: u32) -> Result<Status> {
    Ok(app.capture(id)?.status())
}
#[tauri::command]
pub async fn capture_page(app: State<'_, App>, id: u32, filter: Filter, offset: usize, limit: usize) -> Result<PageOf> {
    let c = app.capture(id)?;
    work(move || c.page(&filter, offset, limit)).await
}
#[tauri::command]
pub async fn capture_detail(app: State<'_, App>, id: u32, no: usize) -> Result<Detail> {
    let c = app.capture(id)?;
    work(move || c.detail(no)).await
}
#[tauri::command]
pub async fn capture_export(window: Window, app: State<'_, App>, id: u32, filter: Filter, name: String) -> Result<Option<(String, usize)>> {
    let c = app.capture(id)?;
    work(move || {
        let Some(path) = ask_save(&window, &name, "PCAP", "pcap")? else { return Ok(None) };
        let n = c.export(&path, &filter)?;
        Ok(Some((path.display().to_string(), n)))
    }).await
}

/* ---------- 通信テスト ---------- */
#[tauri::command]
pub async fn comm_open(app: State<'_, App>, id: u32, spec: Spec) -> Result<()> {
    app.comm.open(id, spec).await
}
#[tauri::command]
pub async fn comm_send(app: State<'_, App>, id: u32, peer: String, hex: String) -> Result<()> {
    let data = elevate::unhex(&hex).ok_or_else(|| Error::invalid("16進数を読み取れません"))?;
    app.comm.send(id, &peer, data).await
}
#[tauri::command]
pub fn comm_close(app: State<'_, App>, id: u32) {
    app.comm.close(id);
}
