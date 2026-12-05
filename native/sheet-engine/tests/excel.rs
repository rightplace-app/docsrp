//! Excel parser core tests.
//!
//! Fixtures are generated with rust_xlsxwriter (the same crate the exporter
//! uses), so a green suite also proves reader/writer symmetry.
//! Plan: docs/superpowers/plans/2026-07-10-excel-01-parser-core-rust.md

use std::io::Write as _;
use std::path::Path;

use rp_applet_sheet_engine::excel;
use rp_applet_sheet_engine::spreadsheet::engine::SheetEngine;
use rust_xlsxwriter::{
    Color, ExcelDateTime, Format, FormatAlign, FormatBorder, Formula, Url, Workbook,
};

// ── fixtures ────────────────────────────────────────────────────────────

fn build_values_fixture(path: &Path) {
    let mut wb = Workbook::new();
    let ws = wb.add_worksheet(); // "Sheet1"
    ws.write_string(0, 0, "hello").unwrap();
    ws.write_number(0, 1, 42.5).unwrap();
    ws.write_boolean(0, 2, true).unwrap();
    let datefmt = Format::new().set_num_format("yyyy-mm-dd");
    ws.write_datetime_with_format(
        1,
        0,
        &ExcelDateTime::parse_from_str("2026-07-10").unwrap(),
        &datefmt,
    )
    .unwrap();
    // Excel always stores a cached result alongside the formula.
    ws.write_formula(1, 1, Formula::new("1+2").set_result("3"))
        .unwrap();
    let ws2 = wb.add_worksheet(); // "Sheet2"
    ws2.write_string(4, 3, "far").unwrap();
    wb.save(path).unwrap();
}

fn build_styled_fixture(path: &Path) {
    let mut wb = Workbook::new();
    let ws = wb.add_worksheet();
    let fmt = Format::new()
        .set_bold()
        .set_font_color(Color::RGB(0xFF0000))
        .set_background_color(Color::RGB(0xFFFF00))
        .set_num_format("#,##0.00")
        .set_border_top(FormatBorder::Thin)
        .set_align(FormatAlign::Center);
    ws.write_number_with_format(0, 0, 1234.5, &fmt).unwrap();
    ws.merge_range(2, 0, 2, 2, "merged", &Format::new())
        .unwrap();
    ws.set_column_width(1, 20.0).unwrap();
    ws.set_row_height(3, 30).unwrap();
    ws.write_url(4, 0, Url::new("https://example.com/"))
        .unwrap();
    wb.save(path).unwrap();
}

// ── error taxonomy ──────────────────────────────────────────────────────

#[test]
fn detect_format_maps_extensions() {
    assert_eq!(excel::detect_format(Path::new("a.XLSX")).unwrap(), "xlsx");
    assert_eq!(excel::detect_format(Path::new("a.xlsm")).unwrap(), "xlsx");
    assert_eq!(excel::detect_format(Path::new("a.xls")).unwrap(), "xls");
    assert_eq!(excel::detect_format(Path::new("a.xlsb")).unwrap(), "xlsb");
    assert_eq!(excel::detect_format(Path::new("a.ods")).unwrap(), "ods");
    assert!(excel::detect_format(Path::new("a.txt"))
        .unwrap_err()
        .starts_with("unsupported_format:"));
}

#[test]
fn cfb_magic_reports_password_protected() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("locked.xlsx");
    let mut f = std::fs::File::create(&p).unwrap();
    f.write_all(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0])
        .unwrap();
    drop(f);
    let err = excel::check_not_encrypted(&p, "xlsx").unwrap_err();
    assert!(err.starts_with("password_protected:"), "{err}");
    // Legacy .xls is legitimately a CFB container.
    assert!(excel::check_not_encrypted(&p, "xls").is_ok());
}

// ── values ──────────────────────────────────────────────────────────────

