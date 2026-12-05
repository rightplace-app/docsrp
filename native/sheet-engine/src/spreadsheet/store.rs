use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub use super::types::*;

pub const SCHEMA_VERSION: i64 = 3;

// ── DB Open / Schema ─────────────────────────────────────────────────────

pub fn db_path(project_folder: &str, spreadsheet_id: &str) -> PathBuf {
    Path::new(project_folder)
        .join("rightplace")
        .join("spreadsheets")
        .join(spreadsheet_id)
        .join("data.db")
}

pub fn open_db(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir: {e}"))?;
    }
    let conn = Connection::open(path).map_err(|e| format!("open: {e}"))?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
        .map_err(|e| format!("pragma: {e}"))?;
    init_schema(&conn)?;
    Ok(conn)
}

pub fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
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
        CREATE TABLE IF NOT EXISTS _col_widths (
            sheet_id TEXT    NOT NULL REFERENCES _sheets(id) ON DELETE CASCADE,
            col      INTEGER NOT NULL,
            width    INTEGER NOT NULL,
            PRIMARY KEY (sheet_id, col)
        );
        CREATE TABLE IF NOT EXISTS _row_heights (
            sheet_id TEXT    NOT NULL REFERENCES _sheets(id) ON DELETE CASCADE,
            row      INTEGER NOT NULL,
            height   INTEGER NOT NULL,
            PRIMARY KEY (sheet_id, row)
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
        CREATE TABLE IF NOT EXISTS _cell_styles (
            sheet_id TEXT    NOT NULL REFERENCES _sheets(id) ON DELETE CASCADE,
            col      INTEGER NOT NULL,
            row      INTEGER NOT NULL,
            style    TEXT    NOT NULL,
            PRIMARY KEY (sheet_id, col, row)
        );
        CREATE TABLE IF NOT EXISTS _views (
            id          TEXT PRIMARY KEY,
            sheet_id    TEXT    NOT NULL REFERENCES _sheets(id) ON DELETE CASCADE,
            name        TEXT    NOT NULL,
            config_json TEXT    NOT NULL DEFAULT '{}',
            sort_order  INTEGER NOT NULL DEFAULT 0,
            created_at  INTEGER NOT NULL,
            updated_at  INTEGER NOT NULL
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
    .map_err(|e| format!("init schema: {e}"))?;
    Ok(())
}

// ── Meta ─────────────────────────────────────────────────────────────────

pub fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO _meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
        params![key, value],
    )
    .map_err(|e| format!("set_meta: {e}"))?;
    Ok(())
}

pub fn get_meta(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.prepare("SELECT value FROM _meta WHERE key = ?1")
        .map_err(|e| format!("get_meta: {e}"))?
        .query_row(params![key], |row| row.get(0))
        .optional()
        .map_err(|e| format!("get_meta: {e}"))
}

pub fn get_spreadsheet_meta(conn: &Connection) -> Result<SpreadsheetMeta, String> {
    let title = get_meta(conn, "title")?.unwrap_or_default();
    let schema_version = get_meta(conn, "schema_version")?
        .and_then(|v| v.parse().ok())
        .unwrap_or(SCHEMA_VERSION);
    let created_at = get_meta(conn, "created_at")?
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let updated_at = get_meta(conn, "updated_at")?
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    Ok(SpreadsheetMeta {
        title,
        schema_version,
        created_at,
        updated_at,
    })
}

/// Initialize a brand-new spreadsheet: schema + meta + default "Sheet 1".
pub fn create_spreadsheet(conn: &Connection, title: &str) -> Result<Sheet, String> {
    let now = now_ms();
    set_meta(conn, "schema_version", &SCHEMA_VERSION.to_string())?;
    set_meta(conn, "title", title)?;
    set_meta(conn, "created_at", &now.to_string())?;
    set_meta(conn, "updated_at", &now.to_string())?;
    create_sheet(conn, "Sheet 1")
}

// ── Sheets ───────────────────────────────────────────────────────────────

pub fn create_sheet(conn: &Connection, name: &str) -> Result<Sheet, String> {
    let id = new_id();
    let now = now_ms();
    let max_order: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order), -1) FROM _sheets",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("max order: {e}"))?;
    conn.execute(
        "INSERT INTO _sheets (id, name, sort_order, col_count, row_count, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            id,
            name,
            max_order + 1,
            DEFAULT_COL_COUNT,
            DEFAULT_ROW_COUNT,
            now,
            now
        ],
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

