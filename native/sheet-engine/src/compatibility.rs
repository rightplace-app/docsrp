use crate::spreadsheet::engine::SheetEngine;
use crate::spreadsheet::types::{col_to_letter, letter_to_col, CellEdit, CellStyle, CellStyleEdit, GridData};
use serde_json::{json, Value as JsonValue};
fn required_str<'a>(args: &'a JsonValue, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("Missing required argument: {}", key))
}

fn optional_str<'a>(args: &'a JsonValue, key: &str) -> Option<&'a str> {
    args.get(key).and_then(|v| v.as_str())
}

fn required_str_any<'a>(args: &'a JsonValue, keys: &[&str]) -> Result<&'a str, String> {
    for key in keys {
        if let Some(s) = args.get(*key).and_then(|v| v.as_str()) {
            return Ok(s);
        }
    }
    Err(format!(
        "Missing required argument: {}",
        keys.first().copied().unwrap_or("?")
    ))
}

const RESOURCE_ID_KEYS: &[&str] = &["resourceId", "resource_id"];
const SHEET_ID_KEYS: &[&str] = &["sheetId", "sheet_id"];

fn parse_cell_ref(cell: &str) -> Result<(i64, i64), String> {
    let cell = cell.trim().to_uppercase();
    let split_pos = cell
        .find(|c: char| c.is_ascii_digit())
        .ok_or_else(|| format!("Invalid cell reference: {}", cell))?;
    let (letters, digits) = cell.split_at(split_pos);
    if letters.is_empty() || digits.is_empty() {
        return Err(format!("Invalid cell reference: {}", cell));
    }
    let col = letter_to_col(letters)
        .ok_or_else(|| format!("Invalid column in cell reference: {}", cell))?;
    let row: i64 = digits
        .parse::<i64>()
        .map_err(|_| format!("Invalid row in cell reference: {}", cell))?
        - 1; // A1 is row 0 internally
    if row < 0 {
        return Err(format!("Row must be >= 1 in cell reference: {}", cell));
    }
    Ok((col, row))
}

fn parse_range(range: &str, max_col: i64, max_row: i64) -> Result<(i64, i64, i64, i64), String> {
    let parts: Vec<&str> = range.split(':').collect();
    if parts.len() != 2 {
        return Err(format!("Invalid range: {}", range));
    }
    let (start, end) = (
        parts[0].trim().to_uppercase(),
        parts[1].trim().to_uppercase(),
    );

    // Pure row range: "3:5"
    let is_row_range =
        start.chars().all(|c| c.is_ascii_digit()) && end.chars().all(|c| c.is_ascii_digit());
    if is_row_range {
        let r1: i64 = start
            .parse::<i64>()
            .map_err(|_| format!("Invalid range: {}", range))?
            - 1;
        let r2: i64 = end
            .parse::<i64>()
            .map_err(|_| format!("Invalid range: {}", range))?
            - 1;
        if r1 < 0 || r2 < 0 {
            return Err(format!("Row numbers must be >= 1 in range: {}", range));
        }
        return Ok((0, r1, max_col - 1, r2));
    }

    // Pure column range: "B:B" or "A:C"
    let is_col_range = start.chars().all(|c| c.is_ascii_uppercase())
        && end.chars().all(|c| c.is_ascii_uppercase());
    if is_col_range {
        let c1 = letter_to_col(&start).ok_or_else(|| format!("Invalid range: {}", range))?;
        let c2 = letter_to_col(&end).ok_or_else(|| format!("Invalid range: {}", range))?;
        return Ok((c1, 0, c2, max_row - 1));
    }

    // Cell range: "A1:C10"
    let (c1, r1) = parse_cell_ref(&start)?;
    let (c2, r2) = parse_cell_ref(&end)?;
    Ok((c1, r1, c2, r2))
}

fn required_i64(args: &JsonValue, key: &str) -> Result<i64, String> {
    args.get(key)
        .and_then(|v| v.as_i64())
        .ok_or_else(|| format!("Missing required argument: {}", key))
}

fn spreadsheet_list_sheets(
    engine: &mut dyn SheetEngine,
    args: &JsonValue,
) -> Result<JsonValue, String> {
    let resource_id = required_str_any(args, RESOURCE_ID_KEYS)?;
    let sheets = engine.list_sheets()?;
    serde_json::to_value(&sheets).map_err(|e| e.to_string())
}