#[test]
fn read_values_and_dims() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("values.xlsx");
    build_values_fixture(&p);

    let mut wb = excel::read::open(&p).unwrap();
    assert_eq!(wb.format, "xlsx");
    let names: Vec<_> = wb.info.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, vec!["Sheet1", "Sheet2"]);
    assert!(!wb.info[0].hidden);

    let sv = excel::read::load_sheet(&mut wb, 0).unwrap();
    assert_eq!((sv.rows, sv.cols), (2, 3));
    let rows = excel::read::window(&sv, 0, 256, |_, _| None);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0][0].t, "s");
    assert_eq!(rows[0][0].v, Some(serde_json::json!("hello")));
    assert_eq!(rows[0][1].t, "n");
    assert_eq!(rows[0][2].t, "b");
    assert_eq!(rows[1][0].t, "d");
    assert!(rows[1][0].d.as_deref().unwrap().starts_with("2026-07-10"));
    assert_eq!(rows[1][1].f.as_deref(), Some("1+2")); // formula text, no '='
    assert_eq!(rows[1][1].t, "n"); // cached result 3 read as number

    let sv2 = excel::read::load_sheet(&mut wb, 1).unwrap();
    assert_eq!((sv2.rows, sv2.cols), (5, 4));
}

// ── presentation ────────────────────────────────────────────────────────

#[test]
fn presentation_reads_styles_geometry_links() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("styled.xlsx");
    build_styled_fixture(&p);

    let table = excel::presentation::load_styles(&p).unwrap();
    let pres = excel::presentation::load_sheet_presentation(&p, 0, &table).unwrap();

    let sid = *pres
        .style_map
        .get(&(0, 0))
        .expect("styled cell has a style id");
    let rs = &table.styles[sid as usize];
    assert_eq!(rs.style.bold, Some(true));
    assert_eq!(rs.style.text_color.as_deref(), Some("#FF0000"));
    assert_eq!(rs.style.bg_color.as_deref(), Some("#FFFF00"));
    assert_eq!(rs.num_fmt.as_deref(), Some("#,##0.00"));
    let nf = rs.style.number_format.as_ref().unwrap();
    assert_eq!(nf.decimals, Some(2));
    assert_eq!(nf.separator, Some(true));
    assert_eq!(rs.style.text_align.as_deref(), Some("center"));
    let bt = rs.style.border_top.as_ref().unwrap();
    assert_eq!(bt.style.as_deref(), Some("solid"));

    assert!(pres.merges.contains(&excel::MergeRange {
        r0: 2,
        c0: 0,
        r1: 2,
        c1: 2
    }));
    assert!(
        pres.col_widths.iter().any(|w| w.c == 1 && w.width == 145),
        "col widths: {:?}",
        pres.col_widths
    );
    assert!(
        pres.row_heights.iter().any(|h| h.r == 3 && h.height == 40),
        "row heights: {:?}",
        pres.row_heights
    );
    assert!(pres
        .hyperlinks
        .iter()
        .any(|l| l.r == 4 && l.c == 0 && l.url.starts_with("https://example.com")));
    assert!(pres.rows >= 5 && pres.cols >= 3);
}

#[test]
fn values_only_formats_have_no_presentation() {
    assert!(excel::presentation::is_xlsx_family("xlsx"));
    assert!(!excel::presentation::is_xlsx_family("xls"));
    assert!(!excel::presentation::is_xlsx_family("ods"));
}

// ── helpers ─────────────────────────────────────────────────────────────

#[test]
fn a1_helpers() {
    use excel::presentation::{a1_range, a1_to_rc};
    assert_eq!(a1_to_rc("A1"), Some((0, 0)));
    assert_eq!(a1_to_rc("C5"), Some((4, 2)));
    assert_eq!(a1_to_rc("AB10"), Some((9, 27)));
    assert_eq!(a1_to_rc("$B$2"), Some((1, 1)));
    assert_eq!(a1_to_rc("1A"), None);
    let r = a1_range("A1:B2").unwrap();
    assert_eq!((r.r0, r.c0, r.r1, r.c1), (0, 0, 1, 1));
    let single = a1_range("C3").unwrap();
    assert_eq!((single.r0, single.c0, single.r1, single.c1), (2, 2, 2, 2));
}