pub fn list_sheets(conn: &Connection) -> Result<Vec<Sheet>, String> {
    let mut stmt = conn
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

pub fn rename_sheet(conn: &Connection, sheet_id: &str, name: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE _sheets SET name = ?1, updated_at = ?2 WHERE id = ?3",
        params![name, now_ms(), sheet_id],
    )
    .map_err(|e| format!("rename_sheet: {e}"))?;
    Ok(())
}

pub fn delete_sheet(conn: &Connection, sheet_id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM _sheets WHERE id = ?1", params![sheet_id])
        .map_err(|e| format!("delete_sheet: {e}"))?;
    Ok(())
}

// ── Cells ────────────────────────────────────────────────────────────────

pub fn set_cell(
    conn: &Connection,
    sheet_id: &str,
    col: i64,
    row: i64,
    value: &str,
) -> Result<(), String> {
    if value.is_empty() {
        conn.execute(
            "DELETE FROM _cells WHERE sheet_id = ?1 AND col = ?2 AND row = ?3",
            params![sheet_id, col, row],
        )
        .map_err(|e| format!("delete_cell: {e}"))?;
    } else {
        conn.execute(
            "INSERT INTO _cells (sheet_id, col, row, value) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(sheet_id, col, row) DO UPDATE SET value = ?4",
            params![sheet_id, col, row, value],
        )
        .map_err(|e| format!("set_cell: {e}"))?;
    }
    Ok(())
}

