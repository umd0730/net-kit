//! Windows 以外。画面と処理の開発に使うだけで、製品には入らない
use super::{Nic, Reply};
use crate::ipconfig::IpConfig;
use crate::{Error, Result};
use std::net::Ipv4Addr;

fn unsupported<T>() -> Result<T> {
    Err(Error::new("unsupported", "この機能は Windows でだけ使えます"))
}
pub fn nics() -> Result<Vec<Nic>> { Ok(vec![]) }
pub fn is_admin() -> bool { false }
pub fn ping(_: Ipv4Addr, _: Option<Ipv4Addr>, _: u32, _: u16) -> Reply { Reply::Failed { message: "この機能は Windows でだけ使えます".into() } }
pub fn resolve_mac(_: Ipv4Addr, _: u32, _: Option<Ipv4Addr>) -> Option<[u8; 6]> { None }
pub fn apply(_: &str, _: &IpConfig) -> Result<()> { unsupported() }
pub fn run_elevated(_: &[String]) -> Result<u32> { unsupported() }
pub fn wait_for_exit(_: u32) {}
pub fn restart_elevated(_: &[String]) -> Result<()> { unsupported() }
pub fn keep_awake(_: bool) {}
pub fn raw_socket(_: Ipv4Addr) -> Result<socket2::Socket> { unsupported() }
pub fn message_box(title: &str, message: &str) { eprintln!("{title}: {message}") }
