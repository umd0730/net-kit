//! まとめて行う調査。Ping、ARP、IP重複、TCPポート。結果は1件ずつ渡し、途中で止められる。
use crate::addr::{Mac, format_mac, same_subnet};
use crate::os::{self, Nic, Reply};
use crate::packet;
use crate::pcap::Pcap;
use crate::{Error, Result, oui};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::TcpSocket;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

/// 同時に送る宛先の数
const PARALLEL: usize = 64;
/// 1台へ同時に張る接続の数。PLC は同時に受けられる接続が少ない
const PER_HOST: usize = 2;

pub fn find_nic(guid: &str) -> Result<Nic> {
    os::nics()?.into_iter().find(|n| n.guid == guid).ok_or_else(|| Error::new("nic", "選んだNICが見つかりません。NICを選び直してください"))
}
/// 相手と同じネットワークの IP を優先して、送信元を決める
pub fn source_for(nic: &Nic, to: Ipv4Addr) -> Option<Ipv4Addr> {
    let ok: Vec<_> = nic.addresses.iter().filter(|a| a.state == "ok").collect();
    ok.iter().find(|a| same_subnet(a.ip, to, a.prefix)).or(ok.first()).map(|a| a.ip)
}
pub fn need_address(nic: &Nic) -> Result<()> {
    if !nic.up {
        return Err(Error::new("nic", format!("「{}」がつながっていません。ケーブルと機器の電源を確認してください", nic.name)));
    }
    if source_for(nic, Ipv4Addr::UNSPECIFIED).is_none() {
        return Err(Error::new("nic", format!("「{}」にIPアドレスがありません。IP設定を確認してください", nic.name)));
    }
    Ok(())
}

/// 空きができ次第 work を始め、すべて終わるか、止められるまで待つ
async fn each<T, F, Fut>(list: Vec<T>, limit: usize, stop: &CancellationToken, work: F) -> Result<()>
where
    T: Send + 'static,
    F: Fn(T) -> Fut,
    Fut: Future<Output = ()> + Send + 'static,
{
    let gate = Arc::new(Semaphore::new(limit));
    let mut tasks = JoinSet::new();
    for item in list {
        let permit = tokio::select! {
            p = gate.clone().acquire_owned() => p.map_err(|_| Error::new("internal", "調査を続けられません"))?,
            () = stop.cancelled() => break,
        };
        let job = work(item);
        tasks.spawn(async move { job.await; drop(permit) });
    }
    while let Some(r) = tasks.join_next().await {
        r.map_err(|_| Error::new("internal", "調査の途中で処理が止まりました"))?;
    }
    Ok(())
}
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    tokio::task::spawn_blocking(f).await.ok()
}

/* ---------- Ping ---------- */
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PingSpec { pub nic: String, pub targets: Vec<Ipv4Addr>, pub count: u32, pub interval_ms: u32, pub timeout_ms: u32, pub size: u16 }
#[derive(Debug, Clone, Serialize)]
pub struct PingEvent { pub ip: Ipv4Addr, pub seq: u32, pub at: i64, pub reply: Reply }

fn check(ok: bool, message: &str) -> Result<()> {
    if ok { Ok(()) } else { Err(Error::invalid(message)) }
}
pub async fn ping(spec: PingSpec, stop: CancellationToken, emit: impl Fn(PingEvent) + Send + Sync + 'static) -> Result<()> {
    check(!spec.targets.is_empty(), "宛先を入力してください")?;
    check((1..=1000).contains(&spec.count) && (50..=60_000).contains(&spec.timeout_ms) && spec.interval_ms <= 60_000 && spec.size <= 1472, "回数は1〜1,000、待ち時間は50〜60,000 ms、サイズは0〜1,472バイトで入力してください")?;
    let nic = find_nic(&spec.nic)?;
    need_address(&nic)?;
    let probe = move |ip: Ipv4Addr| { let (from, t, size) = (source_for(&nic, ip), spec.timeout_ms, spec.size); move || os::ping(ip, from, t, size) };
    ping_with(spec.targets, spec.count, spec.interval_ms, stop, probe, emit).await
}
async fn ping_with<P: FnOnce() -> Reply + Send + 'static>(targets: Vec<Ipv4Addr>, count: u32, interval_ms: u32, stop: CancellationToken, probe: impl Fn(Ipv4Addr) -> P + Send + Sync + 'static, emit: impl Fn(PingEvent) + Send + Sync + 'static) -> Result<()> {
    let shared = Arc::new((probe, emit));
    let token = stop.clone();
    each(targets, PARALLEL, &stop, move |ip| {
        let (shared, stop) = (shared.clone(), token.clone());
        async move {
            for seq in 1..=count {
                if stop.is_cancelled() { return }
                let at = crate::now_ms();
                let start = Instant::now();
                let Some(reply) = blocking((shared.0)(ip)).await else { return };
                (shared.1)(PingEvent { ip, seq, at, reply });
                if seq < count {
                    let rest = Duration::from_millis(interval_ms as u64).saturating_sub(start.elapsed());
                    tokio::select! { () = tokio::time::sleep(rest) => {} () = stop.cancelled() => return }
                }
            }
        }
    }).await
}

