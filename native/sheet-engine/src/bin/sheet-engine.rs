use rp_applet_sheet_engine::spreadsheet::db_backend::DbBackend;
use rp_applet_sheet_engine::spreadsheet::dual_backend::DualBackend;
use rp_applet_sheet_engine::spreadsheet::engine::{SheetEngine, Spreadsheet};
use rp_applet_sheet_engine::spreadsheet::csv_window;
use rp_applet_sheet_engine::spreadsheet::migration;
use rp_applet_sheet_engine::spreadsheet::sqlite_table_meta::SqliteTableMeta;
use rp_applet_sheet_engine::spreadsheet::{csv_store, store, types};
use rp_applet_sheet_engine::spreadsheet::traits::DataBackend;
use serde_json::{json, Value};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

const MAX_FRAME: usize = 16 * 1024 * 1024;

fn validate_existing_database(path: &Path, csv: bool, initialize: bool) -> Result<(), String> {
    if !path.exists() || std::fs::metadata(path).map_err(|e| format!("inspect database: {e}"))?.len() == 0 {
        if initialize { return Ok(()); }
        if csv {
            let folder = path.parent().ok_or("CSV folder is missing")?;
            csv_store::open_csv_resource(folder)?;
            return Ok(());
        }
        return Err("spreadsheet database is missing or empty".into());
    }
    // Do not use immutable mode: a retained database may have a live WAL.
    let connection = rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("open existing database for validation: {e}"))?;
    let integrity: String = connection.query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(|e| format!("validate existing database: {e}"))?;
    if integrity != "ok" { return Err(format!("existing spreadsheet database is corrupt: {integrity}")); }
    let mut statement = connection.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .map_err(|e| format!("inspect database: {e}"))?;
    let tables: Vec<String> = statement.query_map([], |row| row.get(0))
        .map_err(|e| format!("inspect database: {e}"))?
        .collect::<Result<_, _>>().map_err(|e| format!("inspect database: {e}"))?;
    if tables.is_empty() {
        if initialize { return Ok(()); }
        if csv { csv_store::open_csv_resource(path.parent().ok_or("CSV folder is missing")?)?; return Ok(()); }
        return Err("spreadsheet database is empty".into());
    }
    let has = |name: &str| tables.iter().any(|table| table == name);
    let columns = |table: &str, required: &[&str]| -> Result<bool, String> {
        if !has(table) { return Ok(false); }
        let mut stmt = connection.prepare(&format!("PRAGMA table_info(\"{}\")", table)).map_err(|e| e.to_string())?;
        let names: Vec<String> = stmt.query_map([], |row| row.get(1)).map_err(|e| e.to_string())?
            .collect::<Result<_, _>>().map_err(|e| e.to_string())?;
        Ok(required.iter().all(|name| names.iter().any(|value| value == name)))
    };
    let cells = columns("_cells", &["sheet_id", "col", "row", "value"])?;
    let sheets = columns("_sheets", &["id", "name", "sort_order", "col_count", "row_count", "created_at", "updated_at"])?;
    let sync = columns("_csv_sync", &["sheet_id", "last_write_hash", "last_sync_at"])?;
    if has("_meta") && !columns("_meta", &["key", "value"])? { return Err("incompatible spreadsheet metadata".into()); }
    if (has("_cells") && !cells) || (has("_sheets") && !sheets) || (has("_csv_sync") && !sync) {
        return Err("incompatible spreadsheet database schema".into());
    }
    let meta_shapes: &[(&str, &[&str])] = &[
        ("_col_widths", &["sheet_id", "col", "width"]),
        ("_row_heights", &["sheet_id", "row", "height"]),
        ("_cell_styles", &["sheet_id", "col", "row", "style"]),
        ("_history", &["id", "sheet_id", "action_type", "undo_data", "redo_data", "created_at"]),
        ("_redo", &["id", "sheet_id", "action_type", "undo_data", "redo_data", "created_at"]),
        ("_views", &["id", "sheet_id", "name", "config_json", "sort_order", "created_at", "updated_at"]),
    ];
    let mut complete_meta = true;
    for (table, required) in meta_shapes {
        let valid = columns(table, required)?;
        if has(table) && !valid { return Err("incompatible spreadsheet metadata schema".into()); }
        complete_meta &= valid;
    }
    if if csv { (cells && sync) || complete_meta } else { sheets && cells } { return Ok(()); }
    // A partial owned schema is recoverable only on bootstrap and only when
    // all its owned tables are empty. Foreign-only stores are never adopted.
    let owned = ["_meta", "_sheets", "_cells", "_col_widths", "_row_heights", "_history", "_redo", "_cell_styles", "_views", "_columns", "_csv_sync"];
    if initialize && tables.iter().all(|name| owned.contains(&name.as_str())) {
        for name in &tables {
            let count: i64 = connection.query_row(&format!("SELECT COUNT(*) FROM \"{}\"", name), [], |row| row.get(0)).map_err(|e| e.to_string())?;
            if count != 0 { return Err("incomplete retained spreadsheet database".into()); }
        }
        return Ok(());
    }
    Err("existing database is not a compatible spreadsheet store".into())
}

