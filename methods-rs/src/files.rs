//! `fs-ops.ts`, `clipboard-ops.ts`, `notify-ops.ts`, `publish-ops.ts` and
//! `initResource` of `docs-ops.ts`.
//!
//! `listEntries`, `readFile` and `writeFile` branched on the realm on Node:
//! isolated over the `docs-root` resource root, shared through
//! `cmd_fs_list_entries` / `cmd_fs_read_file` / `cmd_fs_write_file`. The other
//! file, clipboard and change-notice methods always called their command
//! (they are not in `browserIsolatedMethods`, so Node ran them shared).
//! `initResource`'s shared branch (`docs-engine.ts::initResource`) used
//! `node:fs` directly (realpath pinning, `O_EXCL` creates); no operation or
//! command reproduces it, so both realms keep the resource-root branch.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

use crate::root::{absolute, relative, root_relative, text, Root, R};
use crate::csv_files::{transfer, Operation};
use crate::shared::{invalid_returns, invoke, is_shared, pick};

const SKIP: &[&str] = &["node_modules", ".git", ".DS_Store", "__pycache__", ".next", "dist", ".turbo"];
pub const HOME_TEMPLATE: &str = include_str!("home.md");

fn list(root: &Root, base: &str, rel: &str, depth: u32, folders_only: bool) -> Result<Vec<Value>, MethodError> {
    let mut entries: Vec<(String, bool)> = root
        .list_entries(rel, json!({ "foldersOnly": folders_only }))?
        .into_iter()
        .filter(|(name, is_dir)| {
            !SKIP.contains(&name.as_str()) && name != "." && name != ".." && !name.contains(['/', '\\', '\0']) && (!folders_only || *is_dir)
        })
        .collect();
    entries.sort_by(|(a, a_dir), (b, b_dir)| b_dir.cmp(a_dir).then_with(|| a.to_lowercase().cmp(&b.to_lowercase())));
    let mut out = Vec::with_capacity(entries.len());
    for (name, is_dir) in entries {
        let child = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        let mut item = json!({ "id": absolute(base, &child), "name": name, "type": if is_dir { "folder" } else { "file" } });
        if is_dir && depth > 1 && !name.to_ascii_lowercase().ends_with(".rpcanvas") {
            item["children"] = Value::Array(list(root, base, &child, depth - 1, folders_only)?);
        }
        out.push(item);
    }
    Ok(out)
}

const PATH_KEYS: &[&str] = &["path", "basePath"];

pub fn list_entries(ctx: &Ctx, params: Value) -> R {
    if is_shared(ctx) {
        return invoke(ctx, "cmd_fs_list_entries", pick(&params, &["path", "basePath", "depth", "foldersOnly"]));
    }
    let rel = relative(&params, "path")?;
    let base = text(&params, "basePath")?;
    let depth = params.get("depth").and_then(Value::as_f64).map(|d| d.trunc().clamp(1.0, 10.0) as u32).unwrap_or(1);
    let folders_only = params.get("foldersOnly").and_then(Value::as_bool).unwrap_or(false);
    Ok(Value::Array(list(&Root::open(ctx)?, &base, &rel, depth, folders_only)?))
}

pub fn read_file(ctx: &Ctx, params: Value) -> R {
    if is_shared(ctx) {
        return invoke(ctx, "cmd_fs_read_file", pick(&params, PATH_KEYS));
    }
    let rel = relative(&params, "path")?;
    Ok(json!({ "content": Root::open(ctx)?.call("readText", &rel, json!({}))? }))
}

pub fn write_file(ctx: &Ctx, params: Value) -> R {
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
    if is_shared(ctx) {
        return invoke(ctx, "cmd_fs_write_file", pick(&params, &["path", "basePath", "content"]));
    }
    let rel = relative(&params, "path")?;
    Root::open(ctx)?.write_text(&rel, &text(&params, "content")?, true)?;
    Ok(Value::Null)
}

pub fn read_file_base64(ctx: &Ctx, params: Value) -> R {
    if !is_shared(ctx) {
        let rel = relative(&params, "path")?;
        if rel.split('/').any(|part| part.to_ascii_lowercase().ends_with(".rpcanvas")) {
            return Root::open(ctx)?.call("readBinaryBase64", &rel, json!({}));
        }
    }
    invoke(ctx, "cmd_fs_read_file_base64", pick(&params, PATH_KEYS))
}

