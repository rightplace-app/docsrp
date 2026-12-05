use std::collections::{HashMap, HashSet};

use super::traits::{DataBackend, TableMeta};
use super::types::*;

// ── SheetEngine trait (object-safe for Box<dyn SheetEngine>) ────────────

pub trait SheetEngine {
    fn capabilities(&self) -> Capabilities;

    // Sheet ops
    fn list_sheets(&self) -> Result<Vec<Sheet>, String>;
    fn create_sheet(&mut self, name: &str) -> Result<Sheet, String>;
    fn rename_sheet(&mut self, sheet_id: &str, name: &str) -> Result<(), String>;
    fn delete_sheet(&mut self, sheet_id: &str) -> Result<(), String>;

    // Grid (assembled from DataBackend + TableMeta)
    fn get_grid(&self, sheet_id: &str) -> Result<GridData, String>;

    // Cell ops (with undo)
    fn set_cell(&mut self, sheet_id: &str, col: i64, row: i64, value: &str) -> Result<(), String>;
    fn set_cells_batch(&mut self, sheet_id: &str, edits: &[CellEdit]) -> Result<(), String>;
    fn clear_cells(&mut self, sheet_id: &str, cells: &[CellRef]) -> Result<(), String>;

    // Structural ops
    fn resize_grid(&mut self, sheet_id: &str, col_count: i64, row_count: i64)
        -> Result<(), String>;
    fn set_col_width(&mut self, sheet_id: &str, col: i64, width: i64) -> Result<(), String>;
    fn insert_rows(&mut self, sheet_id: &str, at_row: i64, count: i64) -> Result<(), String>;
    fn delete_rows(&mut self, sheet_id: &str, from_row: i64, count: i64) -> Result<(), String>;
    fn insert_cols(&mut self, sheet_id: &str, at_col: i64, count: i64) -> Result<(), String>;
    fn delete_cols(&mut self, sheet_id: &str, from_col: i64, count: i64) -> Result<(), String>;

    // Styles
    fn set_cells_style_batch(
        &mut self,
        sheet_id: &str,
        edits: &[CellStyleEdit],
    ) -> Result<(), String>;

    // History
    fn undo(&mut self, sheet_id: &str) -> Result<bool, String>;
    fn redo(&mut self, sheet_id: &str) -> Result<bool, String>;

    // Views
    fn get_views(&self, sheet_id: &str) -> Result<Vec<SheetView>, String>;
    fn save_view(
        &mut self,
        sheet_id: &str,
        id: Option<&str>,
        name: &str,
        config_json: &str,
    ) -> Result<SheetView, String>;
    fn delete_view(&mut self, view_id: &str) -> Result<(), String>;

    // Import/Export
    fn import_csv(
        &mut self,
        sheet_id: &str,
        file_path: &str,
        has_header: bool,
    ) -> Result<ImportResult, String>;
    fn export_csv(&self, sheet_id: &str, file_path: &str) -> Result<(), String>;

    /// Import a workbook: one NEW sheet per workbook sheet (no target
    /// sheet_id, unlike CSV).
    fn import_excel(
        &mut self,
        file_path: &str,
        options: &ExcelImportOptions,
    ) -> Result<ExcelImportResult, String>;
    /// Export sheets to .xlsx. `sheet_ids = None` exports all, in sort order.
    fn export_excel(&self, sheet_ids: Option<&[String]>, file_path: &str) -> Result<(), String>;

    // Typed-columns schema (SQLite only)
    fn list_columns(&self, sheet_id: &str) -> Result<Vec<ColumnSchema>, String>;
    fn add_column(
        &mut self,
        sheet_id: &str,
        name: &str,
        field_type: &str,
        options: &serde_json::Value,
    ) -> Result<ColumnSchema, String>;
    fn update_column(
        &mut self,
        sheet_id: &str,
        field_id: &str,
        patch: &ColumnPatch,
    ) -> Result<ColumnSchema, String>;
    fn delete_column(&mut self, sheet_id: &str, field_id: &str) -> Result<(), String>;
    fn reorder_columns(
        &mut self,
        sheet_id: &str,
        ordered_field_ids: &[String],
    ) -> Result<(), String>;
}

// ── Spreadsheet compositor ──────────────────────────────────────────────

pub struct Spreadsheet<D: DataBackend, M: TableMeta> {
    data: D,
    meta: M,
    caps: Capabilities,
}

impl<D: DataBackend, M: TableMeta> Spreadsheet<D, M> {
    pub fn new(data: D, meta: M, caps: Capabilities) -> Self {
        Self { data, meta, caps }
    }
}

