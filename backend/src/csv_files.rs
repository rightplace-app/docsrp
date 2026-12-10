//! Recoverable file operations use a resource-scoped receipt outside the
//! document folder. A receipt contains paths and fingerprints, never cells.
use base64::{engine::general_purpose::STANDARD, Engine};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::csv::{companion, is_layout, json_companion};
use crate::root::{relative, root_relative, text, Root, R};

#[derive(Debug, PartialEq, Copy, Clone)]
pub enum Operation {
    Create,
    Copy,
    Move,
    Delete,
    Trash,
}
serde_unit_enum!(Operation {
    Create => "Create", Copy => "Copy", Move => "Move", Delete => "Delete", Trash => "Trash"
});

struct Receipt {
    operation: Operation,
    source: String,
    destination: Option<String>,
    csv_hash: String,
    // The original receipt stored the digest of the base64 for SQLite.
    // `#[serde(default)]` (`@default` below): also absent at the end of
    // the sequence form.
    layout_hash: Option<String>,
    json_layout_hash: Option<String>,
    initial_layout: Option<String>,
}
serde_struct!(Receipt {
    operation: Operation => "operation",
    source: String => "source",
    destination: Option<String> => "destination",
    csv_hash: String => "csv_hash",
    layout_hash: Option<String> => "layout_hash" @default,
    json_layout_hash: Option<String> => "json_layout_hash" @default,
    initial_layout: Option<String> => "initial_layout",
});

#[derive(Clone, Copy)]
enum Member {
    LegacyLayout,
    JsonLayout,
    Csv,
}

impl Member {
    fn path(self, csv: &str) -> String {
        match self {
            Self::LegacyLayout => companion(csv),
            Self::JsonLayout => json_companion(csv),
            Self::Csv => csv.to_owned(),
        }
    }
}

fn digest(data: &str) -> String {
    format!("{:x}", Sha256::digest(data.as_bytes()))
}

fn storage(ctx: &Ctx) -> Value {
    json!({ "resourceId": ctx.resource_id, "appletId": ctx.applet_id,
        "manifestId": ctx.applet_id, "key": "docs.pendingCsvOperation.v1" })
}

fn conflict() -> MethodError {
    MethodError::new(
        "The file changed during the spreadsheet operation. Both versions were preserved.",
    )
}

fn legacy_data(root: &Root, path: &str) -> Result<String, MethodError> {
    root.call("readBinaryBase64", path, json!({}))?
        .as_str()
        .filter(|value| is_layout(value))
        .map(str::to_owned)
        .ok_or_else(|| MethodError::new("Unrecognized CSV layout"))
}

/// Stream through a Core-issued lease so formatted CSVs need no inline size limit.
fn stream_hash(
    ctx: &Ctx,
    root: &Root,
    path: &str,
    output: Option<&str>,
) -> Result<String, MethodError> {
    let lease = root.call("leaseFile", path, json!({ "access": "read" }))?;
    let opened = ctx.op("localFs.openRead", json!({ "leaseId": lease["leaseId"] }))?;
    let session = opened["sessionId"]
        .as_str()
        .ok_or_else(|| MethodError::new("File could not be opened"))?;
    let read = (|| {
        let mut hash = Sha256::new();
        loop {
            let chunk = ctx.op(
                "localFs.readChunk",
                json!({ "sessionId": session, "bytes": 256 * 1024 }),
            )?;
            let bytes = chunk["data"]
                .as_str()
                .and_then(|encoded| STANDARD.decode(encoded).ok())
                .ok_or_else(|| MethodError::new("File read returned invalid bytes"))?;
            if !bytes.is_empty() {
                hash.update(&bytes);
                if let Some(destination) = output {
                    ctx.op(
                        "localFs.appendBytes",
                        json!({ "sessionId": destination, "bytes": bytes }),
                    )?;
                }
            }
            if chunk["eof"] == true {
                return Ok(format!("{:x}", hash.finalize()));
            }
            if bytes.is_empty() {
                return Err(MethodError::new("File read stopped before the end"));
            }
        }
    })();
    let closed = ctx.op("localFs.closeRead", json!({ "sessionId": session }));
    let hash = read?;
    closed?;
    Ok(hash)
}

