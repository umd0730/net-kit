//! 取得したパケットの読み取り。壊れた長さや途中で切れたデータでも、読めたところまでを返す。
use crate::addr::format_mac;
use serde::Serialize;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// pcap のリンク種別
pub const ETHERNET: u32 = 1;
/// IP ヘッダーから始まるもの（ドライバーなしの取得）
pub const RAW_IP: u32 = 101;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Proto { Arp, Icmp, Tcp, Udp, Other }

#[derive(Debug, Clone)]
pub struct Summary {
    pub src: Option<IpAddr>,
    pub dst: Option<IpAddr>,
    pub src_mac: Option<[u8; 6]>,
    pub dst_mac: Option<[u8; 6]>,
    pub sport: u16,
    pub dport: u16,
    pub proto: Proto,
    /// 表に出す種類の名前。産業用の通信は、ポート番号から推定する
    pub label: &'static str,
    pub info: String,
}

#[derive(Debug, Serialize)]
pub struct Field { pub name: &'static str, pub value: String, pub at: usize, pub len: usize }
#[derive(Debug, Serialize)]
pub struct Layer { pub name: String, pub at: usize, pub len: usize, pub fields: Vec<Field> }

/// よく使うポートの名前。推定なので、画面では種類の欄だけに出す
pub const SERVICES: &[(u16, &str)] = &[
    (21, "FTP"), (22, "SSH"), (23, "Telnet"), (53, "DNS"), (67, "DHCP"), (68, "DHCP"),
    (69, "TFTP"), (80, "HTTP"), (102, "S7"), (123, "NTP"), (137, "NetBIOS"), (138, "NetBIOS"),
    (161, "SNMP"), (162, "SNMP"), (443, "HTTPS"), (445, "SMB"), (502, "Modbus/TCP"),
    (1883, "MQTT"), (1900, "SSDP"), (2222, "EtherNet/IP"), (3389, "RDP"), (4840, "OPC UA"),
    (5006, "MELSEC"), (5007, "MELSEC"), (5353, "mDNS"), (5355, "LLMNR"), (5562, "MELSEC"),
    (5900, "VNC"), (8080, "HTTP"), (8501, "KV"), (9600, "FINS"), (44818, "EtherNet/IP"),
    (61450, "CC-Link IE FB"),
];

pub fn service(port: u16) -> Option<&'static str> {
    let index = SERVICES.binary_search_by_key(&port, |(number, _)| *number).ok()?;
    Some(SERVICES[index].1)
}

/// 番号だけでは読めないので、名前がわかるものは添える
fn ether_name(kind: u16) -> String {
    let name = match kind {
        0x0800 => "IPv4", 0x86DD => "IPv6", 0x0806 => "ARP", 0x8100 | 0x88A8 => "VLAN", 0x8892 => "PROFINET", 0x88A4 => "EtherCAT", 0x890F => "CC-Link IE", 0x88CC => "LLDP",
        // 1500 以下は種類ではなく、中身の長さ
        0..=1500 => return format!("{kind} バイト（長さ）"),
        _ => return format!("0x{kind:04X}"),
    };
    format!("{name}（0x{kind:04X}）")
}
fn upper_name(kind: u8) -> String {
    let name = match kind {
        0 => "ホップごとの拡張", 1 => "ICMP", 2 => "IGMP", 6 => "TCP", 17 => "UDP", 43 => "経路の拡張", 44 => "分割の拡張", 47 => "GRE", 50 => "ESP", 51 => "AH", 58 => "ICMPv6", 60 => "宛先の拡張", 89 => "OSPF", 112 => "VRRP",
        _ => return kind.to_string(),
    };
    format!("{name}（{kind}）")
}

struct Reader<'a> { data: &'a [u8], layers: Vec<Layer>, sum: Summary }
fn u16be(d: &[u8], i: usize) -> u16 { u16::from_be_bytes([d[i], d[i + 1]]) }
fn u32be(d: &[u8], i: usize) -> u32 { u32::from_be_bytes([d[i], d[i + 1], d[i + 2], d[i + 3]]) }