// ── SheetEngine implementation ──────────────────────────────────────────

impl<D: DataBackend, M: TableMeta> SheetEngine for Spreadsheet<D, M> {
    fn capabilities(&self) -> Capabilities {
        self.caps.clone()
    }

    // ── Sheet ops ───────────────────────────────────────────────────────

    fn list_sheets(&self) -> Result<Vec<Sheet>, String> {
        self.data.list_sheets()
    }

    fn create_sheet(&mut self, name: &str) -> Result<Sheet, String> {
        let sheet = self.data.create_sheet(name)?;
        self.meta.on_sheet_created(&sheet.id)?;
        Ok(sheet)
    }

    fn rename_sheet(&mut self, sheet_id: &str, name: &str) -> Result<(), String> {
        self.data.rename_sheet(sheet_id, name)
    }

    fn delete_sheet(&mut self, sheet_id: &str) -> Result<(), String> {
        self.meta.on_sheet_deleted(sheet_id)?;
        self.data.delete_sheet(sheet_id)
    }

    // ── Grid (assembled from DataBackend + TableMeta) ───────────────────

    fn get_grid(&self, sheet_id: &str) -> Result<GridData, String> {
        // 1. Find sheet to get dimensions
        let sheets = self.data.list_sheets()?;
        let sheet = sheets
            .iter()
            .find(|s| s.id == sheet_id)
            .ok_or_else(|| format!("Sheet {} not found", sheet_id))?;
        let col_count = sheet.col_count;
        let row_count = sheet.row_count;

        // 2. Fetch all raw cells
        let raw_cells = self.data.get_cells(sheet_id)?;

        // 3. Build cell map for formula resolution
        let cell_map: HashMap<(i64, i64), String> = raw_cells
            .iter()
            .map(|(c, r, v)| ((*c, *r), v.clone()))
            .collect();
        let resolve = |col: i64, row: i64| -> Option<String> { cell_map.get(&(col, row)).cloned() };
        let mut eval_cache: HashMap<(i64, i64), String> = HashMap::new();

        // 4. Group cells by row, evaluating formulas
        let mut row_map: HashMap<i64, HashMap<String, CellValue>> = HashMap::new();
        for (col, row_idx, value) in &raw_cells {
            let letter = col_to_letter(*col);
            let display = if value.starts_with('=') {
                let mut evaluating = HashSet::new();
                super::formula::evaluate(
                    &resolve,
                    value,
                    &mut evaluating,
                    &mut eval_cache,
                    *col,
                    *row_idx,
                )
            } else {
                value.clone()
            };
            row_map.entry(*row_idx).or_default().insert(
                letter,
                CellValue {
                    raw: value.clone(),
                    display,
                },
            );
        }

        // 5. Build sorted GridRow vec (only rows that have data)
        let mut rows: Vec<GridRow> = row_map
            .into_iter()
            .map(|(row_index, cells)| GridRow { row_index, cells })
            .collect();
        rows.sort_by_key(|r| r.row_index);

        // 6. Fetch column widths from meta
        let col_widths = self.meta.get_col_widths(sheet_id, col_count)?;

        // 7. Fetch cell styles from meta
        let cell_styles = self.meta.get_cell_styles(sheet_id)?;

        Ok(GridData {
            rows,
            col_widths,
            col_count,
            row_count,
            cell_styles,
        })
    }

    // ── Cell ops (with undo) ────────────────────────────────────────────

    fn set_cell(&mut self, sheet_id: &str, col: i64, row: i64, value: &str) -> Result<(), String> {
        // 1. Capture old value for undo
        let old_value = self.data.get_cell(sheet_id, col, row)?.unwrap_or_default();

        // 2. Build undo/redo JSON
        let undo_data = serde_json::json!({
            "type": "set_cell",
            "sheetId": sheet_id,
            "col": col,
            "row": row,
            "value": old_value,
        });
        let redo_data = serde_json::json!({
            "type": "set_cell",
            "sheetId": sheet_id,
            "col": col,
            "row": row,
            "value": value,
        });

        // 3. Push history
        self.meta.push_history(
            sheet_id,
            "set_cell",
            &undo_data.to_string(),
            &redo_data.to_string(),
        )?;

        // 4. Apply the edit
        self.data.set_cell(sheet_id, col, row, value)
    }

