//! 管理者の権限が要る処理だけを、別のプロセスで動かす。アプリ本体はふだんの権限のままにする。
use netkit_core::ipconfig::IpConfig;
use netkit_core::{Error, Result, os};
use serde::{Deserialize, Serialize};
use std::hash::{BuildHasher, Hasher, RandomState};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::time::Duration;

const APPLY: &str = "--apply-ip";

#[derive(Serialize, Deserialize)]
struct Answer {
    code: String,
    message: String,
}

/// IP設定を変える。すでに管理者ならその場で、そうでなければ Windows の許可画面を出す
pub fn apply(guid: &str, config: &IpConfig) -> Result<()> {
    config.validate()?;
    if os::is_admin() {
        return os::apply(guid, config);
    }
    // 結果は、このPCの中だけの接続で受け取る。合い言葉が違うものは捨てる
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    let token: String = (0..2)
        .map(|_| format!("{:016x}", RandomState::new().build_hasher().finish()))
        .collect();
    let args = [
        APPLY.into(),
        listener.local_addr()?.port().to_string(),
        token.clone(),
        guid.into(),
        hex(&serde_json::to_vec(config)?),
    ];
    os::run_elevated(&args)?;
    while let Ok((mut s, _)) = listener.accept() {
        let mut text = String::new();
        s.set_nonblocking(false)?;
        s.set_read_timeout(Some(Duration::from_secs(2)))?;
        if s.read_to_string(&mut text).is_ok()
            && let Some(rest) = text.strip_prefix(&token)
        {
            let a: Answer = serde_json::from_str(rest)?;
            return if a.code.is_empty() {
                Ok(())
            } else {
                Err(Error::new("apply", a.message))
            };
        }
    }
    Err(Error::new(
        "apply",
        "設定を変える処理が途中で終わりました。今の設定を確認してください",
    ))
}

/// 別のプロセスとして呼ばれたときの入口。処理したら true
pub fn run(args: &[String]) -> bool {
    let [_, kind, port, token, guid, config] = args else {
        return false;
    };
    if kind != APPLY {
        return false;
    }
    let result = unhex(config)
        .ok_or_else(|| Error::invalid("設定を読み取れません"))
        .and_then(|b| Ok(serde_json::from_slice::<IpConfig>(&b)?))
        .and_then(|c| os::apply(guid, &c));
    let answer = match result {
        Ok(()) => Answer {
            code: String::new(),
            message: String::new(),
        },
        Err(e) => Answer {
            code: e.code.into(),
            message: e.message,
        },
    };
    if let (Ok(port), Ok(json)) = (port.parse::<u16>(), serde_json::to_string(&answer))
        && let Ok(mut s) = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
    {
        let _ = s.write_all(format!("{token}{json}").as_bytes());
    }
    true
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02x}")).collect()
}
pub fn unhex(s: &str) -> Option<Vec<u8>> {
    (s.len() % 2 == 0 && s.is_ascii()).then(|| {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
            .collect()
    })?
}