impl Reader<'_> {
    fn layer(&mut self, name: impl Into<String>, at: usize, len: usize, fields: Vec<(&'static str, String, usize, usize)>) {
        self.layers.push(Layer { name: name.into(), at, len, fields: fields.into_iter().map(|(name, value, o, len)| Field { name, value, at: at + o, len }).collect() });
    }
    fn short(&mut self, what: &str) {
        self.sum.info = format!("{what}の途中で切れています");
    }

    fn ethernet(&mut self) {
        let d = self.data;
        if d.len() < 14 { return self.short("Ethernet") }
        let (dst, src): ([u8; 6], [u8; 6]) = (d[..6].try_into().unwrap(), d[6..12].try_into().unwrap());
        (self.sum.dst_mac, self.sum.src_mac) = (Some(dst), Some(src));
        let mut kind = u16be(d, 12);
        let mut at = 14;
        self.layer("Ethernet", 0, 14, vec![("宛先MAC", format_mac(&dst), 0, 6), ("送信元MAC", format_mac(&src), 6, 6), ("種類", ether_name(kind), 12, 2)]);
        while matches!(kind, 0x8100 | 0x88A8) {
            if d.len() < at + 4 { return self.short("VLANタグ") }
            let tci = u16be(d, at);
            kind = u16be(d, at + 2);
            self.layer("VLAN", at, 4, vec![("VLAN ID", (tci & 0xFFF).to_string(), 0, 2), ("優先度", (tci >> 13).to_string(), 0, 1), ("種類", ether_name(kind), 2, 2)]);
            at += 4;
        }
        match kind {
            0x0800 => self.ipv4(at),
            0x86DD => self.ipv6(at),
            0x0806 => self.arp(at),
            _ => {
                (self.sum.label, self.sum.info) = match kind {
                    0x8892 => ("PROFINET", "PROFINET リアルタイム通信".into()),
                    0x88A4 => ("EtherCAT", "EtherCAT".into()),
                    0x890F => ("CC-Link IE", "CC-Link IE".into()),
                    0x88CC => ("LLDP", "隣接機器の通知".into()),
                    0..=1500 => ("LLC", "IEEE 802.3 のフレーム（スパニングツリーなど）".into()),
                    _ => ("その他", format!("種類 0x{kind:04X}")),
                };
                self.payload(at, d.len());
            }
        }
    }

    fn arp(&mut self, at: usize) {
        let d = self.data;
        (self.sum.proto, self.sum.label) = (Proto::Arp, "ARP");
        if d.len() < at + 28 { return self.short("ARP") }
        let p = &d[at..];
        let op = u16be(p, 6);
        let ip = |i: usize| Ipv4Addr::new(p[i], p[i + 1], p[i + 2], p[i + 3]);
        let (smac, sip, tmac, tip) = (format_mac(&p[8..14]), ip(14), format_mac(&p[18..24]), ip(24));
        (self.sum.src, self.sum.dst) = (Some(sip.into()), Some(tip.into()));
        self.sum.info = match op {
            _ if sip == tip => format!("{sip} は {smac}（自分のアドレスの通知）"),
            1 if sip.is_unspecified() => format!("{tip} が使われているかの確認"),
            1 => format!("{tip} のMACアドレスの問い合わせ"),
            2 => format!("{sip} は {smac}"),
            _ => format!("動作 {op}"),
        };
        let name = match op { 1 => "1（問い合わせ）".into(), 2 => "2（応答）".into(), n => n.to_string() };
        self.layer("ARP", at, 28, vec![("動作", name, 6, 2), ("送信元MAC", smac, 8, 6), ("送信元IP", sip.to_string(), 14, 4), ("対象MAC", tmac, 18, 6), ("対象IP", tip.to_string(), 24, 4)]);
    }

    fn ipv4(&mut self, at: usize) {
        let d = self.data;
        self.sum.label = "IPv4";
        if d.len() < at + 20 { return self.short("IPv4") }
        let p = &d[at..];
        let head = (p[0] & 0xF) as usize * 4;
        let (src, dst) = (Ipv4Addr::new(p[12], p[13], p[14], p[15]), Ipv4Addr::new(p[16], p[17], p[18], p[19]));
        (self.sum.src, self.sum.dst) = (Some(src.into()), Some(dst.into()));
        if head < 20 || d.len() < at + head { return self.short("IPv4") }
        let (total, frag) = (u16be(p, 2) as usize, u16be(p, 6));
        self.layer("IPv4", at, head, vec![
            ("送信元", src.to_string(), 12, 4), ("宛先", dst.to_string(), 16, 4), ("全長", format!("{total} バイト"), 2, 2), ("TTL", p[8].to_string(), 8, 1), ("上位の種類", upper_name(p[9]), 9, 1),
            ("識別子", u16be(p, 4).to_string(), 4, 2), ("分割禁止", if frag & 0x4000 != 0 { "あり" } else { "なし" }.into(), 6, 2), ("分割位置", ((frag & 0x1FFF) as usize * 8).to_string(), 6, 2), ("DSCP", (p[1] >> 2).to_string(), 1, 1),
        ]);
        // Ethernet の詰め物を中身に含めない。送信側の省略で 0 のときは、あるだけ読む
        let end = if total >= head { (at + total).min(d.len()) } else { d.len() };
        if frag & 0x1FFF != 0 {
            (self.sum.proto, self.sum.label) = match p[9] { 1 => (Proto::Icmp, "ICMP"), 6 => (Proto::Tcp, "TCP"), 17 => (Proto::Udp, "UDP"), _ => (Proto::Other, "IPv4") };
            self.sum.info = format!("分割されたパケットの続き（{} バイト目から）", (frag & 0x1FFF) as usize * 8);
            return self.payload(at + head, end);
        }
        self.upper(p[9], at + head, end);
    }

    fn ipv6(&mut self, at: usize) {
        let d = self.data;
        self.sum.label = "IPv6";
        if d.len() < at + 40 { return self.short("IPv6") }
        let p = &d[at..];
        let ip = |i: usize| Ipv6Addr::from(<[u8; 16]>::try_from(&p[i..i + 16]).unwrap());
        (self.sum.src, self.sum.dst) = (Some(ip(8).into()), Some(ip(24).into()));
        self.layer("IPv6", at, 40, vec![("送信元", ip(8).to_string(), 8, 16), ("宛先", ip(24).to_string(), 24, 16), ("中身の長さ", format!("{} バイト", u16be(p, 4)), 4, 2), ("上位の種類", upper_name(p[6]), 6, 1), ("ホップ数の上限", p[7].to_string(), 7, 1)]);
        let end = (at + 40 + u16be(p, 4) as usize).min(d.len());
        let (mut next, mut o) = (p[6], at + 40);
        while matches!(next, 0 | 43 | 60) && d.len() >= o + 8 {
            (next, o) = (d[o], o + 8 + d[o + 1] as usize * 8);
        }
        self.upper(next, o.min(end), end);
    }

    fn upper(&mut self, kind: u8, at: usize, end: usize) {
        match kind {
            1 | 58 => self.icmp(kind == 58, at, end),
            6 => self.tcp(at, end),
            17 => self.udp(at, end),
            _ => {
                if kind == 2 { (self.sum.label, self.sum.info) = ("IGMP", "マルチキャストの参加と離脱".into()) } else { self.sum.info = format!("上位の種類 {}", upper_name(kind)) }
                self.payload(at, end);
            }
        }
    }

    fn icmp(&mut self, v6: bool, at: usize, end: usize) {
        (self.sum.proto, self.sum.label) = (Proto::Icmp, if v6 { "ICMPv6" } else { "ICMP" });
        if end < at + 8 { return self.short("ICMP") }
        let p = &self.data[at..end];
        let echo = |s: &str| format!("{s} 識別子 {} 番号 {}", u16be(p, 4), u16be(p, 6));
        self.sum.info = match (v6, p[0], p[1]) {
            (false, 8, _) | (true, 128, _) => echo("Ping 要求"),
            (false, 0, _) | (true, 129, _) => echo("Ping 応答"),
            (false, 3, 0) => "宛先に届かない（ネットワーク）".into(),
            (false, 3, 1) => "宛先に届かない（機器）".into(),
            (false, 3, 3) => "宛先に届かない（ポート）".into(),
            (false, 3, 4) => "宛先に届かない（分割が必要）".into(),
            (false, 3, c) => format!("宛先に届かない（コード {c}）"),
            (false, 5, _) => "経路の変更の通知".into(),
            (false, 11, _) => "TTL 切れ".into(),
            (true, 133..=137, _) => "近隣の探索".into(),
            (_, t, c) => format!("種別 {t} コード {c}"),
        };
        self.layer(self.sum.label, at, 8, vec![("種別", p[0].to_string(), 0, 1), ("コード", p[1].to_string(), 1, 1), ("チェックサム", format!("0x{:04X}", u16be(p, 2)), 2, 2)]);
        self.payload(at + 8, end);
    }

    fn name_ports(&mut self, base: &'static str) {
        self.sum.label = service(self.sum.dport).or_else(|| service(self.sum.sport)).unwrap_or(base);
    }

    fn tcp(&mut self, at: usize, end: usize) {
        (self.sum.proto, self.sum.label) = (Proto::Tcp, "TCP");
        if end < at + 20 { return self.short("TCP") }
        let p = &self.data[at..end];
        let head = (p[12] >> 4) as usize * 4;
        (self.sum.sport, self.sum.dport) = (u16be(p, 0), u16be(p, 2));
        if head < 20 || p.len() < head { return self.short("TCP") }
        self.name_ports("TCP");
        let flags: Vec<&str> = [(2, "SYN"), (16, "ACK"), (8, "PSH"), (1, "FIN"), (4, "RST"), (32, "URG")].iter().filter(|(b, _)| p[13] & b != 0).map(|f| f.1).collect();
        let (flags, size) = (flags.join(" "), p.len() - head);
        self.sum.info = format!("{} → {}  {flags}  {size} バイト", self.sum.sport, self.sum.dport);
        self.layer("TCP", at, head, vec![
            ("送信元ポート", self.sum.sport.to_string(), 0, 2), ("宛先ポート", self.sum.dport.to_string(), 2, 2), ("シーケンス番号", u32be(p, 4).to_string(), 4, 4), ("確認応答番号", u32be(p, 8).to_string(), 8, 4),
            ("フラグ", flags, 13, 1), ("ウィンドウ", u16be(p, 14).to_string(), 14, 2), ("チェックサム", format!("0x{:04X}", u16be(p, 16)), 16, 2),
        ]);
        self.payload(at + head, end);
    }

    fn udp(&mut self, at: usize, end: usize) {
        (self.sum.proto, self.sum.label) = (Proto::Udp, "UDP");
        if end < at + 8 { return self.short("UDP") }
        let p = &self.data[at..end];
        (self.sum.sport, self.sum.dport) = (u16be(p, 0), u16be(p, 2));
        self.name_ports("UDP");
        self.sum.info = format!("{} → {}  {} バイト", self.sum.sport, self.sum.dport, p.len() - 8);
        self.layer("UDP", at, 8, vec![("送信元ポート", self.sum.sport.to_string(), 0, 2), ("宛先ポート", self.sum.dport.to_string(), 2, 2), ("長さ", format!("{} バイト", u16be(p, 4)), 4, 2), ("チェックサム", format!("0x{:04X}", u16be(p, 6)), 6, 2)]);
        self.payload(at + 8, end);
    }

    fn payload(&mut self, at: usize, end: usize) {
        if end > at { self.layer("データ", at, end - at, vec![]) }
    }
}