fn read_frame<R: Read>(reader: &mut R) -> Result<Vec<u8>, String> {
    let mut header = [0u8; 4];
    reader
        .read_exact(&mut header)
        .map_err(|e| format!("frame header: {e}"))?;
    let length = u32::from_be_bytes(header) as usize;
    if length == 0 || length > MAX_FRAME {
        return Err("frame length is invalid".into());
    }
    let mut body = vec![0; length];
    reader
        .read_exact(&mut body)
        .map_err(|e| format!("frame body: {e}"))?;
    Ok(body)
}

fn write_frame<W: Write>(writer: &mut W, value: &Value) -> Result<(), String> {
    let body = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    if body.len() > MAX_FRAME {
        return Err("response frame exceeds limit".into());
    }
    writer
        .write_all(&(body.len() as u32).to_be_bytes())
        .map_err(|e| e.to_string())?;
    writer.write_all(&body).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())
}

fn open_engine(
    database_path: &Path,
    root_path: &Path,
    csv: bool,
    initialize: bool,
    title: &str,
) -> Result<Box<dyn SheetEngine>, String> {
    validate_existing_database(database_path, csv, initialize)?;
    if csv {
        let folder = database_path
            .parent()
            .ok_or("CSV database folder is missing")?
            .to_path_buf();
        if initialize && !folder.join("meta.json").exists() {
            csv_store::ensure_csv_resource(&folder, title)?;
        }
        let mut data = DualBackend::open(folder.clone(), database_path)?;
        data.open()?;
        let mut meta = SqliteTableMeta::open_file(database_path)?;
        migration::migrate_csv_meta_to_table_db(&folder, &mut meta)?;
        let engine = Spreadsheet::new(data, meta, full_capabilities());
        Ok(Box::new(engine))
    } else {
        let existed = database_path.exists();
        if initialize {
            let conn = store::open_db(database_path)?;
            let empty: bool = conn
                .query_row(
                    "SELECT (SELECT COUNT(*) FROM _meta) = 0
                    AND (SELECT COUNT(*) FROM _sheets) = 0
                    AND (SELECT COUNT(*) FROM _cells) = 0
                    AND (SELECT COUNT(*) FROM _col_widths) = 0
                    AND (SELECT COUNT(*) FROM _row_heights) = 0
                    AND (SELECT COUNT(*) FROM _history) = 0
                    AND (SELECT COUNT(*) FROM _redo) = 0
                    AND (SELECT COUNT(*) FROM _cell_styles) = 0
                    AND (SELECT COUNT(*) FROM _views) = 0
                    AND (SELECT COUNT(*) FROM _columns) = 0",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| format!("inspect spreadsheet initialization state: {e}"))?;
            if !existed || empty {
                let tx = conn
                    .unchecked_transaction()
                    .map_err(|e| format!("begin spreadsheet initialization: {e}"))?;
                store::create_spreadsheet(&tx, title)?;
                tx.commit()
                    .map_err(|e| format!("commit spreadsheet initialization: {e}"))?;
            }
        }
        let data = DbBackend::open_file(database_path)?;
        let meta = SqliteTableMeta::open_file(database_path)?;
        let engine = Spreadsheet::new(data, meta, full_capabilities());
        let _ = root_path;
        Ok(Box::new(engine))
    }
}

fn full_capabilities() -> types::Capabilities {
    types::Capabilities {
        formulas: true,
        undo: true,
        redo: true,
        views: true,
        cell_styles: true,
        multi_sheet: true,
    }
}

fn required<'a>(args: &'a Value, key: &str) -> Result<&'a Value, String> {
    args.get(key).ok_or_else(|| format!("missing {key}"))
}
fn string(args: &Value, key: &str) -> Result<String, String> {
    required(args, key)?
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("invalid {key}"))
}
fn integer(args: &Value, key: &str) -> Result<i64, String> {
    required(args, key)?
        .as_i64()
        .ok_or_else(|| format!("invalid {key}"))
}
fn decode<T: serde::de::DeserializeOwned>(args: &Value, key: &str) -> Result<T, String> {
    serde_json::from_value(required(args, key)?.clone()).map_err(|e| format!("invalid {key}: {e}"))
}

