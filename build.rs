//! design/tokens.css から、画面で使う色と寸法の定数を作る。
use std::{env, fmt::Write, fs, path::Path};

const TOKENS: &str = "design/tokens.css";

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed={TOKENS}");
    let css = fs::read_to_string(TOKENS).expect("tokens.css を読める");
    let mut out = String::new();
    for line in css.lines() {
        let Some((name, value)) = line
            .trim()
            .strip_prefix("--")
            .and_then(|line| line.split_once(':'))
        else {
            continue;
        };
        let value = value.split(';').next().unwrap_or_default().trim();
        let constant = name.replace('-', "_").to_uppercase();
        if name.starts_with("color-") {
            if let Some((light, dark)) = shades(value) {
                writeln!(
                    out,
                    "pub const {constant}: Shade = Shade {{ light: {light:#010x}, dark: {dark:#010x} }};"
                )
                .unwrap();
            }
        } else if let Some(px) = value
            .strip_suffix("rem")
            .and_then(|rem| rem.parse::<f32>().ok())
            .map(|rem| rem * 16.)
        {
            writeln!(out, "pub const {constant}: f32 = {px:?};").unwrap();
        }
    }
    for needed in ["COLOR_SURFACE", "HEIGHT_ROW"] {
        assert!(
            out.contains(needed),
            "tokens.css から {needed} を読み取れない"
        );
    }
    fs::write(
        Path::new(&env::var("OUT_DIR").unwrap()).join("tokens.rs"),
        out,
    )
    .unwrap();
    embed_resources();
}

/// Windows の実行ファイルに、アイコンと版の情報を入れる
fn embed_resources() {
    println!("cargo:rerun-if-changed=assets/net-kit.rc");
    println!("cargo:rerun-if-changed=assets/icon.ico");
    let version = env::var("CARGO_PKG_VERSION").unwrap();
    let macros = [
        format!("NETKIT_VERSION={}", version.replace('.', ",")),
        format!("NETKIT_VERSION_TEXT=\"{version}\""),
    ];
    embed_resource::compile("assets/net-kit.rc", &macros)
        .manifest_optional()
        .unwrap();
}

/// 明暗の色。1つだけなら、どちらでも同じ色にする
fn shades(value: &str) -> Option<(u32, u32)> {
    let colors = value
        .split("oklch(")
        .skip(1)
        .map(|part| oklch(part.split(')').next()?))
        .collect::<Option<Vec<_>>>()?;
    match colors[..] {
        [both] => Some((both, both)),
        [light, dark] => Some((light, dark)),
        _ => None,
    }
}

/// `明度 彩度 色相 / 不透明度` を 0xRRGGBBAA にする
fn oklch(text: &str) -> Option<u32> {
    let (color, alpha) = text.split_once('/').unwrap_or((text, "1"));
    let values = color
        .split_whitespace()
        .map(str::parse::<f64>)
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    let [lightness, chroma, hue] = values[..] else {
        return None;
    };
    let (a, b) = (
        chroma * hue.to_radians().cos(),
        chroma * hue.to_radians().sin(),
    );
    let l = (lightness + 0.3963377774 * a + 0.2158037573 * b).powi(3);
    let m = (lightness - 0.1055613458 * a - 0.0638541728 * b).powi(3);
    let s = (lightness - 0.0894841775 * a - 1.2914855480 * b).powi(3);
    let channels = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ];
    let mut packed = 0;
    for value in channels {
        let value = value.clamp(0., 1.);
        let gamma = if value <= 0.0031308 {
            12.92 * value
        } else {
            1.055 * value.powf(1. / 2.4) - 0.055
        };
        packed = packed << 8 | (gamma * 255.).round() as u32;
    }
    Some(packed << 8 | (alpha.trim().parse::<f64>().ok()? * 255.).round() as u32)
}