    fn set_cells_batch(&mut self, sheet_id: &str, edits: &[CellEdit]) -> Result<(), String> {
        // 1. Capture old values for each edit position
        let mut undo_cells = Vec::new();
        let mut redo_cells = Vec::new();
        for edit in edits {
            let old_value = self
                .data
                .get_cell(sheet_id, edit.col, edit.row)?
                .unwrap_or_default();
            undo_cells.push(serde_json::json!({
                "col": edit.col,
                "row": edit.row,
                "value": old_value,
            }));
            redo_cells.push(serde_json::json!({
                "col": edit.col,
                "row": edit.row,
                "value": edit.value,
            }));
        }

        // 2. Build undo/redo JSON
        let undo_data = serde_json::json!({
            "type": "set_cells_batch",
            "sheetId": sheet_id,
            "cells": undo_cells,
        });
        let redo_data = serde_json::json!({
            "type": "set_cells_batch",
            "sheetId": sheet_id,
            "cells": redo_cells,
        });

        // 3. Push history
        self.meta.push_history(
            sheet_id,
            "set_cells_batch",
            &undo_data.to_string(),
            &redo_data.to_string(),
        )?;

        // 4. Apply the batch edit
        self.data.set_cells_batch(sheet_id, edits)
    }

    fn clear_cells(&mut self, sheet_id: &str, cells: &[CellRef]) -> Result<(), String> {
        // 1. Capture old values for undo
        let mut undo_cells = Vec::new();
        for c in cells {
            let old_value = self
                .data
                .get_cell(sheet_id, c.col, c.row)?
                .unwrap_or_default();
            undo_cells.push(serde_json::json!({
                "col": c.col,
                "row": c.row,
                "value": old_value,
            }));
        }

        // 2. Build undo/redo JSON
        let clear_refs: Vec<serde_json::Value> = cells
            .iter()
            .map(|c| serde_json::json!({"col": c.col, "row": c.row}))
            .collect();
        let undo_data = serde_json::json!({
            "type": "set_cells_batch",
            "sheetId": sheet_id,
            "cells": undo_cells,
        });
        let redo_data = serde_json::json!({
            "type": "clear_cells",
            "sheetId": sheet_id,
            "cells": clear_refs,
        });

        // 3. Push history
        self.meta.push_history(
            sheet_id,
            "clear_cells",
            &undo_data.to_string(),
            &redo_data.to_string(),
        )?;

        // 4. Apply
        self.data.clear_cells(sheet_id, cells)
    }

    // ── Structural ops ──────────────────────────────────────────────────

    fn resize_grid(
        &mut self,
        sheet_id: &str,
        col_count: i64,
        row_count: i64,
    ) -> Result<(), String> {
        self.data.resize_grid(sheet_id, col_count, row_count)
    }

    fn set_col_width(&mut self, sheet_id: &str, col: i64, width: i64) -> Result<(), String> {
        self.meta.set_col_width(sheet_id, col, width)
    }

    fn insert_rows(&mut self, sheet_id: &str, at_row: i64, count: i64) -> Result<(), String> {
        self.data.insert_rows(sheet_id, at_row, count)?;
        self.meta.shift_rows(sheet_id, at_row, count)?;
        Ok(())
    }

    fn delete_rows(&mut self, sheet_id: &str, from_row: i64, count: i64) -> Result<(), String> {
        self.data.delete_rows(sheet_id, from_row, count)?;
        self.meta.delete_row_range(sheet_id, from_row, count)?;
        Ok(())
    }

    fn insert_cols(&mut self, sheet_id: &str, at_col: i64, count: i64) -> Result<(), String> {
        self.data.insert_cols(sheet_id, at_col, count)?;
        self.meta.shift_cols(sheet_id, at_col, count)?;
        Ok(())
    }

    fn delete_cols(&mut self, sheet_id: &str, from_col: i64, count: i64) -> Result<(), String> {
        self.data.delete_cols(sheet_id, from_col, count)?;
        self.meta.delete_col_range(sheet_id, from_col, count)?;
        Ok(())
    }

    // ── Styles ──────────────────────────────────────────────────────────