fn read(data: &[u8], link: u32) -> Reader<'_> {
    let sum = Summary { src: None, dst: None, src_mac: None, dst_mac: None, sport: 0, dport: 0, proto: Proto::Other, label: "その他", info: String::new() };
    let mut r = Reader { data, layers: vec![], sum };
    match (link, data.first().map(|b| b >> 4)) {
        (RAW_IP, Some(4)) => r.ipv4(0),
        (RAW_IP, Some(6)) => r.ipv6(0),
        (RAW_IP, _) => {}
        _ => r.ethernet(),
    }
    r
}
pub fn summarize(data: &[u8], link: u32) -> Summary { read(data, link).sum }
pub fn layers(data: &[u8], link: u32) -> Vec<Layer> { read(data, link).layers }

/// ARP の問い合わせ。送信元に 0.0.0.0 を渡すと、別のネットワークの設定になっている機器も答える
pub fn arp_request(mac: [u8; 6], from: Ipv4Addr, to: Ipv4Addr) -> [u8; 42] {
    let mut f = [0; 42];
    f[..6].fill(0xFF);
    f[6..12].copy_from_slice(&mac);
    f[12..22].copy_from_slice(&[0x08, 0x06, 0, 1, 0x08, 0, 6, 4, 0, 1]);
    f[22..28].copy_from_slice(&mac);
    f[28..32].copy_from_slice(&from.octets());
    f[38..42].copy_from_slice(&to.octets());
    f
}
/// ARP の応答なら、答えた機器の IP と MAC
pub fn arp_reply(d: &[u8]) -> Option<(Ipv4Addr, [u8; 6])> {
    (d.len() >= 42 && d[12..14] == [0x08, 0x06] && d[20..22] == [0, 2]).then(|| (Ipv4Addr::new(d[28], d[29], d[30], d[31]), d[22..28].try_into().unwrap()))
}

