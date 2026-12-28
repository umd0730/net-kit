//! TCP と UDP の通信テスト。届いたデータはそのまま画面へ渡す。
use crate::scan::{connect, find_nic, need_address, source_for};
use crate::{Error, Result, io_message, now_ms};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

/// 空白で区切ったり連結したりした固定桁の数を、1バイトずつ読み取る。
pub fn parse_bytes(text: &str, radix: u32) -> Option<Vec<u8>> {
    let width = match radix { 2 => 8, 16 => 2, _ => return None };
    let compact = text.chars().filter(|c| !c.is_whitespace()).collect::<String>();
    if !compact.is_ascii() || !compact.len().is_multiple_of(width) { return None }
    compact.as_bytes().chunks(width)
        .map(|digits| {
            if !digits.iter().all(u8::is_ascii_hexdigit) { return None }
            u8::from_str_radix(std::str::from_utf8(digits).ok()?, radix).ok()
        })
        .collect()
}


#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spec {
    /// client、server、udp
    pub mode: String,
    /// 空なら、すべての NIC
    pub nic: String,
    pub host: Option<Ipv4Addr>,
    /// 相手のポート
    pub port: u16,
    /// 自分のポート。0 は空いているものを使う
    pub local_port: u16,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    /// 接続できた、待ち受けを始めた
    Opened { id: u32, at: i64, local: String },
    Joined { id: u32, at: i64, peer: String },
    Left { id: u32, at: i64, peer: String, message: Option<String> },
    Data { id: u32, at: i64, peer: String, sent: bool, hex: String },
    Failed { id: u32, at: i64, message: String },
    Closed { id: u32, at: i64, message: Option<String> },
}
type Emit = Arc<dyn Fn(Event) + Send + Sync>;
type Peers = Arc<Mutex<HashMap<SocketAddr, mpsc::Sender<Vec<u8>>>>>;

enum Way { Tcp(Peers), Udp(Arc<UdpSocket>, Option<SocketAddr>) }
struct Session { way: Way, stop: CancellationToken }
#[derive(Clone)]
pub struct Comm {
    emit: Emit,
    list: Arc<Mutex<HashMap<u32, Session>>>,
    /// 接続の途中のもの。つながる前でも止められるようにする
    opening: Arc<Mutex<HashMap<u32, CancellationToken>>>,
}

pub const MAX_SEND: usize = 60_000;
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }
fn hex(d: &[u8]) -> String { d.iter().map(|b| format!("{b:02x}")).collect() }

impl Comm {
    pub fn new(emit: Emit) -> Self { Self { emit, list: Default::default(), opening: Default::default() } }

    /// 1つの接続の送受信。切れるか、止められるまで続く
    async fn talk(self, id: u32, stream: TcpStream, peer: SocketAddr, peers: Peers, stop: CancellationToken) {
        let _ = stream.set_nodelay(true);
        let (mut r, mut w) = stream.into_split();
        let (tx, mut rx) = mpsc::channel::<Vec<u8>>(64);
        lock(&peers).insert(peer, tx);
        (self.emit)(Event::Joined { id, at: now_ms(), peer: peer.to_string() });
        let mut buf = vec![0; 65536];
        let message = loop {
            tokio::select! {
                () = stop.cancelled() => break None,
                got = r.read(&mut buf) => match got {
                    Ok(0) => break Some("相手が接続を閉じました".to_string()),
                    Ok(n) => (self.emit)(Event::Data { id, at: now_ms(), peer: peer.to_string(), sent: false, hex: hex(&buf[..n]) }),
                    Err(e) => break Some(io_message(&e)),
                },
                Some(d) = rx.recv() => match tokio::time::timeout(Duration::from_secs(5), w.write_all(&d)).await {
                    Ok(Ok(())) => (self.emit)(Event::Data { id, at: now_ms(), peer: peer.to_string(), sent: true, hex: hex(&d) }),
                    Ok(Err(e)) => break Some(io_message(&e)),
                    Err(_) => break Some("相手がデータを受け取りません".into()),
                },
            }
        };
        let _ = w.shutdown().await;
        lock(&peers).remove(&peer);
        (self.emit)(Event::Left { id, at: now_ms(), peer: peer.to_string(), message });
    }
    fn close_with(&self, id: u32, message: Option<String>) {
        if lock(&self.list).remove(&id).is_some() { (self.emit)(Event::Closed { id, at: now_ms(), message }) }
    }

