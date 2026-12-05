// Presentation layer of .xlsx/.xlsm: styles.xml + one streaming pass per
// sheet part. Spec: ECMA-376 Part 1 §18.8 (styles), §18.3 (sheet XML).
//
// calamine deliberately reads no formatting; this module recovers exactly the
// vocabulary the native spreadsheet store expresses (CellStyle + column
// widths + row heights + hyperlinks) so the viewer, importer and exporter all
// speak one language. Values-only formats (xls/xlsb/ods) never enter here.

use std::collections::HashMap;
use std::io::{BufReader, Read};
use std::path::Path;

use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader as XmlReader;
use zip::ZipArchive;

use crate::spreadsheet::types::{BorderSide, CellStyle, NumberFormat};

use super::{parse_err, ColWidthPx, HyperlinkRef, MergeRange, ResolvedStyle, RowHeightPx};

type Zip = ZipArchive<BufReader<std::fs::File>>;

/// Excel stores column width in character units that ALREADY include the
/// 5px cell padding, so pixels = width * max-digit-width (7px). The inverse
/// (used by the exporter) is chars = (px - 5) / 7.
const MAX_DIGIT_WIDTH: f64 = 7.0;
/// Row heights are points; CSS wants pixels (96dpi / 72pt).
const PT_TO_PX: f64 = 4.0 / 3.0;

/// Legacy indexed palette, entries 0-7 only. Anything else resolves to None —
/// an absent color beats a wrong one.
const INDEXED_PALETTE: [&str; 8] = [
    "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
];

pub fn is_xlsx_family(format: &str) -> bool {
    // detect_format() already normalizes .xlsm to "xlsx".
    format == "xlsx"
}

pub fn col_width_chars_to_px(width: f64) -> i64 {
    if width <= 0.0 {
        0
    } else {
        (width * MAX_DIGIT_WIDTH).round() as i64
    }
}

pub fn row_height_pt_to_px(pt: f64) -> i64 {
    if pt <= 0.0 {
        0
    } else {
        (pt * PT_TO_PX).round() as i64
    }
}

pub struct StylesTable {
    pub styles: Vec<ResolvedStyle>,
    /// `styles[i]` carries at least one meaningful field. Keeps `style_map`
    /// sparse: default-styled cells never enter it.
    pub non_empty: Vec<bool>,
}

#[derive(Default)]
pub struct SheetPresentation {
    pub rows: u32,
    pub cols: u32,
    pub style_map: HashMap<(u32, u32), u32>,
    pub merges: Vec<MergeRange>,
    pub col_widths: Vec<ColWidthPx>,
    pub row_heights: Vec<RowHeightPx>,
    pub hyperlinks: Vec<HyperlinkRef>,
}

// ── entry points ────────────────────────────────────────────────────────

pub fn load_styles(path: &Path) -> Result<StylesTable, String> {
    let mut zip = open_zip(path)?;
    let theme = read_entry(&mut zip, "xl/theme/theme1.xml")
        .map(|x| parse_theme(&x))
        .unwrap_or_default();
    let styles_xml = read_entry(&mut zip, "xl/styles.xml").unwrap_or_default();
    parse_styles(&styles_xml, &theme)
}

pub fn load_sheet_presentation(
    path: &Path,
    sheet_index: usize,
    table: &StylesTable,
) -> Result<SheetPresentation, String> {
    let mut zip = open_zip(path)?;
    let target = sheet_target(&mut zip, sheet_index)?;
    let rels = sheet_rels(&mut zip, &target);
    let xml = read_entry(&mut zip, &target)
        .ok_or_else(|| format!("parse_error: missing sheet part {target}"))?;
    parse_sheet(&xml, &rels, table)
}

// ── zip + workbook plumbing ─────────────────────────────────────────────

fn open_zip(path: &Path) -> Result<Zip, String> {
    let file = std::fs::File::open(path).map_err(parse_err)?;
    ZipArchive::new(BufReader::new(file)).map_err(parse_err)
}

