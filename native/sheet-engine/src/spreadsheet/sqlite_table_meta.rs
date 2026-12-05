use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::path::Path;

use super::traits::TableMeta;
use super::types::*;

// ── SqliteTableMeta ─────────────────────────────────────────────────────

pub struct SqliteTableMeta {
    conn: Connection,
}

impl SqliteTableMeta {
    /// Open a dedicated table.db file (for CSV mode).
    pub fn open_file(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("mkdir: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("open: {e}"))?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
            .map_err(|e| format!("pragma: {e}"))?;
        let mut meta = Self { conn };
        meta.init_schema()?;
        Ok(meta)
    }

    /// Wrap an existing connection (for DB mode where data + meta share one DB).
    pub fn from_connection(conn: Connection) -> Result<Self, String> {
        let mut meta = Self { conn };
        meta.init_schema()?;
        Ok(meta)
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    fn init_schema(&mut self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS _col_widths (
                sheet_id TEXT    NOT NULL,
                col      INTEGER NOT NULL,
                width    INTEGER NOT NULL,
                PRIMARY KEY (sheet_id, col)
            );
            CREATE TABLE IF NOT EXISTS _row_heights (
                sheet_id TEXT    NOT NULL,
                row      INTEGER NOT NULL,
                height   INTEGER NOT NULL,
                PRIMARY KEY (sheet_id, row)
            );
            CREATE TABLE IF NOT EXISTS _cell_styles (
                sheet_id TEXT    NOT NULL,
                col      INTEGER NOT NULL,
                row      INTEGER NOT NULL,
                style    TEXT    NOT NULL,
                PRIMARY KEY (sheet_id, col, row)
            );
            CREATE TABLE IF NOT EXISTS _history (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                sheet_id    TEXT    NOT NULL,
                action_type TEXT    NOT NULL,
                undo_data   TEXT    NOT NULL,
                redo_data   TEXT    NOT NULL,
                created_at  INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS _redo (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                sheet_id    TEXT    NOT NULL,
                action_type TEXT    NOT NULL,
                undo_data   TEXT    NOT NULL,
                redo_data   TEXT    NOT NULL,
                created_at  INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS _views (
                id          TEXT PRIMARY KEY,
                sheet_id    TEXT    NOT NULL,
                name        TEXT    NOT NULL,
                config_json TEXT    NOT NULL DEFAULT '{}',
                sort_order  INTEGER NOT NULL DEFAULT 0,
                created_at  INTEGER NOT NULL,
                updated_at  INTEGER NOT NULL
            );",
            )
            .map_err(|e| format!("init meta schema: {e}"))?;
        Ok(())
    }
}

// ── TableMeta implementation ────────────────────────────────────────────

impl TableMeta for SqliteTableMeta {
    fn open(&mut self) -> Result<(), String> {
        // Schema already initialised in constructors; nothing else to do.
        Ok(())
    }

    // ── Column widths ───────────────────────────────────────────────────

    fn get_col_widths(&self, sheet_id: &str, col_count: i64) -> Result<Vec<Option<i64>>, String> {
        let mut col_widths: Vec<Option<i64>> = vec![None; col_count as usize];
        let mut stmt = self
            .conn
            .prepare("SELECT col, width FROM _col_widths WHERE sheet_id = ?1")
            .map_err(|e| format!("col_widths: {e}"))?;
        let widths = stmt
            .query_map(params![sheet_id], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(|e| format!("col_widths: {e}"))?;
        for w in widths {
            let (col, width) = w.map_err(|e| format!("width: {e}"))?;
            if (col as usize) < col_widths.len() {
                col_widths[col as usize] = Some(width);
            }
        }
        Ok(col_widths)
    }

    fn set_col_width(&mut self, sheet_id: &str, col: i64, width: i64) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO _col_widths (sheet_id, col, width) VALUES (?1, ?2, ?3)
             ON CONFLICT(sheet_id, col) DO UPDATE SET width = ?3",
                params![sheet_id, col, width],
            )
            .map_err(|e| format!("set_col_width: {e}"))?;
        Ok(())
    }

    fn set_row_height(&mut self, sheet_id: &str, row: i64, height: i64) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO _row_heights (sheet_id, row, height) VALUES (?1, ?2, ?3)
             ON CONFLICT(sheet_id, row) DO UPDATE SET height = ?3",
                params![sheet_id, row, height],
            )
            .map_err(|e| format!("set_row_height: {e}"))?;
        Ok(())
    }

    // ── Cell styles ─────────────────────────────────────────────────────

