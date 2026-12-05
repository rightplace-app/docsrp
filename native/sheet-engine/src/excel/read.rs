// Values reader: thin wrapper over calamine. Read-only by design; the
// presentation layer (styles, geometry, links) lives in presentation.rs.

use std::io::BufReader;
use std::path::Path;

use calamine::{open_workbook_auto, Data, Range, Reader, SheetVisible, Sheets};

use super::{check_not_encrypted, detect_format, parse_err, ExcelCell, SheetInfo};

pub struct OpenWorkbook {
    pub sheets: Sheets<BufReader<std::fs::File>>,
    pub format: String,
    pub info: Vec<SheetInfo>,
}

/// Open a workbook and read its sheet list. Does NOT parse any sheet —
/// calamine parses lazily per sheet (xlsx/xlsb), so listing a 50-sheet
/// workbook stays cheap.
pub fn open(path: &Path) -> Result<OpenWorkbook, String> {
    let format = detect_format(path)?;
    check_not_encrypted(path, format)?;
    let sheets = open_workbook_auto(path).map_err(parse_err)?;
    let info = sheets
        .sheets_metadata()
        .iter()
        .enumerate()
        .map(|(index, m)| SheetInfo {
            index,
            name: m.name.clone(),
            hidden: !matches!(m.visible, SheetVisible::Visible),
        })
        .collect();
    Ok(OpenWorkbook {
        sheets,
        format: format.to_string(),
        info,
    })
}

pub struct SheetValues {
    pub range: Range<Data>,
    pub formulas: Option<Range<String>>,
    /// A1-anchored dimensions (leading empty rows/cols included).
    pub rows: u32,
    pub cols: u32,
}

pub fn load_sheet(wb: &mut OpenWorkbook, index: usize) -> Result<SheetValues, String> {
    let name = wb
        .info
        .get(index)
        .ok_or_else(|| format!("parse_error: sheet {index} out of range"))?
        .name
        .clone();
    let range = wb.sheets.worksheet_range(&name).map_err(parse_err)?;
    let formulas = wb.sheets.worksheet_formula(&name).ok();
    let (rows, cols) = match range.end() {
        Some((r, c)) => (r + 1, c + 1),
        None => (0, 0),
    };
    Ok(SheetValues {
        range,
        formulas,
        rows,
        cols,
    })
}

fn cell_from_data(data: Option<&Data>) -> ExcelCell {
    match data {
        None | Some(Data::Empty) => ExcelCell::empty(),
        Some(Data::String(s)) => ExcelCell {
            v: Some(serde_json::json!(s)),
            t: "s",
            ..ExcelCell::empty()
        },
        Some(Data::Float(f)) => ExcelCell {
            v: Some(serde_json::json!(f)),
            t: "n",
            ..ExcelCell::empty()
        },
        Some(Data::Int(i)) => ExcelCell {
            v: Some(serde_json::json!(i)),
            t: "n",
            ..ExcelCell::empty()
        },
        Some(Data::Bool(b)) => ExcelCell {
            v: Some(serde_json::json!(b)),
            t: "b",
            ..ExcelCell::empty()
        },
        // The raw serial stays in `v`; `d` carries the converted ISO string.
        Some(Data::DateTime(dt)) => ExcelCell {
            v: Some(serde_json::json!(dt.as_f64())),
            t: "d",
            d: dt
                .as_datetime()
                .map(|nd| nd.format("%Y-%m-%dT%H:%M:%S").to_string()),
            ..ExcelCell::empty()
        },
        Some(Data::DateTimeIso(s)) => ExcelCell {
            v: Some(serde_json::json!(s)),
            t: "d",
            d: Some(s.clone()),
            ..ExcelCell::empty()
        },
        Some(Data::DurationIso(s)) => ExcelCell {
            v: Some(serde_json::json!(s)),
            t: "s",
            ..ExcelCell::empty()
        },
        Some(Data::Error(e)) => ExcelCell {
            v: Some(serde_json::json!(format!("{e}"))),
            t: "e",
            ..ExcelCell::empty()
        },
    }
}

/// Dense window of absolute rows `[start_row, end_row)` × all columns.
/// `style_of(row, col)` comes from the presentation layer (None = no style).
pub fn window(
    sv: &SheetValues,
    start_row: u32,
    end_row: u32,
    style_of: impl Fn(u32, u32) -> Option<u32>,
) -> Vec<Vec<ExcelCell>> {
    let end = end_row.min(sv.rows);
    (start_row..end)
        .map(|r| {
            (0..sv.cols)
                .map(|c| {
                    let mut cell = cell_from_data(sv.range.get_value((r, c)));
                    if let Some(fr) = &sv.formulas {
                        if let Some(f) = fr.get_value((r, c)) {
                            if !f.is_empty() {
                                cell.f = Some(f.clone());
                            }
                        }
                    }
                    cell.s = style_of(r, c);
                    cell
                })
                .collect()
        })
        .collect()
}
