//! OS に頼る処理。製品は Windows 用で、ほかの OS では単体テストのためにコンパイルだけできる。
use crate::ipconfig::IpConfig;
use serde::Serialize;
use std::net::Ipv4Addr;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::*;
#[cfg(not(windows))]
mod other;
#[cfg(not(windows))]
pub use other::*;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NicAddress {
    pub ip: Ipv4Addr,
    pub prefix: u8,
    /// ok、checking（重複を確認中）、duplicate（重複）、invalid
    pub state: &'static str,
}
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counters {
    pub in_bytes: u64,
    pub out_bytes: u64,
    pub in_packets: u64,
    pub out_packets: u64,
    pub in_errors: u64,
    pub out_errors: u64,
    pub in_discards: u64,
    pub out_discards: u64,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Nic {
    /// {…} の形の GUID。名前を変えても、差し直しても同じ
    pub guid: String,
    pub index: u32,
    pub name: String,
    pub description: String,
    pub mac: String,
    /// ethernet、wifi、other
    pub kind: &'static str,
    /// 実物の NIC か（仮想スイッチや VPN でない）
    pub physical: bool,
    pub up: bool,
    /// ビット毎秒。つながっていなければ 0
    pub speed_in: u64,
    pub speed_out: u64,
    pub mtu: u32,
    pub addresses: Vec<NicAddress>,
    pub gateways: Vec<Ipv4Addr>,
    pub dns: Vec<Ipv4Addr>,
    pub dhcp_server: Option<Ipv4Addr>,
    /// Windows に保存されている設定。ケーブルが抜けていても読める
    pub config: Option<IpConfig>,
    pub counters: Counters,
}

/// ping 1回の結果
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Reply {
    Ok { rtt: u32, ttl: u8 },
    Timeout,
    /// 途中の機器か、このPC自身が「届かない」と答えた
    Unreachable { from: Option<Ipv4Addr> },
    Failed { message: String },
}
