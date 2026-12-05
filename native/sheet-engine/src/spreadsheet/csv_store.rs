use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use super::types::*;

// ── meta.json types ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvMeta {
    pub sheets: Vec<CsvSheetMeta>,
    pub col_widths: HashMap<String, HashMap<String, i64>>,
    pub sheet_order: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvSheetMeta {
    pub id: String,
    pub name: String,
    pub file_name: String,
}

// ── meta.json I/O ───────────────────────────────────────────────────────

fn meta_path(folder: &Path) -> PathBuf {
    folder.join("meta.json")
}

fn read_meta(folder: &Path) -> Result<CsvMeta, String> {
    let path = meta_path(folder);
    let data = std::fs::read_to_string(&path).map_err(|e| format!("read meta.json: {e}"))?;
    serde_json::from_str(&data).map_err(|e| format!("parse meta.json: {e}"))
}

fn write_meta(folder: &Path, meta: &CsvMeta) -> Result<(), String> {
    let path = meta_path(folder);
    let data =
        serde_json::to_string_pretty(meta).map_err(|e| format!("serialize meta.json: {e}"))?;
    std::fs::write(&path, data).map_err(|e| format!("write meta.json: {e}"))
}

fn write_meta_new(folder: &Path, meta: &CsvMeta) -> Result<(), String> {
    let path = meta_path(folder);
    let data = serde_json::to_vec_pretty(meta).map_err(|e| format!("serialize meta.json: {e}"))?;
    let temporary = folder.join(format!(".meta-{}.tmp", new_id()));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|e| format!("create meta temporary: {e}"))?;
    use std::io::Write;
    file.write_all(&data)
        .map_err(|e| format!("write meta temporary: {e}"))?;
    file.sync_all()
        .map_err(|e| format!("sync meta temporary: {e}"))?;
    drop(file);
    let published = std::fs::hard_link(&temporary, &path)
        .map_err(|e| format!("publish meta.json without replacement: {e}"));
    let cleanup = std::fs::remove_file(&temporary);
    published?;
    cleanup.map_err(|e| format!("remove meta temporary: {e}"))?;
    Ok(())
}

fn find_sheet<'a>(meta: &'a CsvMeta, sheet_id: &str) -> Result<&'a CsvSheetMeta, String> {
    meta.sheets
        .iter()
        .find(|s| s.id == sheet_id)
        .ok_or_else(|| format!("Sheet {} not found", sheet_id))
}

// ── CSV raw I/O ─────────────────────────────────────────────────────────

fn read_csv_raw(path: &Path) -> Result<Vec<Vec<String>>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(false)
        .from_path(path)
        .map_err(|e| format!("csv open: {e}"))?;
    let mut rows = Vec::new();
    for result in rdr.records() {
        let record = result.map_err(|e| format!("csv read: {e}"))?;
        rows.push(record.iter().map(|f| f.to_string()).collect());
    }
    Ok(rows)
}

fn write_csv_raw(path: &Path, data: &[Vec<String>]) -> Result<(), String> {
    let mut wtr = csv::WriterBuilder::new()
        .from_path(path)
        .map_err(|e| format!("csv create: {e}"))?;
    for row in data {
        wtr.write_record(row)
            .map_err(|e| format!("csv write: {e}"))?;
    }
    wtr.flush().map_err(|e| format!("csv flush: {e}"))?;
    Ok(())
}

fn ensure_capacity(data: &mut Vec<Vec<String>>, col: usize, row: usize) {
    while data.len() <= row {
        data.push(Vec::new());
    }
    for r in data.iter_mut() {
        while r.len() <= col {
            r.push(String::new());
        }
    }
}

fn csv_dimensions(path: &Path) -> Result<(i64, i64), String> {
    if !path.exists() {
        return Ok((26, 100));
    }
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(false)
        .from_path(path)
        .map_err(|e| format!("csv open: {e}"))?;
    let mut max_cols: i64 = 0;
    let mut row_count: i64 = 0;
    for result in rdr.records() {
        let record = result.map_err(|e| format!("csv read: {e}"))?;
        max_cols = max_cols.max(record.len() as i64);
        row_count += 1;
    }
    Ok((max_cols.max(26), row_count.max(100)))
}