/* ---------- TCP ポート ---------- */
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortSpec { pub nic: String, pub targets: Vec<Ipv4Addr>, pub ports: Vec<u16>, pub timeout_ms: u32 }
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortEvent {
    pub ip: Ipv4Addr,
    pub port: u16,
    /// open、refused（機器はいるがポートは閉じている）、timeout、unreachable、failed
    pub state: &'static str,
    /// 接続までのマイクロ秒
    pub took: Option<u32>,
    pub message: Option<String>,
}
pub async fn connect(to: SocketAddr, from: Option<Ipv4Addr>, timeout: Duration) -> std::io::Result<tokio::net::TcpStream> {
    let s = TcpSocket::new_v4()?;
    if let Some(ip) = from { s.bind((ip, 0).into())? }
    tokio::time::timeout(timeout, s.connect(to)).await.map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))?
}
pub async fn probe_port(ip: Ipv4Addr, port: u16, from: Option<Ipv4Addr>, timeout: Duration) -> PortEvent {
    use std::io::ErrorKind::*;
    let start = Instant::now();
    let (state, took, message) = match connect((ip, port).into(), from, timeout).await {
        Ok(_) => ("open", Some(start.elapsed().as_micros() as u32), None),
        Err(e) => match e.kind() {
            ConnectionRefused | ConnectionReset => ("refused", None, None),
            TimedOut => ("timeout", None, None),
            HostUnreachable | NetworkUnreachable => ("unreachable", None, None),
            _ => ("failed", None, Some(crate::io_message(&e))),
        },
    };
    PortEvent { ip, port, state, took, message }
}
pub async fn ports(spec: PortSpec, stop: CancellationToken, emit: impl Fn(PortEvent) + Send + Sync + 'static) -> Result<()> {
    check(!spec.targets.is_empty(), "宛先を入力してください")?;
    check(!spec.ports.is_empty(), "ポートを入力してください")?;
    check((50..=60_000).contains(&spec.timeout_ms), "待ち時間は50〜60,000 msで入力してください")?;
    check(spec.targets.len() * spec.ports.len() <= 65_536, "宛先とポートの組み合わせは65,536件までです。範囲を分けてください")?;
    let nic = find_nic(&spec.nic)?;
    need_address(&nic)?;
    ports_with(spec, move |ip| source_for(&nic, ip), stop, emit).await
}
async fn ports_with(spec: PortSpec, source: impl Fn(Ipv4Addr) -> Option<Ipv4Addr>, stop: CancellationToken, emit: impl Fn(PortEvent) + Send + Sync + 'static) -> Result<()> {
    let (emit, ports, timeout) = (Arc::new(emit), Arc::new(spec.ports), Duration::from_millis(spec.timeout_ms as u64));
    let token = stop.clone();
    each(spec.targets, PARALLEL, &stop, move |ip| {
        let (emit, ports, stop, from) = (emit.clone(), ports.clone(), token.clone(), source(ip));
        async move {
            let inner = stop.clone();
            let _ = each(ports.to_vec(), PER_HOST, &stop, move |port| {
                let (emit, stop) = (emit.clone(), inner.clone());
                async move { tokio::select! { e = probe_port(ip, port, from, timeout) => emit(e), () = stop.cancelled() => {} } }
            }).await;
        }
    }).await
}