struct DispatchError {
    message: String,
    resource_content_changed: bool,
    preparation_changes: Vec<Value>,
}

impl From<String> for DispatchError {
    fn from(message: String) -> Self {
        Self { message, resource_content_changed: false, preparation_changes: Vec::new() }
    }
}
impl From<&str> for DispatchError {
    fn from(message: &str) -> Self { message.to_owned().into() }
}

fn is_record_id_field(field: &types::ColumnSchema) -> bool {
    let options = match &field.options {
        Value::String(raw) => serde_json::from_str::<Value>(raw).unwrap_or(Value::Null),
        value => value.clone(),
    };
    options.get("system").and_then(Value::as_str) == Some("recordId")
        || options.get("hidden").and_then(Value::as_bool) == Some(true)
            && field.name == "__record_id"
}

fn column_letter(mut index: i64) -> String {
    let mut output = String::new();
    loop {
        let remainder = (index % 26) as u8;
        output.insert(0, char::from(b'A' + remainder));
        index = index / 26 - 1;
        if index < 0 { break; }
    }
    output
}

fn raw_grid_value(row: &types::GridRow, column: i64) -> String {
    row.cells
        .get(&column_letter(column))
        .map(|cell| cell.raw.clone())
        .unwrap_or_default()
}

fn migrate_typed_spreadsheet(
    engine: &mut dyn SheetEngine,
) -> Result<(Value, Vec<Value>), (String, Vec<Value>)> {
    let mut changes = Vec::new();
    let tables = engine.list_sheets().map_err(|error| (error, changes.clone()))?;
    let mut record_ids_created = 0usize;
    for table in &tables {
        let mut fields = engine.list_columns(&table.id).map_err(|error| (error, changes.clone()))?;
        if fields.is_empty() {
            return Err((format!("Typed table '{}' has no field schema", table.id), changes));
        }
        let mut id_field = fields.iter().find(|field| is_record_id_field(field)).cloned();
        if id_field.is_none() {
            engine.add_column(
                &table.id,
                "__record_id",
                "text",
                &serde_json::json!({"system":"recordId","hidden":true,"immutable":true}),
            ).map_err(|error| (error, changes.clone()))?;
            changes.push(serde_json::json!({"sheetId":table.id,"changeType":"column_added"}));
            fields = engine.list_columns(&table.id).map_err(|error| (error, changes.clone()))?;
            id_field = fields.iter().find(|field| is_record_id_field(field)).cloned();
        }
        let Some(id_field) = id_field else {
            return Err(("Record table is missing its protected record identity field".into(), changes));
        };
        let grid = engine.get_grid(&table.id).map_err(|error| (error, changes.clone()))?;
        let edits = grid.rows.iter().filter_map(|row| {
            let has_visible_value = fields.iter().filter(|field| !is_record_id_field(field))
                .any(|field| !raw_grid_value(row, field.col_index).is_empty());
            (has_visible_value && raw_grid_value(row, id_field.col_index).is_empty()).then(|| types::CellEdit {
                col: id_field.col_index,
                row: row.row_index,
                value: uuid::Uuid::new_v4().to_string(),
            })
        }).collect::<Vec<_>>();
        if !edits.is_empty() {
            let created = edits.len();
            engine.set_cells_batch(&table.id, &edits).map_err(|error| (error, changes.clone()))?;
            changes.push(serde_json::json!({"sheetId":table.id,"changeType":"cells_batch_updated"}));
            record_ids_created += created;
        }
    }
    Ok((serde_json::json!({"tablesMigrated":tables.len(),"recordIdsCreated":record_ids_created}), changes))
}

