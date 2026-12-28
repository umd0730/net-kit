//! 色と寸法。定義は design/ui/styles/tokens.css にだけ置き、build.rs がここに読み込む。
#![allow(dead_code)]
use gpui::{Hsla, rgba};

pub struct Shade {
    light: u32,
    dark: u32,
}

impl Shade {
    pub fn get(&self, dark: bool) -> Hsla {
        rgba(if dark { self.dark } else { self.light }).into()
    }
}

include!(concat!(env!("OUT_DIR"), "/tokens.rs"));

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_match_the_browser() {
        // Chromium が同じ oklch を描いた値
        assert_eq!(
            (COLOR_SURFACE.light, COLOR_SURFACE.dark),
            (0xffffffff, 0x151514ff)
        );
        assert_eq!((COLOR_BG.light, COLOR_BG.dark), (0xf5f5f4ff, 0x0e0d0cff));
        assert_eq!(
            (COLOR_BRAND.light, COLOR_BRAND.dark),
            (0x0862b8ff, 0x67b0f9ff)
        );
        assert_eq!(
            (COLOR_DANGER.light, COLOR_DANGER.dark),
            (0xbe2323ff, 0xfa9489ff)
        );
        assert_eq!((HEIGHT_CONTROL, HEIGHT_ROW, TEXT_BODY), (32., 36., 14.));
    }
}