pub fn stat(ctx: &Ctx, params: Value) -> R {
    invoke(ctx, "cmd_fs_stat", pick(&params, PATH_KEYS))
}

pub fn write_binary(ctx: &Ctx, params: Value) -> R {
    invoke(ctx, "cmd_fs_write_binary", pick(&params, &["path", "basePath", "data"]))
}

/// `@rightplace/canvas.fetchRemoteToTemp`, copied from the Canvas Applet's
/// `fetch_remote_to_temp` (RightPlace-core-applet `applets/canvas/methods-rs/src/lib.rs`)
/// for the Canvas editor restored into Docs. The isolated realm refused raw
/// commands (`RAW_TAURI_INVOKE_DENIED`), so it fails the same way here.
pub fn fetch_remote_to_temp(ctx: &Ctx, params: Value) -> R {
    if !params.get("url").is_some_and(Value::is_string) {
        return Err(MethodError::invalid("Validation failed for params"));
    }
    if !is_shared(ctx) {
        return Err(MethodError::new("RAW_TAURI_INVOKE_DENIED"));
    }
    let saved = invoke(ctx, "cmd_download_to_temp", pick(&params, &["url"]))?;
    if saved.is_string() { Ok(saved) } else { Err(invalid_returns()) }
}

/// `returns: z.string()`.
pub fn write_new_binary(ctx: &Ctx, params: Value) -> R {
    let saved = invoke(ctx, "cmd_fs_write_binary_unique", pick(&params, &["path", "basePath", "data"]))?;
    if saved.is_string() { Ok(saved) } else { Err(invalid_returns()) }
}

pub fn write_base64(ctx: &Ctx, params: Value) -> R {
    if !is_shared(ctx) {
        let rel = relative(&params, "path")?;
        if rel.split('/').any(|part| part.to_ascii_lowercase().ends_with(".rpcanvas")) {
            Root::open(ctx)?.call("writeBinary", &rel, json!({ "dataBase64": text(&params, "base64")?, "overwrite": true }))?;
            return Ok(Value::Null);
        }
    }
    invoke(ctx, "cmd_fs_write_file_base64", pick(&params, &["path", "basePath", "base64"]))
}

pub fn create_file(ctx: &Ctx, params: Value) -> R {
    crate::file_name::check_path(&text(&params, "path")?, false)?;
    invoke(ctx, "cmd_fs_create_file", pick(&params, PATH_KEYS))
}

pub fn create_folder(ctx: &Ctx, params: Value) -> R {
    crate::file_name::check_path(&text(&params, "path")?, true)?;
    invoke(ctx, "cmd_fs_create_folder", pick(&params, PATH_KEYS))
}

pub fn delete(ctx: &Ctx, params: Value) -> R {
    if transfer(ctx, &params, "path", None, Operation::Delete)? { return Ok(Value::Null); }
    invoke(ctx, "cmd_fs_delete", pick(&params, PATH_KEYS))
}

pub fn rename(ctx: &Ctx, params: Value) -> R {
    // The new name follows the Docs file-name rule (the old name may predate it). A folder is not
    // told apart here, so a name that looks like a Docs file keeps the stricter file rules.
    crate::file_name::check_path(&text(&params, "newPath")?, false)?;
    if transfer(ctx, &params, "oldPath", params["newPath"].as_str(), Operation::Move)? { return Ok(Value::Null); }
    invoke(ctx, "cmd_fs_rename", pick(&params, &["oldPath", "newPath", "basePath"]))
}

