// Native sheets -> .xlsx via rust_xlsxwriter.
//
// Export is the HIGH-FIDELITY direction: everything the native store can
// express survives (values, formulas, styles, merges, widths, links).
// Conversions here are the exact inverse of presentation.rs.

use std::collections::{HashMap, HashSet};

use rust_xlsxwriter::{
    Color, ExcelDateTime, Format, FormatAlign, FormatBorder, Formula, Url, Workbook, Worksheet,
};

use crate::spreadsheet::types::CellStyle;

/// Above this many cells a sheet is written in constant-memory mode: rows are
/// flushed to a temp file as we advance, so only ~one row is resident.
const CONSTANT_MEMORY_CELLS: i64 = 250_000;

/// Excel grid limits.
const MAX_ROWS: i64 = 1_048_576;
const MAX_COLS: i64 = 16_384;

pub struct SheetExportData {
    pub name: String,
    /// (col, row, value) — same tuple order as `DataBackend::get_cells`.
    pub cells: Vec<(i64, i64, String)>,
    /// Keyed "col:row" (see sqlite_table_meta::get_cell_styles).
    pub styles: HashMap<String, CellStyle>,
    /// Pixels, indexed by column.
    pub col_widths: Vec<Option<i64>>,
    pub row_count: i64,
    pub col_count: i64,
}

fn write_err(e: impl std::fmt::Display) -> String {
    format!("excel export: {e}")
}

/// Excel forbids `[ ] : * ? / \` in sheet names, caps them at 31 chars, and
/// treats them case-insensitively for uniqueness.
pub fn sanitize_sheet_name(raw: &str, taken: &mut HashSet<String>) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '[' | ']' | ':' | '*' | '?' | '/' | '\\' => ' ',
            other => other,
        })
        .collect();
    let mut base: String = cleaned.trim().trim_matches('\'').trim().to_string();
    if base.is_empty() {
        base = "Sheet".to_string();
    }
    truncate_chars(&mut base, 31);

    let mut candidate = base.clone();
    let mut n = 2;
    while taken.contains(&candidate.to_lowercase()) {
        let suffix = format!(" ({n})");
        let mut stem = base.clone();
        truncate_chars(&mut stem, 31 - suffix.chars().count());
        candidate = format!("{stem}{suffix}");
        n += 1;
    }
    taken.insert(candidate.to_lowercase());
    candidate
}

fn truncate_chars(s: &mut String, max: usize) {
    if s.chars().count() > max {
        *s = s.chars().take(max).collect();
    }
}

fn parse_color(hex: &str) -> Option<Color> {
    let h = hex.trim().trim_start_matches('#');
    if h.len() != 6 {
        return None;
    }
    u32::from_str_radix(h, 16).ok().map(Color::RGB)
}

fn border_kind(style: Option<&str>, width: Option<f64>) -> FormatBorder {
    match (style.unwrap_or("solid"), width.unwrap_or(1.0)) {
        ("dashed", w) if w >= 2.0 => FormatBorder::MediumDashed,
        ("dashed", _) => FormatBorder::Dashed,
        ("dotted", _) => FormatBorder::Dotted,
        ("double", _) => FormatBorder::Double,
        (_, w) if w >= 3.0 => FormatBorder::Thick,
        (_, w) if w >= 2.0 => FormatBorder::Medium,
        _ => FormatBorder::Thin,
    }
}

/// `NumberFormat { decimals, separator }` -> an Excel format code.
fn number_format_code(decimals: i64, separator: bool) -> String {
    let base = if separator { "#,##0" } else { "0" };
    if decimals > 0 {
        format!("{base}.{}", "0".repeat(decimals as usize))
    } else {
        base.to_string()
    }
}

/// The native date tokens (`YYYY-MM-DD`, `MMM D, YYYY HH:mm`, …) lowercase
/// directly into valid Excel codes.
fn date_format_code(token: &str) -> String {
    token.to_lowercase()
}

