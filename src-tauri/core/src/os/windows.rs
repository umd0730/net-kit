//! Windows の呼び出し。
use super::{Counters, Nic, NicAddress, Reply};
use crate::addr::{format_mac, prefix_of};
use crate::ipconfig::{Cidr, IpConfig};
use crate::{Error, Result};
use std::ffi::c_void;
use std::net::Ipv4Addr;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, ERROR_BUFFER_OVERFLOW, ERROR_CANCELLED, GetLastError, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Globalization::{GetOEMCP, MultiByteToWideChar};
use windows_sys::Win32::NetworkManagement::IpHelper::*;
use windows_sys::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN, SOCKADDR_INET, SOCKET_ADDRESS, WSAGetLastError, WSAIoctl};
use windows_sys::Win32::Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation};
use windows_sys::Win32::System::Power::{ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetExitCodeProcess, INFINITE, OpenProcess, OpenProcessToken, PROCESS_SYNCHRONIZE, WaitForSingleObject};
use windows_sys::Win32::UI::Shell::{SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW};
use winreg::RegKey;
use winreg::enums::HKEY_LOCAL_MACHINE;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

unsafe fn text(p: *const u16) -> String {
    if p.is_null() {
        return String::new();
    }
    let n = (0..).take_while(|&i| unsafe { *p.add(i) } != 0).count();
    String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(p, n) })
}
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
unsafe fn ipv4(a: &SOCKET_ADDRESS) -> Option<Ipv4Addr> {
    unsafe { (!a.lpSockaddr.is_null() && (*a.lpSockaddr).sa_family == AF_INET).then(|| Ipv4Addr::from((*a.lpSockaddr.cast::<SOCKADDR_IN>()).sin_addr.S_un.S_addr.to_ne_bytes())) }
}

/// ループバックとトンネルを除いた NIC
pub fn nics() -> Result<Vec<Nic>> {
    let mut size = 32 * 1024u32;
    // 8バイト境界にそろえるため u64 で確保する
    let mut buf: Vec<u64>;
    loop {
        buf = vec![0; size as usize / 8 + 1];
        let r = unsafe { GetAdaptersAddresses(AF_INET as u32, GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST, null(), buf.as_mut_ptr().cast(), &mut size) };
        match r {
            0 => break,
            ERROR_BUFFER_OVERFLOW => continue,
            // NIC が1つもない
            232 => return Ok(vec![]),
            n => return Err(Error::new("os", format!("NICの一覧を読み取れません（{}）", std::io::Error::from_raw_os_error(n as i32)))),
        }
    }
    let mut out = Vec::new();
    let mut p = buf.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
    while let Some(a) = unsafe { p.as_ref() } {
        p = a.Next;
        // 24: ループバック、131: トンネル
        if matches!(a.IfType, 24 | 131) {
            continue;
        }
        unsafe {
            let guid = std::ffi::CStr::from_ptr(a.AdapterName.cast()).to_string_lossy().into_owned();
            let index = a.Anonymous1.Anonymous.IfIndex;
            let (mut addresses, mut gateways, mut dns) = (vec![], vec![], vec![]);
            let mut u = a.FirstUnicastAddress;
            while let Some(x) = u.as_ref() {
                if let Some(ip) = ipv4(&x.Address) {
                    // NL_DAD_STATE。0: 無効、1: 確認中、2: 重複、3: 期限切れ、4: 使用中
                    let state = match x.DadState { 4 | 3 => "ok", 2 => "duplicate", 1 => "checking", _ => "invalid" };
                    addresses.push(NicAddress { ip, prefix: x.OnLinkPrefixLength, state });
                }
                u = x.Next;
            }
            let mut g = a.FirstGatewayAddress;
            while let Some(x) = g.as_ref() { gateways.extend(ipv4(&x.Address)); g = x.Next }
            let mut d = a.FirstDnsServerAddress;
            while let Some(x) = d.as_ref() { dns.extend(ipv4(&x.Address)); d = x.Next }
            let mut row: MIB_IF_ROW2 = std::mem::zeroed();
            row.InterfaceIndex = index;
            let known = GetIfEntry2(&mut row) == 0;
            let up = a.OperStatus == 1;
            let speed = |v: u64| if up && v != u64::MAX { v } else { 0 };
            out.push(Nic {
                config: configured(&guid).ok(),
                guid, index,
                name: text(a.FriendlyName), description: text(a.Description),
                mac: format_mac(&a.PhysicalAddress[..(a.PhysicalAddressLength as usize).min(8)]),
                kind: match a.IfType { 6 => "ethernet", 71 => "wifi", _ => "other" },
                physical: known && row.InterfaceAndOperStatusFlags._bitfield & 1 != 0,
                up, speed_in: speed(a.ReceiveLinkSpeed), speed_out: speed(a.TransmitLinkSpeed), mtu: a.Mtu,
                addresses, gateways, dns, dhcp_server: ipv4(&a.Dhcpv4Server).filter(|_| a.Anonymous2.Flags & 4 != 0),
                counters: Counters {
                    in_bytes: row.InOctets, out_bytes: row.OutOctets,
                    in_packets: row.InUcastPkts + row.InNUcastPkts, out_packets: row.OutUcastPkts + row.OutNUcastPkts,
                    in_errors: row.InErrors, out_errors: row.OutErrors, in_discards: row.InDiscards, out_discards: row.OutDiscards,
                },
            });
        }
    }
    // 実物でつながっているものを先に
    out.sort_by_key(|n| (!n.physical, !n.up, n.index));
    Ok(out)
}