fn dispatch(request: &Value) -> Result<Value, DispatchError> {
    if request.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
        return Err("unsupported protocolVersion".into());
    }
    let job_id = string(request, "jobId")?;
    let binding = required(request, "binding")?;
    let kind = string(binding, "kind")?;
    let payload = required(request, "payload")?;
    let command = string(payload, "command")?;
    let args = payload.get("args").cloned().unwrap_or_else(|| json!({}));
    if kind == "readonlyFile" {
        let root_path = binding
            .get("rootPath")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .ok_or("missing host-selected readonly rootPath")?;
        return dispatch_readonly_file(&root_path, &command, &args).map_err(DispatchError::from);
    }
    if kind != "resourceDb" {
        return Err(format!("unsupported host binding kind {kind}").into());
    }
    let database_path = binding
        .get("databasePath")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .ok_or("missing host-selected databasePath")?;
    let root_path = binding
        .get("rootPath")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .ok_or("missing host-selected rootPath")?;
    if command == "record_migrate_typed_spreadsheet" {
        let pair = binding.get("reclassification").ok_or("missing signed reclassification binding")?;
        if pair.get("expectedSourceType").and_then(Value::as_str) != Some("spreadsheets")
            || pair.get("targetType").and_then(Value::as_str) != Some("records")
        {
            return Err("unsupported signed reclassification pair".into());
        }
        let snapshot = binding.get("resourceSnapshot").and_then(|value| value.get("resource"))
            .ok_or("missing host resource snapshot")?;
        if snapshot.get("id").and_then(Value::as_str) != binding.get("resourceId").and_then(Value::as_str)
            || snapshot.get("resourceType").and_then(Value::as_str) != Some("spreadsheets")
        {
            return Err("stale_context: host resource snapshot does not match transition".into());
        }
        let config_json = snapshot.get("configJson").and_then(Value::as_str)
            .ok_or("invalid_argument: source configJson is missing")?;
        let config: Value = serde_json::from_str(config_json)
            .map_err(|_| DispatchError::from("invalid_argument: source configJson is invalid"))?;
        if config.get("mode").and_then(Value::as_str) != Some("typed") {
            return Err("invalid_argument: only typed Spreadsheet resources can be migrated to Records".into());
        }
        let csv = config.get("format").and_then(Value::as_str) == Some("csv");
        let mut engine = open_engine(&database_path, &root_path, csv, false, "")
            .map_err(DispatchError::from)?;
        return match migrate_typed_spreadsheet(engine.as_mut()) {
            Ok((value, changes)) => {
                let changed = !changes.is_empty();
                Ok(json!({
                    "__typedTransition": {"value":value,"changes":changes},
                    "__resourceContentChanged": changed
                }))
            }
            Err((message, changes)) => Err(DispatchError {
                message,
                resource_content_changed: !changes.is_empty(),
                preparation_changes: changes,
            }),
        };
    }
    if binding.get("reclassification").is_some() {
        return Err("permission_denied: reclassification profile only accepts its declared migration operation".into());
    }
    let csv = payload.get("format").and_then(Value::as_str).ok_or("missing authoritative format")? == "csv";
    let initialize = command == "cmd_sheet_bootstrap";
    let title = args
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Sheet 1");
    if command == "cmd_sheet_watch_start" {
        if !csv { return Ok(Value::Null); }
        validate_existing_database(&database_path, true, false)?;
        let folder = database_path.parent().ok_or("CSV folder is missing")?;
        csv_store::open_csv_resource(folder)?;
        return Ok(json!({"folder": folder}));
    }
    if command == "cmd_sheet_watch_sync" {
        if !csv { return Ok(json!([])); }
        validate_existing_database(&database_path, true, false)?;
        let folder = database_path.parent().ok_or("CSV folder is missing")?.to_path_buf();
        let meta = csv_store::open_csv_resource(&folder)?;
        let mut backend = DualBackend::open(folder, &database_path)?;
        let file_name = args.get("fileName").and_then(Value::as_str).unwrap_or("");
        let mut changed = Vec::new();
        for sheet in meta.sheets.iter().filter(|sheet| file_name.is_empty() || sheet.file_name == file_name) {
            let current = backend.compute_csv_hash(&sheet.id)?;
            if backend.get_csv_sync_hash(&sheet.id).as_deref() != Some(current.as_str()) {
                backend.sync_from_csv(&sheet.id)?;
                changed.push(sheet.id.clone());
            }
        }
        return Ok(json!(changed));
    }
    let mut engine = open_engine(&database_path, &root_path, csv, initialize, title)?;
    if command == "rprp_compat" {
        let operation = string(&args, "operation")?;
        return Ok(rp_applet_sheet_engine::compatibility::execute(engine.as_mut(), &operation, &args)?);
    }
    // Text CSV for a caller without a filesystem of its own (a portable
    // method, desktop-design.md §21.12): `csvText` on import and
    // `returnText` on export go through a private file next to the
    // database, so the file-based import and export below are unchanged.
    let mut args = args;
    let text_file = database_path.parent().map(|folder| {
        folder.join(format!(".rp-csv-{}.csv", job_id.replace(|c: char| !c.is_ascii_alphanumeric() && c != '-', "")))
    });
    let mut staged_text: Option<PathBuf> = None;
    let mut return_text = false;
    if command == "cmd_sheet_import_csv" {
        if let Some(text) = args.get("csvText").and_then(Value::as_str).map(str::to_owned) {
            let path = text_file.clone().ok_or("CSV database folder is missing")?;
            std::fs::write(&path, text).map_err(|e| format!("csv_text_stage: {e}"))?;
            args["filePath"] = json!(path.to_string_lossy());
            if let Some(object) = args.as_object_mut() {
                object.remove("csvText");
            }
            staged_text = Some(path);
        }
    } else if command == "cmd_sheet_export_csv" && args.get("returnText").and_then(Value::as_bool) == Some(true) {
        let path = text_file.clone().ok_or("CSV database folder is missing")?;
        args["filePath"] = json!(path.to_string_lossy());
        staged_text = Some(path);
        return_text = true;
    }
    let args = args;
    let resource_id = args
        .get("resourceId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let sheet_id = args
        .get("sheetId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let output = (|| -> Result<Value, DispatchError> { Ok(match command.as_str() {
        "cmd_sheet_bootstrap" => json!(args
            .get("configJson")
            .and_then(Value::as_str)
            .unwrap_or("{}")),
        "cmd_sheet_open" => {
            if csv {
                let sheets = engine.list_sheets()?;
                let now = types::now_ms();
                json!({"title":sheets.first().map(|s|s.name.clone()).unwrap_or_default(),"schemaVersion":1,"createdAt":now,"updatedAt":now})
            } else {
                let conn = store::open_db(&database_path)?;
                serde_json::to_value(store::get_spreadsheet_meta(&conn)?)
                    .map_err(|e| e.to_string())?
            }
        }
        "cmd_sheet_import_csv_file" => {
            if !csv {
                return Err("importing a CSV file as a new sheet requires CSV format".into());
            }
            let folder = database_path
                .parent()
                .ok_or("CSV database folder is missing")?;
            let sheet = csv_store::import_csv_file(
                folder,
                &string(&args, "filePath")?,
                &string(&args, "sheetName")?,
            )?;
            DualBackend::open(folder.to_path_buf(), &database_path)
                .and_then(|mut backend| backend.sync_from_csv(&sheet.id))
                .map_err(|error| format!("csv_import_sync: sheetId={} copied CSV and metadata retained: {error}", sheet.id))?;
            serde_json::to_value(sheet).map_err(|e| e.to_string())?
        }
        "cmd_sheet_flush" => {
            drop(engine);
            if csv {
                let folder = database_path
                    .parent()
                    .ok_or("CSV database folder is missing")?;
                DualBackend::open(folder.to_path_buf(), &database_path)?.flush_all()?;
            }
            json!(null)
        }
        other => match engine_command(engine.as_mut(), other, &args, sheet_id)? {
            Some(value) => value,
            None => return Err(format!("unsupported spreadsheet command {other}").into()),
        },
    }) })();
    let _ = (resource_id, kind, &job_id);
    let output = match (staged_text, output) {
        (Some(path), Ok(_)) if return_text => {
            let text = std::fs::read_to_string(&path).map_err(|e| format!("csv_text_read: {e}"));
            let _ = std::fs::remove_file(&path);
            json!({ "csv": text? })
        }
        (staged, output) => {
            if let Some(path) = staged {
                let _ = std::fs::remove_file(&path);
            }
            output?
        }
    };
    Ok(output)
}

