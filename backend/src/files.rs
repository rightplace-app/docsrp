//! The file methods of Docs: every one works inside the Resource's `docs-root` folder through the
//! `localFs.resourceRoot.*` rows (callers pass absolute paths with their `basePath`), plus the
//! clipboard, change-notice and publish rows.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

use crate::root::{absolute, relative, root_relative, text, Root, R};
use crate::csv_files::{transfer, Operation};
use crate::shared::invalid_returns;

const SKIP: &[&str] = &["node_modules", ".git", ".DS_Store", "__pycache__", ".next", "dist", ".turbo"];
pub const HOME_TEMPLATE: &str = include_str!("home.md");

fn list(root: &Root, base: &str, rel: &str, depth: u32, folders_only: bool) -> Result<Vec<Value>, MethodError> {
    let listed = root.call("listEntries", rel, json!({ "options": { "foldersOnly": folders_only } }))?;
    let mut entries: Vec<(&str, bool, &Value)> = listed
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let name = entry["name"].as_str()?;
            match entry["type"].as_str()? {
                "file" => Some((name, false, entry)),
                "directory" => Some((name, true, entry)),
                _ => None,
            }
        })
        .filter(|(name, is_dir, _)| {
            !SKIP.contains(name) && *name != "." && *name != ".." && !name.contains(['/', '\\', '\0']) && (!folders_only || *is_dir)
        })
        .collect();
    entries.sort_by(|(a, a_dir, _), (b, b_dir, _)| b_dir.cmp(a_dir).then_with(|| a.to_lowercase().cmp(&b.to_lowercase())));
    let mut out = Vec::with_capacity(entries.len());
    for (name, is_dir, entry) in entries {
        let child = if rel.is_empty() { name.to_owned() } else { format!("{rel}/{name}") };
        let mut item = json!({ "id": absolute(base, &child), "name": name, "type": if is_dir { "folder" } else { "file" } });
        // As `cmd_fs_list_entries`: a modification time for both kinds, a size for files only.
        if let Some(modified) = entry["modifiedAt"].as_u64() {
            item["modifiedAt"] = json!(modified);
        }
        if let (false, Some(size)) = (is_dir, entry["size"].as_u64()) {
            item["size"] = json!(size);
        }
        if is_dir && depth > 1 && !name.to_ascii_lowercase().ends_with(".rpcanvas") {
            item["children"] = Value::Array(list(root, base, &child, depth - 1, folders_only)?);
        }
        out.push(item);
    }
    Ok(out)
}

pub fn list_entries(ctx: &Ctx, params: Value) -> R {
    let rel = relative(&params, "path")?;
    let base = text(&params, "basePath")?;
    let depth = params.get("depth").and_then(Value::as_f64).map(|d| d.trunc().clamp(1.0, 10.0) as u32).unwrap_or(1);
    let folders_only = params.get("foldersOnly").and_then(Value::as_bool).unwrap_or(false);
    Ok(Value::Array(list(&Root::open(ctx)?, &base, &rel, depth, folders_only)?))
}

pub fn read_file(ctx: &Ctx, params: Value) -> R {
    let rel = relative(&params, "path")?;
    Ok(json!({ "content": Root::open(ctx)?.call("readText", &rel, json!({}))? }))
}

/// P2-A (doc: portable-names-and-outside-renames.md 6.4): a write that would create an entry whose
/// path has a component the sync Mirror cannot keep is refused before any write, telling the
/// caller the name to use. An existing file under such a (legacy) name is written as before.
fn refuse_new_non_portable(ctx: &Ctx, params: &Value) -> Result<(), MethodError> {
    let (Some(base), Some(path)) = (params["basePath"].as_str(), params["path"].as_str()) else { return Ok(()) };
    let Ok(rel) = root_relative(base, path) else { return Ok(()) };
    // Only a component that does not exist yet is new: a new file inside an existing legacy folder
    // still writes.
    let mut prefix = String::new();
    let mut root: Option<Root> = None;
    for part in rel.split('/').filter(|part| !part.is_empty()) {
        if !prefix.is_empty() {
            prefix.push('/');
        }
        prefix.push_str(part);
        if crate::file_name::portable_name(part) == part {
            continue;
        }
        let root = match &root {
            Some(root) => root,
            None => root.insert(Root::open(ctx)?),
        };
        if root.exists(&prefix)? {
            continue;
        }
        return Err(MethodError::invalid(format!(
            "That file name can't be used: {part:?}. Use {:?} instead.",
            crate::file_name::portable_name(part)
        )));
    }
    Ok(())
}

/// Above this many bytes text is written through Core's write stream in pieces: one request is
/// capped at 12 MiB (rp-applet-portable `max_op_payload_bytes`), and JSON escaping adds to the
/// text. A piece is at most `STREAM_PIECE_BYTES`, the largest chunk `localFs.appendText` accepts.
pub const STREAM_WRITE_BYTES: usize = 8 << 20;
const STREAM_PIECE_BYTES: usize = 1 << 20;

pub fn write_file(ctx: &Ctx, params: Value) -> R {
    refuse_new_non_portable(ctx, &params)?;
    let expected = params.get("expectedSha256").and_then(Value::as_str);
    let overwrite = params.get("overwrite").and_then(Value::as_bool).unwrap_or(true);
    if expected.is_some() || !overwrite {
        let rel = relative(&params, "path")?;
        let content = text(&params, "content")?;
        Root::open(ctx)?.call("writeText", &rel, json!({
            "content": content, "overwrite": overwrite, "expectedSha256": expected,
        }))?;
        return Ok(Value::Null);
    }
    let content = text(&params, "content")?;
    if content.len() > STREAM_WRITE_BYTES {
        return stream_write(ctx, &params, &content).map(|()| Value::Null);
    }
    let rel = relative(&params, "path")?;
    Root::open(ctx)?.write_text(&rel, &content, true)?;
    Ok(Value::Null)
}