/// レジストリに保存された設定
pub fn configured(guid: &str) -> Result<IpConfig> {
    let k = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(format!(r"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\{guid}"))?;
    let list = |name: &str| -> Vec<Ipv4Addr> { k.get_value::<Vec<String>, _>(name).unwrap_or_default().iter().filter_map(|s| s.trim().parse().ok()).collect() };
    let dhcp = k.get_value::<u32, _>("EnableDHCP").unwrap_or(0) != 0;
    let names: String = k.get_value("NameServer").unwrap_or_default();
    let dns: Vec<Ipv4Addr> = names.split([',', ' ']).filter_map(|s| s.parse().ok()).collect();
    let (addresses, gateways) = if dhcp { (vec![], vec![]) } else {
        let masks = list("SubnetMask");
        (list("IPAddress").into_iter().enumerate().filter(|(_, ip)| !ip.is_unspecified()).map(|(i, ip)| Cidr { ip, prefix: masks.get(i).and_then(|m| prefix_of(*m)).unwrap_or(24) }).collect(), list("DefaultGateway"))
    };
    Ok(IpConfig { dhcp, addresses, gateways, dns_auto: dhcp && dns.is_empty(), dns })
}

pub fn is_admin() -> bool {
    unsafe {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let (mut e, mut n) = (TOKEN_ELEVATION { TokenIsElevated: 0 }, 0);
        let ok = GetTokenInformation(token, TokenElevation, (&raw mut e).cast(), size_of::<TOKEN_ELEVATION>() as u32, &mut n);
        CloseHandle(token);
        ok != 0 && e.TokenIsElevated != 0
    }
}

struct Icmp(HANDLE);
impl Drop for Icmp {
    fn drop(&mut self) {
        unsafe { IcmpCloseHandle(self.0) };
    }
}
/// 1回だけ送って待つ。管理者の権限は要らない
pub fn ping(to: Ipv4Addr, from: Option<Ipv4Addr>, timeout_ms: u32, size: u16) -> Reply {
    let fail = |code: u32| Reply::Failed { message: std::io::Error::from_raw_os_error(code as i32).to_string() };
    let net = |a: Ipv4Addr| u32::from_ne_bytes(a.octets());
    unsafe {
        let h = IcmpCreateFile();
        if h == INVALID_HANDLE_VALUE {
            return fail(GetLastError());
        }
        let h = Icmp(h);
        let data = vec![b'n'; size as usize];
        let mut buf = vec![0u64; (size_of::<ICMP_ECHO_REPLY>() + size as usize + 64) / 8 + 1];
        let mut opt: IP_OPTION_INFORMATION = std::mem::zeroed();
        opt.Ttl = 128;
        let start = Instant::now();
        let n = IcmpSendEcho2Ex(h.0, null_mut(), None, null(), net(from.unwrap_or(Ipv4Addr::UNSPECIFIED)), net(to), data.as_ptr().cast(), size, &opt, buf.as_mut_ptr().cast::<c_void>(), (buf.len() * 8) as u32, timeout_ms);
        let took = start.elapsed().as_micros() as u32;
        let (status, reply) = if n == 0 { (GetLastError(), None) } else { let r = &*buf.as_ptr().cast::<ICMP_ECHO_REPLY>(); (r.Status, Some(r)) };
        let addr = reply.map(|r| Ipv4Addr::from(r.Address.to_ne_bytes())).filter(|a| !a.is_unspecified());
        match (status, reply) {
            // Windows の値はミリ秒なので、食い違わない範囲で自分の計測を使う
            (0, Some(r)) => Reply::Ok { rtt: took.clamp(r.RoundTripTime * 1000, r.RoundTripTime * 1000 + 999), ttl: r.Options.Ttl },
            (11010, _) => Reply::Timeout,
            (11002..=11005 | 11013 | 1231 | 1232, _) => Reply::Unreachable { from: addr },
            (c, _) => fail(c),
        }
    }
}