fn fingerprint(ctx: &Ctx, root: &Root, path: &str, member: Member) -> Result<String, MethodError> {
    match member {
        Member::LegacyLayout => Ok(digest(&legacy_data(root, path)?)),
        _ => stream_hash(ctx, root, path, None),
    }
}

fn copy(ctx: &Ctx, root: &Root, source: &str, target: &str, member: Member, expected: &str) -> R {
    if matches!(member, Member::LegacyLayout) {
        let data = legacy_data(root, source)?;
        if digest(&data) != expected {
            return Err(conflict());
        }
        return root.call(
            "writeBinary",
            target,
            json!({ "dataBase64": data, "overwrite": false }),
        );
    }
    let lease = root.call("leaseFile", target, json!({ "access": "write" }))?;
    let opened = ctx.op(
        "localFs.beginWrite",
        json!({ "leaseId": lease["leaseId"], "overwrite": false }),
    )?;
    let session = opened["sessionId"]
        .as_str()
        .ok_or_else(|| MethodError::new("File copy could not start"))?;
    let result = (|| {
        if stream_hash(ctx, root, source, Some(session))? != expected {
            return Err(conflict());
        }
        ctx.op("localFs.commitWrite", json!({ "sessionId": session }))?;
        Ok(Value::Null)
    })();
    if result.is_err() {
        let _ = ctx.op("localFs.abortWrite", json!({ "sessionId": session }));
    }
    result
}

fn finish(ctx: &Ctx, root: &Root, entry: &Receipt) -> R {
    let members = [
        (Member::LegacyLayout, entry.layout_hash.as_deref()),
        (Member::JsonLayout, entry.json_layout_hash.as_deref()),
        (Member::Csv, Some(entry.csv_hash.as_str())),
    ];
    let mut remaining = Vec::new();
    // Verify the whole group before changing any member. On restart, a member
    // already at its destination is matched against the original receipt.
    for (member, expected) in members {
        let Some(expected) = expected else { continue };
        let source = member.path(&entry.source);
        let target = entry.destination.as_deref().map(|path| member.path(path));
        let source_exists = entry.operation != Operation::Create && root.exists(&source)?;
        if source_exists && fingerprint(ctx, root, &source, member)? != expected {
            return Err(conflict());
        }
        if let Some(destination) = &target {
            if root.exists(destination)? {
                if (entry.operation == Operation::Move && source_exists)
                    || fingerprint(ctx, root, destination, member)? != expected
                {
                    return Err(conflict());
                }
                continue;
            }
        }
        if !source_exists && matches!(entry.operation, Operation::Delete | Operation::Trash) {
            continue;
        }
        if !source_exists && entry.operation != Operation::Create {
            return Err(conflict());
        }
        remaining.push((member, source, target, expected));
    }

    // The CSV is visible in the navigator. Publish layout members before it.
    for (index, (member, source, target, expected)) in remaining.into_iter().enumerate() {
        match entry.operation {
            Operation::Create => {
                let target = target.ok_or_else(conflict)?;
                match member {
                    Member::LegacyLayout => {
                        let data = entry.initial_layout.as_deref().ok_or_else(conflict)?;
                        root.call(
                            "writeBinary",
                            &target,
                            json!({ "dataBase64": data, "overwrite": false }),
                        )?;
                    }
                    Member::Csv => root.write_text(&target, "", false)?,
                    Member::JsonLayout => return Err(conflict()),
                }
            }
            Operation::Delete => {
                root.call("delete", &source, json!({}))?;
            }
            Operation::Trash => {
                if let Err(error) = root.call("trash", &source, json!({})) {
                    // An older Core rejects this operation before the first effect.
                    if index == 0 && error.code.as_deref() == Some("unsupported") {
                        let _ = ctx.op("storage.delete", storage(ctx));
                    }
                    return Err(error);
                }
            }
            Operation::Move => {
                root.call(
                    "rename",
                    &source,
                    json!({ "to": target.ok_or_else(conflict)? }),
                )?;
            }
            Operation::Copy => {
                copy(
                    ctx,
                    root,
                    &source,
                    &target.ok_or_else(conflict)?,
                    member,
                    expected,
                )?;
            }
        }
    }
    ctx.op("storage.delete", storage(ctx))?;
    Ok(Value::Null)
}