    pub async fn open(&self, id: u32, spec: Spec) -> Result<()> {
        let nic = if spec.nic.is_empty() { None } else { let n = find_nic(&spec.nic)?; need_address(&n)?; Some(n) };
        let host = || spec.host.filter(|h| !h.is_unspecified()).ok_or_else(|| Error::invalid("相手のIPアドレスを入力してください"));
        let from = nic.as_ref().and_then(|n| source_for(n, spec.host.unwrap_or(Ipv4Addr::UNSPECIFIED)));
        let bind = SocketAddr::from((from.unwrap_or(Ipv4Addr::UNSPECIFIED), spec.local_port));
        let stop = CancellationToken::new();
        let peers = Peers::default();
        let add = |way| { lock(&self.list).insert(id, Session { way, stop: stop.clone() }); };
        let opened = |local: SocketAddr| (self.emit)(Event::Opened { id, at: now_ms(), local: local.to_string() });
        match spec.mode.as_str() {
            "client" => {
                if spec.port == 0 { return Err(Error::invalid("相手のポートを1〜65535で入力してください")) }
                let peer = SocketAddr::from((host()?, spec.port));
                lock(&self.opening).insert(id, stop.clone());
                let got = tokio::select! {
                    () = stop.cancelled() => None,
                    got = connect(peer, from, Duration::from_secs(5)) => Some(got),
                };
                lock(&self.opening).remove(&id);
                let Some(s) = got.filter(|_| !stop.is_cancelled()) else { return Err(Error::new("cancelled", "接続を取りやめました")) };
                let s = s?;
                add(Way::Tcp(peers.clone()));
                opened(s.local_addr()?);
                let me = self.clone();
                tokio::spawn(async move { me.clone().talk(id, s, peer, peers, stop).await; me.close_with(id, None) });
            }
            "server" => {
                if spec.local_port == 0 { return Err(Error::invalid("待ち受けるポートを1〜65535で入力してください")) }
                let l = TcpListener::bind(bind).await?;
                add(Way::Tcp(peers.clone()));
                opened(l.local_addr()?);
                let me = self.clone();
                tokio::spawn(async move {
                    loop {
                        tokio::select! {
                            () = stop.cancelled() => break,
                            got = l.accept() => match got {
                                Ok((s, peer)) => { tokio::spawn(me.clone().talk(id, s, peer, peers.clone(), stop.clone())); }
                                Err(e) => { (me.emit)(Event::Failed { id, at: now_ms(), message: io_message(&e) }); tokio::time::sleep(Duration::from_millis(200)).await }
                            },
                        }
                    }
                });
            }
            "udp" => {
                let to = match spec.host { Some(h) if spec.port > 0 => Some(SocketAddr::from((h, spec.port))), Some(_) => return Err(Error::invalid("相手のポートを1〜65535で入力してください")), None => None };
                if to.is_none() && spec.local_port == 0 { return Err(Error::invalid("相手のIPアドレスか、待ち受けるポートを入力してください")) }
                let s = Arc::new(UdpSocket::bind(bind).await?);
                s.set_broadcast(true)?;
                add(Way::Udp(s.clone(), to));
                opened(s.local_addr()?);
                let me = self.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0; 65536];
                    loop {
                        tokio::select! {
                            () = stop.cancelled() => break,
                            got = s.recv_from(&mut buf) => match got {
                                Ok((n, peer)) => (me.emit)(Event::Data { id, at: now_ms(), peer: peer.to_string(), sent: false, hex: hex(&buf[..n]) }),
                                // Windows は、前に送った相手のポートが閉じていると、受信で「切断」を返す
                                Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => (me.emit)(Event::Failed { id, at: now_ms(), message: "相手のUDPポートが開いていません".into() }),
                                Err(e) => { me.close_with(id, Some(io_message(&e))); break }
                            },
                        }
                    }
                });
            }
            _ => return Err(Error::invalid("通信の種類が不正です")),
        }
        Ok(())
    }

    /// peer が空なら、つながっている相手すべてへ送る
    pub async fn send(&self, id: u32, peer: &str, data: Vec<u8>) -> Result<()> {
        if data.is_empty() { return Err(Error::invalid("送るデータを入力してください")) }
        if data.len() > MAX_SEND { return Err(Error::invalid("1回に送れるのは60,000バイトまでです")) }
        enum Go { Tcp(Vec<mpsc::Sender<Vec<u8>>>), Udp(Arc<UdpSocket>, SocketAddr) }
        let go = {
            let list = lock(&self.list);
            match &list.get(&id).ok_or_else(|| Error::new("closed", "接続が切れています"))?.way {
                Way::Tcp(p) => Go::Tcp(lock(p).iter().filter(|(a, _)| peer.is_empty() || a.to_string() == peer).map(|(_, t)| t.clone()).collect()),
                Way::Udp(s, to) => Go::Udp(s.clone(), peer.parse().ok().or(*to).ok_or_else(|| Error::invalid("送る相手がありません。相手のIPアドレスとポートを指定してください"))?),
            }
        };
        match go {
            Go::Tcp(list) if list.is_empty() => Err(Error::new("closed", "つながっている相手がいません")),
            Go::Tcp(list) => { for t in list { t.send(data.clone()).await.map_err(|_| Error::new("closed", "接続が切れています"))? } Ok(()) }
            Go::Udp(s, to) => {
                s.send_to(&data, to).await?;
                (self.emit)(Event::Data { id, at: now_ms(), peer: to.to_string(), sent: true, hex: hex(&data) });
                Ok(())
            }
        }
    }
    pub fn close(&self, id: u32) {
        if let Some(s) = lock(&self.opening).remove(&id) { s.cancel() }
        let stop = lock(&self.list).get(&id).map(|s| s.stop.clone());
        if let Some(s) = stop { s.cancel(); self.close_with(id, None) }
    }
    pub fn running(&self) -> usize { lock(&self.list).len() }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (Comm, mpsc::UnboundedReceiver<Event>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (Comm::new(Arc::new(move |e| { let _ = tx.send(e); })), rx)
    }
    async fn until(rx: &mut mpsc::UnboundedReceiver<Event>, f: impl Fn(&Event) -> bool) -> Event {
        loop {
            let e = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("時間切れ").unwrap();
            if f(&e) { return e }
        }
    }
    fn free_port() -> u16 { std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port() }

    #[test]
    fn binary_and_hex_are_byte_aligned() {
        assert_eq!(parse_bytes("00000010 11111111", 2), Some(vec![2, 255]));
        assert_eq!(parse_bytes("02 FF", 16), Some(vec![2, 255]));
        assert_eq!(parse_bytes("0000001", 2), None);
        assert_eq!(parse_bytes("00000012", 2), None);
    }

    #[tokio::test]
    async fn server_and_client_talk() {
        let (c, mut rx) = setup();
        let port = free_port();
        c.open(1, Spec { mode: "server".into(), nic: "".into(), host: None, port: 0, local_port: port }).await.unwrap();
        c.open(2, Spec { mode: "client".into(), nic: "".into(), host: Some(Ipv4Addr::LOCALHOST), port, local_port: 0 }).await.unwrap();
        until(&mut rx, |e| matches!(e, Event::Joined { id: 1, .. })).await;
        c.send(2, "", b"\x02LON\r".to_vec()).await.unwrap();
        let e = until(&mut rx, |e| matches!(e, Event::Data { id: 1, sent: false, .. })).await;
        assert!(matches!(e, Event::Data { hex, .. } if hex == "024c4f4e0d"));
        c.send(1, "", b"4901234567894".to_vec()).await.unwrap();
        until(&mut rx, |e| matches!(e, Event::Data { id: 2, sent: false, .. })).await;
        // 待ち受け側を閉じると、接続側も終わりを知る
        c.close(1);
        until(&mut rx, |e| matches!(e, Event::Closed { id: 2, .. })).await;
        assert_eq!(c.running(), 0);
        assert!(c.send(2, "", vec![1]).await.is_err());
        assert_eq!(c.open(3, Spec { mode: "client".into(), nic: "".into(), host: Some(Ipv4Addr::LOCALHOST), port, local_port: 0 }).await.unwrap_err().code, "io");
    }
    #[tokio::test]
    async fn close_stops_connecting() {
        let (c, _rx) = setup();
        // 順番待ちをいっぱいにして、応答の返らない相手を作る
        let busy = tokio::net::TcpSocket::new_v4().unwrap();
        busy.bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).unwrap();
        let busy = busy.listen(1).unwrap();
        let to = busy.local_addr().unwrap();
        let waiting: Vec<_> = (0..4).map(|_| tokio::spawn(TcpStream::connect(to))).collect();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let spec = Spec { mode: "client".into(), nic: "".into(), host: Some(Ipv4Addr::LOCALHOST), port: to.port(), local_port: 0 };
        let other = c.clone();
        let task = tokio::spawn(async move { other.open(1, spec).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        c.close(1);
        let result = tokio::time::timeout(Duration::from_secs(1), task).await.expect("すぐに終わる").unwrap();
        waiting.iter().for_each(|w| w.abort());
        // Windows は待たせずに断るので、止める前に失敗する
        let code = result.unwrap_err().code;
        assert!(matches!(code, "cancelled" | "io"));
        #[cfg(not(windows))]
        assert_eq!(code, "cancelled");
        assert_eq!(c.running(), 0);
    }
    #[tokio::test]
    async fn udp_replies_to_sender() {
        let (c, mut rx) = setup();
        let port = free_port();
        c.open(1, Spec { mode: "udp".into(), nic: "".into(), host: None, port: 0, local_port: port }).await.unwrap();
        c.open(2, Spec { mode: "udp".into(), nic: "".into(), host: Some(Ipv4Addr::LOCALHOST), port, local_port: 0 }).await.unwrap();
        c.send(2, "", vec![1, 2]).await.unwrap();
        let Event::Data { peer, .. } = until(&mut rx, |e| matches!(e, Event::Data { id: 1, sent: false, .. })).await else { unreachable!() };
        assert!(c.send(1, "", vec![3]).await.is_err());
        c.send(1, &peer, vec![3]).await.unwrap();
        until(&mut rx, |e| matches!(e, Event::Data { id: 2, sent: false, .. })).await;
        c.close(1);
        c.close(2);
        assert_eq!(c.running(), 0);
    }
}