/// `localFs.beginWrite` / `appendText` / `commitWrite`; the target is replaced only by the
/// commit, and a failure aborts the stream.
fn stream_write(ctx: &Ctx, params: &Value, content: &str) -> Result<(), MethodError> {
    let opened = ctx.op("localFs.beginWrite", json!({ "path": params["path"], "basePath": params["basePath"], "overwrite": true }))?;
    let session = opened["sessionId"]
        .as_str()
        .ok_or_else(|| MethodError::new("File save could not start"))?
        .to_owned();
    let written = (|| -> Result<(), MethodError> {
        for piece in crate::root::text_pieces(content, STREAM_PIECE_BYTES) {
            ctx.op("localFs.appendText", json!({ "sessionId": session, "content": piece }))?;
        }
        ctx.op("localFs.commitWrite", json!({ "sessionId": session }))?;
        Ok(())
    })();
    if written.is_err() {
        let _ = ctx.op("localFs.abortWrite", json!({ "sessionId": session }));
    }
    written
}

pub fn read_file_base64(ctx: &Ctx, params: Value) -> R {
    let rel = relative(&params, "path")?;
    Root::open(ctx)?.call("readBinaryBase64", &rel, json!({}))
}

pub fn stat(ctx: &Ctx, params: Value) -> R {
    let rel = relative(&params, "path")?;
    Root::open(ctx)?.call("stat", &rel, json!({}))
}

/// Bytes (an array of numbers) as base64.
fn bytes_base64(params: &Value) -> Result<String, MethodError> {
    use base64::Engine;
    let data = params["data"].as_array().ok_or_else(|| MethodError::invalid("Expected data"))?;
    let bytes = data
        .iter()
        .map(|v| v.as_u64().filter(|b| *b <= 255).map(|b| b as u8).ok_or_else(|| MethodError::invalid("Expected bytes")))
        .collect::<Result<Vec<u8>, _>>()?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

pub fn write_binary(ctx: &Ctx, params: Value) -> R {
    refuse_new_non_portable(ctx, &params)?;
    let rel = relative(&params, "path")?;
    Root::open(ctx)?.call("writeBinary", &rel, json!({
        "dataBase64": bytes_base64(&params)?, "overwrite": true, "expectedSha256": params.get("expectedSha256").and_then(Value::as_str),
    }))?;
    Ok(Value::Null)
}

/// `@rightplace/canvas.fetchRemoteToTemp` for the Canvas editor inside Docs: the remote file is
/// downloaded into an artifact (`http.requestToArtifact`) and its id is returned as `artifact:<id>`.
pub fn fetch_remote_to_temp(ctx: &Ctx, params: Value) -> R {
    let url = params.get("url").and_then(Value::as_str).ok_or_else(|| MethodError::invalid("Validation failed for params"))?;
    let saved = ctx.op("http.requestToArtifact", json!({ "method": "GET", "url": url }))?;
    let id = saved["artifactId"].as_str().ok_or_else(invalid_returns)?;
    Ok(json!(format!("artifact:{id}")))
}

/// A binary file under the first free name (`name (2).ext`, ...); returns its path.
pub fn write_new_binary(ctx: &Ctx, params: Value) -> R {
    refuse_new_non_portable(ctx, &params)?;
    let base = text(&params, "basePath")?;
    let rel = relative(&params, "path")?;
    let root = Root::open(ctx)?;
    let data = bytes_base64(&params)?;
    let (stem, ext) = match rel.rfind('.') {
        Some(dot) if dot > rel.rfind('/').map_or(0, |s| s + 1) => (&rel[..dot], &rel[dot..]),
        _ => (rel.as_str(), ""),
    };
    for n in 1u32..10_000 {
        let candidate = if n == 1 { rel.clone() } else { format!("{stem} ({n}){ext}") };
        if root.exists(&candidate)? {
            continue;
        }
        match root.call("writeBinary", &candidate, json!({ "dataBase64": data, "overwrite": false })) {
            Ok(_) => return Ok(json!(absolute(&base, &candidate))),
            Err(error) if error.code.as_deref() == Some("conflict") => continue,
            Err(error) => return Err(error),
        }
    }
    Err(MethodError::new("no free file name"))
}

pub fn write_base64(ctx: &Ctx, params: Value) -> R {
    refuse_new_non_portable(ctx, &params)?;
    let rel = relative(&params, "path")?;
    Root::open(ctx)?.call("writeBinary", &rel, json!({
        "dataBase64": text(&params, "base64")?, "overwrite": true, "expectedSha256": params.get("expectedSha256").and_then(Value::as_str),
    }))?;
    Ok(Value::Null)
}

pub fn create_file(ctx: &Ctx, mut params: Value) -> R {
    crate::file_name::compose_last_component(&mut params, "path");
    crate::file_name::check_path(&text(&params, "path")?, false)?;
    let rel = relative(&params, "path")?;
    Root::open(ctx)?.write_text(&rel, "", false)?;
    Ok(Value::Null)
}

pub fn create_folder(ctx: &Ctx, mut params: Value) -> R {
    crate::file_name::compose_last_component(&mut params, "path");
    crate::file_name::check_path(&text(&params, "path")?, true)?;
    let rel = relative(&params, "path")?;
    Root::open(ctx)?.call("mkdir", &rel, json!({}))?;
    Ok(Value::Null)
}

pub fn delete(ctx: &Ctx, params: Value) -> R {
    if transfer(ctx, &params, "path", None, Operation::Delete)? { return Ok(Value::Null); }
    let rel = relative(&params, "path")?;
    Root::open(ctx)?.call("delete", &rel, json!({}))?;
    Ok(Value::Null)
}

/// The most entries one request to delete a folder can name.
const DELETE_MOST: usize = 2000;

/// What the person is asked before an agent's, or another Applet's, [`delete`] runs (`approval: "check"`).
/// It only reads.
pub fn check_approval(ctx: &Ctx, params: Value) -> R {
    let refuse = |reason: &str| Ok(json!({ "answer": "refuse", "reason": reason }));
    if params["method"] != "@rightplace/docs.delete" {
        return refuse("Docs asks for nothing else.");
    }
    let rel = match relative(&params["params"], "path") {
        Ok(rel) => rel,
        Err(error) => return refuse(&error.message),
    };
    if rel.is_empty() {
        return refuse("This is the Docs folder itself. It is not deleted from here.");
    }
    let root = Root::open(ctx)?;
    let Some(stat) = root.stat_if_present(&rel)? else {
        return refuse(&format!("There is no \"{rel}\" in this Docs folder."));
    };
    let stamp = |path: &str, of: &Value| json!([path, of["size"], of["modifiedAt"]]);
    let (mut items, mut state) = (vec![rel.clone()], vec![stamp(&rel, &stat)]);
    let folder = stat["isDir"] == true;
    if folder {
        // All of it, also below and hidden: the person sees what goes, and a change after the question stops it.
        let mut open = vec![rel.clone()];
        while let Some(dir) = open.pop() {
            let listed = root.call("listEntries", &dir, json!({ "options": {} }))?;
            let mut inside: Vec<(String, &Value)> = listed
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|entry| Some((format!("{dir}/{}", entry["name"].as_str()?), entry)))
                .collect();
            inside.sort_by(|a, b| a.0.cmp(&b.0));
            if items.len() + inside.len() > DELETE_MOST {
                return refuse(&format!("This folder holds more than {DELETE_MOST} files. Move it to the Trash, or delete smaller folders."));
            }
            for (path, entry) in inside {
                state.push(stamp(&path, entry));
                if entry["type"] == "directory" {
                    open.push(path.clone());
                }
                items.push(path);
            }
        }
    } else if rel.to_ascii_lowercase().ends_with(".csv") {
        // Its formatting goes with it (`csv_files::transfer`).
        let layout = crate::csv::json_companion(&rel);
        if let Some(stat) = root.stat_if_present(&layout)? {
            state.push(stamp(&layout, &stat));
            items.push(layout);
        }
    }
    let state = crate::sheet::sha256_hex(&Value::Array(state).to_string());
    let name = rel.rsplit('/').next().unwrap_or(&rel);
    Ok(json!({
        "answer": "ask", "action": "delete", "actionLabel": "Delete files for good",
        "title": if folder { format!("Delete the folder \"{name}\" and everything in it") } else { format!("Delete \"{name}\"") },
        "items": items, "itemCount": items.len(),
        "warning": "It is deleted for good and is not in the Trash.",
        "state": state,
    }))
}