#[test]
fn number_and_date_format_mapping() {
    use excel::presentation::{is_date_format, map_date_format, map_number_format};

    let nf = map_number_format("#,##0.00").unwrap();
    assert_eq!((nf.decimals, nf.separator), (Some(2), Some(true)));
    let nf = map_number_format("0").unwrap();
    assert_eq!((nf.decimals, nf.separator), (Some(0), Some(false)));
    // Percent / text / general are NOT representable natively -> None.
    assert!(map_number_format("0%").is_none());
    assert!(map_number_format("General").is_none());
    assert!(map_number_format("@").is_none());

    assert!(is_date_format(14, "m/d/yyyy"));
    assert!(!is_date_format(0, "General"));
    assert!(!is_date_format(2, "0.00"));

    // Only the native DATE_FORMAT_PRESETS tokens are ever emitted.
    assert_eq!(map_date_format("yyyy-mm-dd").as_deref(), Some("YYYY-MM-DD"));
    assert_eq!(map_date_format("m/d/yyyy").as_deref(), Some("MM/DD/YYYY"));
    assert_eq!(map_date_format("dd/mm/yyyy").as_deref(), Some("DD/MM/YYYY"));
    assert_eq!(map_date_format("d-mmm-yy").as_deref(), Some("MMM D, YYYY"));
    assert_eq!(
        map_date_format("yyyy-mm-dd hh:mm:ss").as_deref(),
        Some("YYYY-MM-DD HH:mm:ss")
    );
    assert_eq!(map_date_format("h:mm"), None); // time-only: no native token
}

#[test]
fn tint_lightens_and_darkens() {
    // Positive tint moves toward white, negative toward black.
    assert_eq!(excel::presentation::apply_tint("#808080", 0.0), "#808080");
    let lighter = excel::presentation::apply_tint("#808080", 0.5);
    let darker = excel::presentation::apply_tint("#808080", -0.5);
    assert!(lighter > "#808080".to_string(), "lighter: {lighter}");
    assert!(darker < "#808080".to_string(), "darker: {darker}");
}

// ── viewer ops (the bodies behind cmd_excel_*) ──────────────────────────

#[test]
fn ops_serve_info_meta_and_range() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("cmd.xlsx");
    build_styled_fixture(&p);

    let info = excel::ops::workbook_info(&p).unwrap();
    assert!(info.ok);
    assert_eq!(info.format, "xlsx");
    assert_eq!(info.sheets.len(), 1);

    let meta = excel::ops::sheet_meta(&p, 0).unwrap();
    assert!(meta.ok);
    assert!(meta.rows >= 5 && meta.cols >= 3);
    assert!(!meta.styles.is_empty());
    assert!(meta.merges.iter().any(|m| m.r0 == 2 && m.c1 == 2));

    let range = excel::ops::get_range(&p, 0, 0, 256).unwrap();
    assert_eq!(range.rows.len() as u32, meta.rows.min(256));
    // The styled cell carries its style id into the window.
    assert!(range.rows[0][0].s.is_some());
}

#[test]
fn get_range_clamps_to_cell_cap() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("wide.xlsx");
    let mut wb = Workbook::new();
    let ws = wb.add_worksheet();
    for c in 0..200u16 {
        ws.write_number(0, c, c as f64).unwrap();
    }
    for r in 0..2000u32 {
        ws.write_number(r, 0, r as f64).unwrap();
    }
    wb.save(&p).unwrap();

    // 200 cols => the 50k-cell cap allows 250 rows per window.
    let range = excel::ops::get_range(&p, 0, 0, 2000).unwrap();
    assert_eq!(range.rows.len(), 250);
}

