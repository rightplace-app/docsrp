use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::path::Path;

use super::traits::DataBackend;
use super::types::*;

const SCHEMA_VERSION: i64 = 2;

// ── DbBackend ───────────────────────────────────────────────────────────

pub struct DbBackend {
    conn: Connection,
}

impl DbBackend {
    /// Open (or create) the SQLite file and ensure the data-layer tables exist.
    pub fn open_file(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("mkdir: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("open: {e}"))?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
            .map_err(|e| format!("pragma: {e}"))?;
        let mut backend = Self { conn };
        backend.init_schema()?;
        Ok(backend)
    }

    /// Borrow the underlying connection (e.g. for formula evaluation).
    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    /// Create a brand-new spreadsheet database with metadata and a default "Sheet 1".
    pub fn create_spreadsheet(path: &Path, title: &str) -> Result<(Self, Sheet), String> {
        let mut backend = Self::open_file(path)?;
        let now = now_ms();
        // Seed _meta rows
        set_meta(&backend.conn, "schema_version", &SCHEMA_VERSION.to_string())?;
        set_meta(&backend.conn, "title", title)?;
        set_meta(&backend.conn, "created_at", &now.to_string())?;
        set_meta(&backend.conn, "updated_at", &now.to_string())?;
        // Create default first sheet
        let sheet = backend.create_sheet("Sheet 1")?;
        Ok((backend, sheet))
    }

    // ── private ────────────────────────────────────────────────────────

    fn init_schema(&mut self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS _meta (
                    key   TEXT PRIMARY KEY,
                    value TEXT
                );
                CREATE TABLE IF NOT EXISTS _sheets (
                    id         TEXT PRIMARY KEY,
                    name       TEXT NOT NULL,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    col_count  INTEGER NOT NULL DEFAULT 26,
                    row_count  INTEGER NOT NULL DEFAULT 100,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS _cells (
                    sheet_id TEXT    NOT NULL REFERENCES _sheets(id) ON DELETE CASCADE,
                    col      INTEGER NOT NULL,
                    row      INTEGER NOT NULL,
                    value    TEXT    NOT NULL,
                    PRIMARY KEY (sheet_id, col, row)
                );
                CREATE TABLE IF NOT EXISTS _columns (
                    sheet_id    TEXT    NOT NULL REFERENCES _sheets(id) ON DELETE CASCADE,
                    id          TEXT    NOT NULL,
                    name        TEXT    NOT NULL,
                    type        TEXT    NOT NULL,
                    options     TEXT    NOT NULL DEFAULT '{}',
                    col_index   INTEGER NOT NULL,
                    sort_order  INTEGER NOT NULL,
                    width       INTEGER,
                    is_primary  INTEGER NOT NULL DEFAULT 0,
                    created_at  INTEGER NOT NULL,
                    updated_at  INTEGER NOT NULL,
                    PRIMARY KEY (sheet_id, id)
                );
                CREATE INDEX IF NOT EXISTS idx_columns_slot ON _columns(sheet_id, col_index);",
            )
            .map_err(|e| format!("init db_backend schema: {e}"))?;
        Ok(())
    }
}

// ── Meta helpers (module-private) ───────────────────────────────────────

fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO _meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
        params![key, value],
    )
    .map_err(|e| format!("set_meta: {e}"))?;
    Ok(())
}

// ── DataBackend implementation ─────────────────────────────────────────

impl DataBackend for DbBackend {
    fn open(&mut self) -> Result<(), String> {
        // Schema already initialised in constructors; nothing else to do.
        Ok(())
    }

    // ── Sheet operations ────────────────────────────────────────────────