    fn set_cells_style_batch(
        &mut self,
        sheet_id: &str,
        edits: &[CellStyleEdit],
    ) -> Result<(), String> {
        // 1. Capture old styles for undo
        let mut old_edits: Vec<serde_json::Value> = Vec::new();
        let mut new_edits: Vec<serde_json::Value> = Vec::new();
        for edit in edits {
            let old_style = self
                .meta
                .get_cell_style(sheet_id, edit.col, edit.row)?
                .unwrap_or_default();
            old_edits.push(serde_json::json!({
                "col": edit.col,
                "row": edit.row,
                "style": old_style,
            }));
            new_edits.push(serde_json::json!({
                "col": edit.col,
                "row": edit.row,
                "style": edit.style,
            }));
        }

        // 2. Build undo/redo JSON
        let undo_data = serde_json::json!({
            "type": "set_cells_style",
            "sheetId": sheet_id,
            "edits": old_edits,
        });
        let redo_data = serde_json::json!({
            "type": "set_cells_style",
            "sheetId": sheet_id,
            "edits": new_edits,
        });

        // 3. Push history
        self.meta.push_history(
            sheet_id,
            "set_cells_style",
            &undo_data.to_string(),
            &redo_data.to_string(),
        )?;

        // 4. Apply
        self.meta.set_cell_styles_batch(sheet_id, edits)
    }

    // ── History ─────────────────────────────────────────────────────────

    fn undo(&mut self, sheet_id: &str) -> Result<bool, String> {
        let entry = self.meta.pop_undo(sheet_id)?;
        match entry {
            None => Ok(false),
            Some(e) => {
                apply_history_action(&mut self.data, &mut self.meta, &e.undo_data)?;
                Ok(true)
            }
        }
    }

    fn redo(&mut self, sheet_id: &str) -> Result<bool, String> {
        let entry = self.meta.pop_redo(sheet_id)?;
        match entry {
            None => Ok(false),
            Some(e) => {
                apply_history_action(&mut self.data, &mut self.meta, &e.redo_data)?;
                Ok(true)
            }
        }
    }

    // ── Views ───────────────────────────────────────────────────────────

    fn get_views(&self, sheet_id: &str) -> Result<Vec<SheetView>, String> {
        self.meta.get_views(sheet_id)
    }

    fn save_view(
        &mut self,
        sheet_id: &str,
        id: Option<&str>,
        name: &str,
        config_json: &str,
    ) -> Result<SheetView, String> {
        self.meta.save_view(sheet_id, id, name, config_json)
    }

    fn delete_view(&mut self, view_id: &str) -> Result<(), String> {
        self.meta.delete_view(view_id)
    }

    // ── Import/Export ───────────────────────────────────────────────────

    fn import_csv(
        &mut self,
        sheet_id: &str,
        file_path: &str,
        has_header: bool,
    ) -> Result<ImportResult, String> {
        self.data.import_csv(sheet_id, file_path, has_header)
    }

    fn export_csv(&self, sheet_id: &str, file_path: &str) -> Result<(), String> {
        self.data.export_csv(sheet_id, file_path)
    }

    fn import_excel(
        &mut self,
        file_path: &str,
        options: &ExcelImportOptions,
    ) -> Result<ExcelImportResult, String> {
        let opts = crate::excel::import::ImportOptions {
            sheets: options.sheets.clone(),
            include_merges: options.include_merges,
        };
        let parsed =
            crate::excel::import::parse_for_import(std::path::Path::new(file_path), &opts)?;

        let mut taken: HashSet<String> = self
            .list_sheets()?
            .into_iter()
            .map(|s| s.name.to_lowercase())
            .collect();

        let mut result = ExcelImportResult {
            sheets_imported: 0,
            rows_imported: 0,
            cols_created: 0,
        };

        for sheet in parsed {
            let name = dedupe_sheet_name(&sheet.name, &mut taken);
            let created = self.create_sheet(&name)?;
            self.data
                .resize_grid(&created.id, sheet.col_count, sheet.row_count)?;

            // Writes go straight to the backend: a fresh sheet has nothing to
            // undo, and this mirrors import_csv's no-history behaviour.
            for chunk in sheet.cells.chunks(10_000) {
                self.data.set_cells_batch(&created.id, chunk)?;
            }
            for chunk in sheet.styles.chunks(5_000) {
                self.meta.set_cell_styles_batch(&created.id, chunk)?;
            }
            for (col, px) in &sheet.col_widths {
                self.meta.set_col_width(&created.id, *col, *px)?;
            }
            for (row, px) in &sheet.row_heights {
                self.meta.set_row_height(&created.id, *row, *px)?;
            }

            result.sheets_imported += 1;
            result.rows_imported += sheet.row_count.max(0) as usize;
            result.cols_created = result.cols_created.max(sheet.col_count.max(0) as usize);
        }
        Ok(result)
    }