pub fn trash(ctx: &Ctx, params: Value) -> R {
    if transfer(ctx, &params, "path", None, Operation::Trash)? {
        return Ok(Value::Null);
    }
    let path = relative(&params, "path")?;
    Root::open(ctx)?.call("trash", &path, json!({}))
}

pub fn rename(ctx: &Ctx, mut params: Value) -> R {
    crate::file_name::compose_last_component(&mut params, "newPath");
    // The new name follows the Docs file-name rule (the old name may predate it). A folder is not
    // told apart here, so a name that looks like a Docs file keeps the stricter file rules.
    crate::file_name::check_path(&text(&params, "newPath")?, false)?;
    if transfer(ctx, &params, "oldPath", params["newPath"].as_str(), Operation::Move)? { return Ok(Value::Null); }
    rename_in_root(ctx, &text(&params, "oldPath")?, &text(&params, "newPath")?, &text(&params, "basePath")?)
}

/// Rename (move) one entry inside the root; both paths absolute under `base`.
///
/// A rename that only changes letter case (for example `Notes` -> `notes`) cannot be sent straight to
/// Core's no-replace rename: on a case-insensitive volume the target still resolves to the source, so
/// Core refuses it as `already exists`. Move the entry to a free temporary sibling first and then to its
/// final name, restoring the original name if the second step fails.
fn rename_in_root(ctx: &Ctx, from: &str, to: &str, base: &str) -> R {
    let root = Root::open(ctx)?;
    let source = root_relative(base, from)?;
    let target = root_relative(base, to)?;
    if source != target && source.to_lowercase() == target.to_lowercase() {
        let parent = match source.rfind('/') {
            Some(i) => &source[..i],
            None => "",
        };
        let staging = (|| -> Result<String, MethodError> {
            for n in 1u32..10_000 {
                let temp = if parent.is_empty() { format!(".rp-rename-{n}") } else { format!("{parent}/.rp-rename-{n}") };
                if root.exists(&temp)? {
                    continue;
                }
                match root.call("rename", &source, json!({ "to": &temp })) {
                    Ok(_) => return Ok(temp),
                    Err(error) if error.message.contains("already exists") => continue,
                    Err(error) => return Err(error),
                }
            }
            Err(MethodError::new("Could not reserve a temporary name for the rename."))
        })();
        let temp = staging?;
        return match root.call("rename", &temp, json!({ "to": target })) {
            Ok(_) => Ok(Value::Null),
            Err(error) => {
                let _ = root.call("rename", &temp, json!({ "to": &source }));
                Err(error)
            }
        };
    }
    root.call("rename", &source, json!({ "to": target }))?;
    Ok(Value::Null)
}

/// Names in `dir` as (name, is folder), from Core's listing.
fn list_names(ctx: &Ctx, dir: &str, base: &str) -> Result<Vec<(String, bool)>, MethodError> {
    Root::open(ctx)?.list_entries(&root_relative(base, dir)?, json!({}))
}

/// The first free portable name for `name` in `taken` (lower-cased names, as the Mirror compares).
fn free_portable(name: &str, taken: &std::collections::HashSet<String>) -> String {
    let portable = crate::file_name::portable_name(name);
    let mut n = 1u32;
    loop {
        let candidate = if n == 1 { portable.clone() } else { crate::file_name::numbered_name(&portable, n) };
        if !taken.contains(&candidate.to_lowercase()) {
            return candidate;
        }
        n += 1;
    }
}