/// The spreadsheet commands that only use the engine, shared by the resource
/// database binding.
/// `None`: not one of them.
fn engine_command(
    engine: &mut dyn SheetEngine,
    command: &str,
    args: &Value,
    sheet_id: &str,
) -> Result<Option<Value>, DispatchError> {
    let args = args.clone();
    Ok(Some(match command {
        "cmd_sheet_get_capabilities" => {
            serde_json::to_value(engine.capabilities()).map_err(|e| e.to_string())?
        }
        "cmd_sheet_list_sheets" => {
            serde_json::to_value(engine.list_sheets()?).map_err(|e| e.to_string())?
        }
        "cmd_sheet_init" => {
            let sheets = engine.list_sheets()?;
            let (first_sheet_id, grid, views) = if let Some(first) = sheets.first() {
                (
                    Some(first.id.clone()),
                    Some(engine.get_grid(&first.id)?),
                    engine.get_views(&first.id)?,
                )
            } else {
                (None, None, vec![])
            };
            json!({"meta":{"title":sheets.first().map(|s|s.name.clone()).unwrap_or_default(),"schemaVersion":1,"createdAt":types::now_ms(),"updatedAt":types::now_ms()},"sheets":sheets,"firstSheetId":first_sheet_id,"grid":grid,"views":views})
        }
        "cmd_sheet_create_sheet" => {
            serde_json::to_value(engine.create_sheet(&string(&args, "name")?)?)
                .map_err(|e| e.to_string())?
        }
        "cmd_sheet_rename_sheet" => {
            engine.rename_sheet(sheet_id, &string(&args, "name")?)?;
            json!(null)
        }
        "cmd_sheet_delete_sheet" => {
            engine.delete_sheet(sheet_id)?;
            json!(null)
        }
        "cmd_sheet_get_grid" => {
            serde_json::to_value(engine.get_grid(sheet_id)?).map_err(|e| e.to_string())?
        }
        "cmd_sheet_set_cell" => {
            engine.set_cell(
                sheet_id,
                integer(&args, "col")?,
                integer(&args, "row")?,
                &string(&args, "value")?,
            )?;
            json!(null)
        }
        "cmd_sheet_set_cells_batch" => {
            let edits = decode::<Vec<types::CellEdit>>(&args, "edits")?;
            engine.set_cells_batch(sheet_id, &edits)?;
            json!(null)
        }
        "cmd_sheet_clear_cells" => {
            let cells = decode::<Vec<types::CellRef>>(&args, "cells")?;
            engine.clear_cells(sheet_id, &cells)?;
            json!(null)
        }
        "cmd_sheet_resize_grid" => {
            engine.resize_grid(
                sheet_id,
                integer(&args, "colCount")?,
                integer(&args, "rowCount")?,
            )?;
            json!(null)
        }
        "cmd_sheet_set_col_width" => {
            engine.set_col_width(sheet_id, integer(&args, "col")?, integer(&args, "width")?)?;
            json!(null)
        }
        "cmd_sheet_insert_rows" => {
            engine.insert_rows(sheet_id, integer(&args, "atRow")?, integer(&args, "count")?)?;
            json!(null)
        }
        "cmd_sheet_delete_rows" => {
            engine.delete_rows(
                sheet_id,
                integer(&args, "fromRow")?,
                integer(&args, "count")?,
            )?;
            json!(null)
        }
        "cmd_sheet_insert_cols" => {
            engine.insert_cols(sheet_id, integer(&args, "atCol")?, integer(&args, "count")?)?;
            json!(null)
        }
        "cmd_sheet_delete_cols" => {
            engine.delete_cols(
                sheet_id,
                integer(&args, "fromCol")?,
                integer(&args, "count")?,
            )?;
            json!(null)
        }
        "cmd_sheet_set_cells_style_batch" => {
            let edits = decode::<Vec<types::CellStyleEdit>>(&args, "edits")?;
            engine.set_cells_style_batch(sheet_id, &edits)?;
            json!(null)
        }
        "cmd_sheet_undo" => json!(engine.undo(sheet_id)?),
        "cmd_sheet_redo" => json!(engine.redo(sheet_id)?),
        "cmd_sheet_get_views" => {
            serde_json::to_value(engine.get_views(sheet_id)?).map_err(|e| e.to_string())?
        }
        "cmd_sheet_save_view" => serde_json::to_value(
            engine.save_view(
                sheet_id,
                args.get("id").and_then(Value::as_str),
                &string(&args, "name")?,
                &args
                    .get("configJson")
                    .and_then(Value::as_str)
                    .unwrap_or("{}"),
            )?,
        )
        .map_err(|e| e.to_string())?,
        "cmd_sheet_delete_view" => {
            engine.delete_view(&string(&args, "viewId")?)?;
            json!(null)
        }
        "cmd_sheet_get_columns" => {
            serde_json::to_value(engine.list_columns(sheet_id)?).map_err(|e| e.to_string())?
        }
        "cmd_sheet_add_column" => serde_json::to_value(engine.add_column(
            sheet_id,
            &string(&args, "name")?,
            &string(&args, "fieldType")?,
            args.get("options").unwrap_or(&Value::Null),
        )?)
        .map_err(|e| e.to_string())?,
        "cmd_sheet_update_column" => {
            let patch = decode::<types::ColumnPatch>(&args, "patch")?;
            serde_json::to_value(engine.update_column(
                sheet_id,
                &string(&args, "fieldId")?,
                &patch,
            )?)
            .map_err(|e| e.to_string())?
        }
        "cmd_sheet_delete_column" => {
            engine.delete_column(sheet_id, &string(&args, "fieldId")?)?;
            json!(null)
        }
        "cmd_sheet_reorder_columns" => {
            engine.reorder_columns(sheet_id, &decode::<Vec<String>>(&args, "orderedFieldIds")?)?;
            json!(null)
        }
        "cmd_sheet_import_csv" => serde_json::to_value(
            engine.import_csv(
                sheet_id,
                &string(&args, "filePath")?,
                args.get("hasHeader")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            )?,
        )
        .map_err(|e| e.to_string())?,
        "cmd_sheet_export_csv" => {
            engine.export_csv(sheet_id, &string(&args, "filePath")?)?;
            json!(null)
        }
        _ => return Ok(None),
    }))
}

