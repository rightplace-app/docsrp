use std::path::PathBuf;

use super::csv_store;
use super::traits::DataBackend;
use super::types::*;

pub struct CsvBackend {
    folder: PathBuf,
}

impl CsvBackend {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder }
    }

    pub fn folder(&self) -> &PathBuf {
        &self.folder
    }
}

impl DataBackend for CsvBackend {
    fn open(&mut self) -> Result<(), String> {
        // Validate the CSV resource folder exists and has a valid meta.json
        csv_store::open_csv_resource(&self.folder)?;
        Ok(())
    }

    // ── Sheet operations ─────────────────────────────────────────────────

    fn list_sheets(&self) -> Result<Vec<Sheet>, String> {
        csv_store::list_csv_sheets(&self.folder)
    }

    fn create_sheet(&mut self, name: &str) -> Result<Sheet, String> {
        csv_store::create_csv_sheet(&self.folder, name)
    }

    fn rename_sheet(&mut self, sheet_id: &str, name: &str) -> Result<(), String> {
        csv_store::rename_csv_sheet(&self.folder, sheet_id, name)
    }

    fn delete_sheet(&mut self, sheet_id: &str) -> Result<(), String> {
        csv_store::delete_csv_sheet(&self.folder, sheet_id)
    }

    // ── Cell read ────────────────────────────────────────────────────────

    fn get_cells(&self, sheet_id: &str) -> Result<Vec<(i64, i64, String)>, String> {
        csv_store::get_csv_cells(&self.folder, sheet_id)
    }

    fn get_cell(&self, sheet_id: &str, col: i64, row: i64) -> Result<Option<String>, String> {
        csv_store::get_csv_cell(&self.folder, sheet_id, col, row)
    }

    // ── Cell write ───────────────────────────────────────────────────────

    fn set_cell(&mut self, sheet_id: &str, col: i64, row: i64, value: &str) -> Result<(), String> {
        csv_store::set_csv_cell(&self.folder, sheet_id, col, row, value)
    }

    fn set_cells_batch(&mut self, sheet_id: &str, edits: &[CellEdit]) -> Result<(), String> {
        csv_store::set_csv_cells_batch(&self.folder, sheet_id, edits)
    }

    fn clear_cells(&mut self, sheet_id: &str, cells: &[CellRef]) -> Result<(), String> {
        csv_store::clear_csv_cells(&self.folder, sheet_id, cells)
    }

    // ── Structural mutations ─────────────────────────────────────────────

    fn resize_grid(
        &mut self,
        sheet_id: &str,
        col_count: i64,
        row_count: i64,
    ) -> Result<(), String> {
        csv_store::resize_csv_grid(&self.folder, sheet_id, col_count, row_count)
    }

    fn insert_rows(&mut self, sheet_id: &str, at_row: i64, count: i64) -> Result<(), String> {
        csv_store::insert_csv_rows(&self.folder, sheet_id, at_row, count)
    }

    fn delete_rows(&mut self, sheet_id: &str, from_row: i64, count: i64) -> Result<(), String> {
        csv_store::delete_csv_rows(&self.folder, sheet_id, from_row, count)
    }

    fn insert_cols(&mut self, sheet_id: &str, at_col: i64, count: i64) -> Result<(), String> {
        csv_store::insert_csv_cols(&self.folder, sheet_id, at_col, count)
    }

    fn delete_cols(&mut self, sheet_id: &str, from_col: i64, count: i64) -> Result<(), String> {
        csv_store::delete_csv_cols(&self.folder, sheet_id, from_col, count)
    }

    // ── Import / Export ──────────────────────────────────────────────────

    fn import_csv(
        &mut self,
        sheet_id: &str,
        file_path: &str,
        has_header: bool,
    ) -> Result<ImportResult, String> {
        csv_store::import_csv_into_sheet(&self.folder, sheet_id, file_path, has_header)
    }

    fn export_csv(&self, sheet_id: &str, file_path: &str) -> Result<(), String> {
        csv_store::export_csv_sheet(&self.folder, sheet_id, file_path)
    }

    // ── Typed-columns schema: not supported on CSV storage ────────────────
    // Typed mode requires SQLite (choice ids, multi-select arrays, etc. do not
    // round-trip through flat CSV). The create flow forces format=spreadsheet
    // for typed sheets, so these are guards, not reachable in normal use.

    fn list_columns(&self, _sheet_id: &str) -> Result<Vec<ColumnSchema>, String> {
        Ok(Vec::new())
    }

    fn add_column(
        &mut self,
        _sheet_id: &str,
        _name: &str,
        _field_type: &str,
        _options: &serde_json::Value,
    ) -> Result<ColumnSchema, String> {
        Err("Typed columns require SQLite storage, not CSV".to_string())
    }

    fn update_column(
        &mut self,
        _sheet_id: &str,
        _field_id: &str,
        _patch: &ColumnPatch,
    ) -> Result<ColumnSchema, String> {
        Err("Typed columns require SQLite storage, not CSV".to_string())
    }

    fn delete_column(&mut self, _sheet_id: &str, _field_id: &str) -> Result<(), String> {
        Err("Typed columns require SQLite storage, not CSV".to_string())
    }

    fn reorder_columns(
        &mut self,
        _sheet_id: &str,
        _ordered_field_ids: &[String],
    ) -> Result<(), String> {
        Err("Typed columns require SQLite storage, not CSV".to_string())
    }
}
