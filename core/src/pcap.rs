//! Npcap（開発中の Linux では libpcap）の呼び出し。入っていなくてもアプリが動くよう、使うときに読み込む。
use crate::{Error, Result};
use libloading::Library;
use std::ffi::{CStr, CString, c_char, c_int, c_uint, c_void};
use std::sync::OnceLock;

#[cfg(windows)]
type Long = i32;
#[cfg(not(windows))]
type Long = i64;

#[repr(C)]
struct Header { sec: Long, usec: Long, caplen: u32, len: u32 }
#[repr(C)]
struct Program { len: c_uint, insns: *mut c_void }
#[repr(C)]
#[derive(Default)]
struct RawStats { received: c_uint, dropped: c_uint, if_dropped: c_uint, _rest: [c_uint; 8] }
type Handle = *mut c_void;

struct Api {
    _lib: Library,
    create: unsafe extern "C" fn(*const c_char, *mut c_char) -> Handle,
    set_snaplen: unsafe extern "C" fn(Handle, c_int) -> c_int,
    set_promisc: unsafe extern "C" fn(Handle, c_int) -> c_int,
    set_timeout: unsafe extern "C" fn(Handle, c_int) -> c_int,
    set_buffer: unsafe extern "C" fn(Handle, c_int) -> c_int,
    activate: unsafe extern "C" fn(Handle) -> c_int,
    next_ex: unsafe extern "C" fn(Handle, *mut *const Header, *mut *const u8) -> c_int,
    compile: unsafe extern "C" fn(Handle, *mut Program, *const c_char, c_int, c_uint) -> c_int,
    setfilter: unsafe extern "C" fn(Handle, *mut Program) -> c_int,
    freecode: unsafe extern "C" fn(*mut Program),
    sendpacket: unsafe extern "C" fn(Handle, *const u8, c_int) -> c_int,
    stats: unsafe extern "C" fn(Handle, *mut RawStats) -> c_int,
    datalink: unsafe extern "C" fn(Handle) -> c_int,
    geterr: unsafe extern "C" fn(Handle) -> *const c_char,
    lib_version: unsafe extern "C" fn() -> *const c_char,
    close: unsafe extern "C" fn(Handle),
}

#[cfg(windows)]
fn library() -> std::result::Result<Library, libloading::Error> {
    use libloading::os::windows;
    // 同じフォルダの Packet.dll を見つけさせるため、フルパスと LOAD_WITH_ALTERED_SEARCH_PATH で開く。
    // 作業フォルダなどに置かれた偽の DLL は読まない
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let open = |p: &str| unsafe { windows::Library::load_with_flags(format!(r"{root}\System32\{p}"), windows::LOAD_WITH_ALTERED_SEARCH_PATH) };
    open(r"Npcap\wpcap.dll").or_else(|_| open("wpcap.dll")).map(Into::into)
}
#[cfg(not(windows))]
fn library() -> std::result::Result<Library, libloading::Error> {
    unsafe { Library::new("libpcap.so.0.8") }
}

fn api() -> Result<&'static Api> {
    static API: OnceLock<Api> = OnceLock::new();
    if let Some(a) = API.get() {
        return Ok(a);
    }
    // 見つからなかったことは覚えない。アプリを開いたまま Npcap を入れても使えるようにする
    let load = || -> std::result::Result<Api, libloading::Error> {
        let l = library()?;
        unsafe {
            Ok(Api {
                create: *l.get(b"pcap_create")?, set_snaplen: *l.get(b"pcap_set_snaplen")?, set_promisc: *l.get(b"pcap_set_promisc")?, set_timeout: *l.get(b"pcap_set_timeout")?,
                set_buffer: *l.get(b"pcap_set_buffer_size")?, activate: *l.get(b"pcap_activate")?, next_ex: *l.get(b"pcap_next_ex")?, compile: *l.get(b"pcap_compile")?,
                setfilter: *l.get(b"pcap_setfilter")?, freecode: *l.get(b"pcap_freecode")?, sendpacket: *l.get(b"pcap_sendpacket")?, stats: *l.get(b"pcap_stats")?,
                datalink: *l.get(b"pcap_datalink")?, geterr: *l.get(b"pcap_geterr")?, lib_version: *l.get(b"pcap_lib_version")?, close: *l.get(b"pcap_close")?,
                _lib: l,
            })
        }
    };
    let a = load().map_err(|_| Error::new("npcap", "Npcap が入っていません"))?;
    Ok(API.get_or_init(|| a))
}