fn build_format(style: &CellStyle) -> Format {
    let mut f = Format::new();
    if style.bold.unwrap_or(false) {
        f = f.set_bold();
    }
    if style.italic.unwrap_or(false) {
        f = f.set_italic();
    }
    if style.strikethrough.unwrap_or(false) {
        f = f.set_font_strikethrough();
    }
    if let Some(c) = style.text_color.as_deref().and_then(parse_color) {
        f = f.set_font_color(c);
    }
    if let Some(c) = style.bg_color.as_deref().and_then(parse_color) {
        f = f.set_background_color(c);
    }
    if let Some(b) = style.border_top.as_ref().filter(|b| !b.is_empty()) {
        f = f.set_border_top(border_kind(b.style.as_deref(), b.width));
        if let Some(c) = b.color.as_deref().and_then(parse_color) {
            f = f.set_border_top_color(c);
        }
    }
    if let Some(b) = style.border_bottom.as_ref().filter(|b| !b.is_empty()) {
        f = f.set_border_bottom(border_kind(b.style.as_deref(), b.width));
        if let Some(c) = b.color.as_deref().and_then(parse_color) {
            f = f.set_border_bottom_color(c);
        }
    }
    if let Some(b) = style.border_left.as_ref().filter(|b| !b.is_empty()) {
        f = f.set_border_left(border_kind(b.style.as_deref(), b.width));
        if let Some(c) = b.color.as_deref().and_then(parse_color) {
            f = f.set_border_left_color(c);
        }
    }
    if let Some(b) = style.border_right.as_ref().filter(|b| !b.is_empty()) {
        f = f.set_border_right(border_kind(b.style.as_deref(), b.width));
        if let Some(c) = b.color.as_deref().and_then(parse_color) {
            f = f.set_border_right_color(c);
        }
    }
    match style.text_align.as_deref() {
        Some("left") => f = f.set_align(FormatAlign::Left),
        Some("center") => f = f.set_align(FormatAlign::Center),
        Some("right") => f = f.set_align(FormatAlign::Right),
        _ => {}
    }
    if let Some(df) = style.date_format.as_deref() {
        f = f.set_num_format(date_format_code(df));
    } else if let Some(nf) = style.number_format.as_ref().filter(|n| !n.is_empty()) {
        f = f.set_num_format(number_format_code(
            nf.decimals.unwrap_or(0),
            nf.separator.unwrap_or(false),
        ));
    }
    f
}

/// Cached per distinct style so identical styles share one Excel xf record.
struct FormatCache {
    map: HashMap<String, Format>,
}

impl FormatCache {
    fn new() -> Self {
        Self {
            map: HashMap::new(),
        }
    }

    fn get(&mut self, style: &CellStyle) -> Format {
        let key = serde_json::to_string(style).unwrap_or_default();
        self.map
            .entry(key)
            .or_insert_with(|| build_format(style))
            .clone()
    }
}

fn write_cell(
    ws: &mut Worksheet,
    row: u32,
    col: u16,
    value: &str,
    style: Option<&CellStyle>,
    fmt: Option<&Format>,
) -> Result<(), String> {
    let blank = Format::new();
    let f = fmt.unwrap_or(&blank);

    // Hyperlink cells keep their text as the display string.
    if let Some(url) = style.and_then(|s| s.link_url.as_deref()) {
        ws.write_url_with_text(row, col, Url::new(url), value)
            .map_err(write_err)?;
        return Ok(());
    }
    if let Some(expr) = value.strip_prefix('=') {
        ws.write_formula_with_format(row, col, Formula::new(expr), f)
            .map_err(write_err)?;
        return Ok(());
    }
    if value == "TRUE" || value == "FALSE" {
        ws.write_boolean_with_format(row, col, value == "TRUE", f)
            .map_err(write_err)?;
        return Ok(());
    }
    // A date-formatted style is what marks a value as a real date.
    if style.and_then(|s| s.date_format.as_deref()).is_some() {
        let iso = value.replace(' ', "T");
        if let Ok(dt) = ExcelDateTime::parse_from_str(&iso) {
            ws.write_datetime_with_format(row, col, &dt, f)
                .map_err(write_err)?;
            return Ok(());
        }
    }
    if let Ok(n) = value.parse::<f64>() {
        if n.is_finite() {
            ws.write_number_with_format(row, col, n, f)
                .map_err(write_err)?;
            return Ok(());
        }
    }
    ws.write_string_with_format(row, col, value, f)
        .map_err(write_err)?;
    Ok(())
}