/// ARP で MAC を調べる。覚えている値を捨ててから問い合わせるので、外した機器は出てこない
pub fn resolve_mac(ip: Ipv4Addr, index: u32, from: Option<Ipv4Addr>) -> Option<[u8; 6]> {
    let inet = |a: Ipv4Addr| -> SOCKADDR_INET {
        let mut s: SOCKADDR_INET = unsafe { std::mem::zeroed() };
        s.Ipv4.sin_family = AF_INET;
        s.Ipv4.sin_addr.S_un.S_addr = u32::from_ne_bytes(a.octets());
        s
    };
    unsafe {
        let mut row: MIB_IPNET_ROW2 = std::mem::zeroed();
        row.Address = inet(ip);
        row.InterfaceIndex = index;
        let src = from.map(inet);
        let r = ResolveIpNetEntry2(&mut row, src.as_ref().map_or(null(), |s| s));
        // 1: 答えがない、2以上: 使える値
        (r == 0 && row.PhysicalAddressLength == 6 && row.State > 1 && row.PhysicalAddress[..6] != [0; 6]).then(|| row.PhysicalAddress[..6].try_into().unwrap())
    }
}

fn console_text(b: &[u8]) -> String {
    if b.is_empty() {
        return String::new();
    }
    unsafe {
        let cp = GetOEMCP();
        let n = MultiByteToWideChar(cp, 0, b.as_ptr(), b.len() as i32, null_mut(), 0);
        let mut w = vec![0u16; n.max(0) as usize];
        MultiByteToWideChar(cp, 0, b.as_ptr(), b.len() as i32, w.as_mut_ptr(), n);
        String::from_utf16_lossy(&w)
    }
}
fn netsh(args: &[String]) -> Result<()> {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let mut child = Command::new(format!(r"{root}\System32\netsh.exe")).args(args).creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let start = Instant::now();
    while child.try_wait()?.is_none() {
        if start.elapsed() > Duration::from_secs(30) {
            let _ = child.kill();
            return Err(Error::new("netsh", "Windows が30秒以内に設定を終えませんでした"));
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    let out = child.wait_with_output()?;
    if out.status.success() {
        return Ok(());
    }
    let words = console_text(if out.stdout.iter().any(|b| !b.is_ascii_whitespace()) { &out.stdout } else { &out.stderr });
    Err(Error::new("netsh", format!("Windows が設定を受け付けませんでした（{}）", words.split_whitespace().collect::<Vec<_>>().join(" "))))
}

/// 設定を変える。管理者として呼ぶ。途中で失敗したら、変える前の設定に戻す
pub fn apply(guid: &str, config: &IpConfig) -> Result<()> {
    config.validate()?;
    let find = || -> Result<Nic> { nics()?.into_iter().find(|n| n.guid.eq_ignore_ascii_case(guid)).ok_or_else(|| Error::new("nic", "NICが見つかりません。外れたか、無効になっています")) };
    let (nic, before) = (find()?, configured(guid)?);
    let run = |c: &IpConfig, now: &IpConfig| c.commands(nic.index, now).iter().try_for_each(|a| netsh(a));
    let changed = run(config, &before).and_then(|()| {
        // netsh は成功を返しても反映していないことがあるので、保存された値を読み直す
        for _ in 0..20 {
            if configured(guid).is_ok_and(|c| same(&c, config)) { return Ok(()) }
            std::thread::sleep(Duration::from_millis(150));
        }
        Err(Error::new("verify", "設定を読み直したところ、指定した値になっていません"))
    });
    let Err(e) = changed else { return Ok(()) };
    let half = configured(guid).unwrap_or_else(|_| before.clone());
    let back = if same(&half, &before) { Ok(()) } else if before.dhcp || !before.addresses.is_empty() { run(&before, &half) } else { Err(Error::new("nic", "")) };
    Err(Error::new(e.code, format!("{}。{}", e.message, if back.is_ok() { "変える前の設定に戻しました" } else { "変える前の設定にも戻せませんでした。Windowsの設定で、このNICのIP設定を確認してください" })))
}
fn same(a: &IpConfig, b: &IpConfig) -> bool {
    a.dhcp == b.dhcp && a.dns == b.dns && (a.dhcp || (a.gateways == b.gateways && a.addresses.len() == b.addresses.len() && a.addresses.iter().all(|x| b.addresses.contains(x))))
}

fn quote(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\\\""))
}
fn shell_runas(args: &[String], wait: bool) -> Result<u32> {
    let exe = std::env::current_exe()?;
    let (verb, file, params) = (wide("runas"), wide(&exe.to_string_lossy()), wide(&args.iter().map(|a| quote(a)).collect::<Vec<_>>().join(" ")));
    unsafe {
        let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
        info.cbSize = size_of::<SHELLEXECUTEINFOW>() as u32;
        info.fMask = SEE_MASK_NOCLOSEPROCESS;
        info.lpVerb = verb.as_ptr();
        info.lpFile = file.as_ptr();
        info.lpParameters = params.as_ptr();
        info.nShow = 1;
        if ShellExecuteExW(&mut info) == 0 {
            let e = GetLastError();
            return Err(if e == ERROR_CANCELLED { Error::new("cancelled", "管理者の許可を取り消しました。設定は変わっていません") } else { std::io::Error::from_raw_os_error(e as i32).into() });
        }
        let mut code = 0;
        if wait && !info.hProcess.is_null() {
            WaitForSingleObject(info.hProcess, INFINITE);
            GetExitCodeProcess(info.hProcess, &mut code);
        }
        if !info.hProcess.is_null() {
            CloseHandle(info.hProcess);
        }
        Ok(code)
    }
}
/// このアプリを管理者として呼び出し、終わるまで待つ。Windows の許可画面が出る
pub fn run_elevated(args: &[String]) -> Result<u32> {
    shell_runas(args, true)
}
pub fn restart_elevated(args: &[String]) -> Result<()> {
    shell_runas(args, false).map(|_| ())
}
/// 前のアプリが終わるまで、最長10秒待つ
pub fn wait_for_exit(pid: u32) {
    unsafe {
        let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if !h.is_null() {
            WaitForSingleObject(h, 10_000);
            CloseHandle(h);
        }
    }
}

