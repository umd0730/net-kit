//! CSV の読み書き。Excel で開けるよう BOM 付き UTF-8 で書き、読むときは Shift_JIS も受け付ける。
use crate::{Error, Result};

pub fn decode(bytes: &[u8]) -> String {
    if let Some((e, _)) = encoding_rs::Encoding::for_bom(bytes) {
        return e.decode(bytes).0.into_owned();
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.into(),
        Err(_) => encoding_rs::SHIFT_JIS.decode(bytes).0.into_owned(),
    }
}

/// 区切りは、見出しの行にタブがあればタブ、なければカンマ
pub fn parse(bytes: &[u8]) -> Result<Vec<Vec<String>>> {
    let text = decode(bytes);
    let tab = text.lines().next().is_some_and(|l| l.contains('\t') && !l.contains(','));
    csv::ReaderBuilder::new().has_headers(false).flexible(true).delimiter(if tab { b'\t' } else { b',' })
        .from_reader(text.as_bytes()).records()
        .map(|r| r.map(|r| r.iter().map(|s| unguard(s.trim()).to_string()).collect()).map_err(|e| Error::new("data", format!("CSVを読み取れません（{e}）"))))
        .collect()
}

/// write が式を避けるために付けた ' を外す
fn unguard(s: &str) -> &str {
    s.strip_prefix('\'').filter(|t| t.starts_with(['=', '@', '+', '-'])).unwrap_or(s)
}

pub fn write(rows: &[Vec<String>]) -> Result<Vec<u8>> {
    let mut out = b"\xEF\xBB\xBF".to_vec();
    let mut w = csv::WriterBuilder::new().flexible(true).terminator(csv::Terminator::CRLF).from_writer(&mut out);
    for r in rows {
        // 表計算ソフトが式として動かさないよう、式に見える値の前に ' を付ける
        let safe = r.iter().map(|s| if s.starts_with(['=', '@']) || (s.starts_with(['+', '-']) && s.parse::<f64>().is_err()) { format!("'{s}") } else { s.clone() });
        w.write_record(safe).map_err(|e| Error::new("data", e.to_string()))?;
    }
    w.flush()?;
    drop(w);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trip() {
        let rows = vec![vec!["機器名".into(), "備考".into()], vec!["PLC, 1号".into(), "2行の\n備考".into()], vec!["=cmd".into(), "-5".into()]];
        let back = parse(&write(&rows).unwrap()).unwrap();
        assert_eq!(back, rows);
    }
    #[test]
    fn shift_jis_and_ragged() {
        let (sjis, _, _) = encoding_rs::SHIFT_JIS.encode("機器名,IPアドレス\r\n搬送ＰＬＣ,192.168.1.1,余り\r\n");
        assert_eq!(parse(&sjis).unwrap(), [vec!["機器名", "IPアドレス"], vec!["搬送ＰＬＣ", "192.168.1.1", "余り"]]);
        assert_eq!(parse("名前\tIP\na\t1".as_bytes()).unwrap()[1], ["a", "1"]);
    }
}