fn dispatch_readonly_file(root: &Path, command: &str, args: &Value) -> Result<Value, String> {
    if command == "cmd_sheet_search_index" {
        return rp_applet_sheet_engine::search_index::execute(root, args);
    }
    let canonical_root = root
        .canonicalize()
        .map_err(|error| format!("parse_error: snapshot root unavailable: {error}"))?;
    let input = string(args, "inputPath")?;
    let requested = root.join(input);
    let canonical_input = requested
        .canonicalize()
        .map_err(|error| format!("parse_error: workbook snapshot unavailable: {error}"))?;
    if !canonical_input.starts_with(&canonical_root) || !canonical_input.is_file() {
        return Err("parse_error: workbook snapshot escaped its private root".into());
    }
    // Docs CSV sheets through the row index (one window backend for every
    // size): `csv_window`.
    if command == "docs_csv_layout_import" {
        return csv_window::import_layout(&canonical_input);
    }
    if command.starts_with("docs_csv_") {
        return csv_window::dispatch(&canonical_input, command, args);
    }
    match command {
        "cmd_excel_workbook_info" => serde_json::to_value(
            rp_applet_sheet_engine::excel::ops::workbook_info(&canonical_input)?,
        )
        .map_err(|error| error.to_string()),
        "cmd_excel_sheet_meta" => {
            let sheet_index = usize::try_from(
                required(args, "sheetIndex")?
                    .as_u64()
                    .ok_or("invalid sheetIndex")?,
            )
            .map_err(|_| "invalid sheetIndex")?;
            serde_json::to_value(rp_applet_sheet_engine::excel::ops::sheet_meta(
                &canonical_input,
                sheet_index,
            )?)
            .map_err(|error| error.to_string())
        }
        "cmd_excel_get_range" => {
            let sheet_index = usize::try_from(
                required(args, "sheetIndex")?
                    .as_u64()
                    .ok_or("invalid sheetIndex")?,
            )
            .map_err(|_| "invalid sheetIndex")?;
            let start_row = u32::try_from(
                required(args, "startRow")?
                    .as_u64()
                    .ok_or("invalid startRow")?,
            )
            .map_err(|_| "invalid startRow")?;
            let end_row =
                u32::try_from(required(args, "endRow")?.as_u64().ok_or("invalid endRow")?)
                    .map_err(|_| "invalid endRow")?;
            serde_json::to_value(rp_applet_sheet_engine::excel::ops::get_range(
                &canonical_input,
                sheet_index,
                start_row,
                end_row,
            )?)
            .map_err(|error| error.to_string())
        }
        other => Err(format!(
            "parse_error: unsupported readonly workbook operation {other}"
        )),
    }
}