fn read_entry(zip: &mut Zip, name: &str) -> Option<String> {
    let mut entry = zip.by_name(name).ok()?;
    let mut s = String::new();
    entry.read_to_string(&mut s).ok()?;
    Some(s)
}

/// Resolve the sheet part path for `sheet_index` via workbook.xml (sheet
/// order + r:id) and workbook.xml.rels. Never assume "sheetN.xml".
fn sheet_target(zip: &mut Zip, sheet_index: usize) -> Result<String, String> {
    let wb = read_entry(zip, "xl/workbook.xml")
        .ok_or_else(|| "parse_error: missing xl/workbook.xml".to_string())?;
    let mut rids: Vec<String> = Vec::new();
    let mut r = XmlReader::from_str(&wb);
    r.config_mut().trim_text(true);
    loop {
        match r.read_event().map_err(parse_err)? {
            Event::Start(e) | Event::Empty(e) => {
                if local_name(&e) == b"sheet" {
                    let m = attr_map(&e);
                    if let Some(id) = m.get("r:id").or_else(|| m.get("id")) {
                        rids.push(id.clone());
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    let rid = rids
        .get(sheet_index)
        .ok_or_else(|| format!("parse_error: sheet {sheet_index} out of range"))?;

    let rels = read_entry(zip, "xl/_rels/workbook.xml.rels")
        .ok_or_else(|| "parse_error: missing workbook rels".to_string())?;
    let mut r = XmlReader::from_str(&rels);
    r.config_mut().trim_text(true);
    loop {
        match r.read_event().map_err(parse_err)? {
            Event::Start(e) | Event::Empty(e) => {
                if local_name(&e) == b"Relationship" {
                    let m = attr_map(&e);
                    if m.get("Id").map(|s| s == rid).unwrap_or(false) {
                        let target = m.get("Target").cloned().unwrap_or_default();
                        return Ok(normalize_part(&target));
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Err(format!("parse_error: unresolved sheet rel {rid}"))
}

fn normalize_part(target: &str) -> String {
    let t = target.trim_start_matches('/');
    if t.starts_with("xl/") {
        t.to_string()
    } else {
        format!("xl/{t}")
    }
}

/// `xl/worksheets/_rels/<name>.rels` — external hyperlink targets only.
fn sheet_rels(zip: &mut Zip, sheet_target: &str) -> HashMap<String, String> {
    let (dir, name) = match sheet_target.rsplit_once('/') {
        Some(p) => p,
        None => return HashMap::new(),
    };
    let rels_path = format!("{dir}/_rels/{name}.rels");
    let xml = match read_entry(zip, &rels_path) {
        Some(x) => x,
        None => return HashMap::new(),
    };
    let mut out = HashMap::new();
    let mut r = XmlReader::from_str(&xml);
    r.config_mut().trim_text(true);
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if local_name(&e) == b"Relationship" {
                    let m = attr_map(&e);
                    let external = m
                        .get("TargetMode")
                        .map(|t| t.eq_ignore_ascii_case("External"))
                        .unwrap_or(false);
                    if external {
                        if let (Some(id), Some(t)) = (m.get("Id"), m.get("Target")) {
                            out.insert(id.clone(), t.clone());
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
}

// ── xml helpers ─────────────────────────────────────────────────────────

/// Tag name with any namespace prefix stripped (`a:clrScheme` -> `clrScheme`).
/// Returns owned bytes: `e.name()` yields a temporary `QName`.
fn local_name(e: &BytesStart) -> Vec<u8> {
    let name = e.name();
    let full = name.as_ref();
    match full.iter().position(|b| *b == b':') {
        Some(i) => full[i + 1..].to_vec(),
        None => full.to_vec(),
    }
}

/// Attribute map keyed by the RAW attribute name (prefix included, e.g.
/// "r:id") — callers also probe the unprefixed form.
fn attr_map(e: &BytesStart) -> HashMap<String, String> {
    let mut m = HashMap::new();
    for a in e.attributes().flatten() {
        let key = String::from_utf8_lossy(a.key.as_ref()).to_string();
        let raw = String::from_utf8_lossy(&a.value);
        let val = quick_xml::escape::unescape(&raw)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| raw.into_owned());
        m.insert(key, val);
    }
    m
}

fn attr_f64(m: &HashMap<String, String>, k: &str) -> Option<f64> {
    m.get(k).and_then(|v| v.parse().ok())
}

fn attr_u32(m: &HashMap<String, String>, k: &str) -> Option<u32> {
    m.get(k).and_then(|v| v.parse().ok())
}

/// `<b/>` means true; `<b val="0"/>` means false.
fn bool_flag(m: &HashMap<String, String>) -> bool {
    match m.get("val").map(|s| s.as_str()) {
        None => true,
        Some("0") | Some("false") => false,
        Some(_) => true,
    }
}

// ── colors ──────────────────────────────────────────────────────────────

fn normalize_rgb(s: &str) -> Option<String> {
    let s = s.trim();
    let hex = match s.len() {
        8 => &s[2..], // ARGB
        6 => s,
        _ => return None,
    };
    if !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    Some(format!("#{}", hex.to_ascii_uppercase()))
}

fn parse_color(m: &HashMap<String, String>, theme: &[Option<String>]) -> Option<String> {
    if let Some(rgb) = m.get("rgb") {
        return normalize_rgb(rgb);
    }
    if let Some(t) = m.get("theme") {
        let idx: usize = t.parse().ok()?;
        let base = theme.get(idx)?.clone()?;
        let tint = attr_f64(m, "tint").unwrap_or(0.0);
        return Some(if tint == 0.0 {
            base
        } else {
            apply_tint(&base, tint)
        });
    }
    if let Some(i) = m.get("indexed") {
        let idx: usize = i.parse().ok()?;
        return INDEXED_PALETTE.get(idx).map(|s| format!("#{s}"));
    }
    None
}

/// ECMA-376 §18.8.19 tint: applied to the HSL luminance.
pub fn apply_tint(hex: &str, tint: f64) -> String {
    let h = hex.trim_start_matches('#');
    let (r, g, b) = match (
        u8::from_str_radix(&h[0..2], 16),
        u8::from_str_radix(&h[2..4], 16),
        u8::from_str_radix(&h[4..6], 16),
    ) {
        (Ok(r), Ok(g), Ok(b)) => (r as f64 / 255.0, g as f64 / 255.0, b as f64 / 255.0),
        _ => return format!("#{}", h.to_ascii_uppercase()),
    };
    let (hh, ss, mut ll) = rgb_to_hsl(r, g, b);
    ll = if tint < 0.0 {
        ll * (1.0 + tint)
    } else {
        ll * (1.0 - tint) + tint
    };
    let (r, g, b) = hsl_to_rgb(hh, ss, ll.clamp(0.0, 1.0));
    format!(
        "#{:02X}{:02X}{:02X}",
        (r * 255.0).round() as u8,
        (g * 255.0).round() as u8,
        (b * 255.0).round() as u8
    )
}

fn rgb_to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) / 2.0;
    if (max - min).abs() < f64::EPSILON {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let h = if max == r {
        (g - b) / d + if g < b { 6.0 } else { 0.0 }
    } else if max == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    } / 6.0;
    (h, s, l)
}

fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    if s.abs() < f64::EPSILON {
        return (l, l, l);
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    (
        hue_to_rgb(p, q, h + 1.0 / 3.0),
        hue_to_rgb(p, q, h),
        hue_to_rgb(p, q, h - 1.0 / 3.0),
    )
}

fn hue_to_rgb(p: f64, q: f64, mut t: f64) -> f64 {
    if t < 0.0 {
        t += 1.0;
    }
    if t > 1.0 {
        t -= 1.0;
    }
    if t < 1.0 / 6.0 {
        p + (q - p) * 6.0 * t
    } else if t < 0.5 {
        q
    } else if t < 2.0 / 3.0 {
        p + (q - p) * (2.0 / 3.0 - t) * 6.0
    } else {
        p
    }
}

/// theme1.xml `clrScheme` children in file order, then the documented Excel
/// index quirk: 0<->1 and 2<->3 are swapped relative to the XML order.
pub fn parse_theme(xml: &str) -> Vec<Option<String>> {
    let mut out: Vec<Option<String>> = Vec::new();
    let mut r = XmlReader::from_str(xml);
    r.config_mut().trim_text(true);
    let mut in_scheme = false;
    let mut depth_in_slot = false;
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) => {
                let ln = local_name(&e);
                if ln == b"clrScheme" {
                    in_scheme = true;
                } else if in_scheme && !depth_in_slot && ln != b"srgbClr" && ln != b"sysClr" {
                    depth_in_slot = true;
                    out.push(None);
                } else if in_scheme && depth_in_slot {
                    let m = attr_map(&e);
                    if ln == b"srgbClr" {
                        if let Some(c) = m.get("val").and_then(|v| normalize_rgb(v)) {
                            *out.last_mut().unwrap() = Some(c);
                        }
                    } else if ln == b"sysClr" {
                        if let Some(c) = m.get("lastClr").and_then(|v| normalize_rgb(v)) {
                            *out.last_mut().unwrap() = Some(c);
                        }
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                if in_scheme && depth_in_slot {
                    let ln = local_name(&e);
                    let m = attr_map(&e);
                    if ln == b"srgbClr" {
                        if let Some(c) = m.get("val").and_then(|v| normalize_rgb(v)) {
                            *out.last_mut().unwrap() = Some(c);
                        }
                    } else if ln == b"sysClr" {
                        if let Some(c) = m.get("lastClr").and_then(|v| normalize_rgb(v)) {
                            *out.last_mut().unwrap() = Some(c);
                        }
                    }
                }
            }
            Ok(Event::End(e)) => {
                let ln = local_name_end(&e);
                if ln == b"clrScheme" {
                    break;
                }
                if in_scheme && depth_in_slot && ln != b"srgbClr" && ln != b"sysClr" {
                    depth_in_slot = false;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    if out.len() >= 2 {
        out.swap(0, 1);
    }
    if out.len() >= 4 {
        out.swap(2, 3);
    }
    out
}

fn local_name_end(e: &quick_xml::events::BytesEnd) -> Vec<u8> {
    let name = e.name();
    let full = name.as_ref();
    match full.iter().position(|b| *b == b':') {
        Some(i) => full[i + 1..].to_vec(),
        None => full.to_vec(),
    }
}

// ── number formats ──────────────────────────────────────────────────────

fn builtin_num_fmt(id: u32) -> Option<&'static str> {
    Some(match id {
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        14 => "m/d/yyyy",
        15 => "d-mmm-yy",
        16 => "d-mmm",
        17 => "mmm-yy",
        18 => "h:mm AM/PM",
        19 => "h:mm:ss AM/PM",
        20 => "h:mm",
        21 => "h:mm:ss",
        22 => "m/d/yyyy h:mm",
        37 => "#,##0;(#,##0)",
        38 => "#,##0;[Red](#,##0)",
        39 => "#,##0.00;(#,##0.00)",
        40 => "#,##0.00;[Red](#,##0.00)",
        45 => "mm:ss",
        46 => "[h]:mm:ss",
        47 => "mm:ss.0",
        49 => "@",
        _ => return None,
    })
}

/// Strip locale prefixes (`[$-409]`), bracketed sections and quoted literals
/// so token detection can't trip over them.
fn strip_literals(code: &str) -> String {
    let mut out = String::new();
    let mut in_bracket = false;
    let mut in_quote = false;
    let mut chars = code.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '[' => in_bracket = true,
            ']' => in_bracket = false,
            '"' => in_quote = !in_quote,
            '\\' => {
                chars.next();
            }
            _ if in_bracket || in_quote => {}
            _ => out.push(c),
        }
    }
    out
}

pub fn is_date_format(id: u32, code: &str) -> bool {
    if matches!(id, 14..=22 | 27..=36 | 45..=47) {
        return true;
    }
    let c = strip_literals(code).to_lowercase();
    if c.trim().is_empty() || c.contains("general") {
        return false;
    }
    c.contains('y') || c.contains('d') || c.contains('h') || c.contains('m')
}

/// Only plain numeric codes map onto the native `NumberFormat` (decimals +
/// thousands separator). Percent / currency / scientific / exotic codes keep
/// their raw `num_fmt` and render as plain values — documented, never wrong.
pub fn map_number_format(code: &str) -> Option<NumberFormat> {
    let first = code.split(';').next().unwrap_or("").trim();
    if first.is_empty() || first.eq_ignore_ascii_case("general") || first == "@" {
        return None;
    }
    let (int_part, dec_part) = match first.split_once('.') {
        Some((i, d)) => (i, Some(d)),
        None => (first, None),
    };
    let separator = match int_part {
        "#,##0" => true,
        "0" => false,
        _ => return None,
    };
    let decimals = match dec_part {
        None => 0,
        Some(d) if !d.is_empty() && d.chars().all(|c| c == '0') => d.len() as i64,
        Some(_) => return None,
    };
    Some(NumberFormat {
        decimals: Some(decimals),
        separator: Some(separator),
    })
}

/// Excel date code -> one of the native `DATE_FORMAT_PRESETS` /
/// `DATETIME_FORMAT_PRESETS` tokens. Unmapped codes return None (the cell
/// then displays its ISO value) — we never store a raw Excel code.
pub fn map_date_format(code: &str) -> Option<String> {
    let c = strip_literals(code).to_lowercase();
    let date = if c.contains("yyyy-mm-dd") || c.contains("yyyy/mm/dd") {
        "YYYY-MM-DD"
    } else if c.contains("mmm") {
        "MMM D, YYYY"
    } else if c.contains("dd/mm/yyyy") || c.contains("d/m/yyyy") {
        "DD/MM/YYYY"
    } else if c.contains("mm/dd/yyyy") || c.contains("m/d/yyyy") {
        "MM/DD/YYYY"
    } else {
        return None;
    };
    if !c.contains('h') {
        return Some(date.to_string());
    }
    let with_secs = format!("{date} HH:mm:ss");
    if c.contains("ss") && with_secs == "YYYY-MM-DD HH:mm:ss" {
        return Some(with_secs);
    }
    Some(format!("{date} HH:mm"))
}

// ── borders ─────────────────────────────────────────────────────────────

fn map_border(style_attr: &str, color: Option<String>) -> BorderSide {
    let (style, width) = match style_attr {
        "thin" => ("solid", 1.0),
        "medium" => ("solid", 2.0),
        "thick" => ("solid", 3.0),
        "dashed" => ("dashed", 1.0),
        "mediumDashed" => ("dashed", 2.0),
        "dotted" | "hair" => ("dotted", 1.0),
        "double" => ("double", 1.0),
        _ => ("solid", 1.0),
    };
    BorderSide {
        style: Some(style.to_string()),
        width: Some(width),
        color,
    }
}

// ── styles.xml ──────────────────────────────────────────────────────────

#[derive(Default, Clone)]
struct FontSpec {
    bold: bool,
    italic: bool,
    strike: bool,
    color: Option<String>,
}

#[derive(Default, Clone)]
struct BorderSpec {
    left: Option<BorderSide>,
    right: Option<BorderSide>,
    top: Option<BorderSide>,
    bottom: Option<BorderSide>,
}

#[derive(Default, Clone)]
struct XfSpec {
    num_fmt_id: u32,
    font_id: usize,
    fill_id: usize,
    border_id: usize,
    align: Option<String>,
}

#[derive(PartialEq)]
enum Sec {
    None,
    NumFmts,
    Fonts,
    Fills,
    Borders,
    CellXfs,
}

pub fn parse_styles(xml: &str, theme: &[Option<String>]) -> Result<StylesTable, String> {
    let mut num_fmts: HashMap<u32, String> = HashMap::new();
    let mut fonts: Vec<FontSpec> = Vec::new();
    let mut fills: Vec<Option<String>> = Vec::new();
    let mut borders: Vec<BorderSpec> = Vec::new();
    let mut xfs: Vec<XfSpec> = Vec::new();

    let mut sec = Sec::None;
    let mut cur_font: Option<FontSpec> = None;
    let mut cur_border: Option<BorderSpec> = None;
    let mut cur_side: Option<(usize, String)> = None; // (side idx, style attr)
    let mut in_pattern_fill = false;
    let mut cur_fill: Option<String> = None;
    let mut cur_xf: Option<XfSpec> = None;

    let mut r = XmlReader::from_str(xml);
    r.config_mut().trim_text(true);

    loop {
        let ev = r.read_event().map_err(parse_err)?;
        match ev {
            Event::Start(ref e) | Event::Empty(ref e) => {
                let empty = matches!(ev, Event::Empty(_));
                let ln = local_name(e);
                let m = attr_map(e);
                match ln.as_slice() {
                    b"numFmts" => sec = Sec::NumFmts,
                    b"fonts" => sec = Sec::Fonts,
                    b"fills" => sec = Sec::Fills,
                    b"borders" => sec = Sec::Borders,
                    b"cellXfs" => sec = Sec::CellXfs,
                    b"numFmt" if sec == Sec::NumFmts => {
                        if let (Some(id), Some(code)) =
                            (attr_u32(&m, "numFmtId"), m.get("formatCode"))
                        {
                            num_fmts.insert(id, code.clone());
                        }
                    }
                    b"font" if sec == Sec::Fonts => {
                        if empty {
                            fonts.push(FontSpec::default());
                        } else {
                            cur_font = Some(FontSpec::default());
                        }
                    }
                    b"b" if cur_font.is_some() => cur_font.as_mut().unwrap().bold = bool_flag(&m),
                    b"i" if cur_font.is_some() => cur_font.as_mut().unwrap().italic = bool_flag(&m),
                    b"strike" if cur_font.is_some() => {
                        cur_font.as_mut().unwrap().strike = bool_flag(&m)
                    }
                    b"color" if cur_font.is_some() => {
                        cur_font.as_mut().unwrap().color = parse_color(&m, theme)
                    }
                    b"color" if cur_side.is_some() => {
                        let (idx, style) = cur_side.take().unwrap();
                        let side = map_border(&style, parse_color(&m, theme));
                        set_side(cur_border.as_mut(), idx, side);
                        cur_side = None;
                    }
                    b"fill" if sec == Sec::Fills => {
                        cur_fill = None;
                        if empty {
                            fills.push(None);
                        }
                    }
                    b"patternFill" if sec == Sec::Fills => {
                        in_pattern_fill =
                            m.get("patternType").map(|p| p == "solid").unwrap_or(false);
                        if empty {
                            in_pattern_fill = false;
                        }
                    }
                    b"fgColor" if in_pattern_fill => cur_fill = parse_color(&m, theme),
                    b"border" if sec == Sec::Borders => {
                        if empty {
                            borders.push(BorderSpec::default());
                        } else {
                            cur_border = Some(BorderSpec::default());
                        }
                    }
                    b"left" | b"right" | b"top" | b"bottom" if cur_border.is_some() => {
                        let idx = match ln.as_slice() {
                            b"left" => 0,
                            b"right" => 1,
                            b"top" => 2,
                            _ => 3,
                        };
                        match m.get("style") {
                            None => {}
                            Some(style) => {
                                if empty {
                                    // No nested <color>: border with default color.
                                    let side = map_border(style, None);
                                    set_side(cur_border.as_mut(), idx, side);
                                } else {
                                    cur_side = Some((idx, style.clone()));
                                }
                            }
                        }
                    }
                    b"xf" if sec == Sec::CellXfs => {
                        let spec = XfSpec {
                            num_fmt_id: attr_u32(&m, "numFmtId").unwrap_or(0),
                            font_id: attr_u32(&m, "fontId").unwrap_or(0) as usize,
                            fill_id: attr_u32(&m, "fillId").unwrap_or(0) as usize,
                            border_id: attr_u32(&m, "borderId").unwrap_or(0) as usize,
                            align: None,
                        };
                        if empty {
                            xfs.push(spec);
                        } else {
                            cur_xf = Some(spec);
                        }
                    }
                    b"alignment" if cur_xf.is_some() => {
                        cur_xf.as_mut().unwrap().align =
                            m.get("horizontal").and_then(|h| match h.as_str() {
                                "left" => Some("left".to_string()),
                                "center" | "centerContinuous" => Some("center".to_string()),
                                "right" => Some("right".to_string()),
                                _ => None,
                            });
                    }
                    _ => {}
                }
            }
            Event::End(ref e) => {
                let ln = local_name_end(e);
                match ln.as_slice() {
                    b"font" => {
                        if let Some(f) = cur_font.take() {
                            fonts.push(f);
                        }
                    }
                    // Guard on `sec`: <dxfs> further down the file also
                    // contains <fill>/<font>/<border> children.
                    b"fill" if sec == Sec::Fills => {
                        fills.push(cur_fill.take());
                        in_pattern_fill = false;
                    }
                    b"patternFill" => in_pattern_fill = false,
                    b"border" => {
                        if let Some(b) = cur_border.take() {
                            borders.push(b);
                        }
                        cur_side = None;
                    }
                    b"left" | b"right" | b"top" | b"bottom" => {
                        // Side had a style attr but no nested <color>.
                        if let Some((idx, style)) = cur_side.take() {
                            let side = map_border(&style, None);
                            set_side(cur_border.as_mut(), idx, side);
                        }
                    }
                    b"xf" => {
                        if let Some(x) = cur_xf.take() {
                            xfs.push(x);
                        }
                    }
                    b"numFmts" | b"fonts" | b"fills" | b"borders" | b"cellXfs" => sec = Sec::None,
                    _ => {}
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    let mut styles = Vec::with_capacity(xfs.len());
    let mut non_empty = Vec::with_capacity(xfs.len());
    for (id, xf) in xfs.iter().enumerate() {
        let font = fonts.get(xf.font_id).cloned().unwrap_or_default();
        let fill = fills.get(xf.fill_id).cloned().flatten();
        let border = borders.get(xf.border_id).cloned().unwrap_or_default();
        let code = num_fmts
            .get(&xf.num_fmt_id)
            .cloned()
            .or_else(|| builtin_num_fmt(xf.num_fmt_id).map(str::to_string));
        let is_date = code
            .as_deref()
            .map(|c| is_date_format(xf.num_fmt_id, c))
            .unwrap_or(false);

        let mut style = CellStyle::default();
        if font.bold {
            style.bold = Some(true);
        }
        if font.italic {
            style.italic = Some(true);
        }
        if font.strike {
            style.strikethrough = Some(true);
        }
        style.text_color = font.color;
        style.bg_color = fill;
        style.border_left = border.left;
        style.border_right = border.right;
        style.border_top = border.top;
        style.border_bottom = border.bottom;
        style.text_align = xf.align.clone();
        match (&code, is_date) {
            (Some(c), true) => style.date_format = map_date_format(c),
            (Some(c), false) => style.number_format = map_number_format(c),
            (None, _) => {}
        }

        non_empty.push(!style.is_empty());
        styles.push(ResolvedStyle {
            id: id as u32,
            style,
            num_fmt: code,
            is_date: Some(is_date),
        });
    }

    Ok(StylesTable { styles, non_empty })
}

fn set_side(border: Option<&mut BorderSpec>, idx: usize, side: BorderSide) {
    if let Some(b) = border {
        match idx {
            0 => b.left = Some(side),
            1 => b.right = Some(side),
            2 => b.top = Some(side),
            _ => b.bottom = Some(side),
        }
    }
}

// ── sheet XML streaming pass ────────────────────────────────────────────

pub fn parse_sheet(
    xml: &str,
    rels: &HashMap<String, String>,
    table: &StylesTable,
) -> Result<SheetPresentation, String> {
    let mut out = SheetPresentation::default();
    let (mut max_r, mut max_c) = (0u32, 0u32);

    let mut r = XmlReader::from_str(xml);
    r.config_mut().trim_text(true);

    loop {
        let ev = r.read_event().map_err(parse_err)?;
        match ev {
            Event::Start(ref e) | Event::Empty(ref e) => {
                let ln = local_name(e);
                let m = attr_map(e);
                match ln.as_slice() {
                    b"dimension" => {
                        if let Some(range) = m.get("ref").and_then(|s| a1_range(s)) {
                            max_r = max_r.max(range.r1 + 1);
                            max_c = max_c.max(range.c1 + 1);
                        }
                    }
                    b"col" => {
                        let width = attr_f64(&m, "width");
                        let custom = m.get("customWidth").map(|v| v == "1").unwrap_or(false);
                        if let (Some(w), true) = (width, custom) {
                            let min = attr_u32(&m, "min").unwrap_or(1).max(1);
                            let max = attr_u32(&m, "max").unwrap_or(min).max(min);
                            let px = col_width_chars_to_px(w);
                            for c in min..=max {
                                out.col_widths.push(ColWidthPx {
                                    c: c - 1,
                                    width: px,
                                });
                            }
                        }
                    }
                    b"row" => {
                        let custom = m.get("customHeight").map(|v| v == "1").unwrap_or(false);
                        if let (Some(r_idx), Some(ht), true) =
                            (attr_u32(&m, "r"), attr_f64(&m, "ht"), custom)
                        {
                            if r_idx >= 1 {
                                out.row_heights.push(RowHeightPx {
                                    r: r_idx - 1,
                                    height: row_height_pt_to_px(ht),
                                });
                            }
                        }
                    }
                    b"c" => {
                        if let Some((row, col)) = m.get("r").and_then(|s| a1_to_rc(s)) {
                            max_r = max_r.max(row + 1);
                            max_c = max_c.max(col + 1);
                            if let Some(s) = attr_u32(&m, "s") {
                                if table.non_empty.get(s as usize).copied().unwrap_or(false) {
                                    out.style_map.insert((row, col), s);
                                }
                            }
                        }
                    }
                    b"mergeCell" => {
                        if let Some(range) = m.get("ref").and_then(|s| a1_range(s)) {
                            out.merges.push(range);
                        }
                    }
                    b"hyperlink" => {
                        let rid = m.get("r:id").or_else(|| m.get("id"));
                        if let (Some(rid), Some(cell)) = (rid, m.get("ref")) {
                            // A hyperlink ref may be a range; anchor at its top-left.
                            let anchor = cell.split(':').next().unwrap_or(cell.as_str());
                            if let (Some(url), Some((row, col))) = (rels.get(rid), a1_to_rc(anchor))
                            {
                                out.hyperlinks.push(HyperlinkRef {
                                    r: row,
                                    c: col,
                                    url: url.clone(),
                                });
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    out.rows = max_r;
    out.cols = max_c;
    Ok(out)
}

// ── A1 helpers ──────────────────────────────────────────────────────────

/// "C5" -> (row 4, col 2). Absolute markers ($) tolerated.
pub fn a1_to_rc(a1: &str) -> Option<(u32, u32)> {
    let mut col: u32 = 0;
    let mut row: u32 = 0;
    let mut seen_digit = false;
    let mut seen_alpha = false;
    for ch in a1.chars() {
        match ch {
            '$' => continue,
            c if c.is_ascii_alphabetic() => {
                if seen_digit {
                    return None;
                }
                seen_alpha = true;
                col = col * 26 + (c.to_ascii_uppercase() as u32 - 'A' as u32 + 1);
            }
            c if c.is_ascii_digit() => {
                seen_digit = true;
                row = row * 10 + c.to_digit(10)?;
            }
            _ => return None,
        }
    }
    if !seen_alpha || !seen_digit || row == 0 || col == 0 {
        return None;
    }
    Some((row - 1, col - 1))
}

/// "A1:B2" -> {r0:0,c0:0,r1:1,c1:1}. A single cell becomes a degenerate range.
pub fn a1_range(r: &str) -> Option<MergeRange> {
    let (a, b) = match r.split_once(':') {
        Some((a, b)) => (a, b),
        None => (r, r),
    };
    let (r0, c0) = a1_to_rc(a)?;
    let (r1, c1) = a1_to_rc(b)?;
    Some(MergeRange {
        r0: r0.min(r1),
        c0: c0.min(c1),
        r1: r0.max(r1),
        c1: c0.max(c1),
    })
}
