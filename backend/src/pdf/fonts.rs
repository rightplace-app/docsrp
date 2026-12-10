//! pdf-lib's `StandardFontEmbedder` for the twelve Latin standard fonts:
//! WinAnsi encoding (`encodeText`, its error text) and AFM advance widths
//! with `KPX` kerning (`widthOfTextAtSize`). The tables in `fonts_data.rs`
//! were generated from pdf-lib 1.17.1's `@pdf-lib/standard-fonts`.

use rp_applet_guest::MethodError;

use super::fonts_data::{Metrics, FONTS, WIN_ANSI};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StandardFont {
    Helvetica,
    HelveticaBold,
    HelveticaOblique,
    HelveticaBoldOblique,
    TimesRoman,
    TimesRomanBold,
    TimesRomanItalic,
    TimesRomanBoldItalic,
    Courier,
    CourierBold,
    CourierOblique,
    CourierBoldOblique,
}

impl StandardFont {
    fn metrics(self) -> &'static Metrics {
        &FONTS[self as usize]
    }

    /// The `BaseFont` name (`Helvetica-Bold`, `Times-Roman`, ...).
    pub fn base_font(self) -> &'static str {
        self.metrics().name
    }

    /// `encodeText`: one WinAnsi byte per code point, or pdf-lib's
    /// `WinAnsi cannot encode "<char>" (0x<hex>)`.
    pub fn encode(self, text: &str) -> Result<Vec<u8>, MethodError> {
        text.chars().map(encode_char).collect()
    }

    /// `widthOfTextAtSize(text, size)`.
    pub fn width_of_text_at_size(self, text: &str, size: f64) -> Result<f64, MethodError> {
        let codes = self.encode(text)?;
        let metrics = self.metrics();
        let mut total = 0f64;
        for (idx, code) in codes.iter().enumerate() {
            let kern = codes.get(idx + 1).map(|right| kerning(metrics, *code, *right)).unwrap_or(0);
            total += f64::from(metrics.widths[*code as usize]) + f64::from(kern);
        }
        Ok(total * (size / 1000.0))
    }
}

fn kerning(metrics: &Metrics, left: u8, right: u8) -> i16 {
    metrics.kerning.binary_search_by(|(l, r, _)| (*l, *r).cmp(&(left, right))).map(|i| metrics.kerning[i].2).unwrap_or(0)
}

fn encode_char(ch: char) -> Result<u8, MethodError> {
    let code_point = ch as u32;
    match WIN_ANSI.binary_search_by(|(u, _)| u.cmp(&code_point)) {
        Ok(i) => Ok(WIN_ANSI[i].1),
        Err(_) => {
            // `String.fromCharCode(codePoint)` keeps the low 16 bits.
            let shown = char::from_u32(code_point & 0xffff).unwrap_or('\u{fffd}');
            Err(MethodError::new(format!("WinAnsi cannot encode \"{shown}\" (0x{code_point:04x})")))
        }
    }
}

/// `pickStandardFont(family, bold, italic)` of `edit.ts`.
pub fn pick(family: &str, bold: bool, italic: bool) -> StandardFont {
    use StandardFont::*;
    match (family, bold, italic) {
        ("times", true, true) => TimesRomanBoldItalic,
        ("times", true, false) => TimesRomanBold,
        ("times", false, true) => TimesRomanItalic,
        ("times", false, false) => TimesRoman,
        ("courier", true, true) => CourierBoldOblique,
        ("courier", true, false) => CourierBold,
        ("courier", false, true) => CourierOblique,
        ("courier", false, false) => Courier,
        (_, true, true) => HelveticaBoldOblique,
        (_, true, false) => HelveticaBold,
        (_, false, true) => HelveticaOblique,
        _ => Helvetica,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Values printed by pdf-lib 1.17.1 (`StandardFontEmbedder.for(...)`).
    #[test]
    fn widths_and_encoding_match_pdf_lib() {
        let close = |a: f64, b: f64| assert!((a - b).abs() < 1e-9, "{a} != {b}");
        close(StandardFont::Helvetica.width_of_text_at_size("12", 11.0).unwrap(), 12.232);
        close(StandardFont::Helvetica.width_of_text_at_size("Page 3 of 10", 11.0).unwrap(), 61.940999999999995);
        close(StandardFont::HelveticaBold.width_of_text_at_size("CONFIDENTIAL", 48.0).unwrap(), 357.312);
        close(StandardFont::TimesRomanItalic.width_of_text_at_size("AVAWAY café", 14.0).unwrap(), 75.236);
        assert_eq!(StandardFont::Helvetica.encode("Hé€").unwrap(), vec![0x48, 0xe9, 0x80]);
        assert_eq!(StandardFont::Helvetica.encode("a中").unwrap_err().message, "WinAnsi cannot encode \"中\" (0x4e2d)");
        assert_eq!(StandardFont::Helvetica.encode("\n").unwrap_err().message, "WinAnsi cannot encode \"\n\" (0x000a)");
        assert_eq!(pick("times", true, false).base_font(), "Times-Bold");
        assert_eq!(pick("courier", false, true).base_font(), "Courier-Oblique");
        assert_eq!(pick("helvetica", true, true).base_font(), "Helvetica-BoldOblique");
        assert_eq!(StandardFont::Courier.width_of_text_at_size("abc", 10.0).unwrap(), 18.0);
    }
}
