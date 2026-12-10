//! pdf-lib's content operators (`api/operations.ts`, `api/operators.ts`)
//! for `drawText`, `drawLine` and `drawImage`, and `rgb` / `hexToRgb`.

use rp_applet_guest::MethodError;

use super::fonts::StandardFont;

/// A number as pdf-lib wrote it (`numberToString`: JavaScript's shortest
/// round-trip digits, never an exponent, `-0` as `0`).
pub fn js(value: f64) -> String {
    if value == 0.0 {
        return "0".to_owned();
    }
    format!("{value}")
}

/// `rgb(red, green, blue)` with its argument checks.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rgb(pub f64, pub f64, pub f64);

pub fn rgb(red: f64, green: f64, blue: f64) -> Result<Rgb, MethodError> {
    for (value, name) in [(red, "red"), (green, "green"), (blue, "blue")] {
        if value.is_nan() {
            return Err(MethodError::new(format!("`{name}` must be of type `number`, but was actually of type `NaN`")));
        }
        if !(0.0..=1.0).contains(&value) {
            return Err(MethodError::new(format!("`{name}` must be at least 0 and at most 1, but was actually {}", js(value))));
        }
    }
    Ok(Rgb(red, green, blue))
}

/// `parseInt(text, 16)`.
fn parse_int_hex(text: &str) -> f64 {
    let trimmed = text.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let (sign, rest) = match trimmed.strip_prefix('-') {
        Some(rest) => (-1.0, rest),
        None => (1.0, trimmed.strip_prefix('+').unwrap_or(trimmed)),
    };
    let rest = rest.strip_prefix("0x").or_else(|| rest.strip_prefix("0X")).unwrap_or(rest);
    let digits: Vec<u32> = rest.chars().map_while(|c| c.to_digit(16)).collect();
    if digits.is_empty() {
        return f64::NAN;
    }
    sign * digits.iter().fold(0f64, |acc, d| acc * 16.0 + f64::from(*d))
}

/// `hexToRgb(hex)` of `edit.ts`: the first `#` removed, then two UTF-16
/// units per channel through `parseInt(..., 16) / 255`.
pub fn hex_to_rgb(hex: &str) -> (f64, f64, f64) {
    let h = hex.replacen('#', "", 1);
    let units: Vec<u16> = h.encode_utf16().collect();
    let slice = |start: usize, end: usize| -> f64 {
        let start = start.min(units.len());
        let end = end.min(units.len());
        parse_int_hex(&String::from_utf16_lossy(&units[start..end])) / 255.0
    };
    (slice(0, 2), slice(2, 4), slice(4, 6))
}

/// `lineSplit(cleanText(text))`.
fn lines(text: &str) -> Vec<String> {
    let cleaned: String = text
        .chars()
        .flat_map(|c| match c {
            '\t' | '\u{85}' | '\u{2028}' | '\u{2029}' => "    ".chars().collect::<Vec<_>>(),
            '\u{8}' | '\u{b}' => Vec::new(),
            other => vec![other],
        })
        .collect();
    cleaned.split(['\n', '\u{c}', '\r', '\u{b}']).map(str::to_owned).collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02X}")).collect()
}

pub struct TextOptions<'a> {
    pub font: StandardFont,
    pub font_key: &'a str,
    pub size: f64,
    pub color: Rgb,
    pub x: f64,
    pub y: f64,
    pub rotate_degrees: f64,
    pub graphics_state: Option<&'a str>,
}

/// The operators of `page.drawText(text, options)` (`drawLinesOfText`), with
/// the page's default line height of 24.
pub fn text(text: &str, options: &TextOptions) -> Result<Vec<String>, MethodError> {
    let encoded: Vec<Vec<u8>> = lines(text).iter().map(|line| options.font.encode(line)).collect::<Result<_, _>>()?;
    let radians = options.rotate_degrees * std::f64::consts::PI / 180.0;
    let (sin, cos) = radians.sin_cos();
    let Rgb(r, g, b) = options.color;
    let mut ops = vec!["q".to_owned()];
    if let Some(state) = options.graphics_state {
        ops.push(format!("/{state} gs"));
    }
    ops.push("BT".to_owned());
    ops.push(format!("{} {} {} rg", js(r), js(g), js(b)));
    ops.push(format!("/{} {} Tf", options.font_key, js(options.size)));
    ops.push("24 TL".to_owned());
    ops.push(format!("{} {} {} {} {} {} Tm", js(cos), js(sin), js(-sin), js(cos), js(options.x), js(options.y)));
    for line in encoded {
        ops.push(format!("<{}> Tj", hex(&line)));
        ops.push("T*".to_owned());
    }
    ops.push("ET".to_owned());
    ops.push("Q".to_owned());
    Ok(ops)
}

