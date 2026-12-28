//! MACアドレスの先頭から、割り当てを受けたメーカーを引く。IEEE の一覧を実行ファイルに含め、通信せずに使う。
use crate::addr::{Mac, format_mac, parse_mac};
use flate2::read::GzDecoder;
use serde::Serialize;
use std::{collections::HashMap, io::Read, sync::LazyLock};

static DATA: &[u8] = include_bytes!("../data/oui.tsv.gz");
static TABLE: LazyLock<(String, HashMap<String, String>)> = LazyLock::new(|| {
    let mut text = String::new();
    GzDecoder::new(DATA).read_to_string(&mut text).expect("埋め込みの一覧は壊れていない");
    let mut lines = text.lines();
    let date = lines.next().unwrap_or_default().trim_start_matches("# ").to_string();
    (date, lines.filter_map(|l| l.split_once('\t')).map(|(k, v)| (k.into(), v.into())).collect())
});

/// 一覧の時点
pub fn date() -> &'static str {
    &TABLE.0
}

/// 割り当ての細かい順（36、28、24ビット）に探す
pub fn vendor(mac: &Mac) -> Option<&'static str> {
    let hex: String = mac.iter().map(|b| format!("{b:02X}")).collect();
    [9, 7, 6].iter().find_map(|&n| TABLE.1.get(&hex[..n])).map(String::as_str)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    pub input: String,
    pub mac: Option<String>,
    pub vendor: Option<&'static str>,
    /// invalid、multicast、local（端末が自分で決めた値）、unknown、found
    pub kind: &'static str,
}

pub fn lookup(input: &str) -> Lookup {
    // 先頭の3バイトだけでも引けるようにする
    let hex: String = input.chars().filter(char::is_ascii_hexdigit).collect();
    let clean = input.chars().all(|c| c.is_ascii_hexdigit() || matches!(c, ':' | '-' | '.' | ' '));
    let mac = parse_mac(input).or_else(|| (clean && (6..12).contains(&hex.len())).then(|| parse_mac(&format!("{hex:0<12}"))).flatten());
    let Some(m) = mac else { return Lookup { input: input.into(), mac: None, vendor: None, kind: "invalid" } };
    let vendor = vendor(&m);
    let kind = if vendor.is_some() { "found" } else if m[0] & 1 == 1 { "multicast" } else if m[0] & 2 == 2 { "local" } else { "unknown" };
    Lookup { input: input.into(), mac: Some(if hex.len() == 12 { format_mac(&m) } else { format_mac(&m[..hex.len() / 2]) }), vendor, kind }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finds_makers() {
        assert!(lookup("00:01:FC:12:34:56").vendor.unwrap().contains("Keyence"));
        assert!(lookup("28-E9-8E").vendor.unwrap().contains("Mitsubishi Electric"));
        // 36ビットの割り当ては、24ビットの持ち主（IEEE）より優先する
        assert!(lookup("70:B3:D5:B0:A1:23").vendor.unwrap().contains("Mitsubishi"));
        assert_eq!(lookup("02:00:00:00:00:01").kind, "local");
        assert_eq!(lookup("01:00:5E:00:00:01").kind, "multicast");
        assert_eq!(lookup("PLC-1").kind, "invalid");
        assert!(date().starts_with("20"));
    }
}