/// Settle an imported entry's final name (doc 94 N2): a foreign name gets the first free portable
/// name by the Mirror's numbered rule, moved with `cmd_fs_rename` (never replaces; a name another
/// import of the same drop took meanwhile is refused and the next number is tried). The inner
/// names of a renamed imported folder are settled the same way, top down. Returns the final path.
fn settle_portable(ctx: &Ctx, path: &str, base: &str, is_dir: Option<bool>, depth: u32) -> Result<String, MethodError> {
    let name = crate::file_name::last_component(path).to_owned();
    let parent = path[..path.len() - name.len()].trim_end_matches(['/', '\\']).to_owned();
    let mut target = path.to_owned();
    let mut is_dir = is_dir;
    if crate::file_name::portable_name(&name) != name {
        let siblings = list_names(ctx, &parent, base)?;
        if is_dir.is_none() {
            is_dir = siblings.iter().find(|(n, _)| *n == name).map(|(_, dir)| *dir);
        }
        let mut taken: std::collections::HashSet<String> =
            siblings.into_iter().filter(|(n, _)| *n != name).map(|(n, _)| n.to_lowercase()).collect();
        loop {
            let candidate = free_portable(&name, &taken);
            let next = absolute(&parent, &candidate);
            match rename_in_root(ctx, path, &next, base) {
                Ok(_) => {
                    target = next;
                    break;
                }
                Err(error) if error.message.contains("already exists") && taken.len() < 10_000 => {
                    taken.insert(candidate.to_lowercase());
                }
                Err(error) => return Err(error),
            }
        }
    }
    // Inner names are settled for a folder whose kind is known (it was listed because it was
    // renamed, or it is inside one). A top-level folder that kept its name is not scanned, so a
    // plain copy costs no extra request; foreign names inside it are left to the Mirror.
    if is_dir == Some(true) && depth < 64 {
        for (child, child_dir) in list_names(ctx, &target, base)? {
            settle_portable(ctx, &absolute(&target, &child), base, Some(child_dir), depth + 1)?;
        }
    }
    Ok(target)
}

/// Every created path (a string) settled to its portable form.
fn portable_results(ctx: &Ctx, base: &str, results: Value) -> R {
    let Value::Array(results) = results else { return Ok(results) };
    let mut out = Vec::with_capacity(results.len());
    for result in results {
        match result.as_str() {
            Some(path) => out.push(json!(settle_portable(ctx, path, base, None, 0)?)),
            None => out.push(result),
        }
    }
    Ok(Value::Array(out))
}

/// The portable target name for a CSV moved or copied with its layout (renaming it afterwards
/// would leave the layout behind): the first free name by the Mirror's numbering.
fn portable_csv_target(ctx: &Ctx, base: &str, dest: &str, name: &str) -> Result<String, MethodError> {
    if crate::file_name::portable_name(name) == name {
        return Ok(absolute(dest, name));
    }
    let taken = list_names(ctx, dest, base)?.into_iter().map(|(n, _)| n.to_lowercase()).collect();
    Ok(absolute(dest, &free_portable(name, &taken)))
}

/// `copyInto` / `moveInto` of entries inside the root; the created paths, absolute.
fn root_transfer(ctx: &Ctx, sources: &[&str], dest: &str, base: &str, op: Operation) -> R {
    let rel_sources = sources.iter().map(|s| root_relative(base, s)).collect::<Result<Vec<_>, _>>()?;
    let operation = if matches!(op, Operation::Move) { "moveInto" } else { "copyInto" };
    let created = Root::open(ctx)?.call(operation, &root_relative(base, dest)?, json!({ "sources": rel_sources }))?;
    Ok(Value::Array(
        created.as_array().into_iter().flatten().filter_map(Value::as_str).map(|rel| json!(absolute(base, rel))).collect(),
    ))
}

fn transfer_files(ctx: &Ctx, params: Value, op: Operation) -> R {
    let base = text(&params, "basePath")?;
    let dest = text(&params, "destDir")?;
    let paths: Vec<&str> = params["sourcePaths"]
        .as_array()
        .ok_or_else(|| MethodError::invalid("Expected file paths"))?
        .iter()
        .map(|p| p.as_str().ok_or_else(|| MethodError::invalid("Expected file path")))
        .collect::<Result<_, _>>()?;
    if !paths.iter().any(|p| p.to_ascii_lowercase().ends_with(".csv")) {
        let results = root_transfer(ctx, &paths, &dest, &base, op)?;
        return portable_results(ctx, &base, results);
    }
    let mut created = Vec::new();
    for source in paths {
        let name = source.rsplit(['/', '\\']).next().unwrap_or("");
        let args = json!({"path":source,"basePath":base});
        let inside = root_relative(&base, source).is_ok() && source.to_ascii_lowercase().ends_with(".csv");
        let target = if inside { portable_csv_target(ctx, &base, &dest, name)? } else { absolute(&dest, name) };
        if root_relative(&base, source).is_ok() && transfer(ctx, &args, "path", Some(&target), op)? {
            created.push(json!(target));
        } else {
            let results = root_transfer(ctx, &[source], &dest, &base, op)?;
            if let Value::Array(results) = portable_results(ctx, &base, results)? {
                created.extend(results);
            }
        }
    }
    Ok(Value::Array(created))
}

pub fn copy_files(ctx: &Ctx, params: Value) -> R {
    transfer_files(ctx, params, Operation::Copy)
}

pub fn move_files(ctx: &Ctx, params: Value) -> R {
    transfer_files(ctx, params, Operation::Move)
}

/// Files the page copied in from outside (a drop), settled to portable names like a copy inside
/// the folder: `{ paths, basePath }` -> the final paths.
pub fn settle_imported(ctx: &Ctx, params: Value) -> R {
    let base = text(&params, "basePath")?;
    let paths = params.get("paths").cloned().filter(Value::is_array).ok_or_else(|| MethodError::invalid("Expected paths"))?;
    for path in paths.as_array().into_iter().flatten() {
        root_relative(&base, path.as_str().ok_or_else(|| MethodError::invalid("Expected path"))?)?;
    }
    portable_results(ctx, &base, paths)
}

/// The folder of an absolute path (`/` or `\\` separated); the path itself when it has none.
pub(crate) fn parent_of(path: &str) -> String {
    match path.rfind(['/', '\\']) {
        Some(0) => path[..1].to_owned(),
        Some(i) if i == 2 && path.as_bytes().get(1) == Some(&b':') => path[..3].to_owned(),
        Some(i) => path[..i].to_owned(),
        None => path.to_owned(),
    }
}

