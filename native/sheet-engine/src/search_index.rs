use std::path::{Path, PathBuf};

use rusqlite::OpenFlags;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const BODY_CAP: usize = 64 * 1024;
const PAGE_ROWS: usize = 100;
const PAGE_BYTES: usize = 4 * 1024 * 1024;

fn cap_body(mut text: String) -> String {
    if text.len() > BODY_CAP {
        let mut end = BODY_CAP;
        while end > 0 && !text.is_char_boundary(end) { end -= 1; }
        text.truncate(end);
    }
    text
}

fn contained_or_missing(root: &Path, path: &Path) -> Result<(Option<PathBuf>, String), String> {
    let relative = path.strip_prefix(root).map_err(|_| "permission_denied: Search input escaped resource root")?;
    if relative.components().any(|part| !matches!(part, std::path::Component::Normal(_))) {
        return Err("permission_denied: invalid Search path".into());
    }
    match path.canonicalize() {
        Ok(canonical) if canonical.starts_with(root) => Ok((Some(canonical.clone()), canonical.to_string_lossy().into_owned())),
        Ok(_) => Err("permission_denied: Search input escaped resource root".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let mut ancestor = path;
            let mut suffix = Vec::new();
            loop {
                match ancestor.canonicalize() {
                    Ok(canonical) => {
                        if !canonical.starts_with(root) { return Err("permission_denied: Search input escaped resource root".into()); }
                        let mut stable = canonical;
                        for item in suffix.iter().rev() { stable.push(item); }
                        return Ok((None, stable.to_string_lossy().into_owned()));
                    }
                    Err(parent_error) if parent_error.kind() == std::io::ErrorKind::NotFound => {
                        let name = ancestor.file_name().ok_or_else(|| format!("io_error: Search path: {parent_error}"))?;
                        suffix.push(name.to_os_string());
                        ancestor = ancestor.parent().ok_or_else(|| format!("io_error: Search path: {parent_error}"))?;
                    }
                    Err(parent_error) => return Err(format!("io_error: Search path: {parent_error}")),
                }
            }
        }
        Err(error) => Err(format!("io_error: Search path: {error}")),
    }
}

fn missing_fingerprint(resource_id: &str, project_name: &str, path: &str, format: &str, db_rel: &str) -> Result<String, String> {
    let input = serde_json::to_vec(&json!(["missing-projection-v1", resource_id, project_name, path, format, db_rel])).map_err(|error| error.to_string())?;
    Ok(hex::encode(Sha256::digest(input)))
}

fn csv_child(folder: &Path, name: &str) -> Result<Option<PathBuf>, String> {
    let relative = Path::new(name);
    if relative.is_absolute() || relative.components().any(|part| !matches!(part, std::path::Component::Normal(_))) {
        return Err("permission_denied: CSV file name escapes resource root".into());
    }
    match folder.join(relative).canonicalize() {
        Ok(path) if path.starts_with(folder) => Ok(Some(path)),
        Ok(_) => Err("permission_denied: CSV file escapes resource root".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("io_error: CSV path: {error}")),
    }
}

fn sheets_db(path: &Path) -> Result<Vec<Value>, String> {
    let mut conn = rusqlite::Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e| format!("sqlite_error: {e}"))?;
    conn.execute_batch("PRAGMA busy_timeout=2000;").map_err(|e| format!("sqlite_error: {e}"))?;
    let tx = conn.transaction().map_err(|e| format!("sqlite_error: {e}"))?;
    let mut stmt = tx.prepare("SELECT id,name FROM _sheets ORDER BY id").map_err(|e| format!("sqlite_error: {e}"))?;
    let sheets = stmt.query_map([], |row| Ok((row.get::<_,String>(0)?, row.get::<_,String>(1)?))).map_err(|e| format!("sqlite_error: {e}"))?.collect::<Result<Vec<_>,_>>().map_err(|e| format!("sqlite_error: {e}"))?;
    let mut rows = Vec::new();
    for (id,name) in sheets {
        let mut cells = tx.prepare("SELECT value FROM _cells WHERE sheet_id=?1 ORDER BY row,col").map_err(|e| format!("sqlite_error: {e}"))?;
        let values = cells.query_map([&id], |row| row.get::<_,String>(0)).map_err(|e| format!("sqlite_error: {e}"))?;
        let mut body = String::new();
        for value in values {
            let value = value.map_err(|e| format!("sqlite_error: {e}"))?;
            if !body.is_empty() { body.push(' '); }
            body.push_str(&value);
            if body.len() >= BODY_CAP { break; }
        }
        rows.push(json!({"id":id,"title":name,"body":cap_body(body)}));
    }
    drop(stmt);
    tx.commit().map_err(|e| format!("sqlite_error: {e}"))?;
    Ok(rows)
}