/// The portable form of an imported entry (doc 94 N2), renamed without replacing: a taken name
/// gets ` (2)`, ` (3)`, … as the sync Mirror numbers it. Returns the final path.
fn rename_to_portable(ctx: &Ctx, path: &str, base: &str) -> Result<String, MethodError> {
    let name = crate::file_name::last_component(path);
    let portable = crate::file_name::portable_name(name);
    if portable == name {
        return Ok(path.to_owned());
    }
    let parent = &path[..path.len() - name.len()];
    for n in 1..=1000u32 {
        let candidate = if n == 1 { portable.clone() } else { crate::file_name::numbered_name(&portable, n) };
        let target = format!("{parent}{candidate}");
        match invoke(ctx, "cmd_fs_rename", json!({"oldPath": path, "newPath": target, "basePath": base})) {
            Ok(_) => return Ok(target),
            Err(error) if error.message.contains("already exists") => continue,
            Err(error) => return Err(error),
        }
    }
    Err(MethodError::new("No free portable name was found."))
}

/// Every created path (a string) renamed to its portable form.
fn portable_results(ctx: &Ctx, base: &str, results: Value) -> R {
    let Value::Array(results) = results else { return Ok(results) };
    let mut out = Vec::with_capacity(results.len());
    for result in results {
        match result.as_str() {
            Some(path) => out.push(json!(rename_to_portable(ctx, path, base)?)),
            None => out.push(result),
        }
    }
    Ok(Value::Array(out))
}

/// The portable target name for a CSV moved or copied with its layout (renaming it afterwards
/// would leave the layout behind): the first free name by the Mirror's numbering.
fn portable_csv_target(root: &Root, base: &str, dest: &str, name: &str) -> Result<String, MethodError> {
    let portable = crate::file_name::portable_name(name);
    for n in 1..=1000u32 {
        let candidate = if n == 1 { portable.clone() } else { crate::file_name::numbered_name(&portable, n) };
        let target = absolute(dest, &candidate);
        if candidate == name || !root.exists(&root_relative(base, &target)?)? {
            return Ok(target);
        }
    }
    Err(MethodError::new("No free portable name was found."))
}

fn transfer_files(ctx: &Ctx, params: Value, op: Operation, command: &str) -> R {
    let keys = &["sourcePaths", "destDir", "basePath"];
    let base = params["basePath"].as_str().unwrap_or_default().to_owned();
    let Some(paths) = params["sourcePaths"].as_array() else { return invoke(ctx, command, pick(&params, keys)); };
    if !paths.iter().any(|p| p.as_str().is_some_and(|s| s.to_ascii_lowercase().ends_with(".csv"))) {
        let results = invoke(ctx, command, pick(&params, keys))?;
        return portable_results(ctx, &base, results);
    }
    let base = text(&params, "basePath")?;
    let dest = text(&params, "destDir")?;
    let mut created = Vec::new();
    for path in paths {
        let source = path.as_str().ok_or_else(|| MethodError::invalid("Expected file path"))?;
        let name = source.rsplit(['/', '\\']).next().unwrap_or("");
        let args = json!({"path":source,"basePath":base});
        let inside = root_relative(&base, source).is_ok() && source.to_ascii_lowercase().ends_with(".csv");
        let target = if inside { portable_csv_target(&Root::open(ctx)?, &base, &dest, name)? } else { absolute(&dest, name) };
        if root_relative(&base, source).is_ok() && transfer(ctx, &args, "path", Some(&target), op)? {
            created.push(json!(target));
        } else {
            let results = invoke(ctx, command, json!({"sourcePaths":[source],"destDir":dest,"basePath":base}))?;
            if let Value::Array(results) = portable_results(ctx, &base, results)? {
                created.extend(results);
            }
        }
    }
    Ok(Value::Array(created))
}

pub fn copy_files(ctx: &Ctx, params: Value) -> R {
    transfer_files(ctx, params, Operation::Copy, "cmd_fs_copy_files")
}

pub fn move_files(ctx: &Ctx, params: Value) -> R {
    transfer_files(ctx, params, Operation::Move, "cmd_fs_move_files")
}

pub fn git_ignored_paths(ctx: &Ctx, params: Value) -> R {
    invoke(ctx, "cmd_git_ignored_paths", pick(&params, PATH_KEYS))
}

pub fn copy_files_to_clipboard(ctx: &Ctx, params: Value) -> R {
    invoke(ctx, "cmd_clipboard_copy_files", pick(&params, &["paths"]))
}

pub fn read_clipboard_files(ctx: &Ctx, _: Value) -> R {
    invoke(ctx, "cmd_clipboard_read_files", json!({}))
}