// ── Resource lifecycle ──────────────────────────────────────────────────

/// Create a new CSV resource folder with empty "Sheet 1.csv" and meta.json.
pub fn create_csv_resource(folder: &Path, _title: &str) -> Result<CsvMeta, String> {
    std::fs::create_dir_all(folder).map_err(|e| format!("mkdir: {e}"))?;
    let sheet_id = new_id();
    let file_name = "Sheet 1.csv".to_string();
    let mut sheet_file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(folder.join(&file_name))
        .map_err(|e| format!("create default csv without replacement: {e}"))?;
    use std::io::Write;
    sheet_file
        .flush()
        .map_err(|e| format!("flush default csv: {e}"))?;
    let meta = CsvMeta {
        sheets: vec![CsvSheetMeta {
            id: sheet_id.clone(),
            name: "Sheet 1".into(),
            file_name,
        }],
        col_widths: HashMap::new(),
        sheet_order: vec![sheet_id],
    };
    write_meta_new(folder, &meta)?;
    Ok(meta)
}

/// Initialize a CSV resource without replacing retained files. An interrupted
/// fresh initialization may leave only the empty default CSV; adopt that file
/// by publishing metadata around it.
pub fn ensure_csv_resource(folder: &Path, title: &str) -> Result<CsvMeta, String> {
    if folder.join("meta.json").exists() {
        return open_csv_resource(folder);
    }
    if !folder.exists() {
        return create_csv_resource(folder, title);
    }
    let mut entries = std::fs::read_dir(folder)
        .map_err(|e| format!("inspect CSV folder: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("inspect CSV folder: {e}"))?;
    entries.sort_by_key(|entry| entry.file_name());
    if entries.is_empty() {
        return create_csv_resource(folder, title);
    }
    if entries.len() == 1 && entries[0].file_name() == "Sheet 1.csv" {
        let file_type = entries[0]
            .file_type()
            .map_err(|e| format!("inspect default CSV: {e}"))?;
        let metadata = entries[0]
            .metadata()
            .map_err(|e| format!("inspect default CSV: {e}"))?;
        if file_type.is_file() && metadata.len() == 0 {
            let sheet_id = new_id();
            let meta = CsvMeta {
                sheets: vec![CsvSheetMeta {
                    id: sheet_id.clone(),
                    name: "Sheet 1".into(),
                    file_name: "Sheet 1.csv".into(),
                }],
                col_widths: HashMap::new(),
                sheet_order: vec![sheet_id],
            };
            write_meta_new(folder, &meta)?;
            return Ok(meta);
        }
    }
    Err(
        "CSV folder has retained files but no valid meta.json; refusing to replace or reseed it"
            .into(),
    )
}

/// Open an existing CSV resource, return meta.
pub fn open_csv_resource(folder: &Path) -> Result<CsvMeta, String> {
    read_meta(folder)
}

/// List sheets from meta.json, returning store::Sheet-compatible structs.
pub fn list_csv_sheets(folder: &Path) -> Result<Vec<Sheet>, String> {
    let meta = read_meta(folder)?;
    let now = now_ms();
    Ok(meta
        .sheet_order
        .iter()
        .enumerate()
        .filter_map(|(i, id)| {
            let s = meta.sheets.iter().find(|s| s.id == *id)?;
            let csv_path = folder.join(&s.file_name);
            let (col_count, row_count) = csv_dimensions(&csv_path).unwrap_or((26, 100));
            Some(Sheet {
                id: s.id.clone(),
                name: s.name.clone(),
                sort_order: i as i64,
                col_count,
                row_count,
                created_at: now,
                updated_at: now,
            })
        })
        .collect())
}

// ── Sheet CRUD ──────────────────────────────────────────────────────────

pub fn create_csv_sheet(folder: &Path, name: &str) -> Result<Sheet, String> {
    let mut meta = read_meta(folder)?;
    let sheet_id = new_id();
    let file_name = format!("{}.csv", name);
    std::fs::write(folder.join(&file_name), "").map_err(|e| format!("write: {e}"))?;
    let sort_order = meta.sheets.len() as i64;
    meta.sheets.push(CsvSheetMeta {
        id: sheet_id.clone(),
        name: name.to_string(),
        file_name,
    });
    meta.sheet_order.push(sheet_id.clone());
    write_meta(folder, &meta)?;
    let now = now_ms();
    Ok(Sheet {
        id: sheet_id,
        name: name.to_string(),
        sort_order,
        col_count: 26,
        row_count: 100,
        created_at: now,
        updated_at: now,
    })
}

pub fn rename_csv_sheet(folder: &Path, sheet_id: &str, name: &str) -> Result<(), String> {
    let mut meta = read_meta(folder)?;
    let sheet = meta
        .sheets
        .iter_mut()
        .find(|s| s.id == sheet_id)
        .ok_or_else(|| format!("Sheet {} not found", sheet_id))?;
    let old_file = folder.join(&sheet.file_name);
    let new_file_name = format!("{}.csv", name);
    let new_file = folder.join(&new_file_name);
    if old_file.exists() {
        std::fs::rename(&old_file, &new_file).map_err(|e| format!("rename: {e}"))?;
    }
    sheet.name = name.to_string();
    sheet.file_name = new_file_name;
    write_meta(folder, &meta)
}

pub fn delete_csv_sheet(folder: &Path, sheet_id: &str) -> Result<(), String> {
    let mut meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?.clone();
    let csv_path = folder.join(&sheet.file_name);
    if csv_path.exists() {
        std::fs::remove_file(&csv_path).map_err(|e| format!("delete: {e}"))?;
    }
    meta.sheets.retain(|s| s.id != sheet_id);
    meta.sheet_order.retain(|id| id != sheet_id);
    meta.col_widths.remove(sheet_id);
    write_meta(folder, &meta)
}

// ── Grid read ───────────────────────────────────────────────────────────

/// Read CSV file and return GridData (same shape as spreadsheet grid).
pub fn get_csv_grid(folder: &Path, sheet_id: &str) -> Result<GridData, String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let csv_path = folder.join(&sheet.file_name);

    let mut rows: Vec<GridRow> = Vec::new();
    let mut max_cols: i64 = 0;

    if csv_path.exists() {
        let mut rdr = csv::ReaderBuilder::new()
            .has_headers(false)
            .from_path(&csv_path)
            .map_err(|e| format!("csv open: {e}"))?;

        for (row_idx, result) in rdr.records().enumerate() {
            let record = result.map_err(|e| format!("csv read: {e}"))?;
            max_cols = max_cols.max(record.len() as i64);
            let mut cells = HashMap::new();
            for (col_idx, field) in record.iter().enumerate() {
                if !field.is_empty() {
                    let col_key = col_to_letter(col_idx as i64);
                    cells.insert(
                        col_key,
                        CellValue {
                            raw: field.to_string(),
                            display: field.to_string(),
                        },
                    );
                }
            }
            rows.push(GridRow {
                row_index: row_idx as i64,
                cells,
            });
        }
    }

    let col_count = max_cols.max(26);
    let row_count = (rows.len() as i64).max(100);

    let widths: Vec<Option<i64>> = (0..col_count)
        .map(|i| {
            meta.col_widths
                .get(sheet_id)
                .and_then(|m| m.get(&i.to_string()))
                .copied()
        })
        .collect();

    Ok(GridData {
        rows,
        col_widths: widths,
        col_count,
        row_count,
        cell_styles: std::collections::HashMap::new(),
    })
}

// ── Cell read ────────────────────────────────────────────────────────────

/// Return all non-empty cells as (col, row, value) tuples.
pub fn get_csv_cells(folder: &Path, sheet_id: &str) -> Result<Vec<(i64, i64, String)>, String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let csv_path = folder.join(&sheet.file_name);
    let data = read_csv_raw(&csv_path)?;
    let mut cells = Vec::new();
    for (row_idx, row) in data.iter().enumerate() {
        for (col_idx, val) in row.iter().enumerate() {
            if !val.is_empty() {
                cells.push((col_idx as i64, row_idx as i64, val.clone()));
            }
        }
    }
    Ok(cells)
}

