use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

// ── Constants ─────────────────────────────────────────────────────────────

pub const DEFAULT_COL_COUNT: i64 = 26;
pub const DEFAULT_ROW_COUNT: i64 = 100;
pub const HISTORY_LIMIT: i64 = 200;

// ── Helpers ──────────────────────────────────────────────────────────────

pub fn new_id() -> String {
    Uuid::new_v4().to_string()
}
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

// ── Column label helpers ────────────────────────────────────────────────

/// 0→"A", 25→"Z", 26→"AA", 27→"AB", …
pub fn col_to_letter(index: i64) -> String {
    let mut label = String::new();
    let mut n = index as usize;
    loop {
        label.insert(0, (b'A' + (n % 26) as u8) as char);
        if n < 26 {
            break;
        }
        n = n / 26 - 1;
    }
    label
}

/// "A"→0, "Z"→25, "AA"→26, "AB"→27, …
pub fn letter_to_col(s: &str) -> Option<i64> {
    if s.is_empty() {
        return None;
    }
    let mut result: i64 = 0;
    for (i, ch) in s.chars().enumerate() {
        if !ch.is_ascii_uppercase() {
            return None;
        }
        if i > 0 {
            result = (result + 1) * 26;
        }
        result += (ch as i64) - ('A' as i64);
    }
    Some(result)
}

// ── Types ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpreadsheetMeta {
    pub title: String,
    pub schema_version: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
    pub col_count: i64,
    pub row_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Typed-columns schema row (Airtable-style fields). One row per field in a
/// typed sheet; the `_columns` table is empty for free-form sheets.
///
/// Identity model (see docs/design/features/spreadsheet-typed-columns/01):
///   - `id`        — stable field id (uuid). Schema/UI/formula identity.
///   - `col_index` — IMMUTABLE physical slot == `_cells.col`. Never reused.
///   - `sort_order`— display position. Reorder rewrites ONLY this.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSchema {
    pub id: String,
    pub name: String,
    /// Field type tag (text|number|singleSelect|date|checkbox|longText|...).
    /// Validated by the TS field registry; stored opaquely here.
    #[serde(rename = "type")]
    pub field_type: String,
    /// Type-specific config (choices, precision, date format, ...). JSON.
    pub options: serde_json::Value,
    pub col_index: i64,
    pub sort_order: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<i64>,
    pub is_primary: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Partial update for a column. Any `None` field is left unchanged.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ColumnPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub field_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellValue {
    pub raw: String,
    pub display: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GridRow {
    pub row_index: i64,
    pub cells: HashMap<String, CellValue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GridData {
    pub rows: Vec<GridRow>,
    pub col_widths: Vec<Option<i64>>,
    pub col_count: i64,
    pub row_count: i64,
    pub cell_styles: HashMap<String, CellStyle>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BorderSide {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

impl BorderSide {
    pub fn is_empty(&self) -> bool {
        self.style.is_none() && self.width.is_none() && self.color.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NumberFormat {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decimals: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub separator: Option<bool>,
}

impl NumberFormat {
    pub fn is_empty(&self) -> bool {
        self.decimals.is_none() && self.separator.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CellStyle {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strikethrough: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bg_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_top: Option<BorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_right: Option<BorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_bottom: Option<BorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_left: Option<BorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number_format: Option<NumberFormat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub colspan: Option<i64>,
}

impl CellStyle {
    pub fn is_empty(&self) -> bool {
        self.bold.unwrap_or(false) == false
            && self.italic.unwrap_or(false) == false
            && self.strikethrough.unwrap_or(false) == false
            && self.text_color.is_none()
            && self.bg_color.is_none()
            && self.border_top.as_ref().map_or(true, |b| b.is_empty())
            && self.border_right.as_ref().map_or(true, |b| b.is_empty())
            && self.border_bottom.as_ref().map_or(true, |b| b.is_empty())
            && self.border_left.as_ref().map_or(true, |b| b.is_empty())
            && self.number_format.as_ref().map_or(true, |n| n.is_empty())
            && self.date_format.is_none()
            && self.text_align.is_none()
            && self.link_url.is_none()
            && self.colspan.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellStyleEdit {
    pub col: i64,
    pub row: i64,
    pub style: CellStyle,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellEdit {
    pub col: i64,
    pub row: i64,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellRef {
    pub col: i64,
    pub row: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetView {
    pub id: String,
    pub sheet_id: String,
    pub name: String,
    pub config_json: String,
    pub sort_order: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: i64,
    pub sheet_id: String,
    pub action_type: String,
    pub undo_data: String,
    pub redo_data: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub rows_imported: usize,
    pub cols_created: usize,
}

/// Excel import options. A workbook imports as N sheets (one per workbook
/// sheet), so — unlike CSV — there is no target `sheet_id`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExcelImportOptions {
    /// Workbook sheet indices to import; `None` = all.
    #[serde(default)]
    pub sheets: Option<Vec<usize>>,
    #[serde(default = "default_true")]
    pub include_merges: bool,
}

impl Default for ExcelImportOptions {
    fn default() -> Self {
        Self {
            sheets: None,
            include_merges: true,
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExcelImportResult {
    pub sheets_imported: usize,
    pub rows_imported: usize,
    pub cols_created: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub formulas: bool,
    pub undo: bool,
    pub redo: bool,
    pub views: bool,
    pub cell_styles: bool,
    pub multi_sheet: bool,
}