fn sheets_csv(folder: &Path) -> Result<Vec<Value>, String> {
    let raw = match std::fs::read_to_string(folder.join("meta.json")) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("io_error: meta.json: {error}")),
    };
    let meta: Value = serde_json::from_str(&raw).map_err(|e| format!("schema_error: meta.json: {e}"))?;
    let sheets = meta.get("sheets").and_then(Value::as_array).ok_or("schema_error: meta.json sheets is missing")?;
    let mut rows = Vec::new();
    for sheet in sheets {
        let id = sheet.get("id").and_then(Value::as_str).ok_or("schema_error: sheet id is missing")?;
        let title = sheet.get("name").and_then(Value::as_str).ok_or("schema_error: sheet name is missing")?;
        let file = sheet.get("fileName").and_then(Value::as_str).ok_or("schema_error: sheet fileName is missing")?;
        let Some(path) = csv_child(folder, file)? else { continue; };
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(format!("io_error: CSV content: {error}")),
        };
        rows.push(json!({"id":id,"title":title,"body":cap_body(text)}));
    }
    rows.sort_by(|left, right| left.get("id").and_then(Value::as_str).cmp(&right.get("id").and_then(Value::as_str)));
    Ok(rows)
}

/// The WAL's content identity without its timestamps. Merely opening a WAL
/// database (even read-only) creates or truncates the `-wal` file and moves
/// its modification time, so a time-based fingerprint changed on every read.
/// The size and the 32-byte header (whose salts change at every WAL reset)
/// change whenever a transaction is written; a missing and an empty WAL are
/// the same state.
fn wal_fingerprint(wal: &Path) -> Result<String, String> {
    use std::io::Read as _;
    let mut file = match std::fs::File::open(wal) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok("wal:empty;".into()),
        Err(error) => return Err(format!("io_error: SQLite WAL: {error}")),
    };
    let len = file.metadata().map_err(|error| format!("io_error: SQLite WAL metadata: {error}"))?.len();
    if len == 0 { return Ok("wal:empty;".into()); }
    let mut header = [0u8; 32];
    let read = file.read(&mut header).map_err(|error| format!("io_error: SQLite WAL header: {error}"))?;
    Ok(format!("wal:{len}:{};", hex::encode(&header[..read])))
}