    fn list_sheets(&self) -> Result<Vec<Sheet>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, name, sort_order, col_count, row_count, created_at, updated_at
                 FROM _sheets ORDER BY sort_order",
            )
            .map_err(|e| format!("list_sheets: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(Sheet {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    sort_order: row.get(2)?,
                    col_count: row.get(3)?,
                    row_count: row.get(4)?,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            })
            .map_err(|e| format!("list_sheets: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("list_sheets: {e}"))
    }

    fn create_sheet(&mut self, name: &str) -> Result<Sheet, String> {
        let id = new_id();
        let now = now_ms();
        let max_order: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) FROM _sheets",
                [],
                |r| r.get(0),
            )
            .map_err(|e| format!("max order: {e}"))?;
        self.conn
            .execute(
                "INSERT INTO _sheets (id, name, sort_order, col_count, row_count, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![id, name, max_order + 1, DEFAULT_COL_COUNT, DEFAULT_ROW_COUNT, now, now],
            )
            .map_err(|e| format!("create_sheet: {e}"))?;
        Ok(Sheet {
            id,
            name: name.to_string(),
            sort_order: max_order + 1,
            col_count: DEFAULT_COL_COUNT,
            row_count: DEFAULT_ROW_COUNT,
            created_at: now,
            updated_at: now,
        })
    }

    fn rename_sheet(&mut self, sheet_id: &str, name: &str) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE _sheets SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![name, now_ms(), sheet_id],
            )
            .map_err(|e| format!("rename_sheet: {e}"))?;
        Ok(())
    }

    fn delete_sheet(&mut self, sheet_id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM _sheets WHERE id = ?1", params![sheet_id])
            .map_err(|e| format!("delete_sheet: {e}"))?;
        Ok(())
    }

    // ── Cell read ───────────────────────────────────────────────────────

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

    // ── Cell write ──────────────────────────────────────────────────────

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

    // ── Structural mutations ────────────────────────────────────────────

    fn resize_grid(
        &mut self,
        sheet_id: &str,
        col_count: i64,
        row_count: i64,
    ) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        tx.execute(
            "UPDATE _sheets SET col_count = ?1, row_count = ?2, updated_at = ?3 WHERE id = ?4",
            params![col_count, row_count, now_ms(), sheet_id],
        )
        .map_err(|e| format!("resize: {e}"))?;
        // Remove cells that fall outside the new bounds
        tx.execute(
            "DELETE FROM _cells WHERE sheet_id = ?1 AND (col >= ?2 OR row >= ?3)",
            params![sheet_id, col_count, row_count],
        )
        .map_err(|e| format!("trim cells: {e}"))?;
        tx.commit().map_err(|e| format!("commit: {e}"))?;
        Ok(())
    }

    fn insert_rows(&mut self, sheet_id: &str, at_row: i64, count: i64) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        // Shift existing cells down
        tx.execute(
            "UPDATE _cells SET row = row + ?1 WHERE sheet_id = ?2 AND row >= ?3",
            params![count, sheet_id, at_row],
        )
        .map_err(|e| format!("shift rows: {e}"))?;
        // Update sheet dimensions
        tx.execute(
            "UPDATE _sheets SET row_count = row_count + ?1, updated_at = ?2 WHERE id = ?3",
            params![count, now_ms(), sheet_id],
        )
        .map_err(|e| format!("expand: {e}"))?;
        tx.commit().map_err(|e| format!("commit: {e}"))?;
        Ok(())
    }

    fn delete_rows(&mut self, sheet_id: &str, from_row: i64, count: i64) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        // Delete cells in the removed range
        tx.execute(
            "DELETE FROM _cells WHERE sheet_id = ?1 AND row >= ?2 AND row < ?3",
            params![sheet_id, from_row, from_row + count],
        )
        .map_err(|e| format!("delete cells: {e}"))?;
        // Shift remaining cells up
        tx.execute(
            "UPDATE _cells SET row = row - ?1 WHERE sheet_id = ?2 AND row >= ?3",
            params![count, sheet_id, from_row + count],
        )
        .map_err(|e| format!("shift up: {e}"))?;
        // Update sheet dimensions
        tx.execute(
            "UPDATE _sheets SET row_count = row_count - ?1, updated_at = ?2 WHERE id = ?3",
            params![count, now_ms(), sheet_id],
        )
        .map_err(|e| format!("shrink: {e}"))?;
        tx.commit().map_err(|e| format!("commit: {e}"))?;
        Ok(())
    }

    fn insert_cols(&mut self, sheet_id: &str, at_col: i64, count: i64) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        // Shift existing cells right
        tx.execute(
            "UPDATE _cells SET col = col + ?1 WHERE sheet_id = ?2 AND col >= ?3",
            params![count, sheet_id, at_col],
        )
        .map_err(|e| format!("shift cols: {e}"))?;
        // Update sheet dimensions
        tx.execute(
            "UPDATE _sheets SET col_count = col_count + ?1, updated_at = ?2 WHERE id = ?3",
            params![count, now_ms(), sheet_id],
        )
        .map_err(|e| format!("expand: {e}"))?;
        tx.commit().map_err(|e| format!("commit: {e}"))?;
        Ok(())
    }

    fn delete_cols(&mut self, sheet_id: &str, from_col: i64, count: i64) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        // Delete cells in the removed range
        tx.execute(
            "DELETE FROM _cells WHERE sheet_id = ?1 AND col >= ?2 AND col < ?3",
            params![sheet_id, from_col, from_col + count],
        )
        .map_err(|e| format!("delete cells: {e}"))?;
        // Shift remaining cells left
        tx.execute(
            "UPDATE _cells SET col = col - ?1 WHERE sheet_id = ?2 AND col >= ?3",
            params![count, sheet_id, from_col + count],
        )
        .map_err(|e| format!("shift left: {e}"))?;
        // Update sheet dimensions
        tx.execute(
            "UPDATE _sheets SET col_count = col_count - ?1, updated_at = ?2 WHERE id = ?3",
            params![count, now_ms(), sheet_id],
        )
        .map_err(|e| format!("shrink: {e}"))?;
        tx.commit().map_err(|e| format!("commit: {e}"))?;
        Ok(())
    }

    // ── Import / Export ─────────────────────────────────────────────────

    fn import_csv(
        &mut self,
        sheet_id: &str,
        file_path: &str,
        has_header: bool,
    ) -> Result<ImportResult, String> {
        let mut reader = csv::ReaderBuilder::new()
            .has_headers(has_header)
            .from_path(file_path)
            .map_err(|e| format!("csv open: {e}"))?;

        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        let mut rows_imported = 0usize;
        let mut max_col = 0usize;

        let header_offset: i64 = if has_header {
            let headers = reader.headers().map_err(|e| format!("headers: {e}"))?;
            for (col_idx, field) in headers.iter().enumerate() {
                if !field.is_empty() {
                    tx.execute(
                        "INSERT INTO _cells (sheet_id, col, row, value) VALUES (?1, ?2, ?3, ?4)
                         ON CONFLICT(sheet_id, col, row) DO UPDATE SET value = ?4",
                        params![sheet_id, col_idx as i64, 0i64, field],
                    )
                    .map_err(|e| format!("header cell: {e}"))?;
                }
                if col_idx >= max_col {
                    max_col = col_idx + 1;
                }
            }
            1
        } else {
            0
        };

        for result in reader.records() {
            let record = result.map_err(|e| format!("csv record: {e}"))?;
            let row_idx = header_offset + rows_imported as i64;
            for (col_idx, field) in record.iter().enumerate() {
                if !field.is_empty() {
                    tx.execute(
                        "INSERT INTO _cells (sheet_id, col, row, value) VALUES (?1, ?2, ?3, ?4)
                         ON CONFLICT(sheet_id, col, row) DO UPDATE SET value = ?4",
                        params![sheet_id, col_idx as i64, row_idx, field],
                    )
                    .map_err(|e| format!("csv cell: {e}"))?;
                }
                if col_idx >= max_col {
                    max_col = col_idx + 1;
                }
            }
            rows_imported += 1;
        }

        let total_rows = header_offset + rows_imported as i64;
        tx.execute(
            "UPDATE _sheets SET col_count = MAX(col_count, ?1), row_count = MAX(row_count, ?2), updated_at = ?3 WHERE id = ?4",
            params![max_col as i64, total_rows, now_ms(), sheet_id],
        )
        .map_err(|e| format!("expand: {e}"))?;

        tx.commit().map_err(|e| format!("commit: {e}"))?;
        Ok(ImportResult {
            rows_imported,
            cols_created: max_col,
        })
    }

    fn export_csv(&self, sheet_id: &str, file_path: &str) -> Result<(), String> {
        let mut stmt = self
            .conn
            .prepare("SELECT col, row, value FROM _cells WHERE sheet_id = ?1 ORDER BY row, col")
            .map_err(|e| format!("export: {e}"))?;

        let mut cell_map: HashMap<(i64, i64), String> = HashMap::new();
        let cells = stmt
            .query_map(params![sheet_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("export: {e}"))?;
        for c in cells {
            let (col, row, value) = c.map_err(|e| format!("cell: {e}"))?;
            cell_map.insert((col, row), value);
        }

        let max_row = cell_map.keys().map(|(_, r)| *r).max().unwrap_or(-1);
        let max_col = cell_map.keys().map(|(c, _)| *c).max().unwrap_or(-1);

        let mut writer =
            csv::Writer::from_path(file_path).map_err(|e| format!("csv create: {e}"))?;

        for row_idx in 0..=max_row {
            let record: Vec<String> = (0..=max_col)
                .map(|col_idx| {
                    cell_map
                        .get(&(col_idx, row_idx))
                        .cloned()
                        .unwrap_or_default()
                })
                .collect();
            writer
                .write_record(&record)
                .map_err(|e| format!("write: {e}"))?;
        }

        writer.flush().map_err(|e| format!("flush: {e}"))?;
        Ok(())
    }

    // ── Typed-columns schema (delegates to store::; same data.db) ─────────

    fn list_columns(&self, sheet_id: &str) -> Result<Vec<ColumnSchema>, String> {
        super::store::list_columns(&self.conn, sheet_id)
    }

    fn add_column(
        &mut self,
        sheet_id: &str,
        name: &str,
        field_type: &str,
        options: &serde_json::Value,
    ) -> Result<ColumnSchema, String> {
        super::store::add_column(&self.conn, sheet_id, name, field_type, options)
    }

    fn update_column(
        &mut self,
        sheet_id: &str,
        field_id: &str,
        patch: &ColumnPatch,
    ) -> Result<ColumnSchema, String> {
        super::store::update_column(&self.conn, sheet_id, field_id, patch)
    }

    fn delete_column(&mut self, sheet_id: &str, field_id: &str) -> Result<(), String> {
        super::store::delete_column(&self.conn, sheet_id, field_id)
    }

    fn reorder_columns(
        &mut self,
        sheet_id: &str,
        ordered_field_ids: &[String],
    ) -> Result<(), String> {
        super::store::reorder_columns(&self.conn, sheet_id, ordered_field_ids)
    }
}