/// Return the value of a single cell, or None if empty / out of range.
pub fn get_csv_cell(
    folder: &Path,
    sheet_id: &str,
    col: i64,
    row: i64,
) -> Result<Option<String>, String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let csv_path = folder.join(&sheet.file_name);
    let data = read_csv_raw(&csv_path)?;
    let r = row as usize;
    let c = col as usize;
    if r < data.len() && c < data[r].len() && !data[r][c].is_empty() {
        Ok(Some(data[r][c].clone()))
    } else {
        Ok(None)
    }
}

// ── Cell mutations (read-modify-write) ──────────────────────────────────

pub fn set_csv_cell(
    folder: &Path,
    sheet_id: &str,
    col: i64,
    row: i64,
    value: &str,
) -> Result<(), String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let csv_path = folder.join(&sheet.file_name);
    let mut data = read_csv_raw(&csv_path)?;
    ensure_capacity(&mut data, col as usize, row as usize);
    data[row as usize][col as usize] = value.to_string();
    write_csv_raw(&csv_path, &data)
}

pub fn set_csv_cells_batch(
    folder: &Path,
    sheet_id: &str,
    edits: &[CellEdit],
) -> Result<(), String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let csv_path = folder.join(&sheet.file_name);
    let mut data = read_csv_raw(&csv_path)?;
    for edit in edits {
        ensure_capacity(&mut data, edit.col as usize, edit.row as usize);
        data[edit.row as usize][edit.col as usize] = edit.value.clone();
    }
    write_csv_raw(&csv_path, &data)
}

