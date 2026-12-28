//! パケットの取得。届いたものは一時ファイル（pcap 形式）へ書き、メモリには目次だけを持つ。
use crate::packet::{self, Layer, Proto, RAW_IP, Summary};
use crate::pcap::Pcap;
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// ここまで取ったら止める。工場のPCのメモリとディスクを使い切らないため
pub const MAX_PACKETS: usize = 1_000_000;
pub const MAX_BYTES: u64 = 1 << 30;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Filter {
    /// どれかが送信元か宛先
    pub hosts: Vec<Ipv4Addr>,
    /// どれかが送信元か宛先のポート
    pub ports: Vec<u16>,
    /// arp、icmp、tcp、udp。空ならすべて
    pub proto: String,
    /// 表示する種類。パケットを解釈してから判定する。
    pub kind: PacketKind,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PacketKind {
    #[default]
    All,
    Label(String),
    Port(u16),
}

impl Filter {
    /// pcap の書式。VLAN タグの付いたものも通す
    pub fn bpf(&self) -> String {
        let any = |list: Vec<String>| (!list.is_empty()).then(|| format!("({})", list.join(" or ")));
        let parts: Vec<String> = [
            any(self.hosts.iter().map(|h| format!("host {h}")).collect()),
            any(self.ports.iter().map(|p| format!("port {p}")).collect()),
            match self.proto.as_str() { "" | "other" => None, "icmp" => Some("(icmp or icmp6)".into()), p => Some(p.into()) },
        ].into_iter().flatten().collect();
        let all = parts.join(" and ");
        if all.is_empty() { all } else { format!("({all}) or (vlan and {all})") }
    }
    fn hit(&self, src: Option<IpAddr>, dst: Option<IpAddr>, sport: u16, dport: u16, proto: Proto) -> bool {
        let host = |a: Option<IpAddr>| matches!(a, Some(IpAddr::V4(a)) if self.hosts.contains(&a));
        (self.hosts.is_empty() || host(src) || host(dst))
            && (self.ports.is_empty() || self.ports.contains(&sport) || self.ports.contains(&dport))
            && match self.proto.as_str() { "" => true, "arp" => proto == Proto::Arp, "icmp" => proto == Proto::Icmp, "tcp" => proto == Proto::Tcp, "udp" => proto == Proto::Udp, "other" => proto == Proto::Other, _ => false }
    }
}

struct Meta { at: i64, offset: u64, caplen: u32, len: u32, src: Option<IpAddr>, dst: Option<IpAddr>, sport: u16, dport: u16, proto: Proto, label: &'static str }
impl Filter {
    fn matches_kind(&self, label: &str, proto: Proto, sport: u16, dport: u16) -> bool {
        match &self.kind {
            PacketKind::All => true,
            PacketKind::Label(expected) => expected == label,
            PacketKind::Port(port) => matches!(proto, Proto::Tcp | Proto::Udp)
                && (sport == *port || dport == *port),
        }
    }
}
impl Meta {
    fn hit(&self, f: &Filter) -> bool {
        f.hit(self.src, self.dst, self.sport, self.dport, self.proto)
            && f.matches_kind(self.label, self.proto, self.sport, self.dport)
    }
}

#[derive(Serialize)]
pub struct Row {
    pub no: usize,
    /// 取得開始からではなく、1970年からのマイクロ秒
    pub at: i64,
    pub src: String,
    pub dst: String,
    pub label: &'static str,
    pub proto: Proto,
    pub len: u32,
    pub info: String,
}
#[derive(Serialize)]
pub struct PageOf { pub total: usize, pub rows: Vec<Row> }
#[derive(Serialize)]
pub struct Detail { pub row: Row, pub layers: Vec<Layer>, /** 16進の文字列 */ pub hex: String, pub truncated: bool }
#[derive(Debug, Clone, Default, Serialize)]
pub struct Status {
    pub running: bool,
    pub packets: usize,
    pub bytes: u64,
    /// 取りこぼした数
    pub dropped: u32,
    /// 自分で止めた以外の理由
    pub ended: Option<String>,
    /// npcap か raw
    pub engine: &'static str,
}

struct Inner { out: BufWriter<File>, size: u64, list: Vec<Meta>, status: Status, /** 直前の表示条件に合う番号と、調べ終えた位置 */ view: (Filter, Vec<u32>, usize) }
pub struct Session { path: PathBuf, link: u32, stop: AtomicBool, inner: Mutex<Inner> }

fn file_header(link: u32) -> [u8; 24] {
    let mut h = [0; 24];
    h[..4].copy_from_slice(&0xA1B2_C3D4u32.to_le_bytes());
    h[4..6].copy_from_slice(&2u16.to_le_bytes());
    h[6..8].copy_from_slice(&4u16.to_le_bytes());
    h[16..20].copy_from_slice(&65535u32.to_le_bytes());
    h[20..24].copy_from_slice(&link.to_le_bytes());
    h
}
fn record_header(at: i64, caplen: u32, len: u32) -> [u8; 16] {
    let mut h = [0; 16];
    for (i, v) in [(at / 1_000_000) as u32, (at % 1_000_000) as u32, caplen, len].into_iter().enumerate() {
        h[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
    }
    h
}
fn endpoint(ip: Option<IpAddr>, mac: Option<[u8; 6]>) -> String {
    ip.map(|i| i.to_string()).or_else(|| mac.map(|m| crate::addr::format_mac(&m))).unwrap_or_else(|| "不明".into())
}
fn row(no: usize, m: &Meta, s: Summary) -> Row {
    Row { no: no + 1, at: m.at, src: endpoint(s.src, s.src_mac), dst: endpoint(s.dst, s.dst_mac), label: s.label, proto: s.proto, len: m.len, info: s.info }
}

impl Session {
    pub fn create(path: &Path, link: u32, engine: &'static str) -> Result<Arc<Self>> {
        if let Some(d) = path.parent() { std::fs::create_dir_all(d)? }
        let mut out = BufWriter::with_capacity(1 << 18, File::create(path)?);
        out.write_all(&file_header(link))?;
        let status = Status { running: true, engine, ..Default::default() };
        Ok(Arc::new(Self { path: path.into(), link, stop: AtomicBool::new(false), inner: Mutex::new(Inner { out, size: 24, list: vec![], status, view: Default::default() }) }))
    }
    fn lock(&self) -> MutexGuard<'_, Inner> { self.inner.lock().unwrap_or_else(|e| e.into_inner()) }

    /// 続けてよければ true
    pub fn push(&self, at: i64, len: u32, data: &[u8]) -> Result<bool> {
        let s = packet::summarize(data, self.link);
        let mut i = self.lock();
        let offset = i.size + 16;
        i.out.write_all(&record_header(at, data.len() as u32, len))?;
        i.out.write_all(data)?;
        i.size = offset + data.len() as u64;
        i.list.push(Meta { at, offset, caplen: data.len() as u32, len, src: s.src, dst: s.dst, sport: s.sport, dport: s.dport, proto: s.proto, label: s.label });
        i.status.packets += 1;
        i.status.bytes += len as u64;
        if i.list.len() >= MAX_PACKETS || i.size >= MAX_BYTES {
            i.status.ended = Some(format!("{} に達したので止めました", if i.list.len() >= MAX_PACKETS { "100万パケット" } else { "1 GB" }));
            return Ok(false);
        }
        Ok(true)
    }
    fn finish(&self, error: Option<Error>) {
        let mut i = self.lock();
        let _ = i.out.flush();
        i.status.running = false;
        if let Some(e) = error { i.status.ended = Some(e.message) }
    }
    pub fn stop(&self) { self.stop.store(true, Ordering::Relaxed) }
    pub fn status(&self) -> Status { self.lock().status.clone() }

    fn read(&self, file: &mut File, m: &Meta) -> Result<Vec<u8>> {
        let mut b = vec![0; m.caplen as usize];
        file.seek(SeekFrom::Start(m.offset))?;
        file.read_exact(&mut b)?;
        Ok(b)
    }
    /// 条件に合うものを offset から limit 件。前回と同じ条件なら、増えた分だけを調べる
    pub fn page(&self, filter: &Filter, offset: usize, limit: usize) -> Result<PageOf> {
        let mut guard = self.lock();
        let i = &mut *guard;
        i.out.flush()?;
        let mut file = File::open(&self.path)?;
        let all = *filter == Filter::default();
        if !all {
            if i.view.0 != *filter { i.view = (filter.clone(), vec![], 0) }
            for n in i.view.2..i.list.len() { if i.list[n].hit(filter) { i.view.1.push(n as u32) } }
            i.view.2 = i.list.len();
        }
        let total = if all { i.list.len() } else { i.view.1.len() };
        let rows = (offset..total.min(offset.saturating_add(limit.min(500)))).map(|k| {
            let n = if all { k } else { i.view.1[k] as usize };
            Ok(row(n, &i.list[n], packet::summarize(&self.read(&mut file, &i.list[n])?, self.link)))
        }).collect::<Result<_>>()?;
        Ok(PageOf { total, rows })
    }
    pub fn detail(&self, no: usize) -> Result<Detail> {
        let mut i = self.lock();
        i.out.flush()?;
        let m = no.checked_sub(1).and_then(|n| i.list.get(n)).ok_or_else(|| Error::invalid("パケットがありません"))?;
        let d = self.read(&mut File::open(&self.path)?, m)?;
        Ok(Detail { row: row(no - 1, m, packet::summarize(&d, self.link)), layers: packet::layers(&d, self.link), hex: d.iter().map(|b| format!("{b:02x}")).collect(), truncated: m.caplen < m.len })
    }
    /// Wireshark で開ける形で書き出し、件数を返す
    pub fn export(&self, to: &Path, filter: &Filter) -> Result<usize> {
        // 取得を止めないよう、目次だけを写してからファイルを読む
        let list: Vec<Meta> = {
            let mut i = self.lock();
            i.out.flush()?;
            i.list.iter().filter(|m| m.hit(filter)).map(|m| Meta { ..*m }).collect()
        };
        let (mut file, mut out) = (File::open(&self.path)?, BufWriter::new(File::create(to)?));
        out.write_all(&file_header(self.link))?;
        for m in &list {
            out.write_all(&record_header(m.at, m.caplen, m.len))?;
            out.write_all(&self.read(&mut file, m)?)?;
        }
        out.flush()?;
        Ok(list.len())
    }
}
impl Drop for Session {
    fn drop(&mut self) { let _ = std::fs::remove_file(&self.path); }
}

/// Npcap で取得を始める
pub fn start_pcap(path: &Path, guid: &str, filter: &Filter, promiscuous: bool) -> Result<Arc<Session>> {
    let mut p = Pcap::open(&crate::pcap::device_name(guid), promiscuous, 100)?;
    let text = filter.bpf();
    if !text.is_empty() { p.filter(&text)? }
    let filter = filter.clone();
    let s = Session::create(path, p.link(), "npcap")?;
    let t = s.clone();
    std::thread::spawn(move || {
        let mut last = Instant::now();
        let mut error = None;
        while !t.stop.load(Ordering::Relaxed) {
            let mut next = Ok(true);
            if let Err(e) = p.next(|at, len, d| {
                if filter.kind != PacketKind::All || filter.proto == "other" {
                    let m = packet::summarize(d, t.link);
                    if !filter.hit(m.src, m.dst, m.sport, m.dport, m.proto)
                        || !filter.matches_kind(m.label, m.proto, m.sport, m.dport) {
                        return;
                    }
                }
                next = t.push(at, len, d);
            }) { error = Some(e); break }
            match next { Ok(true) => {} Ok(false) => break, Err(e) => { error = Some(e); break } }
            if last.elapsed() > Duration::from_millis(500) {
                t.lock().status.dropped = p.stats().dropped;
                last = Instant::now();
            }
        }
        t.lock().status.dropped = p.stats().dropped;
        t.finish(error);
    });
    Ok(s)
}

/// ドライバーなしの取得。IPv4 だけで、ARP と Ethernet ヘッダーは見えない。管理者の権限が要る
pub fn start_raw(path: &Path, ip: Ipv4Addr, filter: &Filter) -> Result<Arc<Session>> {
    let socket = crate::os::raw_socket(ip)?;
    socket.set_read_timeout(Some(Duration::from_millis(100)))?;
    let _ = socket.set_recv_buffer_size(16 << 20);
    let (s, filter) = (Session::create(path, RAW_IP, "raw")?, filter.clone());
    let t = s.clone();
    std::thread::spawn(move || {
        let mut buf = vec![std::mem::MaybeUninit::<u8>::uninit(); 65535];
        let mut error = None;
        while !t.stop.load(Ordering::Relaxed) {
            let n = match socket.recv(&mut buf) {
                Ok(n) => n,
                Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted) => continue,
                Err(e) => { error = Some(e.into()); break }
            };
            // recv が書いた範囲だけを読む
            let d = unsafe { std::slice::from_raw_parts(buf.as_ptr().cast::<u8>(), n) };
            let m = packet::summarize(d, RAW_IP);
            if !filter.hit(m.src, m.dst, m.sport, m.dport, m.proto)
                || !filter.matches_kind(m.label, m.proto, m.sport, m.dport) { continue }
            let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_micros() as i64);
            match t.push(at, n as u32, d) { Ok(true) => {} Ok(false) => break, Err(e) => { error = Some(e); break } }
        }
        t.finish(error);
    });
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn udp(dport: u16) -> Vec<u8> {
        let mut f = vec![0x45, 0, 0, 28, 0, 0, 0, 0, 64, 17, 0, 0, 10, 0, 0, 1, 10, 0, 0, 2, 0x10, 0];
        f.extend(dport.to_be_bytes());
        f.extend([0, 8, 0, 0]);
        f
    }
    #[test]
    fn bpf() {
        let f = Filter { hosts: vec![[10, 0, 0, 1].into(), [10, 0, 0, 2].into()], ports: vec![502], proto: "tcp".into(), ..Default::default() };
        let e = "(host 10.0.0.1 or host 10.0.0.2) and (port 502) and tcp";
        assert_eq!(f.bpf(), format!("({e}) or (vlan and {e})"));
        assert_eq!(Filter::default().bpf(), "");
    }
    #[test]
    fn pages_details_and_export() {
        let dir = tempfile::tempdir().unwrap();
        let s = Session::create(&dir.path().join("a/1.pcap"), RAW_IP, "raw").unwrap();
        for i in 0..100 { assert!(s.push(1_800_000_000_000_000 + i, 28, &udp(if i % 4 == 0 { 9600 } else { 7000 })).unwrap()) }
        let fins = Filter { ports: vec![9600], ..Default::default() };
        let p = s.page(&fins, 20, 10).unwrap();
        assert_eq!((p.total, p.rows.len(), p.rows[0].no, p.rows[0].label), (25, 5, 81, "FINS"));
        s.push(1_800_000_000_000_200, 28, &udp(9600)).unwrap();
        assert_eq!(s.page(&fins, 0, 1).unwrap().total, 26);
        assert_eq!(s.page(&Filter::default(), 0, 1000).unwrap().rows.len(), 101);
        assert_eq!(s.detail(1).unwrap().layers.len(), 2);
        assert!(s.detail(0).is_err() && s.detail(102).is_err());
        let to = dir.path().join("out.pcap");
        assert_eq!(s.export(&to, &fins).unwrap(), 26);
        for kind in [PacketKind::Label("FINS".into()), PacketKind::Port(9600)] {
            let picked = Filter { proto: "udp".into(), kind, ..Default::default() };
            assert_eq!(s.page(&picked, 0, 1).unwrap().total, 26);
            assert_eq!(s.export(&to, &picked).unwrap(), 26);
        }
        let wrong_protocol = Filter { proto: "tcp".into(), kind: PacketKind::Port(9600), ..Default::default() };
        assert_eq!(s.page(&wrong_protocol, 0, 1).unwrap().total, 0);
        let b = std::fs::read(&to).unwrap();
        assert_eq!((b.len(), &b[..4]), (24 + 26 * 44, &[0xD4, 0xC3, 0xB2, 0xA1][..]));
        let path = s.path.clone();
        drop(s);
        assert!(!path.exists());
    }
}
