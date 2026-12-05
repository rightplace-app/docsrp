// Viewer read operations. Tauri-free so they stay unit-testable; the
// #[tauri::command] wrappers in commands.rs add spawn_blocking + the
// base_path sandbox (mirrors the pdf module's ops/commands split).

use std::path::Path;

use super::{cache, read, RangePayload, SheetMetaPayload, WorkbookInfo};

/// Hard cap on one `get_range` reply. Rows are clamped, never erred — the
/// viewer simply asks for the next window.
pub const MAX_CELLS_PER_RANGE: u32 = 50_000;

pub fn workbook_info(path: &Path) -> Result<WorkbookInfo, String> {
    cache::with_workbook(path, |e| {
        Ok(WorkbookInfo {
            ok: true,
            format: e.format.clone(),
            sheets: e.info.clone(),
        })
    })
}

pub fn sheet_meta(path: &Path, sheet_index: usize) -> Result<SheetMetaPayload, String> {
    cache::with_workbook(path, |e| {
        // Force both lazy parses, then read them back immutably.
        e.sheet_values(sheet_index)?;
        let _ = e.sheet_presentation(sheet_index)?;

        let sv = &e.values[&sheet_index];
        let (mut rows, mut cols) = (sv.rows, sv.cols);

        let mut payload = SheetMetaPayload {
            ok: true,
            ..Default::default()
        };
        if let Some(p) = e.pres.get(&sheet_index) {
            // The presentation scan sees styled-but-empty cells the value
            // range omits, so take the max of both.
            rows = rows.max(p.rows);
            cols = cols.max(p.cols);
            payload.merges = p.merges.clone();
            payload.col_widths = p.col_widths.clone();
            payload.row_heights = p.row_heights.clone();
            payload.hyperlinks = p.hyperlinks.clone();
        }
        if let Some(t) = &e.styles {
            payload.styles = t.styles.clone();
        }
        payload.rows = rows;
        payload.cols = cols;
        Ok(payload)
    })
}

pub fn get_range(
    path: &Path,
    sheet_index: usize,
    start_row: u32,
    end_row: u32,
) -> Result<RangePayload, String> {
    cache::with_workbook(path, |e| {
        e.sheet_values(sheet_index)?;
        let _ = e.sheet_presentation(sheet_index)?;

        // Cloned to release the borrow on `e` before `values` is re-borrowed;
        // bounded by the styled-cell count, which is small in practice.
        let style_map = e
            .pres
            .get(&sheet_index)
            .map(|p| p.style_map.clone())
            .unwrap_or_default();

        let sv = &e.values[&sheet_index];
        let max_rows = (MAX_CELLS_PER_RANGE / sv.cols.max(1)).max(1);
        let end = end_row.min(start_row.saturating_add(max_rows));
        let rows = read::window(sv, start_row, end, |r, c| style_map.get(&(r, c)).copied());
        Ok(RangePayload { ok: true, rows })
    })
}