pub fn clear_csv_cells(folder: &Path, sheet_id: &str, cells: &[CellRef]) -> Result<(), String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let csv_path = folder.join(&sheet.file_name);
    let mut data = read_csv_raw(&csv_path)?;
    for cell in cells {
        let (c, r) = (cell.col as usize, cell.row as usize);
        if r < data.len() && c < data[r].len() {
            data[r][c] = String::new();
        }
    }
    write_csv_raw(&csv_path, &data)
}

// ── Column widths ───────────────────────────────────────────────────────

pub fn set_csv_col_width(
    folder: &Path,
    sheet_id: &str,
    col: i64,
    width: i64,
) -> Result<(), String> {
    let mut meta = read_meta(folder)?;
    meta.col_widths
        .entry(sheet_id.to_string())
        .or_default()
        .insert(col.to_string(), width);
    write_meta(folder, &meta)
}

// ── Structural mutations ────────────────────────────────────────────────

pub fn insert_csv_rows(
    folder: &Path,
    sheet_id: &str,
    at_row: i64,
    count: i64,
) -> Result<(), String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let csv_path = folder.join(&sheet.file_name);
    let mut data = read_csv_raw(&csv_path)?;
    let max_cols = data.iter().map(|r| r.len()).max().unwrap_or(0);
    let at = (at_row as usize).min(data.len());
    for _ in 0..count {
        data.insert(at, vec![String::new(); max_cols]);
    }
    write_csv_raw(&csv_path, &data)
}

pub fn delete_csv_rows(
    folder: &Path,
    sheet_id: &str,
    from_row: i64,
    count: i64,
) -> Result<(), String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let csv_path = folder.join(&sheet.file_name);
    let mut data = read_csv_raw(&csv_path)?;
    let from = from_row as usize;
    let end = (from + count as usize).min(data.len());
    if from < data.len() {
        data.drain(from..end);
    }
    write_csv_raw(&csv_path, &data)
}

pub fn insert_csv_cols(
    folder: &Path,
    sheet_id: &str,
    at_col: i64,
    count: i64,
) -> Result<(), String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let csv_path = folder.join(&sheet.file_name);
    let mut data = read_csv_raw(&csv_path)?;
    let at = at_col as usize;
    for row in &mut data {
        let pos = at.min(row.len());
        for _ in 0..count {
            row.insert(pos, String::new());
        }
    }
    write_csv_raw(&csv_path, &data)
}

pub fn delete_csv_cols(
    folder: &Path,
    sheet_id: &str,
    from_col: i64,
    count: i64,
) -> Result<(), String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let csv_path = folder.join(&sheet.file_name);
    let mut data = read_csv_raw(&csv_path)?;
    let from = from_col as usize;
    let cnt = count as usize;
    for row in &mut data {
        let end = (from + cnt).min(row.len());
        if from < row.len() {
            row.drain(from..end);
        }
    }
    write_csv_raw(&csv_path, &data)
}