#[cfg(test)]
mod tests {
    use super::*;
    /// 192.168.3.10:51000 から 192.168.3.39:5007 への TCP。末尾に Ethernet の詰め物が付く
    fn tcp() -> Vec<u8> {
        let mut f = vec![0x28, 0xE9, 0x8E, 1, 2, 3, 0, 1, 2, 3, 4, 5, 8, 0];
        f.extend([0x45, 0, 0, 43, 0, 1, 0x40, 0, 128, 6, 0, 0, 192, 168, 3, 10, 192, 168, 3, 39]);
        f.extend(51000u16.to_be_bytes());
        f.extend(5007u16.to_be_bytes());
        f.extend([0, 0, 0, 1, 0, 0, 0, 2, 0x50, 0x18, 1, 0, 0, 0, 0, 0, b'a', b'b', b'c', 0, 0, 0]);
        f
    }
    #[test]
    fn tcp_summary_ignores_padding() {
        let s = summarize(&tcp(), ETHERNET);
        assert_eq!((s.proto, s.label, s.sport, s.dport), (Proto::Tcp, "MELSEC", 51000, 5007));
        assert_eq!(s.info, "51000 → 5007  ACK PSH  3 バイト");
        let l = layers(&tcp(), ETHERNET);
        assert_eq!(l.iter().map(|l| l.name.as_str()).collect::<Vec<_>>(), ["Ethernet", "IPv4", "TCP", "データ"]);
        assert_eq!((l[3].at, l[3].len), (54, 3));
        let value = |layer: usize, name| l[layer].fields.iter().find(|f| f.name == name).unwrap().value.as_str();
        assert_eq!((value(0, "種類"), value(1, "上位の種類")), ("IPv4（0x0800）", "TCP（6）"));
        assert_eq!(summarize(&tcp()[14..], RAW_IP).dport, 5007);
    }
    #[test]
    fn vlan() {
        let mut f = tcp();
        f.splice(12..12, [0x81, 0, 0x60, 100]);
        assert_eq!(layers(&f, ETHERNET)[1].fields[0].value, "100");
        assert_eq!(summarize(&f, ETHERNET).dport, 5007);
    }
    #[test]
    fn arp_round_trip() {
        let mut f = arp_request([2, 0, 0, 0, 0, 1], [192, 168, 3, 10].into(), [192, 168, 3, 39].into());
        assert_eq!(summarize(&f, ETHERNET).info, "192.168.3.39 のMACアドレスの問い合わせ");
        assert!(arp_reply(&f).is_none());
        f[21] = 2;
        assert_eq!(arp_reply(&f), Some(([192, 168, 3, 10].into(), [2, 0, 0, 0, 0, 1])));
    }
    /// どこで切れても、どの値が壊れても落ちない
    #[test]
    fn never_panics() {
        for link in [ETHERNET, RAW_IP] {
            let mut f = tcp();
            for n in 0..=f.len() { read(&f[..n], link); }
            let mut seed = 12345u32;
            for _ in 0..200_000 {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let i = (seed >> 8) as usize % f.len();
                f[i] = (seed >> 24) as u8;
                if seed & 0x700 == 0 { f[12..14].copy_from_slice(&[[8, 0], [0x86, 0xDD], [8, 6], [0x81, 0]][(seed >> 16) as usize % 4]) }
                read(&f, link);
            }
        }
    }
}