/// The response frame for one request, or `None` when the request frame
/// itself could not be read or decoded.
fn respond(frame: Result<Vec<u8>, String>) -> (Option<Value>, bool) {
    let request = match frame.and_then(|bytes| serde_json::from_slice::<Value>(&bytes).map_err(|e| format!("request JSON: {e}"))) {
        Ok(request) => request,
        Err(_) => return (None, false),
    };
    let keep_alive = request.get("keepAlive").and_then(Value::as_bool) == Some(true);
    let job_id = request.get("jobId").and_then(Value::as_str).unwrap_or_default().to_owned();
    let response = match dispatch(&request) {
        Ok(result) => {
            let resource_content_changed = result.get("__resourceContentChanged").and_then(Value::as_bool).unwrap_or(false);
            let result = result.get("__typedTransition").cloned().unwrap_or(result);
            json!({"protocolVersion":1,"jobId":job_id,"ok":true,"result":result,"resourceContentChanged":resource_content_changed})
        }
        Err(error) => {
            let transition = request.pointer("/payload/command").and_then(Value::as_str)
                == Some("record_migrate_typed_spreadsheet");
            let phase = if transition || error.resource_content_changed { "preparation" }
                else if error.message.starts_with("csv_import_sync:") { "csv_import_sync" }
                else { "engine" };
            let details = if transition || error.resource_content_changed {
                Some(json!({"preparation":{"changes":error.preparation_changes}}))
            } else { None };
            json!({"protocolVersion":1,"jobId":job_id,"ok":false,"error":{"phase":phase,"code":"sheet_operation_failed","message":error.message,"details":details},"resourceContentChanged":error.resource_content_changed})
        }
    };
    (Some(response), keep_alive)
}

