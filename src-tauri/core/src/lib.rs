//! Net-Kit の処理本体。画面（Tauri）には依存せず、Windows 固有の呼び出しは os に閉じ込める。
pub mod addr;
pub mod capture;
pub mod comm;
pub mod csvio;
pub mod ipconfig;
pub mod monitor;
pub mod os;
pub mod oui;
pub mod packet;
pub mod pcap;
pub mod scan;
pub mod store;

use serde::Serialize;

/// 画面へ渡すエラー。code は画面側の分岐に、message はそのまま表示に使う。
#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct Error {
    pub code: &'static str,
    pub message: String,
}
pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid", message)
    }
}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Self::new("io", io_message(&e))
    }
}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Self::new("db", format!("データの読み書きに失敗しました（{e}）"))
    }
}
impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Self::new("data", format!("データの形式が違います（{e}）"))
    }
}

/// よくある通信の失敗を、原因がわかる言葉にする。
pub fn io_message(e: &std::io::Error) -> String {
    use std::io::ErrorKind::*;
    match e.kind() {
        ConnectionRefused => "接続を拒否されました。相手のポートが開いていません".into(),
        ConnectionReset => "相手が接続を切りました".into(),
        ConnectionAborted | BrokenPipe | NotConnected => "接続が切れています".into(),
        TimedOut => "時間内に応答がありません".into(),
        AddrInUse => "このポートは、ほかのソフトが使っています".into(),
        AddrNotAvailable => "選んだNICのIPアドレスを使えません。NICの状態を確認してください".into(),
        NetworkUnreachable | HostUnreachable => "相手までの経路がありません。IP設定とケーブルを確認してください".into(),
        PermissionDenied => "権限がありません。管理者として起動するか、別の場所を指定してください".into(),
        NotFound => "ファイルが見つかりません".into(),
        StorageFull => "ディスクの空きがありません".into(),
        _ => e.to_string(),
    }
}

/// 1970年からのミリ秒
pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}