pub fn recover(ctx: &Ctx, root: &Root) -> R {
    let pending = ctx.op("storage.get", storage(ctx))?;
    if let Some(raw) = pending.as_str().filter(|text| !text.is_empty()) {
        let entry = serde_json::from_str(raw)
            .map_err(|_| MethodError::new("Unreadable spreadsheet operation receipt"))?;
        finish(ctx, root, &entry)?;
    }
    Ok(Value::Null)
}

pub fn check_no_layout(root: &Root, target: &str) -> Result<(), MethodError> {
    if root.exists(&json_companion(target))? || root.exists(&companion(target))? {
        return Err(MethodError::new("A layout with this name already exists."));
    }
    Ok(())
}

fn start(ctx: &Ctx, root: &Root, entry: Receipt) -> R {
    if let Some(target) = &entry.destination {
        if root.exists(target)? {
            return Err(MethodError::new("A file with this name already exists."));
        }
        check_no_layout(root, target)?;
    }
    let mut params = storage(ctx);
    params["value"] = json!(serde_json::to_string(&entry)
        .map_err(|_| MethodError::new("Invalid spreadsheet operation"))?);
    ctx.op("storage.set", params)?;
    finish(ctx, root, &entry)
}

pub fn create(ctx: &Ctx, root: &Root, path: &str, layout: &str) -> R {
    start(
        ctx,
        root,
        Receipt {
            operation: Operation::Create,
            source: path.to_owned(),
            destination: Some(path.to_owned()),
            csv_hash: digest(""),
            layout_hash: Some(digest(layout)),
            json_layout_hash: None,
            initial_layout: Some(layout.to_owned()),
        },
    )
}

pub fn recover_on_open(ctx: &Ctx, _: Value) -> R {
    crate::lock::with_lock(ctx, &lock_key(ctx)?, || recover(ctx, &Root::open(ctx)?))
}

fn lock_key(ctx: &Ctx) -> Result<String, MethodError> {
    Ok(format!(
        "docs-files:{}",
        ctx.resource_id
            .as_deref()
            .ok_or_else(|| MethodError::new("Missing Docs resource"))?
    ))
}