// ── Import / Export ─────────────────────────────────────────────────────

/// Import an external CSV file as a new sheet.
pub fn import_csv_file(folder: &Path, src_path: &str, sheet_name: &str) -> Result<Sheet, String> {
    let mut meta = read_meta(folder)?;
    let sheet_id = new_id();
    let file_name = format!("{}.csv", sheet_name);
    let dest = folder.join(&file_name);
    std::fs::copy(src_path, &dest).map_err(|e| format!("copy: {e}"))?;
    let sort_order = meta.sheets.len() as i64;
    meta.sheets.push(CsvSheetMeta {
        id: sheet_id.clone(),
        name: sheet_name.to_string(),
        file_name,
    });
    meta.sheet_order.push(sheet_id.clone());
    write_meta(folder, &meta)?;
    let (col_count, row_count) = csv_dimensions(&dest)?;
    let now = now_ms();
    Ok(Sheet {
        id: sheet_id,
        name: sheet_name.to_string(),
        sort_order,
        col_count,
        row_count,
        created_at: now,
        updated_at: now,
    })
}

/// Import an external CSV file INTO an existing sheet (overwrite its content).
pub fn import_csv_into_sheet(
    folder: &Path,
    sheet_id: &str,
    src_path: &str,
    _has_header: bool,
) -> Result<ImportResult, String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let dest = folder.join(&sheet.file_name);

    // Read the source CSV
    let src = std::path::Path::new(src_path);
    let data = read_csv_raw(src)?;
    let rows_imported = data.len();
    let cols_created = data.iter().map(|r| r.len()).max().unwrap_or(0);

    // Overwrite the sheet's CSV file
    write_csv_raw(&dest, &data)?;

    Ok(ImportResult {
        rows_imported,
        cols_created,
    })
}

/// Export a sheet's CSV to a destination path.
pub fn export_csv_sheet(folder: &Path, sheet_id: &str, dest_path: &str) -> Result<(), String> {
    let meta = read_meta(folder)?;
    let sheet = find_sheet(&meta, sheet_id)?;
    let src = folder.join(&sheet.file_name);
    std::fs::copy(&src, dest_path).map_err(|e| format!("copy: {e}"))?;
    Ok(())
}

/// Resize grid — no-op for CSV (dimensions are implicit from file content).
pub fn resize_csv_grid(
    folder: &Path,
    _sheet_id: &str,
    _col_count: i64,
    _row_count: i64,
) -> Result<(), String> {
    if !folder.exists() {
        return Err("CSV resource folder not found".into());
    }
    Ok(())
}

#[cfg(test)]
mod initialization_tests {
    use super::*;

    #[test]
    fn adopts_only_lone_empty_default_csv_without_replacing_it() {
        let folder = tempfile::tempdir().expect("temporary folder");
        let default_csv = folder.path().join("Sheet 1.csv");
        std::fs::write(&default_csv, "").expect("interrupted empty default");

        let meta = ensure_csv_resource(folder.path(), "Ignored title").expect("adopt default");

        assert_eq!(meta.sheets.len(), 1);
        assert_eq!(meta.sheets[0].file_name, "Sheet 1.csv");
        assert_eq!(
            std::fs::metadata(default_csv).expect("retained file").len(),
            0
        );
        assert_eq!(
            open_csv_resource(folder.path())
                .expect("published metadata")
                .sheet_order,
            meta.sheet_order
        );
    }

    #[test]
    fn refuses_retained_nonempty_folder_without_metadata() {
        let folder = tempfile::tempdir().expect("temporary folder");
        let retained = folder.path().join("Sheet 1.csv");
        std::fs::write(&retained, "retained data\n").expect("retained csv");

        let error = ensure_csv_resource(folder.path(), "Must not replace")
            .expect_err("refuse ambiguous folder");

        assert!(error.contains("refusing to replace"));
        assert_eq!(
            std::fs::read_to_string(retained).expect("preserved source"),
            "retained data\n"
        );
        assert!(!folder.path().join("meta.json").exists());
    }
}