/// The system Open dialog for one text file anywhere (a CSV to import): `{ name, path, content }`,
/// or null when the user cancelled.
pub fn open_text_file(ctx: &Ctx, params: Value) -> R {
    let mut request = json!({ "multiple": false });
    if let Some(filters) = params.get("filters").filter(|v| v.is_array()) {
        request["filters"] = filters.clone();
    }
    let picked = ctx.op("localFs.pickFile", request)?;
    let (Some(lease), Some(path)) = (picked["leaseId"].as_str(), picked["path"].as_str()) else { return Ok(Value::Null) };
    let read = ctx.op("localFs.readTextFile", json!({ "leaseId": lease, "path": path, "basePath": parent_of(path) }))?;
    let content = read.as_str().map(str::to_owned).or_else(|| read["content"].as_str().map(str::to_owned)).unwrap_or_default();
    Ok(json!({ "name": picked["name"], "path": path, "content": content }))
}

/// The system Save dialog, then the text written there through the write stream:
/// `{ name, path }`, or null when the user cancelled.
pub fn save_text_as(ctx: &Ctx, params: Value) -> R {
    let content = text(&params, "text")?;
    let mut request = json!({});
    if let Some(name) = params.get("defaultFileName").and_then(Value::as_str) {
        request["defaultFileName"] = json!(name);
    }
    if let Some(filters) = params.get("filters").filter(|v| v.is_array()) {
        request["filters"] = filters.clone();
    }
    let picked = ctx.op("localFs.saveFile", request)?;
    let (Some(lease), Some(path)) = (picked["leaseId"].as_str(), picked["path"].as_str()) else { return Ok(Value::Null) };
    let opened = ctx.op("localFs.beginWrite", json!({ "leaseId": lease, "path": path, "basePath": parent_of(path), "overwrite": true }))?;
    let session = opened["sessionId"].as_str().ok_or_else(|| MethodError::new("File save could not start"))?.to_owned();
    let written = (|| -> Result<(), MethodError> {
        for piece in crate::root::text_pieces(&content, STREAM_PIECE_BYTES) {
            ctx.op("localFs.appendText", json!({ "sessionId": session, "content": piece }))?;
        }
        ctx.op("localFs.commitWrite", json!({ "sessionId": session }))?;
        Ok(())
    })();
    if let Err(error) = written {
        let _ = ctx.op("localFs.abortWrite", json!({ "sessionId": session }));
        return Err(error);
    }
    Ok(json!({ "name": picked["name"], "path": path }))
}

/// The system Save dialog, then base64 bytes written there (a canvas exported as PNG):
/// `{ name, path }`, or null when the user cancelled.
pub fn save_bytes_as(ctx: &Ctx, params: Value) -> R {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(text(&params, "base64")?.as_bytes())
        .map_err(|_| MethodError::invalid("base64 is not valid"))?;
    let mut request = json!({});
    if let Some(name) = params.get("defaultFileName").and_then(Value::as_str) {
        request["defaultFileName"] = json!(name);
    }
    if let Some(filters) = params.get("filters").filter(|v| v.is_array()) {
        request["filters"] = filters.clone();
    }
    let picked = ctx.op("localFs.saveFile", request)?;
    let (Some(lease), Some(path)) = (picked["leaseId"].as_str(), picked["path"].as_str()) else { return Ok(Value::Null) };
    let opened = ctx.op("localFs.beginWrite", json!({ "leaseId": lease, "path": path, "basePath": parent_of(path), "overwrite": true }))?;
    let session = opened["sessionId"].as_str().ok_or_else(|| MethodError::new("File save could not start"))?.to_owned();
    let written = (|| -> Result<(), MethodError> {
        for piece in bytes.chunks(STREAM_PIECE_BYTES) {
            ctx.op("localFs.appendBytes", json!({ "sessionId": session, "bytes": piece }))?;
        }
        ctx.op("localFs.commitWrite", json!({ "sessionId": session }))?;
        Ok(())
    })();
    if let Err(error) = written {
        let _ = ctx.op("localFs.abortWrite", json!({ "sessionId": session }));
        return Err(error);
    }
    Ok(json!({ "name": picked["name"], "path": path }))
}

pub fn git_ignored_paths(ctx: &Ctx, params: Value) -> R {
    Ok(ctx.op("git.ignoredPaths", json!({ "folderPath": text(&params, "basePath")?, "path": text(&params, "path")? }))?)
}

/// Entries of this folder (absolute paths under `basePath`) on the system clipboard.
pub fn copy_files_to_clipboard(ctx: &Ctx, params: Value) -> R {
    let base = text(&params, "basePath")?;
    let paths = params["paths"]
        .as_array()
        .ok_or_else(|| MethodError::invalid("Expected paths"))?
        .iter()
        .map(|p| p.as_str().ok_or_else(|| MethodError::invalid("Expected path")).and_then(|p| root_relative(&base, p)))
        .collect::<Result<Vec<_>, _>>()?;
    Root::open(ctx)?.call("copyToClipboard", "", json!({ "paths": paths }))?;
    Ok(Value::Null)
}

pub fn read_clipboard_files(ctx: &Ctx, _: Value) -> R {
    Root::open(ctx)?.call("listClipboardFiles", "", json!({}))
}

/// Paste the files on the clipboard into a folder of this Resource; the created paths, absolute.
pub fn paste_clipboard_files(ctx: &Ctx, params: Value) -> R {
    let base = text(&params, "basePath")?;
    let dest = text(&params, "destDir")?;
    let mut extra = json!({});
    if let Some(sources) = params.get("sourcePaths").filter(|v| v.is_array()) {
        extra["sources"] = sources.clone();
    }
    let created = Root::open(ctx)?.call("copyFromClipboard", &root_relative(&base, &dest)?, extra)?;
    let created = Value::Array(
        created.as_array().into_iter().flatten().filter_map(Value::as_str).map(|rel| json!(absolute(&base, rel))).collect(),
    );
    portable_results(ctx, &base, created)
}

pub fn resource_content_changed(ctx: &Ctx, params: Value) -> R {
    // The row takes the invocation's own binding, as Local Folder and Spreadsheet pass it.
    let binding = crate::root::bind(ctx)?;
    Ok(ctx.op("resource.notifyContentChanged", json!({ "resourceId": params["resourceId"], "bindingRef": binding }))?)
}