fn source_fingerprint(root: &Path, resource_id: &str, project_name: &str, folder: &Path, format: &str, db_rel: &str) -> Result<(String, bool), String> {
    let source = if format == "csv" {
        let meta_path = folder.join("meta.json");
        let meta = match std::fs::metadata(&meta_path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok((missing_fingerprint(resource_id, project_name, &meta_path.to_string_lossy(), format, db_rel)?, true)),
            Err(error) => return Err(format!("io_error: meta.json: {error}")),
        };
        let raw = match std::fs::read_to_string(&meta_path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok((missing_fingerprint(resource_id, project_name, &meta_path.to_string_lossy(), format, db_rel)?, true)),
            Err(error) => return Err(format!("io_error: meta.json: {error}")),
        };
        let parsed: Value = serde_json::from_str(&raw).map_err(|e| format!("schema_error: meta.json: {e}"))?;
        let sheets = parsed.get("sheets").and_then(Value::as_array).ok_or("schema_error: meta.json sheets is missing")?;
        let mut files = Vec::new();
        for sheet in sheets {
            let file = sheet.get("fileName").and_then(Value::as_str).ok_or("schema_error: sheet fileName is missing")?;
            let path = csv_child(folder, file)?;
            match path {
                None => files.push(json!([file, "missing"])),
                Some(path) => match std::fs::metadata(path) {
                    Ok(info) => files.push(json!([file, info.len(), info.modified().ok()])),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => files.push(json!([file, "missing"])),
                    Err(error) => return Err(format!("io_error: CSV metadata: {error}")),
                },
            }
        }
        let digest = hex::encode(Sha256::digest(serde_json::to_vec(&json!([raw, meta.len(), meta.modified().ok(), files])).map_err(|e| e.to_string())?));
        (format!("csv:{digest}"), false)
    } else {
        let (db, stable_path) = contained_or_missing(root, &root.join(db_rel))?;
        let Some(db) = db else { return Ok((missing_fingerprint(resource_id, project_name, &stable_path, format, db_rel)?, true)); };
        let mut value = String::new();
        let mut wal_name = db.as_os_str().to_os_string();
        wal_name.push("-wal");
        let wal = PathBuf::from(wal_name);
        match std::fs::metadata(&db) {
            Ok(meta) => value.push_str(&format!("{}:{:?}:{:?};", meta.len(), meta.modified().ok(), db)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => value.push_str("missing;"),
            Err(error) => return Err(format!("io_error: SQLite metadata: {error}")),
        }
        value.push_str(&wal_fingerprint(&wal)?);
        (value, false)
    };
    let (source, missing) = source;
    let serialized = serde_json::to_vec(&json!([resource_id, project_name, source])).map_err(|e| e.to_string())?;
    Ok((hex::encode(Sha256::digest(serialized)), missing))
}

pub fn execute(root: &Path, args: &Value) -> Result<Value, String> {
    let root = root.canonicalize().map_err(|e| format!("io_error: resource root: {e}"))?;
    let resource_id = args.get("resourceId").and_then(Value::as_str).ok_or("schema_error: resourceId is missing")?;
    let project_name = args.get("projectName").and_then(Value::as_str).unwrap_or("");
    let folder_rel = args.get("folderPath").and_then(Value::as_str).ok_or("schema_error: folderPath is missing")?;
    let (folder, stable_folder) = contained_or_missing(&root, &root.join(folder_rel))?;
    let format = args.get("format").and_then(Value::as_str).ok_or("schema_error: format is missing")?;
    if format != "csv" && format != "spreadsheet" { return Err("schema_error: unsupported spreadsheet format".into()); }
    let operation = args.get("operation").and_then(Value::as_str).ok_or("schema_error: operation is missing")?;
    // The adapter supplies dbPath relative to this host-selected project
    // root. The default retains the original folder/data.db layout.
    let db_rel = args.get("dbPath").and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| Path::new(folder_rel).join("data.db").to_string_lossy().into_owned());
    let (fingerprint, mut missing) = match folder.as_ref() {
        Some(folder) => source_fingerprint(&root, resource_id, project_name, folder, format, &db_rel)?,
        None => (missing_fingerprint(resource_id, project_name, &stable_folder, format, &db_rel)?, true),
    };
    if operation == "probeIndex" { return Ok(json!({"fingerprint":fingerprint})); }
    if operation != "collectIndex" { return Err("permission_denied: unsupported Search operation".into()); }
    if args.get("expectedFingerprint").and_then(Value::as_str) != Some(fingerprint.as_str()) { return Err("stale_context: sheet fingerprint changed".into()); }
    let folder = folder.as_ref();
    let rows = if missing { Vec::new() } else if format == "csv" { sheets_csv(folder.ok_or("io_error: CSV folder unavailable")?)? } else {
        let (db, _) = contained_or_missing(&root, &root.join(&db_rel))?;
        match db { Some(db) => sheets_db(&db)?, None => { missing = true; Vec::new() } }
    };
    let (final_folder, final_stable_folder) = contained_or_missing(&root, &root.join(folder_rel))?;
    if final_stable_folder != stable_folder || final_folder.is_some() != folder.is_some() {
        return Err("stale_context: spreadsheet resource folder changed during Search collection".into());
    }
    if let Some(folder) = final_folder.as_deref() {
        let (current, current_missing) = source_fingerprint(&root, resource_id, project_name, folder, format, &db_rel)?;
        if current != fingerprint || current_missing != missing { return Err("stale_context: sheet inputs changed during Search collection".into()); }
    }
    let offset = args.get("offset").and_then(Value::as_u64).and_then(|value| usize::try_from(value).ok()).ok_or("schema_error: offset is missing or out of range")?;
    if offset > rows.len() { return Err("schema_error: offset is beyond the result set".into()); }
    let mut page = Vec::new();
    for row in rows.iter().skip(offset).take(PAGE_ROWS) {
        let mut candidate = page.clone();
        candidate.push(row.clone());
        let next_offset = offset + candidate.len();
        let done = next_offset == rows.len();
        let envelope = json!({"fingerprint":fingerprint,"rows":candidate,"nextOffset":next_offset,"done":done});
        if serde_json::to_vec(&envelope).map_err(|e| e.to_string())?.len() > PAGE_BYTES {
            if page.is_empty() { return Err("frame_error: one Search row exceeds 4 MiB".into()); }
            break;
        }
        page.push(row.clone());
    }
    let next_offset = offset + page.len();
    let done = next_offset == rows.len();
    Ok(json!({"fingerprint":fingerprint,"rows":page,"nextOffset":next_offset,"done":done}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use tempfile::tempdir;

    fn sheet_db(root: &Path, count: usize) -> PathBuf {
        let folder = root.join("sheet");
        std::fs::create_dir_all(&folder).unwrap();
        let db = folder.join("data.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch("CREATE TABLE _sheets (id TEXT PRIMARY KEY, name TEXT NOT NULL); CREATE TABLE _cells (sheet_id TEXT NOT NULL, row INTEGER NOT NULL, col INTEGER NOT NULL, value TEXT NOT NULL);").unwrap();
        conn.execute("INSERT INTO _sheets(id,name) VALUES ('z-sheet','Later'),('a-sheet','First')", []).unwrap();
        conn.execute("INSERT INTO _cells(sheet_id,row,col,value) VALUES ('a-sheet',0,0,'=SUM(A1:A2)'),('a-sheet',0,1,'raw text'),('z-sheet',0,0,'last')", []).unwrap();
        for index in 0..count {
            conn.execute("INSERT INTO _sheets(id,name) VALUES (?1,?2)", rusqlite::params![format!("sheet-{index:03}"), format!("Sheet {index}")]).unwrap();
        }
        drop(conn);
        db
    }

    fn args(operation: &str, fingerprint: Option<&str>, offset: usize) -> Value {
        let mut value = json!({"resourceId":"resource-1","projectName":"Project","folderPath":"sheet","format":"spreadsheet","operation":operation,"offset":offset});
        if let Some(fingerprint) = fingerprint { value["expectedFingerprint"] = json!(fingerprint); }
        value
    }

    #[test]
    fn wal_database_collects_after_probe_without_a_change() {
        let root = tempdir().unwrap();
        let db = sheet_db(root.path(), 0);
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL;").unwrap();
        conn.execute("INSERT INTO _cells(sheet_id,row,col,value) VALUES ('a-sheet',1,0,'wal row')", []).unwrap();
        drop(conn);
        let probe = execute(root.path(), &args("probeIndex", None, 0)).unwrap();
        let fingerprint = probe["fingerprint"].as_str().unwrap().to_owned();
        // Reading opens the WAL and moves its timestamps; nothing changed.
        let collected = execute(root.path(), &args("collectIndex", Some(&fingerprint), 0)).unwrap();
        assert_eq!(collected["fingerprint"], fingerprint);
        // A real write still changes the fingerprint.
        let conn = Connection::open(&db).unwrap();
        conn.execute("INSERT INTO _cells(sheet_id,row,col,value) VALUES ('a-sheet',2,0,'later')", []).unwrap();
        drop(conn);
        let again = execute(root.path(), &args("probeIndex", None, 0)).unwrap();
        assert_ne!(again["fingerprint"].as_str().unwrap(), fingerprint);
    }

    #[test]
    fn sqlite_rows_keep_raw_formula_text_and_stable_sheet_order() {
        let root = tempdir().unwrap();
        sheet_db(root.path(), 0);
        let rows = sheets_db(&root.path().join("sheet/data.db")).unwrap();
        let ids = rows.iter().map(|row| row["id"].as_str().unwrap()).collect::<Vec<_>>();
        assert_eq!(ids, vec!["a-sheet", "z-sheet"]);
        assert_eq!(rows[0]["body"], "=SUM(A1:A2) raw text");
    }

    #[test]
    fn csv_missing_child_is_skipped_and_valid_rows_remain() {
        let root = tempdir().unwrap();
        let folder = root.path().join("sheet");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("meta.json"), r#"{"sheets":[{"id":"z","name":"Missing","fileName":"missing.csv"},{"id":"a","name":"Available","fileName":"available.csv"}]}"#).unwrap();
        std::fs::write(folder.join("available.csv"), "name,value\nalpha,1\n").unwrap();
        let rows = sheets_csv(&folder).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], "a");
        assert_eq!(rows[0]["body"], "name,value\nalpha,1\n");
    }

    #[test]
    fn missing_resource_folder_and_database_are_empty_without_creation() {
        let root = tempdir().unwrap();
        let mut request = args("probeIndex", None, 0);
        request["folderPath"] = json!("missing/resource");
        let probe = execute(root.path(), &request).unwrap();
        let fingerprint = probe["fingerprint"].as_str().unwrap();
        request["operation"] = json!("collectIndex");
        request["expectedFingerprint"] = json!(fingerprint);
        let result = execute(root.path(), &request).unwrap();
        assert_eq!(result["rows"], json!([]));
        assert_eq!(result["done"], true);
        assert!(!root.path().join("missing/resource").exists());

        std::fs::create_dir_all(root.path().join("sheet")).unwrap();
        let mut request = args("probeIndex", None, 0);
        let probe = execute(root.path(), &request).unwrap();
        request["operation"] = json!("collectIndex");
        request["expectedFingerprint"] = probe["fingerprint"].clone();
        let result = execute(root.path(), &request).unwrap();
        assert_eq!(result["rows"], json!([]));
        assert!(!root.path().join("sheet/data.db").exists());

        let mut csv_request = args("probeIndex", None, 0);
        csv_request["format"] = json!("csv");
        let probe = execute(root.path(), &csv_request).unwrap();
        csv_request["operation"] = json!("collectIndex");
        csv_request["expectedFingerprint"] = probe["fingerprint"].clone();
        let result = execute(root.path(), &csv_request).unwrap();
        assert_eq!(result["rows"], json!([]));
        assert!(!root.path().join("sheet/meta.json").exists());
    }

    #[test]
    fn explicit_database_path_is_relative_to_the_project_root() {
        let root = tempdir().unwrap();
        sheet_db(root.path(), 0);
        std::fs::rename(root.path().join("sheet/data.db"), root.path().join("project-data.db")).unwrap();
        let mut request = args("probeIndex", None, 0);
        request["dbPath"] = json!("project-data.db");
        let probe = execute(root.path(), &request).unwrap();
        request["operation"] = json!("collectIndex");
        request["expectedFingerprint"] = probe["fingerprint"].clone();
        let result = execute(root.path(), &request).unwrap();
        assert_eq!(result["rows"][0]["id"], "a-sheet");
        assert!(!root.path().join("sheet/data.db").exists());
    }

    #[test]
    fn pages_advance_by_emitted_rows_and_stale_fingerprint_is_rejected() {
        let root = tempdir().unwrap();
        sheet_db(root.path(), 125);
        let probe = execute(root.path(), &args("probeIndex", None, 0)).unwrap();
        let fingerprint = probe["fingerprint"].as_str().unwrap();
        let first = execute(root.path(), &args("collectIndex", Some(fingerprint), 0)).unwrap();
        let second_offset = first["nextOffset"].as_u64().unwrap() as usize;
        let second = execute(root.path(), &args("collectIndex", Some(fingerprint), second_offset)).unwrap();
        assert_eq!(first["rows"].as_array().unwrap().len(), 100);
        assert_eq!(second_offset, 100);
        assert_eq!(second["nextOffset"], 127);
        assert_eq!(second["done"], true);
        for response in [&first, &second] {
            assert!(serde_json::to_vec(response).unwrap().len() <= PAGE_BYTES);
        }
        std::fs::write(root.path().join("sheet/data.db-wal"), b"changed").unwrap();
        assert!(execute(root.path(), &args("collectIndex", Some(fingerprint), 0)).unwrap_err().starts_with("stale_context:"));
    }
}