#[test]
fn ops_report_unsupported_and_missing_sheet() {
    let dir = tempfile::tempdir().unwrap();
    let txt = dir.path().join("notes.txt");
    std::fs::write(&txt, b"hello").unwrap();
    assert!(excel::ops::workbook_info(&txt)
        .unwrap_err()
        .starts_with("unsupported_format:"));

    let p = dir.path().join("one.xlsx");
    build_values_fixture(&p);
    assert!(excel::ops::sheet_meta(&p, 99)
        .unwrap_err()
        .starts_with("parse_error:"));
}

// ── cache ───────────────────────────────────────────────────────────────

#[test]
fn cache_revalidates_on_change_and_evicts_lru() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("c.xlsx");
    build_values_fixture(&p); // 2 sheets

    let n = excel::cache::with_workbook(&p, |e| Ok(e.info.len())).unwrap();
    assert_eq!(n, 2);

    // Rewrite with 1 sheet -> (mtime, size) changes -> reopen on next access.
    {
        let mut wb = Workbook::new();
        wb.add_worksheet().write_string(0, 0, "solo").unwrap();
        wb.save(&p).unwrap();
    }
    let n = excel::cache::with_workbook(&p, |e| Ok(e.info.len())).unwrap();
    assert_eq!(n, 1, "cache must revalidate on (mtime,size) change");

    // Capacity is 3: opening 3 more workbooks evicts `p`.
    for i in 0..3 {
        let q = dir.path().join(format!("e{i}.xlsx"));
        build_values_fixture(&q);
        excel::cache::with_workbook(&q, |_| Ok(())).unwrap();
    }
    assert!(
        !excel::cache::debug_contains(&p),
        "LRU should have evicted p"
    );
}

#[test]
fn cache_lazy_accessors_load_values_and_presentation() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("lazy.xlsx");
    build_styled_fixture(&p);

    excel::cache::with_workbook(&p, |e| {
        let sv = e.sheet_values(0)?;
        assert!(sv.rows >= 5);
        let pres = e.sheet_presentation(0)?.expect("xlsx has presentation");
        assert!(!pres.style_map.is_empty());
        Ok(())
    })
    .unwrap();
}

// ── import ──────────────────────────────────────────────────────────────

#[test]
fn parse_for_import_maps_values_styles_merges() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("imp.xlsx");
    build_styled_fixture(&p);

    let opts = excel::import::ImportOptions {
        sheets: None,
        include_merges: true,
    };
    let sheets = excel::import::parse_for_import(&p, &opts).unwrap();
    assert_eq!(sheets.len(), 1);
    let s = &sheets[0];

    let get = |col: i64, row: i64| {
        s.cells
            .iter()
            .find(|c| c.col == col && c.row == row)
            .map(|c| c.value.clone())
    };
    assert_eq!(get(0, 0).as_deref(), Some("1234.5"));
    assert_eq!(get(0, 2).as_deref(), Some("merged"));

    let style_at = |col: i64, row: i64| {
        s.styles
            .iter()
            .find(|e| e.col == col && e.row == row)
            .map(|e| e.style.clone())
    };
    assert_eq!(style_at(0, 0).unwrap().bold, Some(true));
    assert_eq!(style_at(0, 2).unwrap().colspan, Some(3));
    assert!(style_at(0, 4)
        .unwrap()
        .link_url
        .as_deref()
        .unwrap()
        .starts_with("https://example.com"));
    assert!(s.col_widths.contains(&(1, 145)));
    assert!(s.row_heights.contains(&(3, 40)));
}

