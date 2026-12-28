//! NIC の IP 設定の検査と、netsh に渡す命令の組み立て。
use crate::addr::{mask, mask_addr, prefix_of, same_subnet};
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::net::Ipv4Addr;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cidr {
    pub ip: Ipv4Addr,
    pub prefix: u8,
}

/// 複数のIPv4アドレスに、共通または対応するマスクを付ける。
pub fn parse_addresses(addresses: &str, masks: Option<&str>) -> std::result::Result<Vec<Cidr>, (&'static str, &'static str)> {
    fn words(text: &str) -> impl Iterator<Item = &str> {
        text.split(|c: char| c.is_whitespace() || matches!(c, ',' | '、')).filter(|w| !w.is_empty())
    }
    let Some(masks) = masks else {
        return words(addresses).map(|word| {
            let bad = ("addresses", "IPアドレスは 192.168.1.10/24 の形で入力してください");
            let (ip, prefix) = word.split_once('/').ok_or(bad)?;
            let prefix = prefix.parse::<u8>().ok().filter(|p| (1..=32).contains(p)).ok_or(bad)?;
            Ok(Cidr { ip: ip.parse().map_err(|_| bad)?, prefix })
        }).collect();
    };
    let ips = words(addresses).map(str::parse::<Ipv4Addr>).collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|_| ("addresses", "IPアドレスは 192.168.1.10 の形で入力してください"))?;
    if ips.is_empty() { return Ok(vec![]) }
    let prefixes = words(masks).map(|word| {
        word.parse().ok().and_then(prefix_of).filter(|p| *p > 0)
            .ok_or(("masks", "サブネットマスクは 255.255.255.0 の形で入力してください"))
    }).collect::<std::result::Result<Vec<_>, _>>()?;
    if prefixes.len() != 1 && prefixes.len() != ips.len() {
        return Err(("masks", "共通のマスクを1つ、またはIPアドレスごとに1つ入力してください"));
    }
    Ok(ips.into_iter().enumerate().map(|(i, ip)| Cidr {
        ip, prefix: prefixes[if prefixes.len() == 1 { 0 } else { i }],
    }).collect())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpConfig {
    pub dhcp: bool,
    /// 固定のときの IP アドレス。先頭が主で、残りは追加分
    pub addresses: Vec<Cidr>,
    pub gateways: Vec<Ipv4Addr>,
    /// DNS を DHCP から受け取る
    pub dns_auto: bool,
    pub dns: Vec<Ipv4Addr>,
}

fn usable(ip: Ipv4Addr) -> bool {
    !(ip.is_unspecified() || ip.is_loopback() || ip.is_multicast() || ip.octets()[0] >= 224 || ip.octets()[0] == 0)
}

impl IpConfig {
    pub fn validate(&self) -> Result<()> {
        let bad = |m: String| Err(Error::invalid(m));
        if !self.dhcp && self.addresses.is_empty() {
            return bad("IPアドレスを入力してください".into());
        }
        if !self.dhcp && self.dns_auto {
            return bad("固定IPでは、DNSを自動取得にできません".into());
        }
        for (i, a) in self.addresses.iter().enumerate() {
            if !usable(a.ip) {
                return bad(format!("{} は機器に付けられないアドレスです", a.ip));
            }
            if !(1..=32).contains(&a.prefix) {
                return bad("サブネットマスクは 255.255.255.0 の形で入力してください".into());
            }
            let host = u32::from(a.ip) & !mask(a.prefix);
            if a.prefix < 31 && (host == 0 || host == !mask(a.prefix)) {
                return bad(format!("{} は、このサブネットではネットワークかブロードキャストのアドレスです", a.ip));
            }
            if self.addresses[..i].iter().any(|b| b.ip == a.ip) {
                return bad(format!("{} が重なっています", a.ip));
            }
        }
        if !self.dhcp {
            for g in &self.gateways {
                if self.addresses.iter().any(|a| a.ip == *g) {
                    return bad("ゲートウェイが、このPCのIPアドレスと同じです".into());
                }
                if !self.addresses.iter().any(|a| same_subnet(a.ip, *g, a.prefix)) {
                    return bad(format!("ゲートウェイ {g} が、IPアドレスと同じネットワークにありません"));
                }
            }
        }
        if let Some(d) = self.dns.iter().find(|d| d.is_unspecified() || d.is_multicast()) {
            return bad(format!("{d} はDNSサーバーに使えません"));
        }
        Ok(())
    }

