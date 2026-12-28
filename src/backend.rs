//! 通信と保存の処理（netkit-core）を、画面から使えるようにまとめる。
use crate::comm_events::CommEvents;
use netkit_core::{
    Error, Result, capture,
    comm::Comm,
    monitor::Monitor,
    os::{self, Nic},
    pcap, scan,
    store::{Ledger, LedgerChange, Store},
};
use std::{net::Ipv4Addr, path::PathBuf, sync::Arc};
use tokio::runtime::Runtime;
use tokio_util::sync::CancellationToken;

pub struct Backend {
    pub runtime: Runtime,
    pub store: Arc<Store>,
    pub monitor: Monitor,
    pub comm: Comm,
    pub dir: PathBuf,
}

pub struct Initial {
    pub ledger: Ledger,
    pub nics: Vec<Nic>,
    pub nic_error: Option<String>,
    pub comm_events: CommEvents,
    pub sample: bool,
    pub monitor_error: Arc<std::sync::Mutex<Option<String>>>,
}

impl Backend {
    pub fn open(directory: Option<PathBuf>, fixture: Option<Ledger>) -> Result<(Self, Initial)> {
        let sample = fixture.is_some();
        let dir = directory.unwrap_or_else(data_dir);
        let store = Arc::new(if sample {
            Store::memory()?
        } else {
            Store::open(&dir.join("net-kit.db"))?
        });
        let ledger = match fixture {
            Some(ledger) => {
                store.save_ledger(&LedgerChange {
                    groups: ledger.groups.clone(),
                    order: ledger.devices.iter().map(|d| d.id.clone()).collect(),
                    upsert: ledger.devices.clone(),
                    remove: Vec::new(),
                })?;
                ledger
            }
            None => store.ledger()?,
        };
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()?;
        let (send, comm_events) = CommEvents::channel(1024);
        let comm = Comm::new(Arc::new(send));
        let monitor_error = Arc::new(std::sync::Mutex::new(None));
        let storage_error = monitor_error.clone();
        let monitor = {
            let _runtime = runtime.enter();
            Monitor::start(
                store.clone(),
                Arc::new(move |event| {
                    if let netkit_core::monitor::Event::Storage { message } = event {
                        *storage_error.lock().unwrap_or_else(|e| e.into_inner()) = message;
                    }
                }),
            )?
        };
        let (nics, nic_error) = match os::nics() {
            Ok(list) => (list, None),
            Err(error) => (Vec::new(), Some(error.message)),
        };
        Ok((
            Self {
                runtime,
                store,
                monitor,
                comm,
                dir,
            },
            Initial {
                ledger,
                nics,
                nic_error,
                comm_events,
                sample,
                monitor_error,
            },
        ))
    }

    pub fn data_path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }
}

pub fn data_dir() -> PathBuf {
    let base = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| Some(PathBuf::from(std::env::var_os("HOME")?).join(".local/share")))
    };
    choose_dir(base.unwrap_or_else(|| PathBuf::from("net-kit-data")))
}

/// 試作のときだけ使っていた保存先に台帳があり、今の保存先にまだなければ、そのまま使い続ける
fn choose_dir(base: PathBuf) -> PathBuf {
    let (dir, trial) = (
        base.join("jp.netkit.desktop"),
        base.join("jp.netkit.desktop.native"),
    );
    let used = |dir: &PathBuf| dir.join("net-kit.db").exists();
    if used(&trial) && !used(&dir) {
        trial
    } else {
        dir
    }
}

pub enum Scan {
    Ping(scan::PingSpec),
    Ports(scan::PortSpec),
    Arp(scan::ArpSpec),
}

pub enum ScanEvent {
    Ping(scan::PingEvent),
    Port(scan::PortEvent),
    Arp(scan::ArpEvent),
}

impl Scan {
    pub async fn run(
        self,
        stop: CancellationToken,
        send: impl Fn(ScanEvent) + Send + Sync + 'static,
    ) -> Result<()> {
        match self {
            Self::Ping(spec) => scan::ping(spec, stop, move |e| send(ScanEvent::Ping(e))).await,
            Self::Ports(spec) => scan::ports(spec, stop, move |e| send(ScanEvent::Port(e))).await,
            Self::Arp(spec) => scan::arp(spec, stop, move |e| send(ScanEvent::Arp(e))).await,
        }
    }
}

pub fn start_capture(
    path: &std::path::Path,
    guid: &str,
    filter: &capture::Filter,
    promiscuous: bool,
) -> Result<Arc<capture::Session>> {
    let nic = scan::find_nic(guid)?;
    if pcap::version().is_some() {
        return capture::start_pcap(path, &nic.guid, filter, promiscuous);
    }
    scan::need_address(&nic)?;
    let ip = scan::source_for(&nic, Ipv4Addr::UNSPECIFIED)
        .ok_or_else(|| Error::invalid("NICにIPアドレスがありません"))?;
    capture::start_raw(path, ip, filter)
}