/* ---------- ARP ---------- */
#[derive(Debug, Clone, Deserialize)]
pub struct ArpSpec { pub nic: String, pub targets: Vec<Ipv4Addr>, /** 問い合わせを繰り返す回数。重複の調査では多くする */ pub rounds: u32 }
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Owner { pub mac: String, pub vendor: Option<&'static str>, /** 答えた回数 */ pub count: u32 }
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ArpEvent {
    /// npcap: すべての応答を受け取れる。windows: 1回に1台分だけ
    Method { method: &'static str },
    Found { ip: Ipv4Addr, owners: Vec<Owner>, own: bool },
    Progress { done: u32, total: u32 },
}

#[derive(Default)]
struct Owners(HashMap<Ipv4Addr, BTreeMap<Mac, u32>>);
impl Owners {
    fn add(&mut self, ip: Ipv4Addr, mac: Mac, own: Option<Mac>) -> ArpEvent {
        let e = self.0.entry(ip).or_default();
        *e.entry(mac).or_default() += 1;
        let mut owners: Vec<Owner> = e.iter().map(|(m, n)| Owner { mac: format_mac(m), vendor: oui::vendor(m), count: *n }).collect();
        owners.sort_by(|a, b| b.count.cmp(&a.count).then(a.mac.cmp(&b.mac)));
        ArpEvent::Found { ip, own: own.is_some_and(|o| e.contains_key(&o)), owners }
    }
}

pub async fn arp(spec: ArpSpec, stop: CancellationToken, emit: impl Fn(ArpEvent) + Send + Sync + 'static) -> Result<()> {
    check(!spec.targets.is_empty(), "調べる範囲を入力してください")?;
    check((1..=100).contains(&spec.rounds), "回数は1〜100で入力してください")?;
    let nic = find_nic(&spec.nic)?;
    check(crate::addr::parse_mac(&nic.mac).is_some(), "このNICでは ARP を使えません。イーサネットか Wi-Fi のNICを選んでください")?;
    if !nic.up { need_address(&nic)? }
    match Pcap::open(&crate::pcap::device_name(&nic.guid), false, 20) {
        Ok(p) => {
            emit(ArpEvent::Method { method: "npcap" });
            blocking(move || arp_frames(p, &nic, &spec, &stop, &emit)).await.unwrap_or_else(|| Err(Error::new("internal", "調査の途中で処理が止まりました")))
        }
        Err(_) => {
            need_address(&nic)?;
            // Windows の ARP は、同じネットワークの相手にしか使えない
            let near = |ip: &Ipv4Addr| nic.addresses.iter().any(|a| same_subnet(a.ip, *ip, a.prefix));
            if let Some(ip) = spec.targets.iter().find(|ip| !near(ip)) {
                return Err(Error::invalid(format!("{ip} は「{}」と同じネットワークにありません。範囲を直すか、IP設定を切り替えてください", nic.name)));
            }
            emit(ArpEvent::Method { method: "windows" });
            arp_calls(nic, spec, stop, emit).await
        }
    }
}

/// フレームを自分で送り、届いた応答をすべて数える。同じ IP を2台が使っていれば、両方の MAC がわかる
fn arp_frames(mut p: Pcap, nic: &Nic, spec: &ArpSpec, stop: &CancellationToken, emit: &dyn Fn(ArpEvent)) -> Result<()> {
    p.filter("arp")?;
    let mac: Mac = crate::addr::parse_mac(&nic.mac).ok_or_else(|| Error::invalid("NICのMACアドレスを読み取れません"))?;
    let wanted: std::collections::HashSet<_> = spec.targets.iter().copied().collect();
    let mut owners = Owners::default();
    for a in nic.addresses.iter().filter(|a| wanted.contains(&a.ip)) { emit(owners.add(a.ip, mac, Some(mac))) }
    let total = spec.rounds * spec.targets.len() as u32;
    let receive = |p: &mut Pcap, owners: &mut Owners, until: Instant| -> Result<()> {
        while Instant::now() < until && !stop.is_cancelled() {
            let mut hit = None;
            p.next(|_, _, d| hit = packet::arp_reply(d))?;
            if let Some((ip, m)) = hit.filter(|(ip, m)| wanted.contains(ip) && *m != mac) { emit(owners.add(ip, m, Some(mac))) }
        }
        Ok(())
    };
    for round in 0..spec.rounds {
        for (i, chunk) in spec.targets.chunks(8).enumerate() {
            if stop.is_cancelled() { return Ok(()) }
            for ip in chunk {
                let from = nic.addresses.iter().find(|a| a.state == "ok" && same_subnet(a.ip, *ip, a.prefix)).map_or(Ipv4Addr::UNSPECIFIED, |a| a.ip);
                p.send(&packet::arp_request(mac, from, *ip))?;
            }
            emit(ArpEvent::Progress { done: round * spec.targets.len() as u32 + (i * 8 + chunk.len()) as u32, total });
            receive(&mut p, &mut owners, Instant::now() + Duration::from_millis(25))?;
        }
        receive(&mut p, &mut owners, Instant::now() + Duration::from_millis(1000))?;
    }
    Ok(())
}
async fn arp_calls(nic: Nic, spec: ArpSpec, stop: CancellationToken, emit: impl Fn(ArpEvent) + Send + Sync + 'static) -> Result<()> {
    let total = spec.rounds * spec.targets.len() as u32;
    let state = Arc::new((std::sync::Mutex::new((Owners::default(), 0u32)), emit, nic));
    for _ in 0..spec.rounds {
        let s = state.clone();
        each(spec.targets.clone(), 128, &stop, move |ip| {
            let s = s.clone();
            async move {
                let own = crate::addr::parse_mac(&s.2.mac);
                let mac = if s.2.addresses.iter().any(|a| a.ip == ip) { own } else { let (i, from) = (s.2.index, source_for(&s.2, ip)); blocking(move || os::resolve_mac(ip, i, from)).await.flatten() };
                let mut g = s.0.lock().unwrap_or_else(|e| e.into_inner());
                g.1 += 1;
                let found = mac.map(|m| g.0.add(ip, m, own));
                let done = g.1;
                drop(g);
                if let Some(f) = found { s.1(f) }
                s.1(ArpEvent::Progress { done, total });
            }
        }).await?;
        if stop.is_cancelled() { break }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[tokio::test]
    async fn ping_counts_every_target() {
        let seen = Arc::new(Mutex::new(vec![]));
        let s = seen.clone();
        let targets: Vec<Ipv4Addr> = (1..=200).map(|i| [10, 0, 0, i].into()).collect();
        ping_with(targets, 3, 0, CancellationToken::new(), |ip| move || if ip.octets()[3] % 2 == 0 { Reply::Timeout } else { Reply::Ok { rtt: 500, ttl: 64 } }, move |e| s.lock().unwrap().push(e)).await.unwrap();
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 600);
        assert_eq!(seen.iter().filter(|e| e.reply == Reply::Timeout).count(), 300);
    }
    #[tokio::test]
    async fn stops_quickly() {
        let stop = CancellationToken::new();
        let t = stop.clone();
        tokio::spawn(async move { tokio::time::sleep(Duration::from_millis(100)).await; t.cancel() });
        let start = Instant::now();
        ping_with(vec![[10, 0, 0, 1].into(); 500], 1000, 60_000, stop, |_| || Reply::Timeout, |_| {}).await.unwrap();
        assert!(start.elapsed() < Duration::from_secs(2));
    }
    #[tokio::test]
    async fn ports_open_and_refused() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let open = l.local_addr().unwrap().port();
        let closed = { let t = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap(); t.local_addr().unwrap().port() };
        let seen = Arc::new(Mutex::new(HashMap::new()));
        let s = seen.clone();
        let spec = PortSpec { nic: "".into(), targets: vec![Ipv4Addr::LOCALHOST], ports: vec![open, closed], timeout_ms: 3000 };
        ports_with(spec, |_| None, CancellationToken::new(), move |e| { s.lock().unwrap().insert(e.port, e); }).await.unwrap();
        let seen = seen.lock().unwrap();
        assert_eq!((seen[&open].state, seen[&closed].state), ("open", "refused"));
        assert!(seen[&open].took.is_some());
    }
    #[test]
    fn two_owners_are_kept() {
        let mut o = Owners::default();
        let (ip, a, b) = ([192, 168, 3, 39].into(), [0x28, 0xE9, 0x8E, 0, 0, 1], [2, 0, 0, 0, 0, 2]);
        o.add(ip, b, None);
        o.add(ip, a, None);
        let ArpEvent::Found { owners, own, .. } = o.add(ip, a, Some(b)) else { panic!() };
        assert_eq!((owners.len(), owners[0].count, own), (2, 2, true));
        assert!(owners[0].vendor.unwrap().contains("Mitsubishi"));
    }
}