#[test]
fn import_takes_cached_formula_values_not_formulas() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("f.xlsx");
    build_values_fixture(&p);
    let sheets = excel::import::parse_for_import(
        &p,
        &excel::import::ImportOptions {
            sheets: Some(vec![0]),
            include_merges: true,
        },
    )
    .unwrap();
    let s = &sheets[0];
    // (1,1) holds =1+2 with cached result 3 -> the VALUE is imported.
    let v = s.cells.iter().find(|c| c.col == 1 && c.row == 1).unwrap();
    assert_eq!(v.value, "3");
    assert!(!v.value.starts_with('='));
    // Booleans and dates normalize.
    assert_eq!(
        s.cells
            .iter()
            .find(|c| c.col == 2 && c.row == 0)
            .unwrap()
            .value,
        "TRUE"
    );
    assert_eq!(
        s.cells
            .iter()
            .find(|c| c.col == 0 && c.row == 1)
            .unwrap()
            .value,
        "2026-07-10"
    );
}

// ── export ──────────────────────────────────────────────────────────────

#[test]
fn export_writes_values_styles_merges_readable_by_our_reader() {
    use rp_applet_sheet_engine::spreadsheet::types::{CellStyle, NumberFormat};
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("out.xlsx");

    let mut styles = std::collections::HashMap::new();
    styles.insert(
        "0:0".to_string(),
        CellStyle {
            bold: Some(true),
            number_format: Some(NumberFormat {
                decimals: Some(2),
                separator: Some(true),
            }),
            ..Default::default()
        },
    );
    styles.insert(
        "0:2".to_string(),
        CellStyle {
            colspan: Some(3),
            ..Default::default()
        },
    );

    let sheet = excel::write::SheetExportData {
        name: "My [Sheet]: with a very very very long name".to_string(),
        cells: vec![
            (0, 0, "1234.5".into()),
            (1, 0, "TRUE".into()),
            (0, 1, "=1+2".into()),
            (0, 2, "merged".into()),
        ],
        styles,
        col_widths: vec![None, Some(145)],
        row_count: 3,
        col_count: 3,
    };
    excel::write::export_sheets(&[sheet], out.to_str().unwrap()).unwrap();

    let mut wb = excel::read::open(&out).unwrap();
    assert!(wb.info[0].name.chars().count() <= 31 && !wb.info[0].name.contains('['));
    let sv = excel::read::load_sheet(&mut wb, 0).unwrap();
    let rows = excel::read::window(&sv, 0, 10, |_, _| None);
    assert_eq!(rows[0][0].t, "n");
    assert_eq!(rows[0][1].t, "b");
    assert_eq!(rows[1][0].f.as_deref(), Some("1+2"));

    let table = excel::presentation::load_styles(&out).unwrap();
    let pres = excel::presentation::load_sheet_presentation(&out, 0, &table).unwrap();
    let sid = pres.style_map.get(&(0, 0)).unwrap();
    assert_eq!(table.styles[*sid as usize].style.bold, Some(true));
    assert!(pres.merges.contains(&excel::MergeRange {
        r0: 2,
        c0: 0,
        r1: 2,
        c1: 2
    }));
    assert!(pres
        .col_widths
        .iter()
        .any(|w| w.c == 1 && (140..=150).contains(&w.width)));
}

#[test]
fn sheet_name_sanitizer() {
    let mut taken = std::collections::HashSet::new();
    let a = excel::write::sanitize_sheet_name(
        "Bad[Name]:really/really\\really*long?name over 31 chars",
        &mut taken,
    );
    assert!(a.chars().count() <= 31, "len {}", a.chars().count());
    assert!(!a.contains('[') && !a.contains('/') && !a.contains('*'));
    let b = excel::write::sanitize_sheet_name(&a, &mut taken);
    assert_ne!(a, b, "duplicate names must get a suffix");
    assert!(b.chars().count() <= 31);
    assert_eq!(
        excel::write::sanitize_sheet_name("   ", &mut taken),
        "Sheet"
    );
}

