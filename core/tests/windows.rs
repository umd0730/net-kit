//! 実際の Windows の NIC を使う試験。設定を変えるので、ふだんの cargo test では動かさない。
//! 動かし方は .github/workflows/windows.yml。NETKIT_TEST_NIC に、変えてよい NIC の名前を渡す
#![cfg(windows)]
use netkit_core::capture::{self, Filter};
use netkit_core::ipconfig::{Cidr, IpConfig};
use netkit_core::os::{self, Nic, Reply};
use netkit_core::scan::{self, ArpEvent, ArpSpec};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

/// インターネット側につながっている NIC
fn main_nic() -> Nic {
    os::nics().unwrap().into_iter().find(|n| n.up && !n.gateways.is_empty()).expect("ゲートウェイのあるNIC")
}
fn config(ip: &str, prefix: u8) -> IpConfig {
    IpConfig { dhcp: false, addresses: vec![Cidr { ip: ip.parse().unwrap(), prefix }], gateways: vec![], dns_auto: false, dns: vec![] }
}

#[test]
#[ignore]
fn reads_nics() {
    let list = os::nics().unwrap();
    println!("{}", serde_json::to_string_pretty(&list).unwrap());
    let n = main_nic();
    assert!(n.speed_in > 0 && n.counters.in_bytes > 0 && !n.mac.is_empty());
    let c = n.config.expect("保存された設定");
    if !c.dhcp { assert!(c.addresses.iter().all(|a| n.addresses.iter().any(|b| a.ip == b.ip && a.prefix == b.prefix))) }
}

#[test]
#[ignore]
fn pings() {
    let n = main_nic();
    let own = n.addresses[0].ip;
    assert!(matches!(os::ping(own, Some(own), 1000, 32), Reply::Ok { rtt, ttl } if rtt < 100_000 && ttl > 0));
    let none = os::ping([192, 0, 2, 1].into(), Some(own), 500, 32);
    assert!(matches!(none, Reply::Timeout | Reply::Unreachable { .. }), "{none:?}");
}

#[test]
#[ignore]
fn resolves_gateway_mac() {
    let n = main_nic();
    let mac = os::resolve_mac(n.gateways[0], n.index, Some(n.addresses[0].ip));
    println!("{mac:02x?}");
    assert!(mac.is_some());
    // 使われていないはずの、範囲の最後の1つ手前
    let a = &n.addresses[0];
    let empty = Ipv4Addr::from((u32::from(a.ip) | !netkit_core::addr::mask(a.prefix)) - 1);
    if empty != a.ip { assert_eq!(os::resolve_mac(empty, n.index, Some(a.ip)), None) }
}

fn traffic(n: &Nic) -> (Ipv4Addr, u16) {
    // 閉じたポートへの接続でも、SYN は NIC から出ていく
    let to = (n.gateways[0], 5007);
    for _ in 0..3 { let _ = TcpStream::connect_timeout(&to.into(), Duration::from_millis(300)); }
    to
}
fn captures(start: impl Fn(&std::path::Path, &Filter) -> Arc<capture::Session>) {
    let dir = tempfile::tempdir().unwrap();
    let n = main_nic();
    let f = Filter { ports: vec![5007], proto: "tcp".into(), ..Default::default() };
    let s = start(&dir.path().join("1.pcap"), &f);
    std::thread::sleep(Duration::from_millis(500));
    let (ip, port) = traffic(&n);
    std::thread::sleep(Duration::from_millis(1000));
    s.stop();
    std::thread::sleep(Duration::from_millis(500));
    let (st, p) = (s.status(), s.page(&Filter::default(), 0, 10).unwrap());
    println!("{st:?} {}", serde_json::to_string(&p).unwrap());
    assert!(!st.running && st.ended.is_none() && p.total > 0);
    assert!(p.rows.iter().all(|r| r.info.contains(&port.to_string())) && p.rows.iter().any(|r| r.dst == ip.to_string()));
    assert!(s.export(&dir.path().join("out.pcap"), &Filter::default()).unwrap() == p.total);
}
#[test]
#[ignore]
fn captures_without_driver() {
    captures(|p, f| capture::start_raw(p, main_nic().addresses[0].ip, f).unwrap());
}
#[test]
#[ignore]
fn captures_with_npcap() {
    println!("{:?}", netkit_core::pcap::version());
    captures(|p, f| capture::start_pcap(p, &main_nic().guid, f, true).unwrap());
}

