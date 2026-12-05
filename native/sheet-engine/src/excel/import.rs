// Workbook -> native edit batches. Pure translation: no DB access here, so
// the engine can drive both storage backends (SQLite and CSV/dual) with one
// code path.
//
// Value policy (docs/design/excel/spreadsheet-import-export.md §3):
//   formula cells import their CACHED VALUE, not the formula — the native
//   engine evaluates a small function set and would render `=VLOOKUP(...)`
//   as an error. Styles are imported for xlsx/xlsm only.

use std::collections::HashMap;
use std::path::Path;

use crate::spreadsheet::types::{CellEdit, CellStyle, CellStyleEdit};

use super::presentation::{self, SheetPresentation, StylesTable};
use super::read::{self, SheetValues};

pub struct ImportOptions {
    pub sheets: Option<Vec<usize>>,
    pub include_merges: bool,
}

pub struct ImportedSheet {
    pub name: String,
    pub row_count: i64,
    pub col_count: i64,
    pub cells: Vec<CellEdit>,
    pub styles: Vec<CellStyleEdit>,
    /// (col, px)
    pub col_widths: Vec<(i64, i64)>,
    /// (row, px)
    pub row_heights: Vec<(i64, i64)>,
}

/// Shortest round-trip decimal: 42.0 -> "42", 42.5 -> "42.5".
fn number_to_string(f: f64) -> String {
    if f.fract() == 0.0 && f.abs() < 1e15 {
        (f as i64).to_string()
    } else {
        f.to_string()
    }
}

fn cell_value(cell: &super::ExcelCell) -> Option<String> {
    match cell.t {
        "z" => None,
        "s" | "e" => cell.v.as_ref().and_then(|v| match v {
            serde_json::Value::String(s) => Some(s.clone()),
            other => Some(other.to_string()),
        }),
        "n" => cell
            .v
            .as_ref()
            .and_then(|v| v.as_f64())
            .map(number_to_string),
        "b" => cell.v.as_ref().and_then(|v| v.as_bool()).map(|b| {
            if b {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        }),
        "d" => cell.d.as_ref().map(|iso| {
            // Date-only cells lose the zero time component.
            iso.strip_suffix("T00:00:00")
                .map(|d| d.to_string())
                .unwrap_or_else(|| iso.replace('T', " "))
        }),
        _ => None,
    }
}

/// Merge presentation into one style per cell: base cellXf style, plus the
/// hyperlink target and horizontal-merge colspan.
fn build_style_map(
    pres: &SheetPresentation,
    table: &StylesTable,
    include_merges: bool,
) -> HashMap<(i64, i64), CellStyle> {
    let mut map: HashMap<(i64, i64), CellStyle> = HashMap::new();

    for ((row, col), sid) in &pres.style_map {
        if let Some(rs) = table.styles.get(*sid as usize) {
            map.insert((*col as i64, *row as i64), rs.style.clone());
        }
    }
    for link in &pres.hyperlinks {
        map.entry((link.c as i64, link.r as i64))
            .or_default()
            .link_url = Some(link.url.clone());
    }
    if include_merges {
        for m in &pres.merges {
            // The grid supports horizontal merges only; multi-row regions
            // degrade to their top-left value (already imported).
            if m.r0 == m.r1 && m.c1 > m.c0 {
                map.entry((m.c0 as i64, m.r0 as i64)).or_default().colspan =
                    Some((m.c1 - m.c0 + 1) as i64);
            }
        }
    }
    map
}

fn collect_cells(sv: &SheetValues) -> Vec<CellEdit> {
    let mut out = Vec::new();
    let rows = read::window(sv, 0, sv.rows, |_, _| None);
    for (r, row) in rows.iter().enumerate() {
        for (c, cell) in row.iter().enumerate() {
            if let Some(value) = cell_value(cell) {
                if !value.is_empty() {
                    out.push(CellEdit {
                        col: c as i64,
                        row: r as i64,
                        value,
                    });
                }
            }
        }
    }
    out
}

pub fn parse_for_import(path: &Path, opts: &ImportOptions) -> Result<Vec<ImportedSheet>, String> {
    let mut wb = read::open(path)?;
    let styled = presentation::is_xlsx_family(&wb.format);
    let table = if styled {
        Some(presentation::load_styles(path)?)
    } else {
        None
    };

    let indices: Vec<usize> = match &opts.sheets {
        Some(list) => list.clone(),
        None => (0..wb.info.len()).collect(),
    };

    let mut out = Vec::with_capacity(indices.len());
    for idx in indices {
        let name = wb
            .info
            .get(idx)
            .ok_or_else(|| format!("parse_error: sheet {idx} out of range"))?
            .name
            .clone();
        let sv = read::load_sheet(&mut wb, idx)?;
        let cells = collect_cells(&sv);
        let (mut row_count, mut col_count) = (sv.rows as i64, sv.cols as i64);

        let mut styles = Vec::new();
        let mut col_widths = Vec::new();
        let mut row_heights = Vec::new();

        if let Some(table) = &table {
            let pres = presentation::load_sheet_presentation(path, idx, table)?;
            row_count = row_count.max(pres.rows as i64);
            col_count = col_count.max(pres.cols as i64);
            for ((col, row), style) in build_style_map(&pres, table, opts.include_merges) {
                if !style.is_empty() {
                    styles.push(CellStyleEdit { col, row, style });
                }
            }
            col_widths = pres
                .col_widths
                .iter()
                .map(|w| (w.c as i64, w.width))
                .collect();
            row_heights = pres
                .row_heights
                .iter()
                .map(|h| (h.r as i64, h.height))
                .collect();
        }

        out.push(ImportedSheet {
            name,
            row_count,
            col_count,
            cells,
            styles,
            col_widths,
            row_heights,
        });
    }
    Ok(out)
}