#[test]
fn export_import_round_trip_preserves_values_and_styles() {
    use rp_applet_sheet_engine::spreadsheet::types::CellStyle;
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("rt.xlsx");

    let mut styles = std::collections::HashMap::new();
    styles.insert(
        "0:0".to_string(),
        CellStyle {
            bold: Some(true),
            text_color: Some("#FF0000".into()),
            ..Default::default()
        },
    );
    styles.insert(
        "0:1".to_string(),
        CellStyle {
            colspan: Some(2),
            ..Default::default()
        },
    );
    styles.insert(
        "1:2".to_string(),
        CellStyle {
            date_format: Some("YYYY-MM-DD".into()),
            ..Default::default()
        },
    );

    let sheet = excel::write::SheetExportData {
        name: "Data".to_string(),
        cells: vec![
            (0, 0, "hello".into()),
            (0, 1, "spanned".into()),
            (1, 2, "2026-07-10".into()),
            (2, 3, "42".into()),
        ],
        styles,
        col_widths: vec![],
        row_count: 4,
        col_count: 3,
    };
    excel::write::export_sheets(&[sheet], out.to_str().unwrap()).unwrap();

    let imported = excel::import::parse_for_import(
        &out,
        &excel::import::ImportOptions {
            sheets: None,
            include_merges: true,
        },
    )
    .unwrap();
    let s = &imported[0];
    let val = |c: i64, r: i64| {
        s.cells
            .iter()
            .find(|e| e.col == c && e.row == r)
            .map(|e| e.value.clone())
    };
    assert_eq!(val(0, 0).as_deref(), Some("hello"));
    assert_eq!(val(0, 1).as_deref(), Some("spanned"));
    assert_eq!(
        val(1, 2).as_deref(),
        Some("2026-07-10"),
        "date round-trips as ISO"
    );
    assert_eq!(val(2, 3).as_deref(), Some("42"));

    let st = |c: i64, r: i64| {
        s.styles
            .iter()
            .find(|e| e.col == c && e.row == r)
            .map(|e| e.style.clone())
    };
    assert_eq!(st(0, 0).unwrap().bold, Some(true));
    assert_eq!(st(0, 0).unwrap().text_color.as_deref(), Some("#FF0000"));
    assert_eq!(st(0, 1).unwrap().colspan, Some(2));
    assert_eq!(st(1, 2).unwrap().date_format.as_deref(), Some("YYYY-MM-DD"));
}

// ── engine integration (real SQLite backend) ────────────────────────────

fn open_db_engine(db: &Path) -> impl SheetEngine {
    use rp_applet_sheet_engine::spreadsheet::{
        db_backend::DbBackend, engine::Spreadsheet, sqlite_table_meta::SqliteTableMeta,
        types::Capabilities,
    };
    // Mirrors resolve_engine()'s "spreadsheet" arm in unified_commands.rs.
    let data = DbBackend::open_file(db).unwrap();
    let meta = SqliteTableMeta::open_file(db).unwrap();
    let caps = Capabilities {
        formulas: true,
        undo: true,
        redo: true,
        views: true,
        cell_styles: true,
        multi_sheet: true,
    };
    Spreadsheet::new(data, meta, caps)
}

#[test]
fn import_excel_creates_one_sheet_per_workbook_sheet_with_styles() {
    use rp_applet_sheet_engine::spreadsheet::types::ExcelImportOptions;
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("data.db");
    let mut engine = open_db_engine(&db);

    let p = dir.path().join("imp.xlsx");
    build_styled_fixture(&p);

    let res = engine
        .import_excel(p.to_str().unwrap(), &ExcelImportOptions::default())
        .unwrap();
    assert_eq!(res.sheets_imported, 1);
    assert!(res.rows_imported >= 5);

    let sheets = engine.list_sheets().unwrap();
    assert_eq!(sheets.len(), 1);

    let grid = engine.get_grid(&sheets[0].id).unwrap();
    // Style keys are "col:row" (sqlite_table_meta::get_cell_styles).
    let styled = grid.cell_styles.get("0:0").expect("style persisted at 0:0");
    assert_eq!(styled.bold, Some(true));
    assert_eq!(styled.bg_color.as_deref(), Some("#FFFF00"));
    assert_eq!(grid.cell_styles.get("0:2").unwrap().colspan, Some(3));
    // Column width survived (col 1 = 145px).
    assert_eq!(grid.col_widths.get(1).copied().flatten(), Some(145));
}

