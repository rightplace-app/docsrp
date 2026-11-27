//! Recoverable pairs use a resource-scoped receipt outside the document folder.
//! A receipt contains paths and fingerprints, never worksheet cells.
use rp_applet_guest::{Ctx, MethodError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::csv::{companion, is_layout};
use crate::root::{Root, R, relative, root_relative, text};

#[derive(Debug, Serialize, Deserialize, PartialEq, Copy, Clone)]
pub enum Operation { Create, Copy, Move, Delete }

#[derive(Serialize, Deserialize)]
struct Receipt {
    operation: Operation,
    source: String,
    destination: Option<String>,
    csv_hash: String,
    layout_hash: String,
    initial_layout: Option<String>,
}

fn digest(data: &str) -> String { format!("{:x}", Sha256::digest(data.as_bytes())) }

fn storage(ctx: &Ctx) -> Value {
    json!({"resourceId": ctx.resource_id, "appletId": ctx.applet_id, "manifestId": ctx.applet_id,
        "key": "docs.pendingCsvOperation.v1"})
}

fn read(root: &Root, path: &str, binary: bool) -> Result<String, MethodError> {
    if !binary { return root.read_text(path); }
    root.call("readBinaryBase64", path, json!({}))?.as_str().map(str::to_owned)
        .filter(|value| is_layout(value)).ok_or_else(|| MethodError::new("Unrecognized CSV layout"))
}

fn write(root: &Root, path: &str, value: &str, binary: bool) -> Result<(), MethodError> {
    if binary { root.call("writeBinary", path, json!({"dataBase64":value, "overwrite":false}))?; }
    else { root.write_text(path, value, false)?; }
    Ok(())
}

fn finish(ctx: &Ctx, root: &Root, entry: &Receipt) -> R {
    let conflict = || MethodError::new("The file changed during the spreadsheet operation. Both versions were preserved.");
    // The CSV is the visible item. Publish its layout before creating it, and
    // complete all work before clearing the receipt.
    for binary in [true, false] {
        let filename = |path: &str| if binary { companion(path) } else { path.to_owned() };
        let source = filename(&entry.source);
        let expected = if binary { &entry.layout_hash } else { &entry.csv_hash };
        let destination = entry.destination.as_deref().map(filename);
        let source_exists = root.exists(&source)?;
        if let Some(target) = &destination {
            if root.exists(target)? {
                if digest(&read(root, target, binary)?) != *expected { return Err(conflict()); }
                if entry.operation == Operation::Move && source_exists { return Err(conflict()); }
                continue;
            }
        }
        if entry.operation == Operation::Create {
            let value = if binary { entry.initial_layout.as_deref().ok_or_else(conflict)? } else { "" };
            write(root, destination.as_deref().ok_or_else(conflict)?, value, binary)?;
            continue;
        }
        if !source_exists && entry.operation == Operation::Delete { continue; }
        let value = read(root, &source, binary)?;
        if digest(&value) != *expected { return Err(conflict()); }
        match entry.operation {
            Operation::Delete => { root.call("delete", &source, json!({}))?; }
            Operation::Move => { root.call("rename", &source, json!({"to":destination.ok_or_else(conflict)?}))?; }
            Operation::Copy => { write(root, destination.as_deref().ok_or_else(conflict)?, &value, binary)?; }
            Operation::Create => unreachable!(),
        }
    }
    ctx.op("storage.delete", storage(ctx))?;
    Ok(Value::Null)
}

pub fn recover(ctx: &Ctx, root: &Root) -> R {
    let pending = ctx.op("storage.get", storage(ctx))?;
    if let Some(raw) = pending.as_str().filter(|text| !text.is_empty()) {
        let entry = serde_json::from_str(raw).map_err(|_| MethodError::new("Unreadable spreadsheet operation receipt"))?;
        finish(ctx, root, &entry)?;
    }
    Ok(Value::Null)
}

fn start(ctx: &Ctx, root: &Root, entry: Receipt) -> R {
    if let Some(target) = &entry.destination {
        if root.exists(target)? || root.exists(&companion(target))? {
            return Err(MethodError::new("A file or layout with this name already exists."));
        }
    }
    let mut params = storage(ctx);
    params["value"] = json!(serde_json::to_string(&entry).map_err(|_| MethodError::new("Invalid spreadsheet operation"))?);
    ctx.op("storage.set", params)?;
    finish(ctx, root, &entry)
}

pub fn create(ctx: &Ctx, root: &Root, path: &str, layout: &str) -> R {
    recover(ctx, root)?;
    start(ctx, root, Receipt { operation: Operation::Create, source: path.to_owned(), destination: Some(path.to_owned()),
        csv_hash: digest(""), layout_hash: digest(layout), initial_layout: Some(layout.to_owned()) })
}

pub fn recover_on_open(ctx: &Ctx, _: Value) -> R {
    crate::lock::with_lock(ctx, &lock_key(ctx)?, || recover(ctx, &Root::open(ctx)?))
}

fn lock_key(ctx: &Ctx) -> Result<String, MethodError> {
    Ok(format!("docs-files:{}", ctx.resource_id.as_deref().ok_or_else(|| MethodError::new("Missing Docs resource"))?))
}

/// The caller delegates an ordinary file to its existing filesystem operation.
pub fn transfer(ctx: &Ctx, params: &Value, source_key: &str, target: Option<&str>, op: Operation) -> Result<bool, MethodError> {
    if !params[source_key].as_str().is_some_and(|s| s.to_ascii_lowercase().ends_with(".csv")) { return Ok(false); }
    let base = text(params, "basePath")?;
    let source = relative(params, source_key)?;
    let destination = target.map(|target| root_relative(&base, target)).transpose()?;
    crate::lock::with_lock(ctx, &lock_key(ctx)?, || {
        let root = Root::open(ctx)?;
        recover(ctx, &root)?;
        let Some(layout) = crate::csv::read_layout(&root, &source)? else {
            if let Some(path) = &destination {
                if root.exists(&companion(path))? { return Err(MethodError::new("A layout with this name already exists.")); }
            }
            return Ok(false);
        };
        if destination.as_ref() == Some(&source) && op == Operation::Move { return Ok(true); }
        let content = root.read_text(&source)?;
        start(ctx, &root, Receipt { operation: op, source, destination, csv_hash: digest(&content),
            layout_hash: digest(&layout), initial_layout: None })?;
        Ok(true)
    })
}