/// The isolated `initResource` (`docs-ops.ts::initializeExistingRoot`).
pub fn init_resource(ctx: &Ctx, params: Value) -> R {
    let resource_id = text(&params, "resourceId")?;
    // `withQueue(RESOURCE_QUEUES, resourceId, ...)`: one init per Resource at a time.
    crate::lock::with_lock(ctx, &format!("resource:{resource_id}"), || init_resource_locked(ctx, &params, &resource_id))
}

fn init_resource_locked(ctx: &Ctx, params: &Value, resource_id: &str) -> R {
    let root = Root::open(ctx)?;
    let config = ctx.op("resource.getConfig", json!({ "resourceId": resource_id }))?;
    if let Some(folder) = config.get("folderPath") {
        if !folder.as_str().is_some_and(|f| !f.trim().is_empty()) {
            return Err(MethodError::new("docs_browser_root_initialization_required"));
        }
    }
    if !root.exists(".rightplacedoc")? {
        // The browser host supplies the selected name. Desktop callers supply
        // only the ID, so read the selected Docs row through its owner.
        let name = match text(params, "resourceName") {
            Ok(name) => name,
            Err(_) => {
                let resource = ctx.op("resources.get", json!({ "id": resource_id }))?;
                if resource["id"].as_str() != Some(resource_id) || resource["resourceType"] != "docs" {
                    return Err(MethodError::new("docs_resource_identity_changed"));
                }
                text(&resource, "name")?
            }
        };
        let create = |file: &str, content: &str| -> Result<(), MethodError> {
            match root.write_text(file, content, false) {
                Ok(()) => Ok(()),
                Err(error) if error.code.as_deref() == Some("conflict") && root.exists(file).unwrap_or(false) => Ok(()),
                Err(error) => Err(error),
            }
        };
        let has_user = root.list_entries("", json!({}))?.iter().any(|(n, _)| n != ".rightplacedoc" && n != ".index-html-seeded");
        // `welcome: false` (somebody else's Docs): only the marker, so no later open seeds it either.
        let welcome = params.get("welcome").and_then(Value::as_bool).unwrap_or(true);
        if has_user || !welcome {
            create(".index-html-seeded", "seeded\n")?;
        } else {
            create("HOME.md", HOME_TEMPLATE)?;
        }
        let marker = serde_json::to_string_pretty(&json!({ "id": resource_id, "name": name, "version": 1, "createdAt": rp_applet_guest::now_ms() as i64 }))
            .unwrap_or_default();
        create(".rightplacedoc", &marker)?;
    }
    Ok(json!(config.to_string()))
}

#[cfg(test)]
mod portable_import_tests {
    use rp_applet_guest::testing::{set_op_handler, set_realm};
    use rp_applet_guest::{Ctx, Realm};
    use serde_json::{json, Value};
    use std::cell::RefCell;
    use std::rc::Rc;

    fn ctx() -> Ctx {
        Ctx { applet_id: crate::root::APPLET_ID.to_owned(), resource_id: Some("R1".to_owned()) }
    }

    fn entry(name: &str, folder: bool) -> Value {
        json!({"id": format!("/d/{name}"), "name": name, "type": if folder { "folder" } else { "file" }})
    }

    #[test]
    fn a_delete_for_good_is_described_to_the_person_first() {
        set_realm(Realm::Shared);
        let deep = Rc::new(RefCell::new(5));
        let size = deep.clone();
        rp_applet_guest::testing::set_op_handler_with_details(move |op, params| match (op, params["path"].as_str().unwrap_or_default()) {
            ("localFs.openResourceRoot", _) => Ok(json!({"rootGrantId": "g"})),
            ("localFs.resourceRoot.stat", "a.md" | "plain.csv" | "Sheet.CSV") => Ok(json!({"isDir": false, "size": 3, "modifiedAt": 7})),
            ("localFs.resourceRoot.stat", "Sheet.CSV.layout.json") => Ok(json!({"isDir": false, "size": *size.borrow(), "modifiedAt": 7})),
            ("localFs.resourceRoot.stat", "old" | "big") => Ok(json!({"isDir": true, "modifiedAt": 9})),
            ("localFs.resourceRoot.stat", _) => Err(("failed".to_owned(), "gone".to_owned(), Some(json!({"code": "not_found"})))),
            ("localFs.resourceRoot.listEntries", "old") => Ok(json!([{"name": "sub", "type": "directory", "modifiedAt": 2}, {"name": ".b", "type": "file", "size": 1, "modifiedAt": 2}])),
            ("localFs.resourceRoot.listEntries", "old/sub") => Ok(json!([{"name": "c.md", "type": "file", "size": *size.borrow(), "modifiedAt": 2}])),
            ("localFs.resourceRoot.listEntries", "big") => Ok(Value::Array((0..crate::files::DELETE_MOST).map(|n| json!({"name": format!("{n}.md"), "type": "file"})).collect())),
            other => panic!("the check only reads: {other:?}"),
        });
        let ask = |method: &str, path: &str| crate::files::check_approval(&ctx(), json!({"method": method, "params": {"path": path, "basePath": "/d"}, "caller": {"kind": "agent"}})).unwrap();
        let delete = |path: &str| ask("@rightplace/docs.delete", path);
        let file = delete("/d/a.md");
        assert_eq!((file["answer"].as_str(), file["title"].as_str(), &file["items"]), (Some("ask"), Some("Delete \"a.md\""), &json!(["a.md"])));
        assert!(file["warning"].is_string());
        // What lies deeper, and the formatting of a CSV, is named and watched too.
        let (folder, sheet) = (delete("/d/old"), delete("/d/Sheet.CSV"));
        assert_eq!(folder["items"], json!(["old", "old/.b", "old/sub", "old/sub/c.md"]));
        assert_eq!(folder["itemCount"], 4);
        assert_eq!(sheet["items"], json!(["Sheet.CSV", "Sheet.CSV.layout.json"]));
        assert_eq!(delete("/d/plain.csv")["items"], json!(["plain.csv"]));
        assert_eq!(delete("/d/old")["state"], folder["state"]);
        *deep.borrow_mut() = 6;
        assert_ne!(delete("/d/old")["state"], folder["state"]);
        assert_ne!(delete("/d/Sheet.CSV")["state"], sheet["state"]);
        for refused in [delete("/d"), delete("/elsewhere/a.md"), delete("/d/none.md"), delete("/d/big"), ask("@rightplace/docs.trash", "/d/a.md")] {
            assert_eq!(refused["answer"], "refuse");
        }
    }