fn main() {
    let mut stdin = io::stdin();
    let (response, keep_alive) = respond(read_frame(&mut stdin));
    if !keep_alive {
        // One request per process: closing stdin is the host's cancel, so a
        // watcher ends the process on EOF while the request runs.
        std::thread::spawn(|| {
            let mut input = io::stdin().lock();
            let mut buf = [0u8; 256];
            loop {
                match input.read(&mut buf) {
                    Ok(0) | Err(_) => std::process::exit(1),
                    Ok(_) => continue,
                }
            }
        });
        let mut output = io::stdout().lock();
        if let Some(response) = response {
            let _ = write_frame(&mut output, &response);
        }
        let _ = output.flush();
        std::process::exit(0);
    }
    // `keepAlive` (desktop-design.md §21.16): the host keeps this process
    // between requests and ends it by closing stdin; it cancels a running
    // request by ending the process.
    let mut output = io::stdout();
    let mut next = response;
    loop {
        match next {
            Some(response) => {
                if write_frame(&mut output, &response).is_err() {
                    std::process::exit(1);
                }
            }
            None => std::process::exit(1),
        }
        let frame = read_frame(&mut stdin);
        if frame.is_err() {
            // EOF while idle: the host released this process.
            std::process::exit(0);
        }
        next = respond(frame).0;
    }
}

#[cfg(test)]
mod docs_csv_tests {
    use super::*;

    #[test]
    fn docs_csv_commands_run_on_a_file_inside_the_read_only_root() {
        let root = std::env::temp_dir().join(format!("docs-csv-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("rightplace/docs/r1")).unwrap();
        std::fs::write(root.join("rightplace/docs/r1/Budget.csv"), "a,b\n1,=A2*2\n").unwrap();
        let args = json!({ "inputPath": "rightplace/docs/r1/Budget.csv", "journalVersion": "", "from": 0, "count": 10 });
        let open = dispatch_readonly_file(&root, "docs_csv_open", &args).unwrap();
        assert_eq!(open["rows"][1]["cells"]["B"]["display"], "2");
        let escape = json!({ "inputPath": "../outside.csv", "journalVersion": "" });
        assert!(dispatch_readonly_file(&root, "docs_csv_open", &escape).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