/// 監視している間、PC を自動でスリープさせない。呼んだスレッドが生きている間だけ続く
pub fn keep_awake(on: bool) {
    unsafe { SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS }) };
}

/// NIC を通る IPv4 をすべて受け取るソケット
pub fn raw_socket(ip: Ipv4Addr) -> Result<socket2::Socket> {
    use socket2::{Domain, Protocol, Socket, Type};
    use std::os::windows::io::AsRawSocket;
    if !is_admin() {
        return Err(Error::new("admin", "Npcap なしで取得するには、管理者として再起動してください"));
    }
    let s = Socket::new(Domain::IPV4, Type::RAW, Some(Protocol::from(0)))?;
    s.bind(&std::net::SocketAddr::from((ip, 0)).into())?;
    const SIO_RCVALL: u32 = 0x9800_0001;
    let (on, mut n) = (1u32, 0u32);
    let r = unsafe { WSAIoctl(s.as_raw_socket() as _, SIO_RCVALL, (&raw const on).cast(), 4, null_mut(), 0, &mut n, null_mut(), None) };
    if r != 0 { Err(std::io::Error::from_raw_os_error(unsafe { WSAGetLastError() }).into()) } else { Ok(s) }
}

pub fn message_box(title: &str, message: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MessageBoxW};
    unsafe { MessageBoxW(null_mut(), wide(message).as_ptr(), wide(title).as_ptr(), MB_ICONERROR) };
}