    /// 今の設定 `now` から、この設定にする netsh の引数。NIC は名前ではなく番号で指す
    pub fn commands(&self, index: u32, now: &IpConfig) -> Vec<Vec<String>> {
        let nic = format!("name={index}");
        let cmd = |words: &[&str]| -> Vec<String> { ["interface", "ipv4"].iter().chain(words).map(|s| s.to_string()).collect() };
        let mut out = Vec::new();
        if self.dhcp {
            // すでに DHCP のとき、netsh は失敗を返す
            if !now.dhcp {
                out.push(cmd(&["set", "address", &nic, "source=dhcp"]));
            }
        } else {
            for (i, a) in self.addresses.iter().enumerate() {
                let (ip, m) = (format!("address={}", a.ip), format!("mask={}", mask_addr(a.prefix)));
                if i == 0 {
                    let gw = self.gateways.first().map_or("gateway=none".into(), |g| format!("gateway={g}"));
                    out.push(cmd(&["set", "address", &nic, "source=static", &ip, &m, &gw, "store=persistent"]));
                } else {
                    out.push(cmd(&["add", "address", &nic, &ip, &m, "store=persistent"]));
                }
            }
            for g in self.gateways.iter().skip(1) {
                out.push(cmd(&["add", "address", &nic, &format!("gateway={g}"), "gwmetric=1", "store=persistent"]));
            }
        }
        if self.dns_auto {
            if !now.dns_auto {
                out.push(cmd(&["set", "dnsservers", &nic, "source=dhcp"]));
            }
        } else {
            let first = self.dns.first().map_or("address=none".into(), |d| format!("address={d}"));
            out.push(cmd(&["set", "dnsservers", &nic, "source=static", &first, "validate=no"]));
            for (i, d) in self.dns.iter().enumerate().skip(1) {
                out.push(cmd(&["add", "dnsservers", &nic, &format!("address={d}"), &format!("index={}", i + 1), "validate=no"]));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixed(ip: &str, prefix: u8, gw: &[&str]) -> IpConfig {
        IpConfig { dhcp: false, addresses: vec![Cidr { ip: ip.parse().unwrap(), prefix }], gateways: gw.iter().map(|g| g.parse().unwrap()).collect(), dns_auto: false, dns: vec![] }
    }
    fn dhcp() -> IpConfig {
        IpConfig { dhcp: true, addresses: vec![], gateways: vec![], dns_auto: true, dns: vec![] }
    }

    #[test]
    fn mask_and_cidr_agree() {
        let cidr = parse_addresses("192.168.3.100/24, 192.168.4.5/16", None).unwrap();
        let dotted = parse_addresses("192.168.3.100, 192.168.4.5", Some("255.255.255.0, 255.255.0.0")).unwrap();
        assert_eq!(cidr, dotted);
        assert!(parse_addresses("192.168.3.100", Some("255.0.255.0")).is_err());
        assert!(parse_addresses("192.168.3.100", Some("")).is_err());
    }

    #[test]
    fn validation() {
        fixed("192.168.3.100", 24, &["192.168.3.1"]).validate().unwrap();
        fixed("10.0.0.0", 31, &[]).validate().unwrap();
        dhcp().validate().unwrap();
        for bad in [
            fixed("192.168.3.0", 24, &[]), fixed("192.168.3.255", 24, &[]), fixed("127.0.0.1", 8, &[]), fixed("224.0.0.1", 24, &[]),
            fixed("192.168.3.100", 24, &["192.168.4.1"]), fixed("192.168.3.100", 24, &["192.168.3.100"]), fixed("192.168.3.100", 0, &[]),
            IpConfig { addresses: vec![], ..fixed("1.1.1.1", 24, &[]) }, IpConfig { dns_auto: true, ..fixed("192.168.3.100", 24, &[]) },
        ] {
            assert!(bad.validate().is_err(), "{bad:?}");
        }
    }

    #[test]
    fn netsh() {
        let mut c = fixed("192.168.3.100", 24, &["192.168.3.1"]);
        c.addresses.push(Cidr { ip: "192.168.0.100".parse().unwrap(), prefix: 16 });
        c.dns = vec!["8.8.8.8".parse().unwrap(), "8.8.4.4".parse().unwrap()];
        let lines: Vec<String> = c.commands(12, &dhcp()).iter().map(|v| v.join(" ")).collect();
        assert_eq!(lines, [
            "interface ipv4 set address name=12 source=static address=192.168.3.100 mask=255.255.255.0 gateway=192.168.3.1 store=persistent",
            "interface ipv4 add address name=12 address=192.168.0.100 mask=255.255.0.0 store=persistent",
            "interface ipv4 set dnsservers name=12 source=static address=8.8.8.8 validate=no",
            "interface ipv4 add dnsservers name=12 address=8.8.4.4 index=2 validate=no",
        ]);
        assert!(dhcp().commands(12, &dhcp()).is_empty());
        assert_eq!(dhcp().commands(12, &c).len(), 2);
    }
}
