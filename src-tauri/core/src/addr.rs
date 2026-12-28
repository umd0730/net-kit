//! IPアドレス、ポート、MACアドレスの読み取り。
use crate::{Error, Result};
use std::collections::HashSet;
use std::net::Ipv4Addr;

/// 1回の調査で扱う宛先の上限（/22 相当）
pub const MAX_TARGETS: usize = 1024;
pub const MAX_PORTS: usize = 1024;

pub fn mask(prefix: u8) -> u32 {
    if prefix == 0 { 0 } else { u32::MAX << (32 - prefix.min(32)) }
}
pub fn mask_addr(prefix: u8) -> Ipv4Addr {
    mask(prefix).into()
}
pub fn prefix_of(m: Ipv4Addr) -> Option<u8> {
    let v = u32::from(m);
    (v.leading_ones() + v.trailing_zeros().min(32) >= 32).then(|| v.leading_ones() as u8)
}
pub fn same_subnet(a: Ipv4Addr, b: Ipv4Addr, prefix: u8) -> bool {
    u32::from(a) & mask(prefix) == u32::from(b) & mask(prefix)
}

fn separators(c: char) -> bool {
    c.is_whitespace() || matches!(c, ',' | ';' | '、')
}

/// `192.168.1.10`、`192.168.1.1-50`、`192.168.1.1-192.168.1.50`、`192.168.1.0/24` を、空白、改行、カンマ区切りで受け取る。
pub fn parse_targets(text: &str) -> Result<Vec<Ipv4Addr>> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for word in text.split(separators).filter(|w| !w.is_empty()) {
        let bad = || Error::invalid(format!("「{word}」を読み取れません。192.168.1.10、192.168.1.1-50、192.168.1.0/24 の形で入力してください"));
        let (from, to) = if let Some((ip, p)) = word.split_once('/') {
            let (ip, p): (Ipv4Addr, u8) = (ip.parse().map_err(|_| bad())?, p.parse().map_err(|_| bad())?);
            if p > 32 {
                return Err(bad());
            }
            let (net, last) = (u32::from(ip) & mask(p), u32::from(ip) | !mask(p));
            // ネットワークアドレスとブロードキャストは機器に付かない
            if p >= 31 { (net, last) } else { (net + 1, last - 1) }
        } else if let Some((a, b)) = word.split_once(['-', '~', '〜']) {
            let a: Ipv4Addr = a.parse().map_err(|_| bad())?;
            let b = match b.parse::<u8>() {
                Ok(n) => { let mut o = a.octets(); o[3] = n; Ipv4Addr::from(o) }
                Err(_) => b.parse().map_err(|_| bad())?,
            };
            if b < a {
                return Err(Error::invalid(format!("「{word}」は、終わりが始まりより前です")));
            }
            (a.into(), b.into())
        } else {
            let ip: Ipv4Addr = word.parse().map_err(|_| bad())?;
            (ip.into(), ip.into())
        };
        if (to - from) as usize >= MAX_TARGETS {
            return Err(too_many());
        }
        for v in from..=to {
            if seen.insert(v) {
                out.push(v.into());
            }
        }
        if out.len() > MAX_TARGETS {
            return Err(too_many());
        }
    }
    Ok(out)
}
fn too_many() -> Error {
    Error::invalid(format!("宛先は一度に{MAX_TARGETS}件までです。範囲を分けてください"))
}

/// `502, 5000-5010` の形
pub fn parse_ports(text: &str) -> Result<Vec<u16>> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for word in text.split(separators).filter(|w| !w.is_empty()) {
        let bad = || Error::invalid(format!("「{word}」を読み取れません。502 や 5000-5010 の形で、1〜65535 を入力してください"));
        let (a, b) = word.split_once(['-', '~', '〜']).unwrap_or((word, word));
        let (a, b): (u16, u16) = (a.parse().map_err(|_| bad())?, b.parse().map_err(|_| bad())?);
        if a == 0 || b < a {
            return Err(bad());
        }
        for p in a..=b {
            if seen.insert(p) {
                out.push(p);
            }
        }
        if out.len() > MAX_PORTS {
            return Err(Error::invalid(format!("ポートは一度に{MAX_PORTS}件までです。範囲を分けてください")));
        }
    }
    Ok(out)
}

pub type Mac = [u8; 6];
/// 区切りの種類と大文字小文字を問わずに読む
pub fn parse_mac(s: &str) -> Option<Mac> {
    let hex: String = s.chars().filter(|c| !matches!(c, ':' | '-' | '.' | ' ')).collect();
    if hex.len() != 12 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut m = [0; 6];
    for (i, b) in m.iter_mut().enumerate() {
        *b = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(m)
}
pub fn format_mac(m: &[u8]) -> String {
    m.iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join("-")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets() {
        assert_eq!(parse_targets("192.168.1.0/24").unwrap().len(), 254);
        assert_eq!(parse_targets("192.168.1.5/32").unwrap(), [Ipv4Addr::new(192, 168, 1, 5)]);
        assert_eq!(parse_targets("10.0.0.0/31").unwrap().len(), 2);
        assert_eq!(parse_targets("192.168.1.1-3\n192.168.1.2, 192.168.1.250-192.168.2.1").unwrap().len(), 3 + 8);
        assert!(parse_targets("").unwrap().is_empty());
        for bad in ["192.168.1", "192.168.1.0/33", "192.168.1.9-3", "10.0.0.0/8", "0.0.0.0/0", "あ"] {
            assert!(parse_targets(bad).is_err(), "{bad}");
        }
        assert_eq!(parse_targets("255.255.255.250-255").unwrap().len(), 6);
    }
    #[test]
    fn ports() {
        assert_eq!(parse_ports("502, 5000-5002 502").unwrap(), [502, 5000, 5001, 5002]);
        assert_eq!(parse_ports("65535").unwrap(), [65535]);
        assert_eq!(parse_ports("65530-65535").unwrap().len(), 6);
        for bad in ["0", "70000", "9-1", "1-65535", "x"] {
            assert!(parse_ports(bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn masks() {
        for p in 0..=32 {
            assert_eq!(prefix_of(mask_addr(p)), Some(p));
        }
        assert_eq!(prefix_of(Ipv4Addr::new(255, 0, 255, 0)), None);
        assert!(same_subnet([192, 168, 0, 1].into(), [192, 168, 1, 1].into(), 23));
    }
    #[test]
    fn macs() {
        for s in ["00:80:0c:01:02:03", "00-80-0C-01-02-03", "0080.0c01.0203", "00800C010203"] {
            assert_eq!(format_mac(&parse_mac(s).unwrap()), "00-80-0C-01-02-03");
        }
        assert!(parse_mac("00:80:0c").is_none());
        assert!(parse_mac("００８００Ｃ").is_none());
    }
}
