use super::types::*;
use std::collections::HashMap;

/// Raw cell data I/O — the "what's in the cells" layer.
/// CSV implements this with file I/O, DB with SQLite cell tables.
pub trait DataBackend {
    fn open(&mut self) -> Result<(), String>;

    // Sheet operations
    fn list_sheets(&self) -> Result<Vec<Sheet>, String>;
    fn create_sheet(&mut self, name: &str) -> Result<Sheet, String>;
    fn rename_sheet(&mut self, sheet_id: &str, name: &str) -> Result<(), String>;
    fn delete_sheet(&mut self, sheet_id: &str) -> Result<(), String>;

    // Cell read
    fn get_cells(&self, sheet_id: &str) -> Result<Vec<(i64, i64, String)>, String>;
    fn get_cell(&self, sheet_id: &str, col: i64, row: i64) -> Result<Option<String>, String>;

    // Cell write
    fn set_cell(&mut self, sheet_id: &str, col: i64, row: i64, value: &str) -> Result<(), String>;
    fn set_cells_batch(&mut self, sheet_id: &str, edits: &[CellEdit]) -> Result<(), String>;
    fn clear_cells(&mut self, sheet_id: &str, cells: &[CellRef]) -> Result<(), String>;

    // Structural mutations
    fn resize_grid(&mut self, sheet_id: &str, col_count: i64, row_count: i64)
        -> Result<(), String>;
    fn insert_rows(&mut self, sheet_id: &str, at_row: i64, count: i64) -> Result<(), String>;
    fn delete_rows(&mut self, sheet_id: &str, from_row: i64, count: i64) -> Result<(), String>;
    fn insert_cols(&mut self, sheet_id: &str, at_col: i64, count: i64) -> Result<(), String>;
    fn delete_cols(&mut self, sheet_id: &str, from_col: i64, count: i64) -> Result<(), String>;

    // Import/Export
    fn import_csv(
        &mut self,
        sheet_id: &str,
        file_path: &str,
        has_header: bool,
    ) -> Result<ImportResult, String>;
    fn export_csv(&self, sheet_id: &str, file_path: &str) -> Result<(), String>;

    // Typed-columns schema (SQLite only). CSV backends return an error —
    // typed mode requires SQLite storage (see
    // docs/design/features/spreadsheet-typed-columns/01-data-model.md D1).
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

/// Spreadsheet metadata layer — styles, column widths, views, undo/redo.
/// Both CSV and DB use SqliteTableMeta. Excel would use ExcelTableMeta.
pub trait TableMeta {
    fn open(&mut self) -> Result<(), String>;

    // Column widths / row heights
    fn get_col_widths(&self, sheet_id: &str, col_count: i64) -> Result<Vec<Option<i64>>, String>;
    fn set_col_width(&mut self, sheet_id: &str, col: i64, width: i64) -> Result<(), String>;
    fn set_row_height(&mut self, sheet_id: &str, row: i64, height: i64) -> Result<(), String>;

    // Cell styles
    fn get_cell_styles(&self, sheet_id: &str) -> Result<HashMap<String, CellStyle>, String>;
    fn get_cell_style(
        &self,
        sheet_id: &str,
        col: i64,
        row: i64,
    ) -> Result<Option<CellStyle>, String>;
    fn set_cell_style(
        &mut self,
        sheet_id: &str,
        col: i64,
        row: i64,
        style: &CellStyle,
    ) -> Result<(), String>;
    fn set_cell_styles_batch(
        &mut self,
        sheet_id: &str,
        edits: &[CellStyleEdit],
    ) -> Result<(), String>;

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

    // History (undo/redo)
    fn push_history(
        &mut self,
        sheet_id: &str,
        action_type: &str,
        undo_data: &str,
        redo_data: &str,
    ) -> Result<(), String>;
    fn pop_undo(&mut self, sheet_id: &str) -> Result<Option<HistoryEntry>, String>;
    fn pop_redo(&mut self, sheet_id: &str) -> Result<Option<HistoryEntry>, String>;

    // Structural shift operations (for insert/delete rows/cols)
    fn shift_rows(&mut self, sheet_id: &str, at_row: i64, delta: i64) -> Result<(), String>;
    fn shift_cols(&mut self, sheet_id: &str, at_col: i64, delta: i64) -> Result<(), String>;
    fn delete_row_range(&mut self, sheet_id: &str, from_row: i64, count: i64)
        -> Result<(), String>;
    fn delete_col_range(&mut self, sheet_id: &str, from_col: i64, count: i64)
        -> Result<(), String>;

    // Sheet lifecycle (meta needs to know about sheets for cascade cleanup)
    fn on_sheet_created(&mut self, sheet_id: &str) -> Result<(), String>;
    fn on_sheet_deleted(&mut self, sheet_id: &str) -> Result<(), String>;
}