    /// A dropped (imported) foreign name gets the first free lower-cased portable name; a name another
    /// import took meanwhile is refused by the no-replace rename and the next number is used.
    #[test]
    fn copy_files_settles_imported_names_by_the_numbered_rule() {
        set_realm(Realm::Shared);
        let renames: Rc<RefCell<Vec<String>>> = Rc::default();
        let seen = renames.clone();
        set_op_handler(crate::shared::via_commands("/d", move |op, params| {
            assert_eq!(op, "core.invoke");
            let args = &params["args"];
            match params["cmd"].as_str().unwrap() {
                "cmd_fs_copy_files" => Ok(json!(["/d/Budget: 2026?.md", "/d/Plan.md"])),
                "cmd_fs_list_entries" => Ok(json!([entry("Budget: 2026?.md", false), entry("budget_ 2026_.MD", false), entry("Plan.md", false)])),
                "cmd_fs_stat" => Ok(json!({"isDir": false})),
                "cmd_fs_rename" => {
                    let to = args["newPath"].as_str().unwrap().to_owned();
                    seen.borrow_mut().push(to.clone());
                    if to == "/d/Budget_ 2026_ (2).md" {
                        Err(("internal".to_owned(), "Target already exists".to_owned()))
                    } else {
                        Ok(Value::Null)
                    }
                }
                other => panic!("unexpected {other}"),
            }
        }));
        let out = crate::files::settle_imported(&ctx(), json!({"paths": ["/d/Budget: 2026?.md", "/d/Plan.md"], "basePath": "/d"})).unwrap();
        assert_eq!(out, json!(["/d/Budget_ 2026_ (3).md", "/d/Plan.md"]));
        assert_eq!(*renames.borrow(), vec!["/d/Budget_ 2026_ (2).md", "/d/Budget_ 2026_ (3).md"]);
    }

    /// An imported folder's inner names are settled too, top down.
    #[test]
    fn copy_files_settles_names_inside_an_imported_folder() {
        set_realm(Realm::Shared);
        let renames: Rc<RefCell<Vec<(String, String)>>> = Rc::default();
        let seen = renames.clone();
        set_op_handler(crate::shared::via_commands("/d", move |_, params| {
            let args = &params["args"];
            match params["cmd"].as_str().unwrap() {
                "cmd_fs_copy_files" => Ok(json!(["/d/Q1: plan"])),
                "cmd_fs_list_entries" => Ok(match args["path"].as_str().unwrap() {
                    "/d" => json!([entry("Q1: plan", true)]),
                    "/d/Q1_ plan" => json!([{"id": "/d/Q1_ plan/a?.md", "name": "a?.md", "type": "file"}, {"id": "/d/Q1_ plan/ok.md", "name": "ok.md", "type": "file"}]),
                    other => panic!("unexpected listing {other}"),
                }),
                "cmd_fs_rename" => {
                    seen.borrow_mut().push((args["oldPath"].as_str().unwrap().to_owned(), args["newPath"].as_str().unwrap().to_owned()));
                    Ok(Value::Null)
                }
                other => panic!("unexpected {other}"),
            }
        }));
        let out = crate::files::settle_imported(&ctx(), json!({"paths": ["/d/Q1: plan"], "basePath": "/d"})).unwrap();
        assert_eq!(out, json!(["/d/Q1_ plan"]));
        assert_eq!(*renames.borrow(), vec![
            ("/d/Q1: plan".to_owned(), "/d/Q1_ plan".to_owned()),
            ("/d/Q1_ plan/a?.md".to_owned(), "/d/Q1_ plan/a_.md".to_owned()),
        ]);
    }

    /// P2-A: a new non-portable name is refused with the name to use; an existing legacy file writes.
    #[test]
    fn write_file_refuses_a_new_non_portable_name_only() {
        set_realm(Realm::Shared);
        let exists = Rc::new(RefCell::new(false));
        let state = exists.clone();
        let wrote = Rc::new(RefCell::new(false));
        let w = wrote.clone();
        set_op_handler(crate::shared::via_commands("/d", move |op, params| match op {
            "localFs.openResourceRoot" => Ok(json!({"rootGrantId": "g"})),
            "localFs.resourceRoot.exists" => Ok(json!(*state.borrow())),
            "core.invoke" if params["cmd"] == "cmd_fs_write_file" => { *w.borrow_mut() = true; Ok(Value::Null) }
            other => panic!("unexpected {other} {params}"),
        }));
        let error = crate::files::write_file(&ctx(), json!({"path": "/d/a:b.md", "basePath": "/d", "content": "x"})).unwrap_err();
        assert_eq!(error.message, "That file name can't be used: \"a:b.md\". Use \"a_b.md\" instead.");
        assert!(!*wrote.borrow());
        *exists.borrow_mut() = true;
        crate::files::write_file(&ctx(), json!({"path": "/d/a:b.md", "basePath": "/d", "content": "x"})).unwrap();
        assert!(*wrote.borrow());
    }

    /// A new portable file inside an existing legacy-named folder still writes; a new
    /// non-portable file inside it is refused by its own name.
    #[test]
    fn a_new_file_in_an_existing_legacy_folder_writes() {
        set_realm(Realm::Shared);
        set_op_handler(crate::shared::via_commands("/d", |op, params| match op {
            "localFs.openResourceRoot" => Ok(json!({"rootGrantId": "g"})),
            "localFs.resourceRoot.exists" => Ok(json!(params["path"] == "old:folder")),
            "core.invoke" if params["cmd"] == "cmd_fs_write_file" => Ok(Value::Null),
            other => panic!("unexpected {other} {params}"),
        }));
        crate::files::write_file(&ctx(), json!({"path": "/d/old:folder/new.md", "basePath": "/d", "content": "x"})).unwrap();
        let error = crate::files::write_file(&ctx(), json!({"path": "/d/old:folder/a?.md", "basePath": "/d", "content": "x"})).unwrap_err();
        assert_eq!(error.message, "That file name can't be used: \"a?.md\". Use \"a_.md\" instead.");
    }