#[test]
fn import_excel_dedupes_sheet_names_across_imports() {
    use rp_applet_sheet_engine::spreadsheet::types::ExcelImportOptions;
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("data.db");
    let mut engine = open_db_engine(&db);

    let p = dir.path().join("v.xlsx");
    build_values_fixture(&p); // Sheet1 + Sheet2

    engine
        .import_excel(p.to_str().unwrap(), &ExcelImportOptions::default())
        .unwrap();
    engine
        .import_excel(p.to_str().unwrap(), &ExcelImportOptions::default())
        .unwrap();

    let names: Vec<String> = engine
        .list_sheets()
        .unwrap()
        .into_iter()
        .map(|s| s.name)
        .collect();
    assert_eq!(names.len(), 4);
    assert!(names.contains(&"Sheet1".to_string()));
    assert!(
        names.contains(&"Sheet1 (2)".to_string()),
        "names: {names:?}"
    );
    assert!(
        names.contains(&"Sheet2 (2)".to_string()),
        "names: {names:?}"
    );
}

#[test]
fn engine_export_excel_round_trips_through_import() {
    use rp_applet_sheet_engine::spreadsheet::types::ExcelImportOptions;
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("data.db");
    let mut engine = open_db_engine(&db);

    let src = dir.path().join("src.xlsx");
    build_styled_fixture(&src);
    engine
        .import_excel(src.to_str().unwrap(), &ExcelImportOptions::default())
        .unwrap();

    let out = dir.path().join("out.xlsx");
    engine.export_excel(None, out.to_str().unwrap()).unwrap();
    assert!(out.exists());

    // Re-import the export into a second, empty spreadsheet.
    let db2 = dir.path().join("data2.db");
    let mut engine2 = open_db_engine(&db2);
    engine2
        .import_excel(out.to_str().unwrap(), &ExcelImportOptions::default())
        .unwrap();

    let sheets = engine2.list_sheets().unwrap();
    let grid = engine2.get_grid(&sheets[0].id).unwrap();

    let cell = |row: i64, col: &str| -> Option<String> {
        grid.rows
            .iter()
            .find(|r| r.row_index == row)
            .and_then(|r| r.cells.get(col))
            .map(|c| c.raw.clone())
    };
    assert_eq!(cell(0, "A").as_deref(), Some("1234.5"));
    assert_eq!(cell(2, "A").as_deref(), Some("merged"));

    let styled = grid
        .cell_styles
        .get("0:0")
        .expect("bold survived the round trip");
    assert_eq!(styled.bold, Some(true));
    assert_eq!(styled.bg_color.as_deref(), Some("#FFFF00"));
    assert_eq!(grid.cell_styles.get("0:2").unwrap().colspan, Some(3));
}

#[test]
fn export_excel_selects_only_requested_sheets() {
    use rp_applet_sheet_engine::spreadsheet::types::ExcelImportOptions;
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("data.db");
    let mut engine = open_db_engine(&db);

    let src = dir.path().join("two.xlsx");
    build_values_fixture(&src); // 2 sheets
    engine
        .import_excel(src.to_str().unwrap(), &ExcelImportOptions::default())
        .unwrap();

    let sheets = engine.list_sheets().unwrap();
    let only = vec![sheets[0].id.clone()];
    let out = dir.path().join("one.xlsx");
    engine
        .export_excel(Some(&only), out.to_str().unwrap())
        .unwrap();

    let wb = excel::read::open(&out).unwrap();
    assert_eq!(wb.info.len(), 1);
    assert_eq!(wb.info[0].name, sheets[0].name);
}