/// The caller delegates an ordinary file to its existing filesystem operation.
pub fn transfer(
    ctx: &Ctx,
    params: &Value,
    source_key: &str,
    target: Option<&str>,
    op: Operation,
) -> Result<bool, MethodError> {
    if !params[source_key]
        .as_str()
        .is_some_and(|s| s.to_ascii_lowercase().ends_with(".csv"))
    {
        return Ok(false);
    }
    let base = text(params, "basePath")?;
    let source = relative(params, source_key)?;
    let destination = target
        .map(|target| root_relative(&base, target))
        .transpose()?;
    crate::lock::with_lock(ctx, &lock_key(ctx)?, || {
        let root = Root::open(ctx)?;
        recover(ctx, &root)?;
        let Some(stat) = root.stat_if_present(&source)? else {
            return Ok(false);
        };
        if stat["isDir"] == true {
            return Ok(false);
        }
        if destination.as_ref() == Some(&source) && op == Operation::Move {
            return Ok(true);
        }
        let layout_hash = crate::csv::read_layout(&root, &source)?
            .as_deref()
            .map(digest);
        let layout = json_companion(&source);
        let json_layout_hash = if root.exists(&layout)? {
            Some(fingerprint(ctx, &root, &layout, Member::JsonLayout)?)
        } else {
            None
        };
        if layout_hash.is_none() && json_layout_hash.is_none() {
            if let Some(path) = &destination {
                check_no_layout(&root, path)?;
            }
            return Ok(false);
        }
        let csv_hash = fingerprint(ctx, &root, &source, Member::Csv)?;
        start(
            ctx,
            &root,
            Receipt {
                operation: op,
                source,
                destination,
                csv_hash,
                layout_hash,
                json_layout_hash,
                initial_layout: None,
            },
        )?;
        Ok(true)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, collections::HashMap, rc::Rc};

    #[derive(Default)]
    struct Disk {
        files: HashMap<String, Vec<u8>>,
        receipt: Option<Value>,
        reads: HashMap<String, usize>,
        temporary: HashMap<String, Vec<u8>>,
        fail_rename: bool,
        trash: HashMap<String, Vec<u8>>,
        refuse_trash: bool,
    }

    fn disk() -> Rc<RefCell<Disk>> {
        let state = Rc::new(RefCell::new(Disk {
            files: HashMap::from([
                ("Budget.csv".into(), b"Account,Amount\r\nA,100\r\n".to_vec()),
                (
                    "Budget.csv.layout.json".into(),
                    br#"{"version":1,"colWidths":{"0":90}}"#.to_vec(),
                ),
            ]),
            ..Default::default()
        }));
        let mocked = state.clone();
        set_op_handler(move |name, p| {
            let state = &mut *mocked.borrow_mut();
            let path = p["path"].as_str().unwrap_or_default();
            let session = p["sessionId"].as_str().unwrap_or_default();
            let lease = p["leaseId"].as_str().unwrap_or_default();
            let failure = |code: &str| Err((code.into(), name.into()));
            match name {
                "lock.acquire" => Ok(json!({ "lockRef": "lock" })),
                "lock.release" => Ok(Value::Null),
                "localFs.openResourceRoot" => Ok(json!({ "rootGrantId": "root" })),
                "localFs.resourceRoot.stat" => {
                    if state.files.contains_key(path) {
                        Ok(json!({ "isDir": false }))
                    } else {
                        failure("not_found")
                    }
                }
                "localFs.resourceRoot.exists" => Ok(json!(state.files.contains_key(path))),
                "localFs.resourceRoot.leaseFile" => Ok(json!({ "leaseId": path })),
                "localFs.openRead" => {
                    assert!(state.files.contains_key(lease));
                    assert!(state.reads.insert(lease.into(), 0).is_none());
                    Ok(json!({ "sessionId": lease }))
                }
                "localFs.readChunk" => {
                    let offset = state.reads.get_mut(session).unwrap();
                    let file = &state.files[session];
                    let end = (*offset + 9).min(file.len());
                    let chunk = &file[*offset..end];
                    *offset = end;
                    Ok(json!({ "data": STANDARD.encode(chunk), "eof": end == file.len() }))
                }
                "localFs.closeRead" => {
                    assert!(state.reads.remove(session).is_some());
                    Ok(Value::Null)
                }
                "localFs.beginWrite" => {
                    assert_eq!(p["overwrite"], false);
                    assert!(!state.files.contains_key(lease));
                    state.temporary.insert(lease.into(), Vec::new());
                    Ok(json!({ "sessionId": lease }))
                }
                "localFs.appendBytes" => {
                    let bytes: Vec<u8> = serde_json::from_value(p["bytes"].clone()).unwrap();
                    state.temporary.get_mut(session).unwrap().extend(bytes);
                    Ok(Value::Null)
                }
                "localFs.commitWrite" => {
                    let bytes = state.temporary.remove(session).unwrap();
                    assert!(state.files.insert(session.into(), bytes).is_none());
                    Ok(Value::Null)
                }
                "localFs.resourceRoot.delete" => {
                    assert!(state.files.remove(path).is_some());
                    Ok(Value::Null)
                }
                "localFs.resourceRoot.trash" => {
                    if state.refuse_trash {
                        return failure("unsupported");
                    }
                    let bytes = state.files.remove(path).unwrap();
                    assert!(state.trash.insert(path.into(), bytes).is_none());
                    Ok(Value::Null)
                }
                "localFs.resourceRoot.rename" => {
                    let target = p["to"].as_str().unwrap();
                    if state.fail_rename && path == "Budget.csv" {
                        return failure("interrupted");
                    }
                    let bytes = state.files.remove(path).unwrap();
                    assert!(state.files.insert(target.into(), bytes).is_none());
                    Ok(Value::Null)
                }
                "localFs.resourceRoot.readBinaryBase64" => {
                    Ok(json!(STANDARD.encode(&state.files[path])))
                }
                "storage.get" => Ok(state.receipt.clone().unwrap_or(Value::Null)),
                "storage.set" => {
                    state.receipt = Some(p["value"].clone());
                    Ok(Value::Null)
                }
                "storage.delete" => {
                    state.receipt = None;
                    Ok(Value::Null)
                }
                _ => panic!("unexpected operation: {name}"),
            }
        });
        state
    }

    fn ctx() -> Ctx {
        Ctx {
            resource_id: Some("docs".into()),
            applet_id: "@rightplace/docs".into(),
        }
    }

    #[test]
    fn copy_and_delete_preserve_csv_and_current_layout_members() {
        let state = disk();
        let params = json!({ "sourcePaths": ["/docs/Budget.csv"], "destDir": "/docs/copies", "basePath": "/docs" });
        assert_eq!(
            crate::files::copy_files(&ctx(), params).unwrap(),
            json!(["/docs/copies/Budget.csv"])
        );
        for name in ["Budget.csv", "Budget.csv.layout.json"] {
            let files = &state.borrow().files;
            assert_eq!(files[name], files[&format!("copies/{name}")]);
        }
        let params = json!({ "path": "/docs/copies/Budget.csv", "basePath": "/docs" });
        crate::files::delete(&ctx(), params).unwrap();
        assert_eq!(state.borrow().files.len(), 2);
        assert!(state.borrow().receipt.is_none());
    }

    #[test]
    fn navigator_trash_keeps_csv_and_layout_bytes_and_refuses_an_older_host() {
        let state = disk();
        let original = state.borrow().files.clone();
        let params = json!({ "path": "/docs/Budget.csv", "basePath": "/docs" });
        state.borrow_mut().refuse_trash = true;
        assert!(crate::files::trash(&ctx(), params.clone()).is_err());
        assert_eq!(state.borrow().files, original);
        assert!(state.borrow().receipt.is_none());

        state.borrow_mut().refuse_trash = false;
        crate::files::trash(&ctx(), params).unwrap();
        assert!(state.borrow().files.is_empty());
        assert_eq!(state.borrow().trash, original);
        assert!(state.borrow().receipt.is_none());
    }

    #[test]
    fn interrupted_rename_resumes_after_layout_and_leaves_a_later_edit_intact() {
        let state = disk();
        state.borrow_mut().fail_rename = true;
        let params = json!({ "oldPath": "/docs/Budget.csv", "newPath": "/docs/Plan.csv", "basePath": "/docs" });
        assert!(crate::files::rename(&ctx(), params).is_err());
        assert!(state.borrow().files.contains_key("Plan.csv.layout.json"));
        assert!(!state.borrow().files.contains_key("Plan.csv"));
        assert!(state.borrow().receipt.is_some());
        {
            let state = &mut *state.borrow_mut();
            state.fail_rename = false;
            let file = state.files.get_mut("Budget.csv").unwrap();
            file.push(b'x');
        }
        assert!(recover_on_open(&ctx(), Value::Null).is_err());
        assert_eq!(state.borrow().files["Budget.csv"].last(), Some(&b'x'));
        state
            .borrow_mut()
            .files
            .get_mut("Budget.csv")
            .unwrap()
            .pop();
        recover_on_open(&ctx(), Value::Null).unwrap();
        assert!(state.borrow().files.contains_key("Plan.csv"));
        assert!(!state.borrow().files.contains_key("Budget.csv"));
        assert!(state.borrow().receipt.is_none());
    }

    #[test]
    fn existing_destination_layout_prevents_a_move_without_changing_either_file() {
        let state = disk();
        state
            .borrow_mut()
            .files
            .insert("folder/Budget.csv.layout.json".into(), b"existing".to_vec());
        let params = json!({ "sourcePaths": ["/docs/Budget.csv"], "destDir": "/docs/folder", "basePath": "/docs" });
        assert!(crate::files::move_files(&ctx(), params).is_err());
        let state = state.borrow();
        assert_eq!(state.files["folder/Budget.csv.layout.json"], b"existing");
        assert!(state.files.contains_key("Budget.csv.layout.json"));
        assert!(state.files.contains_key("Budget.csv"));
        assert!(state.receipt.is_none());
    }

    #[test]
    fn recovers_a_receipt_written_before_json_layout_members() {
        let state = disk();
        let mut legacy = vec![0u8; 72];
        legacy[..16].copy_from_slice(b"SQLite format 3\0");
        legacy[68..72].copy_from_slice(&1380991820_i32.to_be_bytes());
        let csv = state.borrow().files["Budget.csv"].clone();
        let entry = json!({ "operation": "Move", "source": "Budget.csv", "destination": "Plan.csv",
            "csv_hash": digest(std::str::from_utf8(&csv).unwrap()),
            "layout_hash": digest(&STANDARD.encode(&legacy)), "initial_layout": null });
        {
            let state = &mut *state.borrow_mut();
            state.files.remove("Budget.csv.layout.json");
            state
                .files
                .insert("Plan.csv.layout.sqlite".into(), legacy.clone());
            state.receipt = Some(json!(entry.to_string()));
        }
        recover_on_open(&ctx(), Value::Null).unwrap();
        assert_eq!(state.borrow().files["Plan.csv.layout.sqlite"], legacy);
        assert_eq!(state.borrow().files["Plan.csv"], csv);
        assert!(state.borrow().receipt.is_none());
    }
}

#[cfg(test)]
mod serde_shape_tests {
    use super::*;

    /// The receipt shape the derive wrote, and older receipts it read
    /// (`serde_shape.rs`).
    #[test]
    fn receipts_keep_their_shape() {
        let text = r#"{"operation":"Copy","source":"a.csv","destination":"b.csv","csv_hash":"h","layout_hash":"l","json_layout_hash":null,"initial_layout":"{}"}"#;
        let receipt: Receipt = serde_json::from_str(text).unwrap();
        assert_eq!(serde_json::to_string(&receipt).unwrap(), text);
        let old: Receipt = serde_json::from_str(r#"{"operation":"Delete","source":"a.csv","destination":null,"csv_hash":"h","initial_layout":null}"#).unwrap();
        assert_eq!((old.operation, old.layout_hash, old.json_layout_hash), (Operation::Delete, None, None));
        // `#[serde(default)]` also covers the end of the sequence form: the
        // first missing element reported is `initial_layout`, index 6.
        assert_eq!(
            serde_json::from_str::<Receipt>(r#"["Move","a","b","h"]"#).err().map(|e| e.to_string()),
            Some("invalid length 6, expected struct Receipt with 7 elements at line 1 column 20".into())
        );
        assert!(serde_json::from_str::<Receipt>(r#"{"operation":"move","source":"a","csv_hash":"h"}"#).is_err());
    }
}