    /// P2-B: a requested name is composed before the rule and the host call.
    #[test]
    fn create_file_composes_the_requested_name() {
        set_realm(Realm::Shared);
        set_op_handler(crate::shared::via_commands("/d", |_, params| {
            assert_eq!(params["args"]["path"], "/d/Caf\u{e9}.md");
            Ok(Value::Null)
        }));
        crate::files::create_file(&ctx(), json!({"path": "/d/Cafe\u{301}.md", "basePath": "/d"})).unwrap();
    }

    /// A rename failure other than a taken name is returned, not hidden.
    #[test]
    fn a_failed_portable_rename_is_reported() {
        set_realm(Realm::Shared);
        set_op_handler(crate::shared::via_commands("/d", |_, params| match params["cmd"].as_str().unwrap() {
            "cmd_fs_copy_files" => Ok(json!(["/d/a:b.md"])),
            "cmd_fs_list_entries" => Ok(json!([entry("a:b.md", false)])),
            _ => Err(("internal".to_owned(), "Cannot rename: denied".to_owned())),
        }));
        let error = crate::files::settle_imported(&ctx(), json!({"paths": ["/d/a:b.md"], "basePath": "/d"})).unwrap_err();
        assert!(error.message.contains("denied"), "{}", error.message);
    }
}

#[cfg(test)]
mod rename_tests {
    use rp_applet_guest::testing::{set_op_handler, set_realm};
    use rp_applet_guest::Ctx;
    use serde_json::{json, Value};
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::rc::Rc;

    fn ctx() -> Ctx {
        Ctx { applet_id: crate::root::APPLET_ID.to_owned(), resource_id: Some("R1".to_owned()) }
    }

    /// A case-insensitive fake root: every lookup folds the last component to lower case.
    /// Core's no-replace rename refuses an existing target, as it does on macOS/Windows.
    fn fake_root(fail_second: bool) -> (Rc<RefCell<HashMap<String, String>>>, Rc<RefCell<Vec<(String, String)>>>) {
        // entries: lowercase full path -> actual stored path
        let entries: Rc<RefCell<HashMap<String, String>>> = Rc::new(RefCell::new(HashMap::from([
            ("/d/notes".to_owned(), "/d/Notes".to_owned()),
        ])));
        // Also remember folder contents keyed by actual path.
        entries.borrow_mut().insert("/d/notes/a.md".to_owned(), "/d/Notes/a.md".to_owned());
        let calls: Rc<RefCell<Vec<(String, String)>>> = Rc::new(RefCell::new(Vec::new()));
        let state = entries.clone();
        let seen = calls.clone();
        set_op_handler(crate::shared::via_commands("/d", move |op, params| match op {
            "localFs.resourceRoot.exists" => {
                let path = format!("/d/{}", params["path"].as_str().unwrap_or_default());
                Ok(json!(state.borrow().contains_key(&path.to_lowercase())))
            }
            "core.invoke" if params["cmd"] == "cmd_fs_rename" => {
                let args = &params["args"];
                let from = args["oldPath"].as_str().unwrap_or_default().to_owned();
                let to = args["newPath"].as_str().unwrap_or_default().to_owned();
                seen.borrow_mut().push((from.clone(), to.clone()));
                let mut map = state.borrow_mut();
                let Some(actual) = map.get(&from.to_lowercase()).cloned() else {
                    return Err(("not_found".to_owned(), "Source does not exist".to_owned()));
                };
                if fail_second && to == "/d/notes" {
                    return Err(("conflict".to_owned(), "Target already exists".to_owned()));
                }
                if map.contains_key(&to.to_lowercase()) {
                    return Err(("conflict".to_owned(), "Target already exists".to_owned()));
                }
                // Move the entry and its children, preserving the new final component case.
                let old_prefix = actual.to_lowercase();
                let moved: Vec<(String, String)> = map.iter()
                    .filter(|(key, _)| *key == &old_prefix || key.starts_with(&format!("{old_prefix}/")))
                    .map(|(key, value)| (key.clone(), value[old_prefix.len()..].to_owned()))
                    .collect();
                let new_prefix = to.to_lowercase();
                for (key, suffix) in moved {
                    map.remove(&key);
                    let moved_suffix_lower = suffix.to_lowercase();
                    map.insert(format!("{new_prefix}{moved_suffix_lower}"), format!("{to}{suffix}"));
                }
                Ok(Value::Null)
            }
            other => panic!("unexpected op {other} {params}"),
        }));
        (entries, calls)
    }

    #[test]
    fn case_only_folder_rename_goes_through_a_temporary_sibling() {
        set_realm(rp_applet_guest::Realm::Shared);
        let (entries, calls) = fake_root(false);
        crate::files::rename(&ctx(), json!({
            "oldPath": "/d/Notes", "newPath": "/d/notes", "basePath": "/d", "resourceId": "R1"
        })).unwrap();
        let map = entries.borrow();
        assert_eq!(map.get("/d/notes"), Some(&"/d/notes".to_owned()));
        assert_eq!(map.get("/d/notes/a.md"), Some(&"/d/notes/a.md".to_owned()));
        assert_eq!(map.len(), 2);
        let calls = calls.borrow();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].0, "/d/Notes");
        assert!(calls[0].1.starts_with("/d/.rp-rename-"));
        assert_eq!(calls[1].0, calls[0].1);
        assert_eq!(calls[1].1, "/d/notes");
    }

    #[test]
    fn failed_final_case_rename_restores_the_original_name() {
        set_realm(rp_applet_guest::Realm::Shared);
        let (entries, calls) = fake_root(true);
        let error = crate::files::rename(&ctx(), json!({
            "oldPath": "/d/Notes", "newPath": "/d/notes", "basePath": "/d", "resourceId": "R1"
        })).unwrap_err();
        assert!(error.message.contains("already exists"), "{}", error.message);
        let map = entries.borrow();
        assert_eq!(map.get("/d/notes"), Some(&"/d/Notes".to_owned()));
        assert_eq!(map.get("/d/notes/a.md"), Some(&"/d/Notes/a.md".to_owned()));
        let calls = calls.borrow();
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[2].1, "/d/Notes");
    }
}