pub fn set_cells_batch(
    conn: &Connection,
    sheet_id: &str,
    edits: &[CellEdit],
) -> Result<(), String> {
    let tx = conn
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

pub fn clear_cells(conn: &Connection, sheet_id: &str, cells: &[CellRef]) -> Result<(), String> {
    let tx = conn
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

pub fn get_cell(
    conn: &Connection,
    sheet_id: &str,
    col: i64,
    row: i64,
) -> Result<Option<String>, String> {
    conn.prepare("SELECT value FROM _cells WHERE sheet_id = ?1 AND col = ?2 AND row = ?3")
        .map_err(|e| format!("get_cell: {e}"))?
        .query_row(params![sheet_id, col, row], |r| r.get(0))
        .optional()
        .map_err(|e| format!("get_cell: {e}"))
}

// ── Cell Styles ─────────────────────────────────────────────────────────

pub fn get_cell_styles(
    conn: &Connection,
    sheet_id: &str,
) -> Result<HashMap<String, CellStyle>, String> {
    let mut stmt = conn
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

pub fn get_cell_style(
    conn: &Connection,
    sheet_id: &str,
    col: i64,
    row: i64,
) -> Result<Option<CellStyle>, String> {
    let json: Option<String> = conn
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

pub fn set_cell_style(
    conn: &Connection,
    sheet_id: &str,
    col: i64,
    row: i64,
    style: &CellStyle,
) -> Result<(), String> {
    if style.is_empty() {
        conn.execute(
            "DELETE FROM _cell_styles WHERE sheet_id = ?1 AND col = ?2 AND row = ?3",
            params![sheet_id, col, row],
        )
        .map_err(|e| format!("delete style: {e}"))?;
    } else {
        let json = serde_json::to_string(style).map_err(|e| format!("serialize style: {e}"))?;
        conn.execute(
            "INSERT INTO _cell_styles (sheet_id, col, row, style) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(sheet_id, col, row) DO UPDATE SET style = ?4",
            params![sheet_id, col, row, json],
        )
        .map_err(|e| format!("set style: {e}"))?;
    }
    Ok(())
}

pub fn set_cells_style_batch(
    conn: &Connection,
    sheet_id: &str,
    edits: &[CellStyleEdit],
) -> Result<(), String> {
    let tx = conn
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
            let json = serde_json::to_string(&edit.style).map_err(|e| format!("serialize: {e}"))?;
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

// ── Columns (typed mode) ──────────────────────────────────────────────────
//
// The `_columns` table is the per-sheet field schema for typed-columns mode
// (empty for free-form). `col_index` is the immutable physical slot that maps
// 1:1 onto `_cells.col`; `sort_order` is display position. Reordering rewrites
// only `sort_order`; deleting a field retires its slot (never reused) and drops
// that slot's cells/styles/width. See docs/design/features/spreadsheet-typed-columns.

fn row_to_column(row: &rusqlite::Row) -> rusqlite::Result<ColumnSchema> {
    let options_str: String = row.get(3)?;
    let options = serde_json::from_str(&options_str)
        .unwrap_or(serde_json::Value::Object(serde_json::Map::new()));
    Ok(ColumnSchema {
        id: row.get(0)?,
        name: row.get(1)?,
        field_type: row.get(2)?,
        options,
        col_index: row.get(4)?,
        sort_order: row.get(5)?,
        width: row.get(6)?,
        is_primary: row.get::<_, i64>(7)? != 0,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

const COLUMN_COLS: &str =
    "id, name, type, options, col_index, sort_order, width, is_primary, created_at, updated_at";

pub fn list_columns(conn: &Connection, sheet_id: &str) -> Result<Vec<ColumnSchema>, String> {
    let sql = format!("SELECT {COLUMN_COLS} FROM _columns WHERE sheet_id = ?1 ORDER BY sort_order");
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("list_columns: {e}"))?;
    let rows = stmt
        .query_map(params![sheet_id], |row| row_to_column(row))
        .map_err(|e| format!("list_columns: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("list_columns: {e}"))
}

pub fn get_column(
    conn: &Connection,
    sheet_id: &str,
    field_id: &str,
) -> Result<Option<ColumnSchema>, String> {
    let sql = format!("SELECT {COLUMN_COLS} FROM _columns WHERE sheet_id = ?1 AND id = ?2");
    conn.prepare(&sql)
        .map_err(|e| format!("get_column: {e}"))?
        .query_row(params![sheet_id, field_id], |row| row_to_column(row))
        .optional()
        .map_err(|e| format!("get_column: {e}"))
}

/// Append a new field. Allocates the next physical slot (`col_index`) and the
/// next display position (`sort_order`); the first field of a sheet becomes the
/// primary field.
pub fn add_column(
    conn: &Connection,
    sheet_id: &str,
    name: &str,
    field_type: &str,
    options: &serde_json::Value,
) -> Result<ColumnSchema, String> {
    let now = now_ms();
    let id = new_id();
    let (max_slot, max_order, count): (i64, i64, i64) = conn
        .query_row(
            "SELECT COALESCE(MAX(col_index), -1), COALESCE(MAX(sort_order), -1), COUNT(*)
             FROM _columns WHERE sheet_id = ?1",
            params![sheet_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| format!("add_column max: {e}"))?;
    let col_index = max_slot + 1;
    let sort_order = max_order + 1;
    let is_primary = count == 0;
    let options_str = serde_json::to_string(options).map_err(|e| format!("options: {e}"))?;
    conn.execute(
        "INSERT INTO _columns
            (sheet_id, id, name, type, options, col_index, sort_order, width, is_primary, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9, ?9)",
        params![
            sheet_id,
            id,
            name,
            field_type,
            options_str,
            col_index,
            sort_order,
            is_primary as i64,
            now
        ],
    )
    .map_err(|e| format!("add_column: {e}"))?;
    Ok(ColumnSchema {
        id,
        name: name.to_string(),
        field_type: field_type.to_string(),
        options: options.clone(),
        col_index,
        sort_order,
        width: None,
        is_primary,
        created_at: now,
        updated_at: now,
    })
}

/// Apply a partial update (name / type / options / width). Returns the updated
/// row. NOTE: a type change does NOT re-encode existing cell values here — that
/// re-encode pass is orchestrated by the command layer.
pub fn update_column(
    conn: &Connection,
    sheet_id: &str,
    field_id: &str,
    patch: &ColumnPatch,
) -> Result<ColumnSchema, String> {
    let mut current = get_column(conn, sheet_id, field_id)?
        .ok_or_else(|| format!("column {field_id} not found"))?;
    if let Some(name) = &patch.name {
        current.name = name.clone();
    }
    if let Some(field_type) = &patch.field_type {
        current.field_type = field_type.clone();
    }
    if let Some(options) = &patch.options {
        current.options = options.clone();
    }
    if patch.width.is_some() {
        current.width = patch.width;
    }
    current.updated_at = now_ms();
    let options_str =
        serde_json::to_string(&current.options).map_err(|e| format!("options: {e}"))?;
    conn.execute(
        "UPDATE _columns SET name = ?1, type = ?2, options = ?3, width = ?4, updated_at = ?5
         WHERE sheet_id = ?6 AND id = ?7",
        params![
            current.name,
            current.field_type,
            options_str,
            current.width,
            current.updated_at,
            sheet_id,
            field_id
        ],
    )
    .map_err(|e| format!("update_column: {e}"))?;
    Ok(current)
}

/// Delete a field. Retires its physical slot (never reused) and drops that
/// slot's cells, styles, and width. Other fields keep their `col_index`.
pub fn delete_column(conn: &Connection, sheet_id: &str, field_id: &str) -> Result<(), String> {
    let col = get_column(conn, sheet_id, field_id)?
        .ok_or_else(|| format!("column {field_id} not found"))?;
    let slot = col.col_index;
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("tx: {e}"))?;
    tx.execute(
        "DELETE FROM _cells WHERE sheet_id = ?1 AND col = ?2",
        params![sheet_id, slot],
    )
    .map_err(|e| format!("delete_column cells: {e}"))?;
    tx.execute(
        "DELETE FROM _cell_styles WHERE sheet_id = ?1 AND col = ?2",
        params![sheet_id, slot],
    )
    .map_err(|e| format!("delete_column styles: {e}"))?;
    tx.execute(
        "DELETE FROM _col_widths WHERE sheet_id = ?1 AND col = ?2",
        params![sheet_id, slot],
    )
    .map_err(|e| format!("delete_column widths: {e}"))?;
    tx.execute(
        "DELETE FROM _columns WHERE sheet_id = ?1 AND id = ?2",
        params![sheet_id, field_id],
    )
    .map_err(|e| format!("delete_column: {e}"))?;
    tx.commit().map_err(|e| format!("commit: {e}"))?;
    Ok(())
}

/// Reorder display position. Rewrites only `sort_order` in the given order;
/// physical slots and cell data are untouched.
pub fn reorder_columns(
    conn: &Connection,
    sheet_id: &str,
    ordered_field_ids: &[String],
) -> Result<(), String> {
    let now = now_ms();
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("tx: {e}"))?;
    for (i, field_id) in ordered_field_ids.iter().enumerate() {
        tx.execute(
            "UPDATE _columns SET sort_order = ?1, updated_at = ?2 WHERE sheet_id = ?3 AND id = ?4",
            params![i as i64, now, sheet_id, field_id],
        )
        .map_err(|e| format!("reorder_columns: {e}"))?;
    }
    tx.commit().map_err(|e| format!("commit: {e}"))?;
    Ok(())
}

/// Fetch grid data for a sheet. Returns all populated rows as GridRow objects.
/// Formula resolution happens here — formulas (values starting with '=') are
/// evaluated and their result placed in `display`, with the formula kept in `raw`.
pub fn get_grid(conn: &Connection, sheet_id: &str) -> Result<GridData, String> {
    // Get sheet dimensions
    let sheet: Sheet = conn.query_row(
        "SELECT id, name, sort_order, col_count, row_count, created_at, updated_at FROM _sheets WHERE id = ?1",
        params![sheet_id],
        |row| Ok(Sheet {
            id: row.get(0)?, name: row.get(1)?, sort_order: row.get(2)?,
            col_count: row.get(3)?, row_count: row.get(4)?,
            created_at: row.get(5)?, updated_at: row.get(6)?,
        }),
    ).map_err(|e| format!("get sheet: {e}"))?;

    // Fetch all cells for this sheet
    let mut stmt = conn
        .prepare("SELECT col, row, value FROM _cells WHERE sheet_id = ?1 ORDER BY row, col")
        .map_err(|e| format!("get_grid: {e}"))?;

    let cell_iter = stmt
        .query_map(params![sheet_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| format!("get_grid: {e}"))?;

    // Build cell map for formula resolution
    let mut all_cells: Vec<(i64, i64, String)> = Vec::new();
    for cell in cell_iter {
        let (col, row_idx, value) = cell.map_err(|e| format!("cell: {e}"))?;
        all_cells.push((col, row_idx, value));
    }
    let cell_map: HashMap<(i64, i64), String> = all_cells
        .iter()
        .map(|(c, r, v)| ((*c, *r), v.clone()))
        .collect();
    let resolve = |col: i64, row: i64| -> Option<String> { cell_map.get(&(col, row)).cloned() };

    // Group cells by row
    let mut evaluating = std::collections::HashSet::new();
    let mut cache = std::collections::HashMap::new();
    let mut row_map: HashMap<i64, HashMap<String, CellValue>> = HashMap::new();
    for (col, row_idx, value) in &all_cells {
        let letter = col_to_letter(*col);
        let display = if value.starts_with('=') {
            super::formula::evaluate(&resolve, value, &mut evaluating, &mut cache, *col, *row_idx)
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

    // Build GridRow vec (only rows that have data)
    let mut rows: Vec<GridRow> = row_map
        .into_iter()
        .map(|(row_index, cells)| GridRow { row_index, cells })
        .collect();
    rows.sort_by_key(|r| r.row_index);

    // Fetch column widths
    let mut col_widths: Vec<Option<i64>> = vec![None; sheet.col_count as usize];
    let mut width_stmt = conn
        .prepare("SELECT col, width FROM _col_widths WHERE sheet_id = ?1")
        .map_err(|e| format!("col_widths: {e}"))?;
    let widths = width_stmt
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

    // Fetch cell styles
    let cell_styles = get_cell_styles(conn, sheet_id)?;

    Ok(GridData {
        rows,
        col_widths,
        col_count: sheet.col_count,
        row_count: sheet.row_count,
        cell_styles,
    })
}

// ── Structural Mutations ─────────────────────────────────────────────────

pub fn resize_grid(
    conn: &Connection,
    sheet_id: &str,
    col_count: i64,
    row_count: i64,
) -> Result<(), String> {
    conn.execute(
        "UPDATE _sheets SET col_count = ?1, row_count = ?2, updated_at = ?3 WHERE id = ?4",
        params![col_count, row_count, now_ms(), sheet_id],
    )
    .map_err(|e| format!("resize: {e}"))?;
    Ok(())
}

pub fn set_col_width(
    conn: &Connection,
    sheet_id: &str,
    col: i64,
    width: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO _col_widths (sheet_id, col, width) VALUES (?1, ?2, ?3)
         ON CONFLICT(sheet_id, col) DO UPDATE SET width = ?3",
        params![sheet_id, col, width],
    )
    .map_err(|e| format!("set_col_width: {e}"))?;
    Ok(())
}

pub fn insert_rows(
    conn: &Connection,
    sheet_id: &str,
    at_row: i64,
    count: i64,
) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("tx: {e}"))?;
    tx.execute(
        "UPDATE _cells SET row = row + ?1 WHERE sheet_id = ?2 AND row >= ?3",
        params![count, sheet_id, at_row],
    )
    .map_err(|e| format!("shift rows: {e}"))?;
    tx.execute(
        "UPDATE _row_heights SET row = row + ?1 WHERE sheet_id = ?2 AND row >= ?3",
        params![count, sheet_id, at_row],
    )
    .map_err(|e| format!("shift heights: {e}"))?;
    tx.execute(
        "UPDATE _cell_styles SET row = row + ?1 WHERE sheet_id = ?2 AND row >= ?3",
        params![count, sheet_id, at_row],
    )
    .map_err(|e| format!("shift styles: {e}"))?;
    tx.execute(
        "UPDATE _sheets SET row_count = row_count + ?1, updated_at = ?2 WHERE id = ?3",
        params![count, now_ms(), sheet_id],
    )
    .map_err(|e| format!("expand: {e}"))?;
    tx.commit().map_err(|e| format!("commit: {e}"))?;
    Ok(())
}

pub fn delete_rows(
    conn: &Connection,
    sheet_id: &str,
    from_row: i64,
    count: i64,
) -> Result<(), String> {
    let tx = conn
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
    tx.execute(
        "DELETE FROM _row_heights WHERE sheet_id = ?1 AND row >= ?2 AND row < ?3",
        params![sheet_id, from_row, from_row + count],
    )
    .map_err(|e| format!("delete heights: {e}"))?;
    tx.execute(
        "UPDATE _row_heights SET row = row - ?1 WHERE sheet_id = ?2 AND row >= ?3",
        params![count, sheet_id, from_row + count],
    )
    .map_err(|e| format!("shift heights: {e}"))?;
    tx.execute(
        "DELETE FROM _cell_styles WHERE sheet_id = ?1 AND row >= ?2 AND row < ?3",
        params![sheet_id, from_row, from_row + count],
    )
    .map_err(|e| format!("delete styles: {e}"))?;
    tx.execute(
        "UPDATE _cell_styles SET row = row - ?1 WHERE sheet_id = ?2 AND row >= ?3",
        params![count, sheet_id, from_row + count],
    )
    .map_err(|e| format!("shift styles: {e}"))?;
    tx.execute(
        "UPDATE _sheets SET row_count = row_count - ?1, updated_at = ?2 WHERE id = ?3",
        params![count, now_ms(), sheet_id],
    )
    .map_err(|e| format!("shrink: {e}"))?;
    tx.commit().map_err(|e| format!("commit: {e}"))?;
    Ok(())
}

pub fn insert_cols(
    conn: &Connection,
    sheet_id: &str,
    at_col: i64,
    count: i64,
) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("tx: {e}"))?;
    tx.execute(
        "UPDATE _cells SET col = col + ?1 WHERE sheet_id = ?2 AND col >= ?3",
        params![count, sheet_id, at_col],
    )
    .map_err(|e| format!("shift cols: {e}"))?;
    tx.execute(
        "UPDATE _col_widths SET col = col + ?1 WHERE sheet_id = ?2 AND col >= ?3",
        params![count, sheet_id, at_col],
    )
    .map_err(|e| format!("shift widths: {e}"))?;
    tx.execute(
        "UPDATE _cell_styles SET col = col + ?1 WHERE sheet_id = ?2 AND col >= ?3",
        params![count, sheet_id, at_col],
    )
    .map_err(|e| format!("shift styles: {e}"))?;
    tx.execute(
        "UPDATE _sheets SET col_count = col_count + ?1, updated_at = ?2 WHERE id = ?3",
        params![count, now_ms(), sheet_id],
    )
    .map_err(|e| format!("expand: {e}"))?;
    tx.commit().map_err(|e| format!("commit: {e}"))?;
    Ok(())
}

pub fn delete_cols(
    conn: &Connection,
    sheet_id: &str,
    from_col: i64,
    count: i64,
) -> Result<(), String> {
    let tx = conn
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
    tx.execute(
        "DELETE FROM _col_widths WHERE sheet_id = ?1 AND col >= ?2 AND col < ?3",
        params![sheet_id, from_col, from_col + count],
    )
    .map_err(|e| format!("delete widths: {e}"))?;
    tx.execute(
        "UPDATE _col_widths SET col = col - ?1 WHERE sheet_id = ?2 AND col >= ?3",
        params![count, sheet_id, from_col + count],
    )
    .map_err(|e| format!("shift widths: {e}"))?;
    tx.execute(
        "DELETE FROM _cell_styles WHERE sheet_id = ?1 AND col >= ?2 AND col < ?3",
        params![sheet_id, from_col, from_col + count],
    )
    .map_err(|e| format!("delete styles: {e}"))?;
    tx.execute(
        "UPDATE _cell_styles SET col = col - ?1 WHERE sheet_id = ?2 AND col >= ?3",
        params![count, sheet_id, from_col + count],
    )
    .map_err(|e| format!("shift styles: {e}"))?;
    tx.execute(
        "UPDATE _sheets SET col_count = col_count - ?1, updated_at = ?2 WHERE id = ?3",
        params![count, now_ms(), sheet_id],
    )
    .map_err(|e| format!("shrink: {e}"))?;
    tx.commit().map_err(|e| format!("commit: {e}"))?;
    Ok(())
}

// ── History ──────────────────────────────────────────────────────────────

pub fn push_history(
    conn: &Connection,
    sheet_id: &str,
    action_type: &str,
    undo_data: &str,
    redo_data: &str,
) -> Result<(), String> {
    let now = now_ms();
    // New mutation invalidates the redo stack
    conn.execute("DELETE FROM _redo WHERE sheet_id = ?1", params![sheet_id])
        .map_err(|e| format!("clear redo: {e}"))?;
    // Prune old undo entries
    conn.execute(
        "DELETE FROM _history WHERE sheet_id = ?1 AND id NOT IN (SELECT id FROM _history WHERE sheet_id = ?1 ORDER BY id DESC LIMIT ?2)",
        params![sheet_id, HISTORY_LIMIT - 1],
    ).map_err(|e| format!("prune: {e}"))?;
    conn.execute(
        "INSERT INTO _history (sheet_id, action_type, undo_data, redo_data, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![sheet_id, action_type, undo_data, redo_data, now],
    ).map_err(|e| format!("push_history: {e}"))?;
    Ok(())
}

pub fn pop_undo(conn: &Connection, sheet_id: &str) -> Result<Option<HistoryEntry>, String> {
    let entry: Option<HistoryEntry> = conn.query_row(
        "SELECT id, sheet_id, action_type, undo_data, redo_data, created_at FROM _history WHERE sheet_id = ?1 ORDER BY id DESC LIMIT 1",
        params![sheet_id],
        |row| Ok(HistoryEntry {
            id: row.get(0)?, sheet_id: row.get(1)?, action_type: row.get(2)?,
            undo_data: row.get(3)?, redo_data: row.get(4)?, created_at: row.get(5)?,
        }),
    ).optional().map_err(|e| format!("pop_undo: {e}"))?;

    if let Some(ref e) = entry {
        // Remove from undo stack
        conn.execute("DELETE FROM _history WHERE id = ?1", params![e.id])
            .map_err(|e| format!("delete: {e}"))?;
        // Push to redo stack
        conn.execute(
            "INSERT INTO _redo (sheet_id, action_type, undo_data, redo_data, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![e.sheet_id, e.action_type, e.undo_data, e.redo_data, e.created_at],
        ).map_err(|e| format!("push redo: {e}"))?;
    }
    Ok(entry)
}

pub fn pop_redo(conn: &Connection, sheet_id: &str) -> Result<Option<HistoryEntry>, String> {
    let entry: Option<HistoryEntry> = conn.query_row(
        "SELECT id, sheet_id, action_type, undo_data, redo_data, created_at FROM _redo WHERE sheet_id = ?1 ORDER BY id DESC LIMIT 1",
        params![sheet_id],
        |row| Ok(HistoryEntry {
            id: row.get(0)?, sheet_id: row.get(1)?, action_type: row.get(2)?,
            undo_data: row.get(3)?, redo_data: row.get(4)?, created_at: row.get(5)?,
        }),
    ).optional().map_err(|e| format!("pop_redo: {e}"))?;

    if let Some(ref e) = entry {
        // Remove from redo stack
        conn.execute("DELETE FROM _redo WHERE id = ?1", params![e.id])
            .map_err(|e| format!("delete: {e}"))?;
        // Push back to undo stack
        conn.execute(
            "INSERT INTO _history (sheet_id, action_type, undo_data, redo_data, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![e.sheet_id, e.action_type, e.undo_data, e.redo_data, e.created_at],
        ).map_err(|e| format!("push history: {e}"))?;
    }
    Ok(entry)
}

// ── Views ────────────────────────────────────────────────────────────────

pub fn get_views(conn: &Connection, sheet_id: &str) -> Result<Vec<SheetView>, String> {
    let mut stmt = conn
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

pub fn save_view(
    conn: &Connection,
    sheet_id: &str,
    id: Option<&str>,
    name: &str,
    config_json: &str,
) -> Result<SheetView, String> {
    let now = now_ms();
    let view_id = id.map(|s| s.to_string()).unwrap_or_else(new_id);
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM _views WHERE id = ?1",
            params![view_id],
            |r| r.get::<_, i64>(0),
        )
        .map(|c| c > 0)
        .unwrap_or(false);

    if exists {
        conn.execute(
            "UPDATE _views SET name = ?1, config_json = ?2, updated_at = ?3 WHERE id = ?4",
            params![name, config_json, now, view_id],
        )
        .map_err(|e| format!("update view: {e}"))?;
    } else {
        let max_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) FROM _views WHERE sheet_id = ?1",
                params![sheet_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("max order: {e}"))?;
        conn.execute(
            "INSERT INTO _views (id, sheet_id, name, config_json, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![view_id, sheet_id, name, config_json, max_order + 1, now, now],
        ).map_err(|e| format!("insert view: {e}"))?;
    }
    conn.query_row(
        "SELECT id, sheet_id, name, config_json, sort_order, created_at, updated_at FROM _views WHERE id = ?1",
        params![view_id],
        |row| Ok(SheetView {
            id: row.get(0)?, sheet_id: row.get(1)?, name: row.get(2)?,
            config_json: row.get(3)?, sort_order: row.get(4)?,
            created_at: row.get(5)?, updated_at: row.get(6)?,
        }),
    ).map_err(|e| format!("get view: {e}"))
}

pub fn delete_view(conn: &Connection, view_id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM _views WHERE id = ?1", params![view_id])
        .map_err(|e| format!("delete_view: {e}"))?;
    Ok(())
}

// ── CSV ──────────────────────────────────────────────────────────────────

pub fn import_csv(
    conn: &Connection,
    sheet_id: &str,
    file_path: &str,
    has_header: bool,
) -> Result<ImportResult, String> {
    let reader = csv::ReaderBuilder::new()
        .has_headers(has_header)
        .from_path(file_path)
        .map_err(|e| format!("csv open: {e}"))?;
    import_csv_records(conn, sheet_id, reader, has_header)
}

/// [`import_csv`] over CSV text, for a single-file sheet held in memory
/// (Docs `.csv` files). Rows may differ in length, as in any CSV a person
/// keeps in a folder.
pub fn import_csv_text(
    conn: &Connection,
    sheet_id: &str,
    text: &str,
    has_header: bool,
) -> Result<ImportResult, String> {
    let reader = csv::ReaderBuilder::new()
        .has_headers(has_header)
        .flexible(true)
        .from_reader(text.as_bytes());
    import_csv_records(conn, sheet_id, reader, has_header)
}

fn import_csv_records<R: std::io::Read>(
    conn: &Connection,
    sheet_id: &str,
    mut reader: csv::Reader<R>,
    has_header: bool,
) -> Result<ImportResult, String> {
    let tx = conn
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
    ).map_err(|e| format!("expand: {e}"))?;

    tx.commit().map_err(|e| format!("commit: {e}"))?;
    Ok(ImportResult {
        rows_imported,
        cols_created: max_col,
    })
}

pub fn export_csv(conn: &Connection, sheet_id: &str, file_path: &str) -> Result<(), String> {
    let mut writer = export_csv_records(conn, sheet_id, || csv::Writer::from_path(file_path).map_err(|e| format!("csv create: {e}")))?;
    writer.flush().map_err(|e| format!("flush: {e}"))?;
    Ok(())
}

/// [`export_csv`] as CSV text, for a single-file sheet held in memory.
pub fn export_csv_text(conn: &Connection, sheet_id: &str) -> Result<String, String> {
    let writer = export_csv_records(conn, sheet_id, || Ok(csv::Writer::from_writer(Vec::new())))?;
    let bytes = writer.into_inner().map_err(|e| format!("flush: {e}"))?;
    String::from_utf8(bytes).map_err(|e| format!("csv text: {e}"))
}

/// Validate the sheet, then write its cells through the writer `open` makes
/// (opened only after the sheet is known to exist, as before).
fn export_csv_records<W: std::io::Write>(
    conn: &Connection,
    sheet_id: &str,
    open: impl FnOnce() -> Result<csv::Writer<W>, String>,
) -> Result<csv::Writer<W>, String> {
    let _sheet: Sheet = conn.query_row(
        "SELECT id, name, sort_order, col_count, row_count, created_at, updated_at FROM _sheets WHERE id = ?1",
        params![sheet_id],
        |row| Ok(Sheet {
            id: row.get(0)?, name: row.get(1)?, sort_order: row.get(2)?,
            col_count: row.get(3)?, row_count: row.get(4)?,
            created_at: row.get(5)?, updated_at: row.get(6)?,
        }),
    ).map_err(|e| format!("get sheet: {e}"))?;

    let mut writer = open()?;

    let mut stmt = conn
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

    Ok(writer)
}
