// Excel parser core: calamine values + in-house presentation reader.
//
// SKILL: composing-via-sdk-primitives — justified: CPU-bound binary-format
// parsing of local files, PDFium-class escape hatch (not expressible as a
// composition over ctx.sdk.http/projectFs/projectDb).
//
// Design: docs/design/excel/architecture.md
// Plan:   docs/superpowers/plans/2026-07-10-excel-01-parser-core-rust.md

pub mod cache;
pub mod import;
pub mod ops;
pub mod presentation;
pub mod read;
pub mod write;

use std::io::Read as _;
use std::path::Path;

use serde::Serialize;

use crate::spreadsheet::types::CellStyle;

// ── IPC payload types (camelCase over the bridge) ───────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetInfo {
    pub index: usize,
    pub name: String,
    pub hidden: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbookInfo {
    pub ok: bool,
    /// "xlsx" | "xls" | "xlsb" | "ods"  (xlsm reports "xlsx")
    pub format: String,
    pub sheets: Vec<SheetInfo>,
}

/// One cell in a row window. `t`: "s" string, "n" number, "b" bool,
/// "d" date, "e" error, "z" empty.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExcelCell {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub v: Option<serde_json::Value>,
    pub t: &'static str,
    /// ISO-8601 when `t == "d"`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub d: Option<String>,
    /// Formula text without the leading '='.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub f: Option<String>,
    /// Index into `SheetMetaPayload.styles`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub s: Option<u32>,
}

impl ExcelCell {
    /// No `Default` derive (`t: &'static str` has no meaningful default);
    /// this is the canonical empty cell.
    pub fn empty() -> Self {
        Self {
            v: None,
            t: "z",
            d: None,
            f: None,
            s: None,
        }
    }
}

/// A resolved `cellXf`: the native style vocabulary plus the raw
/// number-format code (kept so the viewer can display exotic formats and the
/// importer can decide whether a numeric cell is really a date).
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedStyle {
    pub id: u32,
    #[serde(flatten)]
    pub style: CellStyle,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub num_fmt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_date: Option<bool>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MergeRange {
    pub r0: u32,
    pub c0: u32,
    pub r1: u32,
    pub c1: u32,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ColWidthPx {
    pub c: u32,
    pub width: i64,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RowHeightPx {
    pub r: u32,
    pub height: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HyperlinkRef {
    pub r: u32,
    pub c: u32,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SheetMetaPayload {
    pub ok: bool,
    pub rows: u32,
    pub cols: u32,
    pub styles: Vec<ResolvedStyle>,
    pub merges: Vec<MergeRange>,
    pub col_widths: Vec<ColWidthPx>,
    pub row_heights: Vec<RowHeightPx>,
    pub hyperlinks: Vec<HyperlinkRef>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RangePayload {
    pub ok: bool,
    pub rows: Vec<Vec<ExcelCell>>,
}

// ── Error taxonomy (string prefixes — the UI matches on these) ──────────

/// Compound File Binary header. Encrypted OOXML is wrapped in a CFB
/// container instead of a zip; legacy .xls is legitimately CFB.
const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

pub fn detect_format(path: &Path) -> Result<&'static str, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("xlsx") | Some("xlsm") => Ok("xlsx"),
        Some("xls") => Ok("xls"),
        Some("xlsb") => Ok("xlsb"),
        Some("ods") => Ok("ods"),
        other => Err(format!(
            "unsupported_format: extension {:?}",
            other.unwrap_or("")
        )),
    }
}

pub fn check_not_encrypted(path: &Path, format: &str) -> Result<(), String> {
    if format == "xls" {
        return Ok(());
    }
    let mut buf = [0u8; 8];
    let mut file = std::fs::File::open(path).map_err(|e| format!("parse_error: open: {e}"))?;
    if file.read_exact(&mut buf).is_ok() && buf == CFB_MAGIC {
        return Err("password_protected: workbook is encrypted".to_string());
    }
    Ok(())
}

pub fn parse_err(e: impl std::fmt::Display) -> String {
    format!("parse_error: {e}")
}