pub fn export_sheets(sheets: &[SheetExportData], file_path: &str) -> Result<(), String> {
    let mut wb = Workbook::new();
    let mut taken: HashSet<String> = HashSet::new();

    for sheet in sheets {
        let name = sanitize_sheet_name(&sheet.name, &mut taken);
        let big = sheet.row_count.saturating_mul(sheet.col_count) > CONSTANT_MEMORY_CELLS;

        let ws = if big {
            log::warn!(
                "excel: sheet '{name}' exceeds {CONSTANT_MEMORY_CELLS} cells; \
                 writing in constant-memory mode (merged cells are skipped)"
            );
            wb.add_worksheet_with_constant_memory()
        } else {
            wb.add_worksheet()
        };
        ws.set_name(&name).map_err(write_err)?;

        let mut cache = FormatCache::new();

        // Merge anchors and the cells they cover (horizontal only). The
        // anchor itself is written by merge_range, not by the cell loop.
        let mut merge_anchors: Vec<(i64, i64, i64)> = Vec::new(); // (row, c0, c1)
        let mut skip: HashSet<(i64, i64)> = HashSet::new();
        if !big {
            for (key, style) in &sheet.styles {
                if let (Some(span), Some((col, row))) = (style.colspan, parse_key(key)) {
                    if span > 1 {
                        let c1 = col + span - 1;
                        merge_anchors.push((row, col, c1));
                        for c in col..=c1 {
                            skip.insert((c, row));
                        }
                    }
                }
            }
        }

        // Constant-memory mode requires ascending row order.
        let mut cells = sheet.cells.clone();
        cells.sort_by_key(|(col, row, _)| (*row, *col));

        for (col, row, value) in &cells {
            if *row < 0 || *col < 0 || *row >= MAX_ROWS || *col >= MAX_COLS {
                continue;
            }
            if skip.contains(&(*col, *row)) {
                continue;
            }
            let style = sheet.styles.get(&format!("{col}:{row}"));
            let fmt = style.map(|s| cache.get(s));
            write_cell(ws, *row as u32, *col as u16, value, style, fmt.as_ref())?;
        }

        for (row, c0, c1) in merge_anchors {
            if row >= MAX_ROWS || c1 >= MAX_COLS {
                continue;
            }
            let key = format!("{c0}:{row}");
            let style = sheet.styles.get(&key);
            let fmt = style.map(|s| cache.get(s)).unwrap_or_else(Format::new);
            let value = cells
                .iter()
                .find(|(c, r, _)| *c == c0 && *r == row)
                .map(|(_, _, v)| v.clone())
                .unwrap_or_default();
            ws.merge_range(row as u32, c0 as u16, row as u32, c1 as u16, &value, &fmt)
                .map_err(write_err)?;
        }

        for (col, width) in sheet.col_widths.iter().enumerate() {
            if let Some(px) = width {
                if col < MAX_COLS as usize {
                    // Inverse of presentation::col_width_chars_to_px.
                    let chars = ((*px as f64) - 5.0) / 7.0;
                    if chars > 0.0 {
                        ws.set_column_width(col as u16, chars).map_err(write_err)?;
                    }
                }
            }
        }
    }

    if sheets.is_empty() {
        wb.add_worksheet();
    }
    wb.save(file_path).map_err(write_err)?;
    Ok(())
}

/// "col:row" -> (col, row)
fn parse_key(key: &str) -> Option<(i64, i64)> {
    let (c, r) = key.split_once(':')?;
    Some((c.parse().ok()?, r.parse().ok()?))
}