    fn get_cell_styles(&self, sheet_id: &str) -> Result<HashMap<String, CellStyle>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT col, row, style FROM _cell_styles WHERE sheet_id = ?1")
            .map_err(|e| format!("get_cell_styles: {e}"))?;
        let rows = stmt
            .query_map(params![sheet_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("get_cell_styles: {e}"))?;
        let mut map = HashMap::new();
        for r in rows {
            let (col, row_idx, style_json) = r.map_err(|e| format!("style row: {e}"))?;
            if let Ok(style) = serde_json::from_str::<CellStyle>(&style_json) {
                if !style.is_empty() {
                    map.insert(format!("{}:{}", col, row_idx), style);
                }
            }
        }
        Ok(map)
    }

    fn get_cell_style(
        &self,
        sheet_id: &str,
        col: i64,
        row: i64,
    ) -> Result<Option<CellStyle>, String> {
        let json: Option<String> = self
            .conn
            .prepare("SELECT style FROM _cell_styles WHERE sheet_id = ?1 AND col = ?2 AND row = ?3")
            .map_err(|e| format!("get_cell_style: {e}"))?
            .query_row(params![sheet_id, col, row], |r| r.get(0))
            .optional()
            .map_err(|e| format!("get_cell_style: {e}"))?;
        match json {
            Some(j) => serde_json::from_str(&j)
                .map(Some)
                .map_err(|e| format!("parse style: {e}")),
            None => Ok(None),
        }
    }

    fn set_cell_style(
        &mut self,
        sheet_id: &str,
        col: i64,
        row: i64,
        style: &CellStyle,
    ) -> Result<(), String> {
        if style.is_empty() {
            self.conn
                .execute(
                    "DELETE FROM _cell_styles WHERE sheet_id = ?1 AND col = ?2 AND row = ?3",
                    params![sheet_id, col, row],
                )
                .map_err(|e| format!("delete style: {e}"))?;
        } else {
            let json = serde_json::to_string(style).map_err(|e| format!("serialize style: {e}"))?;
            self.conn
                .execute(
                    "INSERT INTO _cell_styles (sheet_id, col, row, style) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(sheet_id, col, row) DO UPDATE SET style = ?4",
                    params![sheet_id, col, row, json],
                )
                .map_err(|e| format!("set style: {e}"))?;
        }
        Ok(())
    }