pub fn resource_content_changed(ctx: &Ctx, params: Value) -> R {
    invoke(ctx, "cmd_notify_resource_content_changed", pick(&params, &["resourceId"]))
}

pub fn create_site(ctx: &Ctx, params: Value) -> R {
    Ok(ctx.op("publish.createSite", json!({ "projectId": params["projectId"], "hostname": params["hostname"], "kind": params["kind"] }))?)
}

pub fn delete_site(ctx: &Ctx, params: Value) -> R {
    Ok(ctx.op("publish.deleteSite", json!({ "hostname": params["hostname"] }))?)
}

pub fn set_acl(ctx: &Ctx, mut params: Value) -> R {
    if let Value::Object(map) = &mut params {
        map.remove("resourceId");
    }
    Ok(ctx.op("publish.setAcl", params)?)
}

pub fn get_acl(ctx: &Ctx, params: Value) -> R {
    Ok(ctx.op("publish.getAcl", json!({ "projectId": params["projectId"] }))?)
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
        let name = if is_shared(ctx) {
            let resource = ctx.op("resources.get", json!({ "id": resource_id }))?;
            if resource["id"].as_str() != Some(resource_id) || resource["resourceType"] != "docs" {
                return Err(MethodError::new("docs_resource_identity_changed"));
            }
            text(&resource, "name")?
        } else {
            text(params, "resourceName").map_err(|_| MethodError::new("docs_browser_root_initialization_required"))?
        };
        let create = |file: &str, content: &str| -> Result<(), MethodError> {
            match root.write_text(file, content, false) {
                Ok(()) => Ok(()),
                Err(error) if error.code.as_deref() == Some("conflict") && root.exists(file).unwrap_or(false) => Ok(()),
                Err(error) => Err(error),
            }
        };
        let has_user = root.list_entries("", json!({}))?.iter().any(|(n, _)| n != ".rightplacedoc" && n != ".index-html-seeded");
        if has_user {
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

    /// An imported foreign name ends in the Mirror's portable form; a taken one is numbered.
    #[test]
    fn copy_files_renames_imported_names_to_their_portable_form() {
        set_realm(Realm::Shared);
        let renames: Rc<RefCell<Vec<String>>> = Rc::default();
        let seen = renames.clone();
        set_op_handler(move |op, params| {
            assert_eq!(op, "core.invoke");
            match params["cmd"].as_str().unwrap() {
                "cmd_fs_copy_files" => Ok(json!(["/d/Budget: 2026?.md", "/d/Plan.md"])),
                "cmd_fs_rename" => {
                    let to = params["args"]["newPath"].as_str().unwrap().to_owned();
                    seen.borrow_mut().push(to.clone());
                    if to == "/d/Budget_ 2026_.md" {
                        Err(("internal".to_owned(), "Target already exists".to_owned()))
                    } else {
                        Ok(Value::Null)
                    }
                }
                other => panic!("unexpected {other}"),
            }
        });
        let out = crate::files::copy_files(&ctx(), json!({"sourcePaths": ["/x/Budget: 2026?.md", "/x/Plan.md"], "destDir": "/d", "basePath": "/d"})).unwrap();
        assert_eq!(out, json!(["/d/Budget_ 2026_ (2).md", "/d/Plan.md"]));
        assert_eq!(*renames.borrow(), vec!["/d/Budget_ 2026_.md", "/d/Budget_ 2026_ (2).md"]);
    }

    /// A rename failure other than a taken name is returned, not hidden.
    #[test]
    fn a_failed_portable_rename_is_reported() {
        set_realm(Realm::Shared);
        set_op_handler(|_, params| match params["cmd"].as_str().unwrap() {
            "cmd_fs_copy_files" => Ok(json!(["/d/a:b.md"])),
            _ => Err(("internal".to_owned(), "Cannot rename: denied".to_owned())),
        });
        let error = crate::files::copy_files(&ctx(), json!({"sourcePaths": ["/x/a:b.md"], "destDir": "/d", "basePath": "/d"})).unwrap_err();
        assert!(error.message.contains("denied"), "{}", error.message);
    }
}