fn spreadsheet_get_grid(
    engine: &mut dyn SheetEngine,
    args: &JsonValue,
) -> Result<JsonValue, String> {
    let resource_id = required_str_any(args, RESOURCE_ID_KEYS)?;
    let sheet_id = required_str_any(args, SHEET_ID_KEYS)?;
    let range_str = optional_str(args, "range");
    let grid = engine.get_grid(sheet_id)?;

    // Destructure to avoid partial-move
    let GridData {
        rows: grid_rows,
        col_widths,
        col_count,
        row_count,
        cell_styles,
    } = grid;

    // Apply range filter if provided
    let rows = if let Some(range) = range_str {
        let (c1, r1, c2, r2) = parse_range(range, col_count, row_count)?;
        grid_rows
            .into_iter()
            .filter(|row| row.row_index >= r1 && row.row_index <= r2)
            .map(|mut row| {
                row.cells.retain(|col_letter, _| {
                    if let Some(c) = letter_to_col(col_letter) {
                        c >= c1 && c <= c2
                    } else {
                        false
                    }
                });
                row
            })
            .collect::<Vec<_>>()
    } else {
        grid_rows
    };

    // Convert col_widths from Vec<Option<i64>> to { "A": width, ... }
    let col_widths_map: serde_json::Map<String, JsonValue> = col_widths
        .iter()
        .enumerate()
        .filter_map(|(i, w)| w.map(|width| (col_to_letter(i as i64), json!(width))))
        .collect();

    // Inline styles into rows
    let rows_json: Vec<JsonValue> = rows
        .iter()
        .map(|row| {
            let cells: serde_json::Map<String, JsonValue> = row
                .cells
                .iter()
                .map(|(col_letter, cv)| {
                    let col_idx = letter_to_col(col_letter).unwrap_or(0);
                    let style_key = format!("{}:{}", col_idx, row.row_index);
                    let mut cell_json = json!({
                        "value": cv.raw,
                        "display": cv.display,
                    });
                    if let Some(style) = cell_styles.get(&style_key) {
                        cell_json["style"] = serde_json::to_value(style).unwrap_or_default();
                    }
                    (col_letter.clone(), cell_json)
                })
                .collect();
            json!({
                "rowIndex": row.row_index,
                "cells": cells,
            })
        })
        .collect();

    Ok(json!({
        "rows": rows_json,
        "colWidths": col_widths_map,
        "colCount": col_count,
        "rowCount": row_count,
    }))
}

fn spreadsheet_create_sheet(
    engine: &mut dyn SheetEngine,
    args: &JsonValue,
) -> Result<JsonValue, String> {
    let resource_id = required_str_any(args, RESOURCE_ID_KEYS)?;
    let name = required_str(args, "name")?;
    let sheet = engine.create_sheet(name)?;

    if let Some(col_count) = args.get("colCount").and_then(|v| v.as_i64()) {
        let row_count = args.get("rowCount").and_then(|v| v.as_i64()).unwrap_or(100);
        engine.resize_grid(&sheet.id, col_count, row_count)?;
    } else if let Some(row_count) = args.get("rowCount").and_then(|v| v.as_i64()) {
        engine.resize_grid(&sheet.id, 26, row_count)?;
    }

    serde_json::to_value(&sheet).map_err(|e| e.to_string())
}

fn spreadsheet_rename_sheet(
    engine: &mut dyn SheetEngine,
    args: &JsonValue,
) -> Result<JsonValue, String> {
    let resource_id = required_str_any(args, RESOURCE_ID_KEYS)?;
    let sheet_id = required_str_any(args, SHEET_ID_KEYS)?;
    let name = required_str(args, "name")?;
    engine.rename_sheet(sheet_id, name)?;
    Ok(json!({ "ok": true }))
}

fn spreadsheet_delete_sheet(
    engine: &mut dyn SheetEngine,
    args: &JsonValue,
) -> Result<JsonValue, String> {
    let resource_id = required_str_any(args, RESOURCE_ID_KEYS)?;
    let sheet_id = required_str_any(args, SHEET_ID_KEYS)?;

    let sheets = engine.list_sheets()?;
    if sheets.len() <= 1 {
        return Err("Cannot delete the only remaining sheet".into());
    }

    engine.delete_sheet(sheet_id)?;
    Ok(json!({ "ok": true }))
}

fn spreadsheet_set_cells(
    engine: &mut dyn SheetEngine,
    args: &JsonValue,
) -> Result<JsonValue, String> {
    let resource_id = required_str_any(args, RESOURCE_ID_KEYS)?;
    let sheet_id = required_str_any(args, SHEET_ID_KEYS)?;
    let cells = args
        .get("cells")
        .and_then(|v| v.as_array())
        .ok_or("Missing required argument: cells")?;


    let mut value_edits: Vec<CellEdit> = Vec::new();
    let mut style_edits: Vec<CellStyleEdit> = Vec::new();

    for entry in cells {
        let cell_ref = entry
            .get("cell")
            .and_then(|v| v.as_str())
            .ok_or("Each cell entry must have a 'cell' field")?;
        let (col, row) = parse_cell_ref(cell_ref)?;

        if let Some(value) = entry.get("value").and_then(|v| v.as_str()) {
            value_edits.push(CellEdit {
                col,
                row,
                value: value.to_string(),
            });
        }

        if let Some(style_val) = entry.get("style") {
            let style: CellStyle = serde_json::from_value(style_val.clone())
                .map_err(|e| format!("Invalid style: {}", e))?;
            style_edits.push(CellStyleEdit { col, row, style });
        }
    }

    let mut updated = 0;
    if !value_edits.is_empty() {
        engine.set_cells_batch(sheet_id, &value_edits)?;
        updated += value_edits.len();
    }
    if !style_edits.is_empty() {
        engine.set_cells_style_batch(sheet_id, &style_edits)?;
        updated += style_edits.len();
    }

    Ok(json!({ "updated": updated }))
}

