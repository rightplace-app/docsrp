use std::path::Path;

use super::csv_store::CsvMeta;
use super::sqlite_table_meta::SqliteTableMeta;
use super::traits::TableMeta;

/// Migrate column widths from a legacy `meta.json` into the new `table.db`
/// SQLite store. The migration is idempotent — if `_col_widths` already has
/// rows we skip the work. `meta.json` is left in place because `csv_store`
/// still reads it for sheet listings.
pub fn migrate_csv_meta_to_table_db(
    folder: &Path,
    meta: &mut SqliteTableMeta,
) -> Result<(), String> {
    let meta_json_path = folder.join("meta.json");

    // Nothing to migrate if meta.json doesn't exist.
    if !meta_json_path.exists() {
        return Ok(());
    }

    // Skip if table.db already has column-width data (migration already ran).
    let has_rows: bool = meta
        .conn()
        .query_row("SELECT COUNT(*) FROM _col_widths", [], |r| {
            r.get::<_, i64>(0)
        })
        .map(|c| c > 0)
        .unwrap_or(false);

    if has_rows {
        return Ok(());
    }

    // Read the legacy meta.json.
    let content = std::fs::read_to_string(&meta_json_path)
        .map_err(|e| format!("migration: read meta.json: {e}"))?;
    let csv_meta: CsvMeta =
        serde_json::from_str(&content).map_err(|e| format!("migration: parse meta.json: {e}"))?;

    // Migrate each sheet's column widths into table.db.
    for (sheet_id, widths) in &csv_meta.col_widths {
        for (col_str, width) in widths {
            if let Ok(col) = col_str.parse::<i64>() {
                meta.set_col_width(sheet_id, col, *width)?;
            }
        }
    }

    Ok(())
}