/// 入っていれば版の説明
pub fn version() -> Option<String> {
    api().ok().map(|a| unsafe { CStr::from_ptr((a.lib_version)()) }.to_string_lossy().into_owned())
}

/// NIC の GUID を、pcap での名前にする
pub fn device_name(guid: &str) -> String {
    if cfg!(windows) { format!(r"\Device\NPF_{guid}") } else { guid.into() }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct Stats { pub received: u32, pub dropped: u32 }

pub struct Pcap { api: &'static Api, handle: Handle }
// 1つのハンドルを同時に触るスレッドはない。受け渡しだけを許す
unsafe impl Send for Pcap {}

impl Pcap {
    pub fn open(device: &str, promiscuous: bool, timeout_ms: i32) -> Result<Self> {
        let api = api()?;
        let mut err = [0 as c_char; 256];
        let name = CString::new(device).map_err(|_| Error::invalid("NICの名前が不正です"))?;
        unsafe {
            let handle = (api.create)(name.as_ptr(), err.as_mut_ptr());
            if handle.is_null() {
                return Err(Error::new("capture", format!("NICを開けません（{}）", CStr::from_ptr(err.as_ptr()).to_string_lossy())));
            }
            let p = Self { api, handle };
            (api.set_snaplen)(handle, 65535);
            (api.set_promisc)(handle, promiscuous as c_int);
            (api.set_timeout)(handle, timeout_ms);
            (api.set_buffer)(handle, 16 << 20);
            // 負の値は失敗、正の値は注意。-8 は権限の不足
            match (api.activate)(handle) {
                -8 => Err(Error::new("admin", "このPCの Npcap は管理者だけが使えます。管理者として再起動してください")),
                -9 => Err(Error::new("capture", "NICが無効です。Windowsの設定で有効にしてください")),
                n if n < 0 => Err(p.error("NICを開けません")),
                _ => Ok(p),
            }
        }
    }
    fn error(&self, what: &str) -> Error {
        let detail = unsafe { CStr::from_ptr((self.api.geterr)(self.handle)) }.to_string_lossy().into_owned();
        Error::new("capture", format!("{what}（{detail}）"))
    }
    pub fn filter(&mut self, expression: &str) -> Result<()> {
        let text = CString::new(expression).map_err(|_| Error::invalid("絞り込みの条件が不正です"))?;
        let mut prog = Program { len: 0, insns: std::ptr::null_mut() };
        unsafe {
            // 最後の引数はネットマスク。ブロードキャストの判定を使わないので不明（0xFFFFFFFF）でよい
            if (self.api.compile)(self.handle, &mut prog, text.as_ptr(), 1, u32::MAX) < 0 {
                return Err(self.error("絞り込みの条件を設定できません"));
            }
            let r = (self.api.setfilter)(self.handle, &mut prog);
            (self.api.freecode)(&mut prog);
            if r < 0 { Err(self.error("絞り込みの条件を設定できません")) } else { Ok(()) }
        }
    }
    pub fn link(&self) -> u32 {
        unsafe { (self.api.datalink)(self.handle) as u32 }
    }
    /// 次のパケットを f に渡す。timeout_ms の間に届かなければ false
    pub fn next(&mut self, f: impl FnOnce(i64, u32, &[u8])) -> Result<bool> {
        let (mut h, mut d) = (std::ptr::null(), std::ptr::null());
        unsafe {
            match (self.api.next_ex)(self.handle, &mut h, &mut d) {
                1 => {
                    let h = &*h;
                    // 秒は符号なしで扱い、2038年以降も正しく読む
                    let sec = if cfg!(windows) { h.sec as u32 as i64 } else { h.sec as i64 };
                    f(sec * 1_000_000 + h.usec as i64, h.len, std::slice::from_raw_parts(d, h.caplen as usize));
                    Ok(true)
                }
                0 => Ok(false),
                _ => Err(self.error("取得が止まりました。NICが無効になったか、外れた可能性があります")),
            }
        }
    }
    pub fn send(&mut self, frame: &[u8]) -> Result<()> {
        if unsafe { (self.api.sendpacket)(self.handle, frame.as_ptr(), frame.len() as c_int) } < 0 { Err(self.error("送信に失敗しました")) } else { Ok(()) }
    }
    pub fn stats(&mut self) -> Stats {
        let mut s = RawStats::default();
        unsafe { (self.api.stats)(self.handle, &mut s) };
        Stats { received: s.received, dropped: s.dropped.saturating_add(s.if_dropped) }
    }
}
impl Drop for Pcap {
    fn drop(&mut self) {
        unsafe { (self.api.close)(self.handle) }
    }
}