fn spreadsheet_batch_update(
    engine: &mut dyn SheetEngine,
    args: &JsonValue,
) -> Result<JsonValue, String> {
    let resource_id = required_str_any(args, RESOURCE_ID_KEYS)?;
    let sheet_id = required_str_any(args, SHEET_ID_KEYS)?;
    let operations = args
        .get("operations")
        .and_then(|v| v.as_array())
        .ok_or("Missing required argument: operations")?;


    let mut applied = 0;
    for op in operations {
        let op_type = op
            .get("op")
            .and_then(|v| v.as_str())
            .ok_or("Each operation must have an 'op' field")?;

        match op_type {
            "set_cells" => {
                let cells = op
                    .get("cells")
                    .and_then(|v| v.as_array())
                    .ok_or("set_cells op requires 'cells' array")?;
                let mut value_edits: Vec<CellEdit> = Vec::new();
                let mut style_edits: Vec<CellStyleEdit> = Vec::new();
                for entry in cells {
                    let cell_ref = entry
                        .get("cell")
                        .and_then(|v| v.as_str())
                        .ok_or("Each cell must have a 'cell' field")?;
                    let (col, row) = parse_cell_ref(cell_ref)?;
                    if let Some(value) = entry.get("value").and_then(|v| v.as_str()) {
                        value_edits.push(CellEdit {
                            col,
                            row,
                            value: value.to_string(),
                        });
                    }
                    if let Some(style_val) = entry.get("style") {
                        let style: CellStyle = serde_json::from_value(style_val.clone())
                            .map_err(|e| format!("Invalid style: {}", e))?;
                        style_edits.push(CellStyleEdit { col, row, style });
                    }
                }
                if !value_edits.is_empty() {
                    engine.set_cells_batch(sheet_id, &value_edits)?;
                }
                if !style_edits.is_empty() {
                    engine.set_cells_style_batch(sheet_id, &style_edits)?;
                }
            }
            "insert_rows" => {
                let at = required_i64(op, "at")?;
                let count = required_i64(op, "count")?;
                engine.insert_rows(sheet_id, at, count)?;
            }
            "delete_rows" => {
                let at = required_i64(op, "at")?;
                let count = required_i64(op, "count")?;
                engine.delete_rows(sheet_id, at, count)?;
            }
            "insert_cols" => {
                let at = required_i64(op, "at")?;
                let count = required_i64(op, "count")?;
                engine.insert_cols(sheet_id, at, count)?;
            }
            "delete_cols" => {
                let at = required_i64(op, "at")?;
                let count = required_i64(op, "count")?;
                engine.delete_cols(sheet_id, at, count)?;
            }
            "set_col_widths" => {
                let widths = op
                    .get("widths")
                    .and_then(|v| v.as_object())
                    .ok_or("set_col_widths op requires 'widths' object")?;
                for (col_letter, width_val) in widths {
                    let col = letter_to_col(&col_letter.to_uppercase())
                        .ok_or_else(|| format!("Invalid column: {}", col_letter))?;
                    let width = width_val
                        .as_i64()
                        .ok_or_else(|| format!("Invalid width for column {}", col_letter))?;
                    engine.set_col_width(sheet_id, col, width)?;
                }
            }
            _ => {
                return Err(format!("Unknown operation: {}", op_type));
            }
        }
        applied += 1;
    }

    Ok(json!({ "applied": applied }))
}

pub fn execute(engine: &mut dyn SheetEngine, operation: &str, args: &JsonValue) -> Result<JsonValue, String> {
    match operation {
        "listSheets" => spreadsheet_list_sheets(engine, args),
        "readGrid" => spreadsheet_get_grid(engine, args),
        "createSheet" => spreadsheet_create_sheet(engine, args),
        "renameSheet" => spreadsheet_rename_sheet(engine, args),
        "deleteSheet" => spreadsheet_delete_sheet(engine, args),
        "writeCells" => spreadsheet_set_cells(engine, args),
        "batchUpdate" => spreadsheet_batch_update(engine, args),
        _ => Err(format!("Unknown compatibility operation: {operation}")),
    }
}