/// `page.drawLine({ start, end, thickness, color })`.
pub fn line(start: (f64, f64), end: (f64, f64), thickness: f64, color: Rgb) -> Vec<String> {
    let Rgb(r, g, b) = color;
    vec![
        "q".to_owned(),
        format!("{} {} {} RG", js(r), js(g), js(b)),
        format!("{} w", js(thickness)),
        "[] 0 d".to_owned(),
        format!("{} {} m", js(start.0), js(start.1)),
        format!("{} {} m", js(start.0), js(start.1)),
        format!("{} {} l", js(end.0), js(end.1)),
        "S".to_owned(),
        "Q".to_owned(),
    ]
}

/// `page.drawImage(image, { x, y, width, height })` (no rotation or skew).
pub fn image(name: &str, x: f64, y: f64, width: f64, height: f64) -> Vec<String> {
    vec![
        "q".to_owned(),
        format!("1 0 0 1 {} {} cm", js(x), js(y)),
        "1 0 0 1 0 0 cm".to_owned(),
        format!("{} 0 0 {} 0 0 cm", js(width), js(height)),
        "1 0 0 1 0 0 cm".to_owned(),
        format!("/{name} Do"),
        "Q".to_owned(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_parse_like_parse_int() {
        assert_eq!(hex_to_rgb("#000000"), (0.0, 0.0, 0.0));
        assert_eq!(hex_to_rgb("#ff8000"), (1.0, 128.0 / 255.0, 0.0));
        assert_eq!(hex_to_rgb("8g8g8g"), (8.0 / 255.0, 8.0 / 255.0, 8.0 / 255.0));
        assert!(hex_to_rgb("#fff").2.is_nan());
        assert_eq!(rgb(f64::NAN, 0.0, 0.0).unwrap_err().message, "`red` must be of type `number`, but was actually of type `NaN`");
        assert_eq!(rgb(0.0, -1.0 / 255.0, 0.0).unwrap_err().message, "`green` must be at least 0 and at most 1, but was actually -0.00392156862745098");
        assert_eq!(js(-0.0), "0");
        assert_eq!(js(12.5), "12.5");
        assert_eq!(js(24.0), "24");
        assert_eq!(lines("a\tb\r\nc"), vec!["a    b", "", "c"]);
    }

    /// The operators pdf-lib 1.17.1 wrote for
    /// `drawText("Hi\nyo", { x: 10, y: 20, size: 11, color: rgb(0.2, 0.2, 0.2), opacity: 0.5, rotate: degrees(45) })`
    /// and `drawLine({ start: {x:1,y:2}, end: {x:3,y:2}, thickness: 0.84, color: rgb(0,0,0) })`.
    #[test]
    fn operators_match_pdf_lib() {
        let ops = text(
            "Hi\nyo",
            &TextOptions { font: StandardFont::Helvetica, font_key: "F", size: 11.0, color: Rgb(0.2, 0.2, 0.2), x: 10.0, y: 20.0, rotate_degrees: 45.0, graphics_state: Some("GS") },
        )
        .unwrap();
        assert_eq!(
            ops.join("\n"),
            "q\n/GS gs\nBT\n0.2 0.2 0.2 rg\n/F 11 Tf\n24 TL\n0.7071067811865476 0.7071067811865475 -0.7071067811865475 0.7071067811865476 10 20 Tm\n<4869> Tj\nT*\n<796F> Tj\nT*\nET\nQ"
        );
        assert_eq!(line((1.0, 2.0), (3.0, 2.0), 0.84, Rgb(0.0, 0.0, 0.0)).join("\n"), "q\n0 0 0 RG\n0.84 w\n[] 0 d\n1 2 m\n1 2 m\n3 2 l\nS\nQ");
    }
}