    fn export_excel(&self, sheet_ids: Option<&[String]>, file_path: &str) -> Result<(), String> {
        let all = self.list_sheets()?; // already in sort_order
        let selected: Vec<Sheet> = match sheet_ids {
            Some(ids) => all.into_iter().filter(|s| ids.contains(&s.id)).collect(),
            None => all,
        };

        let mut payload = Vec::with_capacity(selected.len());
        for s in selected {
            payload.push(crate::excel::write::SheetExportData {
                name: s.name.clone(),
                cells: self.data.get_cells(&s.id)?,
                styles: self.meta.get_cell_styles(&s.id)?,
                col_widths: self.meta.get_col_widths(&s.id, s.col_count)?,
                row_count: s.row_count,
                col_count: s.col_count,
            });
        }
        crate::excel::write::export_sheets(&payload, file_path)
    }

    // ── Typed-columns schema (delegates to the data backend) ──────────────

    fn list_columns(&self, sheet_id: &str) -> Result<Vec<ColumnSchema>, String> {
        self.data.list_columns(sheet_id)
    }

    fn add_column(
        &mut self,
        sheet_id: &str,
        name: &str,
        field_type: &str,
        options: &serde_json::Value,
    ) -> Result<ColumnSchema, String> {
        self.data.add_column(sheet_id, name, field_type, options)
    }

    fn update_column(
        &mut self,
        sheet_id: &str,
        field_id: &str,
        patch: &ColumnPatch,
    ) -> Result<ColumnSchema, String> {
        self.data.update_column(sheet_id, field_id, patch)
    }

    fn delete_column(&mut self, sheet_id: &str, field_id: &str) -> Result<(), String> {
        self.data.delete_column(sheet_id, field_id)
    }

    fn reorder_columns(
        &mut self,
        sheet_id: &str,
        ordered_field_ids: &[String],
    ) -> Result<(), String> {
        self.data.reorder_columns(sheet_id, ordered_field_ids)
    }
}

// ── History action replay ───────────────────────────────────────────────

fn apply_history_action<D: DataBackend, M: TableMeta>(
    data: &mut D,
    meta: &mut M,
    action_data: &str,
) -> Result<(), String> {
    let parsed: serde_json::Value =
        serde_json::from_str(action_data).map_err(|e| format!("json: {e}"))?;
    let action_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");

    match action_type {
        "set_cell" => {
            let sheet_id = parsed["sheetId"].as_str().unwrap_or("");
            let col = parsed["col"].as_i64().unwrap_or(0);
            let row = parsed["row"].as_i64().unwrap_or(0);
            let value = parsed["value"].as_str().unwrap_or("");
            data.set_cell(sheet_id, col, row, value)?;
        }
        "set_cells_batch" => {
            let sheet_id = parsed["sheetId"].as_str().unwrap_or("");
            if let Some(cells) = parsed["cells"].as_array() {
                let edits: Vec<CellEdit> = cells
                    .iter()
                    .filter_map(|c| {
                        Some(CellEdit {
                            col: c["col"].as_i64()?,
                            row: c["row"].as_i64()?,
                            value: c["value"].as_str().unwrap_or("").to_string(),
                        })
                    })
                    .collect();
                data.set_cells_batch(sheet_id, &edits)?;
            }
        }
        "clear_cells" => {
            let sheet_id = parsed["sheetId"].as_str().unwrap_or("");
            if let Some(cells) = parsed["cells"].as_array() {
                let refs: Vec<CellRef> = cells
                    .iter()
                    .filter_map(|c| {
                        Some(CellRef {
                            col: c["col"].as_i64()?,
                            row: c["row"].as_i64()?,
                        })
                    })
                    .collect();
                data.clear_cells(sheet_id, &refs)?;
            }
        }
        "set_cells_style" => {
            let sheet_id = parsed["sheetId"].as_str().unwrap_or("");
            if let Some(edits) = parsed["edits"].as_array() {
                let style_edits: Vec<CellStyleEdit> = edits
                    .iter()
                    .filter_map(|e| serde_json::from_value(e.clone()).ok())
                    .collect();
                meta.set_cell_styles_batch(sheet_id, &style_edits)?;
            }
        }
        _ => {
            return Err(format!("Unknown undo action type: {}", action_type));
        }
    }
    Ok(())
}

/// Excel sheet names collide case-insensitively; append " (2)", " (3)", …
fn dedupe_sheet_name(base: &str, taken: &mut HashSet<String>) -> String {
    let base = match base.trim() {
        "" => "Sheet",
        b => b,
    };
    let mut candidate = base.to_string();
    let mut n = 2;
    while taken.contains(&candidate.to_lowercase()) {
        candidate = format!("{base} ({n})");
        n += 1;
    }
    taken.insert(candidate.to_lowercase());
    candidate
}
