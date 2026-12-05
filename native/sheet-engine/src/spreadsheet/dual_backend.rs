use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use super::csv_store;
use super::traits::DataBackend;
use super::types::*;

/// DualBackend: SQLite primary store with CSV lazy sync.
///
/// All cell reads/writes go through a `_cells` table in `table.db`.
/// CSV files remain as the portable format, synced lazily via `flush_*` methods.
/// A `_csv_sync` table tracks SHA256 hashes to detect external CSV edits.
pub struct DualBackend {
    folder: PathBuf,
    conn: Connection,
}

impl DualBackend {
    /// Open (or create) a DualBackend for a CSV resource folder.
    pub fn open(folder: PathBuf, table_db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = table_db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("mkdir: {e}"))?;
        }
        let conn = Connection::open(table_db_path).map_err(|e| format!("open: {e}"))?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
            .map_err(|e| format!("pragma: {e}"))?;

        let mut backend = Self { folder, conn };
        backend.init_schema()?;
        Ok(backend)
    }

    fn init_schema(&mut self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS _cells (
                    sheet_id TEXT NOT NULL,
                    col      INTEGER NOT NULL,
                    row      INTEGER NOT NULL,
                    value    TEXT NOT NULL,
                    PRIMARY KEY (sheet_id, col, row)
                );
                CREATE TABLE IF NOT EXISTS _csv_sync (
                    sheet_id        TEXT PRIMARY KEY,
                    last_write_hash TEXT NOT NULL,
                    last_sync_at    INTEGER NOT NULL
                );",
            )
            .map_err(|e| format!("init dual_backend schema: {e}"))?;
        Ok(())
    }

    /// Import all cells from a CSV file into the `_cells` table for the given sheet.
    fn import_csv_to_sqlite(&mut self, sheet_id: &str) -> Result<(), String> {
        let cells = csv_store::get_csv_cells(&self.folder, sheet_id)?;
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        // Clear existing cells for this sheet
        tx.execute("DELETE FROM _cells WHERE sheet_id = ?1", params![sheet_id])
            .map_err(|e| format!("clear cells: {e}"))?;
        // Insert all cells from CSV
        for (col, row, value) in &cells {
            tx.execute(
                "INSERT INTO _cells (sheet_id, col, row, value) VALUES (?1, ?2, ?3, ?4)",
                params![sheet_id, col, row, value],
            )
            .map_err(|e| format!("import cell: {e}"))?;
        }
        tx.commit().map_err(|e| format!("commit: {e}"))?;

        // Update sync hash
        let hash = self.compute_csv_hash(sheet_id)?;
        self.set_sync_hash(sheet_id, &hash)?;
        Ok(())
    }

    /// Compute SHA256 hash of the CSV file content for a given sheet.
    pub fn compute_csv_hash(&self, sheet_id: &str) -> Result<String, String> {
        let meta = csv_store::open_csv_resource(&self.folder)?;
        let sheet = meta
            .sheets
            .iter()
            .find(|s| s.id == sheet_id)
            .ok_or_else(|| format!("Sheet {} not found", sheet_id))?;
        let csv_path = self.folder.join(&sheet.file_name);
        if !csv_path.exists() {
            return Ok(String::new());
        }
        let content = std::fs::read(&csv_path).map_err(|e| format!("read csv for hash: {e}"))?;
        let hash = Sha256::digest(&content);
        Ok(hex::encode(hash))
    }

    /// Read the stored sync hash from `_csv_sync`.
    pub fn get_csv_sync_hash(&self, sheet_id: &str) -> Option<String> {
        self.conn
            .query_row(
                "SELECT last_write_hash FROM _csv_sync WHERE sheet_id = ?1",
                params![sheet_id],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
    }

    fn set_sync_hash(&self, sheet_id: &str, hash: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO _csv_sync (sheet_id, last_write_hash, last_sync_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(sheet_id) DO UPDATE SET last_write_hash = ?2, last_sync_at = ?3",
                params![sheet_id, hash, now_ms()],
            )
            .map_err(|e| format!("set sync hash: {e}"))?;
        Ok(())
    }

    /// Flush a single sheet: export `_cells` → CSV file, update sync hash.
    pub fn flush_sheet(&self, sheet_id: &str) -> Result<(), String> {
        let meta = csv_store::open_csv_resource(&self.folder)?;
        let sheet = meta
            .sheets
            .iter()
            .find(|s| s.id == sheet_id)
            .ok_or_else(|| format!("Sheet {} not found", sheet_id))?;
        let csv_path = self.folder.join(&sheet.file_name);

        // Read all cells from SQLite
        let mut cell_map: HashMap<(i64, i64), String> = HashMap::new();
        let mut stmt = self
            .conn
            .prepare("SELECT col, row, value FROM _cells WHERE sheet_id = ?1")
            .map_err(|e| format!("flush read: {e}"))?;
        let rows = stmt
            .query_map(params![sheet_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("flush read: {e}"))?;
        for r in rows {
            let (col, row, value) = r.map_err(|e| format!("cell: {e}"))?;
            cell_map.insert((col, row), value);
        }

        // Build CSV data
        let max_row = cell_map.keys().map(|(_, r)| *r).max().unwrap_or(-1);
        let max_col = cell_map.keys().map(|(c, _)| *c).max().unwrap_or(-1);

        let mut csv_data: Vec<Vec<String>> = Vec::new();
        if max_row >= 0 && max_col >= 0 {
            for row_idx in 0..=max_row {
                let record: Vec<String> = (0..=max_col)
                    .map(|col_idx| {
                        cell_map
                            .get(&(col_idx, row_idx))
                            .cloned()
                            .unwrap_or_default()
                    })
                    .collect();
                csv_data.push(record);
            }
        }

        // Write CSV
        let mut wtr = csv::WriterBuilder::new()
            .from_path(&csv_path)
            .map_err(|e| format!("csv create: {e}"))?;
        for record in &csv_data {
            wtr.write_record(record)
                .map_err(|e| format!("csv write: {e}"))?;
        }
        wtr.flush().map_err(|e| format!("csv flush: {e}"))?;
        drop(wtr);

        // Update sync hash (hash the file we just wrote)
        let content = std::fs::read(&csv_path).map_err(|e| format!("read csv for hash: {e}"))?;
        let hash = hex::encode(Sha256::digest(&content));
        self.set_sync_hash(sheet_id, &hash)?;
        Ok(())
    }

    /// Flush all sheets.
    pub fn flush_all(&self) -> Result<(), String> {
        let meta = csv_store::open_csv_resource(&self.folder)?;
        for sheet in &meta.sheets {
            self.flush_sheet(&sheet.id)?;
        }
        Ok(())
    }

    /// Reimport CSV → SQLite for a given sheet.
    pub fn sync_from_csv(&mut self, sheet_id: &str) -> Result<(), String> {
        self.import_csv_to_sqlite(sheet_id)
    }
}

// ── DataBackend implementation ─────────────────────────────────────────

impl DataBackend for DualBackend {
    fn open(&mut self) -> Result<(), String> {
        // Validate the CSV resource folder
        let meta = csv_store::open_csv_resource(&self.folder)?;

        // For each sheet, check if we need to import CSV → SQLite
        for sheet in &meta.sheets {
            let sync_hash = self.get_csv_sync_hash(&sheet.id);
            match sync_hash {
                None => {
                    // First time — import CSV into SQLite
                    self.import_csv_to_sqlite(&sheet.id)?;
                }
                Some(stored_hash) => {
                    // Check if CSV was changed externally
                    let current_hash = self.compute_csv_hash(&sheet.id)?;
                    if current_hash != stored_hash {
                        // External edit detected — reimport
                        self.import_csv_to_sqlite(&sheet.id)?;
                    }
                    // Same hash → SQLite is up to date
                }
            }
        }
        Ok(())
    }

    // ── Sheet operations (delegate to csv_store) ──────────────────────────

    fn list_sheets(&self) -> Result<Vec<Sheet>, String> {
        csv_store::list_csv_sheets(&self.folder)
    }

    fn create_sheet(&mut self, name: &str) -> Result<Sheet, String> {
        let sheet = csv_store::create_csv_sheet(&self.folder, name)?;
        // Import the (empty) CSV into SQLite and set sync hash
        self.import_csv_to_sqlite(&sheet.id)?;
        Ok(sheet)
    }

    fn rename_sheet(&mut self, sheet_id: &str, name: &str) -> Result<(), String> {
        // Flush current data to CSV before rename (file will be renamed)
        self.flush_sheet(sheet_id)?;
        csv_store::rename_csv_sheet(&self.folder, sheet_id, name)?;
        // Update sync hash for the renamed file
        let hash = self.compute_csv_hash(sheet_id)?;
        self.set_sync_hash(sheet_id, &hash)?;
        Ok(())
    }

    fn delete_sheet(&mut self, sheet_id: &str) -> Result<(), String> {
        csv_store::delete_csv_sheet(&self.folder, sheet_id)?;
        // Clean up SQLite data
        self.conn
            .execute("DELETE FROM _cells WHERE sheet_id = ?1", params![sheet_id])
            .map_err(|e| format!("delete cells: {e}"))?;
        self.conn
            .execute(
                "DELETE FROM _csv_sync WHERE sheet_id = ?1",
                params![sheet_id],
            )
            .map_err(|e| format!("delete sync: {e}"))?;
        Ok(())
    }

    // ── Cell read (from SQLite) ──────────────────────────────────────────

    fn get_cells(&self, sheet_id: &str) -> Result<Vec<(i64, i64, String)>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT col, row, value FROM _cells WHERE sheet_id = ?1")
            .map_err(|e| format!("get_cells: {e}"))?;
        let rows = stmt
            .query_map(params![sheet_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("get_cells: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("get_cells: {e}"))
    }

    fn get_cell(&self, sheet_id: &str, col: i64, row: i64) -> Result<Option<String>, String> {
        self.conn
            .prepare("SELECT value FROM _cells WHERE sheet_id = ?1 AND col = ?2 AND row = ?3")
            .map_err(|e| format!("get_cell: {e}"))?
            .query_row(params![sheet_id, col, row], |r| r.get(0))
            .optional()
            .map_err(|e| format!("get_cell: {e}"))
    }

    // ── Cell write (to SQLite only) ──────────────────────────────────────

    fn set_cell(&mut self, sheet_id: &str, col: i64, row: i64, value: &str) -> Result<(), String> {
        if value.is_empty() {
            self.conn
                .execute(
                    "DELETE FROM _cells WHERE sheet_id = ?1 AND col = ?2 AND row = ?3",
                    params![sheet_id, col, row],
                )
                .map_err(|e| format!("delete_cell: {e}"))?;
        } else {
            self.conn
                .execute(
                    "INSERT INTO _cells (sheet_id, col, row, value) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(sheet_id, col, row) DO UPDATE SET value = ?4",
                    params![sheet_id, col, row, value],
                )
                .map_err(|e| format!("set_cell: {e}"))?;
        }
        Ok(())
    }

    fn set_cells_batch(&mut self, sheet_id: &str, edits: &[CellEdit]) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        for edit in edits {
            if edit.value.is_empty() {
                tx.execute(
                    "DELETE FROM _cells WHERE sheet_id = ?1 AND col = ?2 AND row = ?3",
                    params![sheet_id, edit.col, edit.row],
                )
                .map_err(|e| format!("batch: {e}"))?;
            } else {
                tx.execute(
                    "INSERT INTO _cells (sheet_id, col, row, value) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(sheet_id, col, row) DO UPDATE SET value = ?4",
                    params![sheet_id, edit.col, edit.row, edit.value],
                )
                .map_err(|e| format!("batch: {e}"))?;
            }
        }
        tx.commit().map_err(|e| format!("commit: {e}"))?;
        Ok(())
    }

    fn clear_cells(&mut self, sheet_id: &str, cells: &[CellRef]) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        for c in cells {
            tx.execute(
                "DELETE FROM _cells WHERE sheet_id = ?1 AND col = ?2 AND row = ?3",
                params![sheet_id, c.col, c.row],
            )
            .map_err(|e| format!("clear: {e}"))?;
        }
        tx.commit().map_err(|e| format!("commit: {e}"))?;
        Ok(())
    }

    // ── Structural mutations (shift cells in SQLite) ─────────────────────

    fn resize_grid(
        &mut self,
        sheet_id: &str,
        col_count: i64,
        row_count: i64,
    ) -> Result<(), String> {
        // Remove cells outside the new bounds
        self.conn
            .execute(
                "DELETE FROM _cells WHERE sheet_id = ?1 AND (col >= ?2 OR row >= ?3)",
                params![sheet_id, col_count, row_count],
            )
            .map_err(|e| format!("trim cells: {e}"))?;
        Ok(())
    }

    fn insert_rows(&mut self, sheet_id: &str, at_row: i64, count: i64) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE _cells SET row = row + ?1 WHERE sheet_id = ?2 AND row >= ?3",
                params![count, sheet_id, at_row],
            )
            .map_err(|e| format!("shift rows: {e}"))?;
        // Also do it in CSV so meta stays consistent
        csv_store::insert_csv_rows(&self.folder, sheet_id, at_row, count)?;
        Ok(())
    }

    fn delete_rows(&mut self, sheet_id: &str, from_row: i64, count: i64) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        tx.execute(
            "DELETE FROM _cells WHERE sheet_id = ?1 AND row >= ?2 AND row < ?3",
            params![sheet_id, from_row, from_row + count],
        )
        .map_err(|e| format!("delete cells: {e}"))?;
        tx.execute(
            "UPDATE _cells SET row = row - ?1 WHERE sheet_id = ?2 AND row >= ?3",
            params![count, sheet_id, from_row + count],
        )
        .map_err(|e| format!("shift up: {e}"))?;
        tx.commit().map_err(|e| format!("commit: {e}"))?;
        csv_store::delete_csv_rows(&self.folder, sheet_id, from_row, count)?;
        Ok(())
    }

    fn insert_cols(&mut self, sheet_id: &str, at_col: i64, count: i64) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE _cells SET col = col + ?1 WHERE sheet_id = ?2 AND col >= ?3",
                params![count, sheet_id, at_col],
            )
            .map_err(|e| format!("shift cols: {e}"))?;
        csv_store::insert_csv_cols(&self.folder, sheet_id, at_col, count)?;
        Ok(())
    }

    fn delete_cols(&mut self, sheet_id: &str, from_col: i64, count: i64) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        tx.execute(
            "DELETE FROM _cells WHERE sheet_id = ?1 AND col >= ?2 AND col < ?3",
            params![sheet_id, from_col, from_col + count],
        )
        .map_err(|e| format!("delete cells: {e}"))?;
        tx.execute(
            "UPDATE _cells SET col = col - ?1 WHERE sheet_id = ?2 AND col >= ?3",
            params![count, sheet_id, from_col + count],
        )
        .map_err(|e| format!("shift left: {e}"))?;
        tx.commit().map_err(|e| format!("commit: {e}"))?;
        csv_store::delete_csv_cols(&self.folder, sheet_id, from_col, count)?;
        Ok(())
    }

    // ── Import / Export ──────────────────────────────────────────────────

    fn import_csv(
        &mut self,
        sheet_id: &str,
        file_path: &str,
        has_header: bool,
    ) -> Result<ImportResult, String> {
        // Import into CSV file first (using csv_store)
        let result =
            csv_store::import_csv_into_sheet(&self.folder, sheet_id, file_path, has_header)?;
        // Then reimport CSV → SQLite
        self.import_csv_to_sqlite(sheet_id)?;
        Ok(result)
    }

    fn export_csv(&self, sheet_id: &str, file_path: &str) -> Result<(), String> {
        // Flush SQLite → the sheet's CSV file first
        self.flush_sheet(sheet_id)?;
        // Then copy to the export destination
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