async fn arp_of_gateway(want: &'static str) {
    let n = main_nic();
    let seen = Arc::new(Mutex::new(vec![]));
    let s = seen.clone();
    let spec = ArpSpec { nic: n.guid.clone(), targets: vec![n.gateways[0], n.addresses[0].ip], rounds: 2 };
    scan::arp(spec, CancellationToken::new(), move |e| s.lock().unwrap().push(e)).await.unwrap();
    let seen = seen.lock().unwrap();
    println!("{seen:?}");
    assert!(seen.contains(&ArpEvent::Method { method: want }));
    for (ip, mine) in [(n.gateways[0], false), (n.addresses[0].ip, true)] {
        assert!(seen.iter().any(|e| matches!(e, ArpEvent::Found { ip: i, own, .. } if *i == ip && *own == mine)), "{ip}");
    }
}
#[tokio::test]
#[ignore]
async fn arp_with_windows() { arp_of_gateway("windows").await }
#[tokio::test]
#[ignore]
async fn arp_with_npcap() { arp_of_gateway("npcap").await }

/// 固定、複数アドレス、DHCP、失敗したときの巻き戻しを、試験用の NIC で順に確かめる
#[test]
#[ignore]
fn changes_ip() {
    let name = std::env::var("NETKIT_TEST_NIC").expect("NETKIT_TEST_NIC");
    let find = || os::nics().unwrap().into_iter().find(|n| n.name == name).expect("試験用のNIC");
    let guid = find().guid;
    let set = |c: &IpConfig| { os::apply(&guid, c).unwrap_or_else(|e| panic!("{e} {c:?}")); assert_eq!(find().config.as_ref(), Some(c)) };
    println!("最初 {:?}", find().config);

    set(&config("192.168.250.10", 24));
    let mut full = config("192.168.251.10", 24);
    full.addresses.push(Cidr { ip: "10.250.0.10".parse().unwrap(), prefix: 16 });
    full.gateways = vec!["192.168.251.1".parse().unwrap()];
    full.dns = vec!["192.168.251.1".parse().unwrap(), "192.168.251.2".parse().unwrap()];
    set(&full);
    std::thread::sleep(Duration::from_secs(4));
    let live = find();
    println!("{live:?}");
    assert!(full.addresses.iter().all(|a| live.addresses.iter().any(|b| a.ip == b.ip && a.prefix == b.prefix && b.state == "ok")));
    assert!(!live.addresses.iter().any(|a| a.ip.octets()[2] == 250 && a.ip.octets()[0] == 192), "前のアドレスが残っていない");
    // 変えた後のアドレスで、実際に待ち受けられる
    TcpListener::bind((full.addresses[0].ip, 0)).unwrap();

    set(&IpConfig { dhcp: true, addresses: vec![], gateways: vec![], dns_auto: true, dns: vec![] });
    assert!(find().gateways.is_empty(), "DHCPにしたら、固定のゲートウェイは残らない");
    set(&IpConfig { dhcp: true, addresses: vec![], gateways: vec![], dns_auto: false, dns: vec!["192.168.251.1".parse().unwrap()] });
    set(&full);
    // 同じ設定をもう一度入れても失敗しない
    set(&full);

    // ほかの NIC が使っているアドレスは Windows が断る。元の設定が残っていること
    let taken = main_nic().addresses[0].ip;
    let r = os::apply(&guid, &config(&taken.to_string(), 24));
    println!("使用中のアドレス: {r:?}");
    if r.is_err() { assert_eq!(find().config, Some(full)) }
    set(&config("192.168.250.10", 24));
}