    fn set_cell_styles_batch(
        &mut self,
        sheet_id: &str,
        edits: &[CellStyleEdit],
    ) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| format!("tx: {e}"))?;
        for edit in edits {
            if edit.style.is_empty() {
                tx.execute(
                    "DELETE FROM _cell_styles WHERE sheet_id = ?1 AND col = ?2 AND row = ?3",
                    params![sheet_id, edit.col, edit.row],
                )
                .map_err(|e| format!("batch style: {e}"))?;
            } else {
                let json =
                    serde_json::to_string(&edit.style).map_err(|e| format!("serialize: {e}"))?;
                tx.execute(
                    "INSERT INTO _cell_styles (sheet_id, col, row, style) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(sheet_id, col, row) DO UPDATE SET style = ?4",
                    params![sheet_id, edit.col, edit.row, json],
                )
                .map_err(|e| format!("batch style: {e}"))?;
            }
        }
        tx.commit().map_err(|e| format!("commit: {e}"))?;
        Ok(())
    }

    // ── Views ───────────────────────────────────────────────────────────

    fn get_views(&self, sheet_id: &str) -> Result<Vec<SheetView>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, sheet_id, name, config_json, sort_order, created_at, updated_at
             FROM _views WHERE sheet_id = ?1 ORDER BY sort_order",
            )
            .map_err(|e| format!("get_views: {e}"))?;
        let rows = stmt
            .query_map(params![sheet_id], |row| {
                Ok(SheetView {
                    id: row.get(0)?,
                    sheet_id: row.get(1)?,
                    name: row.get(2)?,
                    config_json: row.get(3)?,
                    sort_order: row.get(4)?,
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            })
            .map_err(|e| format!("get_views: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("get_views: {e}"))
    }

    fn save_view(
        &mut self,
        sheet_id: &str,
        id: Option<&str>,
        name: &str,
        config_json: &str,
    ) -> Result<SheetView, String> {
        let now = now_ms();
        let view_id = id.map(|s| s.to_string()).unwrap_or_else(new_id);
        let exists: bool = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM _views WHERE id = ?1",
                params![view_id],
                |r| r.get::<_, i64>(0),
            )
            .map(|c| c > 0)
            .unwrap_or(false);

        if exists {
            self.conn
                .execute(
                    "UPDATE _views SET name = ?1, config_json = ?2, updated_at = ?3 WHERE id = ?4",
                    params![name, config_json, now, view_id],
                )
                .map_err(|e| format!("update view: {e}"))?;
        } else {
            let max_order: i64 = self
                .conn
                .query_row(
                    "SELECT COALESCE(MAX(sort_order), -1) FROM _views WHERE sheet_id = ?1",
                    params![sheet_id],
                    |r| r.get(0),
                )
                .map_err(|e| format!("max order: {e}"))?;
            self.conn.execute(
                "INSERT INTO _views (id, sheet_id, name, config_json, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![view_id, sheet_id, name, config_json, max_order + 1, now, now],
            ).map_err(|e| format!("insert view: {e}"))?;
        }
        self.conn.query_row(
            "SELECT id, sheet_id, name, config_json, sort_order, created_at, updated_at FROM _views WHERE id = ?1",
            params![view_id],
            |row| Ok(SheetView {
                id: row.get(0)?, sheet_id: row.get(1)?, name: row.get(2)?,
                config_json: row.get(3)?, sort_order: row.get(4)?,
                created_at: row.get(5)?, updated_at: row.get(6)?,
            }),
        ).map_err(|e| format!("get view: {e}"))
    }

    fn delete_view(&mut self, view_id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM _views WHERE id = ?1", params![view_id])
            .map_err(|e| format!("delete_view: {e}"))?;
        Ok(())
    }

    // ── History (undo / redo) ───────────────────────────────────────────

    fn push_history(
        &mut self,
        sheet_id: &str,
        action_type: &str,
        undo_data: &str,
        redo_data: &str,
    ) -> Result<(), String> {
        let now = now_ms();
        // New mutation invalidates the redo stack
        self.conn
            .execute("DELETE FROM _redo WHERE sheet_id = ?1", params![sheet_id])
            .map_err(|e| format!("clear redo: {e}"))?;
        // Prune old undo entries
        self.conn
            .execute(
                "DELETE FROM _history WHERE sheet_id = ?1 AND id NOT IN \
             (SELECT id FROM _history WHERE sheet_id = ?1 ORDER BY id DESC LIMIT ?2)",
                params![sheet_id, HISTORY_LIMIT - 1],
            )
            .map_err(|e| format!("prune: {e}"))?;
        self.conn
            .execute(
                "INSERT INTO _history (sheet_id, action_type, undo_data, redo_data, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
                params![sheet_id, action_type, undo_data, redo_data, now],
            )
            .map_err(|e| format!("push_history: {e}"))?;
        Ok(())
    }

    fn pop_undo(&mut self, sheet_id: &str) -> Result<Option<HistoryEntry>, String> {
        let entry: Option<HistoryEntry> = self
            .conn
            .query_row(
                "SELECT id, sheet_id, action_type, undo_data, redo_data, created_at \
             FROM _history WHERE sheet_id = ?1 ORDER BY id DESC LIMIT 1",
                params![sheet_id],
                |row| {
                    Ok(HistoryEntry {
                        id: row.get(0)?,
                        sheet_id: row.get(1)?,
                        action_type: row.get(2)?,
                        undo_data: row.get(3)?,
                        redo_data: row.get(4)?,
                        created_at: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("pop_undo: {e}"))?;

        if let Some(ref e) = entry {
            // Remove from undo stack
            self.conn
                .execute("DELETE FROM _history WHERE id = ?1", params![e.id])
                .map_err(|e| format!("delete: {e}"))?;
            // Push to redo stack
            self.conn
                .execute(
                    "INSERT INTO _redo (sheet_id, action_type, undo_data, redo_data, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        e.sheet_id,
                        e.action_type,
                        e.undo_data,
                        e.redo_data,
                        e.created_at
                    ],
                )
                .map_err(|e| format!("push redo: {e}"))?;
        }
        Ok(entry)
    }

    fn pop_redo(&mut self, sheet_id: &str) -> Result<Option<HistoryEntry>, String> {
        let entry: Option<HistoryEntry> = self
            .conn
            .query_row(
                "SELECT id, sheet_id, action_type, undo_data, redo_data, created_at \
             FROM _redo WHERE sheet_id = ?1 ORDER BY id DESC LIMIT 1",
                params![sheet_id],
                |row| {
                    Ok(HistoryEntry {
                        id: row.get(0)?,
                        sheet_id: row.get(1)?,
                        action_type: row.get(2)?,
                        undo_data: row.get(3)?,
                        redo_data: row.get(4)?,
                        created_at: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("pop_redo: {e}"))?;

        if let Some(ref e) = entry {
            // Remove from redo stack
            self.conn
                .execute("DELETE FROM _redo WHERE id = ?1", params![e.id])
                .map_err(|e| format!("delete: {e}"))?;
            // Push back to undo stack
            self.conn.execute(
                "INSERT INTO _history (sheet_id, action_type, undo_data, redo_data, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![e.sheet_id, e.action_type, e.undo_data, e.redo_data, e.created_at],
            ).map_err(|e| format!("push history: {e}"))?;
        }
        Ok(entry)
    }

    // ── Structural shift operations ─────────────────────────────────────

    fn shift_rows(&mut self, sheet_id: &str, at_row: i64, delta: i64) -> Result<(), String> {
        // Shift _cell_styles rows
        self.conn
            .execute(
                "UPDATE _cell_styles SET row = row + ?1 WHERE sheet_id = ?2 AND row >= ?3",
                params![delta, sheet_id, at_row],
            )
            .map_err(|e| e.to_string())?;
        // Shift _row_heights
        self.conn
            .execute(
                "UPDATE _row_heights SET row = row + ?1 WHERE sheet_id = ?2 AND row >= ?3",
                params![delta, sheet_id, at_row],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn shift_cols(&mut self, sheet_id: &str, at_col: i64, delta: i64) -> Result<(), String> {
        // Shift _cell_styles cols
        self.conn
            .execute(
                "UPDATE _cell_styles SET col = col + ?1 WHERE sheet_id = ?2 AND col >= ?3",
                params![delta, sheet_id, at_col],
            )
            .map_err(|e| e.to_string())?;
        // Shift _col_widths
        self.conn
            .execute(
                "UPDATE _col_widths SET col = col + ?1 WHERE sheet_id = ?2 AND col >= ?3",
                params![delta, sheet_id, at_col],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn delete_row_range(
        &mut self,
        sheet_id: &str,
        from_row: i64,
        count: i64,
    ) -> Result<(), String> {
        let to_row = from_row + count;
        // Delete styles in range
        self.conn
            .execute(
                "DELETE FROM _cell_styles WHERE sheet_id = ?1 AND row >= ?2 AND row < ?3",
                params![sheet_id, from_row, to_row],
            )
            .map_err(|e| e.to_string())?;
        // Delete row heights in range
        self.conn
            .execute(
                "DELETE FROM _row_heights WHERE sheet_id = ?1 AND row >= ?2 AND row < ?3",
                params![sheet_id, from_row, to_row],
            )
            .map_err(|e| e.to_string())?;
        // Shift remaining down
        self.conn
            .execute(
                "UPDATE _cell_styles SET row = row - ?1 WHERE sheet_id = ?2 AND row >= ?3",
                params![count, sheet_id, to_row],
            )
            .map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "UPDATE _row_heights SET row = row - ?1 WHERE sheet_id = ?2 AND row >= ?3",
                params![count, sheet_id, to_row],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn delete_col_range(
        &mut self,
        sheet_id: &str,
        from_col: i64,
        count: i64,
    ) -> Result<(), String> {
        let to_col = from_col + count;
        // Delete styles in range
        self.conn
            .execute(
                "DELETE FROM _cell_styles WHERE sheet_id = ?1 AND col >= ?2 AND col < ?3",
                params![sheet_id, from_col, to_col],
            )
            .map_err(|e| e.to_string())?;
        // Delete col widths in range
        self.conn
            .execute(
                "DELETE FROM _col_widths WHERE sheet_id = ?1 AND col >= ?2 AND col < ?3",
                params![sheet_id, from_col, to_col],
            )
            .map_err(|e| e.to_string())?;
        // Shift remaining left
        self.conn
            .execute(
                "UPDATE _cell_styles SET col = col - ?1 WHERE sheet_id = ?2 AND col >= ?3",
                params![count, sheet_id, to_col],
            )
            .map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "UPDATE _col_widths SET col = col - ?1 WHERE sheet_id = ?2 AND col >= ?3",
                params![count, sheet_id, to_col],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ── Sheet lifecycle ─────────────────────────────────────────────────

    fn on_sheet_created(&mut self, _sheet_id: &str) -> Result<(), String> {
        // No-op: meta tables auto-populate on first write.
        Ok(())
    }

    fn on_sheet_deleted(&mut self, sheet_id: &str) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM _col_widths  WHERE sheet_id = ?1",
                params![sheet_id],
            )
            .map_err(|e| format!("cleanup col_widths: {e}"))?;
        self.conn
            .execute(
                "DELETE FROM _row_heights WHERE sheet_id = ?1",
                params![sheet_id],
            )
            .map_err(|e| format!("cleanup row_heights: {e}"))?;
        self.conn
            .execute(
                "DELETE FROM _cell_styles WHERE sheet_id = ?1",
                params![sheet_id],
            )
            .map_err(|e| format!("cleanup cell_styles: {e}"))?;
        self.conn
            .execute(
                "DELETE FROM _history     WHERE sheet_id = ?1",
                params![sheet_id],
            )
            .map_err(|e| format!("cleanup history: {e}"))?;
        self.conn
            .execute(
                "DELETE FROM _redo        WHERE sheet_id = ?1",
                params![sheet_id],
            )
            .map_err(|e| format!("cleanup redo: {e}"))?;
        self.conn
            .execute(
                "DELETE FROM _views       WHERE sheet_id = ?1",
                params![sheet_id],
            )
            .map_err(|e| format!("cleanup views: {e}"))?;
        Ok(())
    }
}
