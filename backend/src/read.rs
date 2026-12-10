//! `excel/native-read.ts`, `search-index.ts`, `knowledge-provider.ts` and
//! `docs-preview.ts` over the `docs-root` resource root.
//!
//! Differences forced by the root: Excel files reach Core's Excel engine
//! (`ctx.sdk.excel`) through a root lease that Core stages; the search
//! fingerprint names the configured folder, not its real path; every
//! projection reads the selected Resource's root, so the legacy RAG
//! projection no longer falls back to `rightplace/docs/<sourceSlug>`.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::root::{bind, compare_unicode, relative, Root, APPLET_ID, R};

const EXCEL_COMMANDS: &[&str] = &["cmd_excel_workbook_info", "cmd_excel_sheet_meta", "cmd_excel_get_range"];

fn prefixed(message: &str) -> MethodError {
    if ["password_protected:", "unsupported_format:", "parse_error:"].iter().any(|p| message.starts_with(p)) {
        MethodError::new(message)
    } else {
        MethodError::new(format!("parse_error: {message}"))
    }
}

pub fn excel(ctx: &Ctx, command: &str, params: Value) -> R {
    if !EXCEL_COMMANDS.contains(&command) {
        return Err(MethodError::new(format!("parse_error: unsupported workbook operation {command}")));
    }
    run_excel(ctx, command, params)
}

/// The `ctx.sdk.excel` op row for each former `docs-excel` command.
fn excel_op(command: &str) -> &'static str {
    match command {
        "cmd_excel_workbook_info" => "excel.workbookInfo",
        "cmd_excel_sheet_meta" => "excel.sheetMeta",
        _ => "excel.getRange",
    }
}

/// Run one Excel read on a lease of `inputPath` through Core's Excel engine
/// (`ctx.sdk.excel`, native-engine-move plan section 2). The same engine code
/// the `docs-excel` worker ran; Core stages a private copy of the leased file
/// as it did for the worker.
fn run_excel(ctx: &Ctx, command: &str, params: Value) -> R {
    let rel = params
        .get("inputPath")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .and_then(|input| params.get("basePath").and_then(Value::as_str).filter(|s| !s.is_empty()).map(|base| (base.to_owned(), input.to_owned())))
        .ok_or_else(|| MethodError::new("parse_error: inputPath and basePath are required"))
        .and_then(|(base, input)| crate::root::root_relative(&base, &input).map_err(|e| prefixed(&e.message)))?;
    let root = Root::open(ctx)?;
    let lease = root.call("leaseFile", &rel, json!({ "access": "read" })).map_err(|e| prefixed(&e.message))?;
    let lease_id = lease["leaseId"].as_str().ok_or_else(|| MethodError::new("parse_error: workbook lease is unavailable"))?.to_owned();
    let mut request = json!({ "leaseId": lease_id });
    for key in ["sheetIndex", "startRow", "endRow"] {
        if let Some(value) = params.get(key) {
            request[key] = value.clone();
        }
    }
    match ctx.op(excel_op(command), request) {
        Ok(value) => Ok(value),
        // A Core released before `ctx.sdk.excel`: the same engine code in the
        // Applet's own `docs-excel` worker.
        Err(error) if error.code == "unsupported" => worker(ctx, command, params),
        Err(error) => Err(prefixed(&error.message)),
    }
}

/// Run one command of the `docs-excel` read-only `sheet-engine` worker on a
/// leased snapshot of `inputPath` (Excel reads and Docs CSV sheets).
/// Kept for a Core without `ctx.sdk.excel`: `run_excel` falls back to it when
/// Core answers `unsupported` for the `excel.*` op row.
pub fn worker(ctx: &Ctx, command: &str, mut params: Value) -> R {
    let rel = params
        .get("inputPath")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .and_then(|input| params.get("basePath").and_then(Value::as_str).filter(|s| !s.is_empty()).map(|base| (base.to_owned(), input.to_owned())))
        .ok_or_else(|| MethodError::new("parse_error: inputPath and basePath are required"))
        .and_then(|(base, input)| crate::root::root_relative(&base, &input).map_err(|e| prefixed(&e.message)))?;
    let root = Root::open(ctx)?;
    let lease = root.call("leaseFile", &rel, json!({ "access": "read" })).map_err(|e| prefixed(&e.message))?;
    let lease_id = lease["leaseId"].as_str().ok_or_else(|| MethodError::new("parse_error: workbook lease is unavailable"))?.to_owned();
    let resource_id = ctx.resource_id.clone().ok_or_else(|| MethodError::invalid("no Resource is selected"))?;
    let binding = bind(ctx)?;
    if let Value::Object(map) = &mut params {
        map.remove("inputPath");
        map.remove("basePath");
        map.remove("resourceId");
        map.insert("inputLeaseId".into(), json!(lease_id));
    }
    let mut receipt = ctx
        .op(
            "nativeJobs.start",
            json!({ "bindingRef": binding, "resourceId": resource_id, "workerId": "docs-excel", "operationId": rp_applet_guest::uuid_v4(), "payload": { "command": command, "args": params } }),
        )
        .map_err(|e| prefixed(&e.message))?;
    // Core answers when the job ends (`waitMs`), so nothing polls on a timer.
    while receipt["state"] == "running" {
        receipt = ctx.op("nativeJobs.status", json!({ "bindingRef": binding, "jobId": receipt["jobId"], "waitMs": 1000 })).map_err(|e| prefixed(&e.message))?;
    }
    if receipt["state"] != "succeeded" {
        return Err(prefixed(receipt["error"]["message"].as_str().unwrap_or("worker failed")));
    }
    Ok(receipt.get("result").cloned().unwrap_or(Value::Null))
}

struct DocFile {
    relative: String,
    size: u64,
    mtime: f64,
}

/// Markdown files under the root from one recursive listing (depth ≤ 10),
/// skipping dot-names, `media` and `node_modules`, at most 2 MiB each,
/// sorted by relative path.
fn enumerate(root: &Root, skip_templates: bool, max_depth: u64) -> Result<Vec<DocFile>, MethodError> {
    let tree = match root.call("list", "", json!({ "options": { "depth": max_depth.min(10) } })) {
        Ok(tree) => tree,
        Err(error) if error.message.to_lowercase().contains("not found") => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut out = Vec::new();
    fn walk(entries: &Value, skip_templates: bool, out: &mut Vec<DocFile>) {
        for entry in entries.as_array().into_iter().flatten() {
            let name = entry["name"].as_str().unwrap_or_default();
            if name.starts_with('.') || name == "media" || name == "node_modules" || (skip_templates && name == "_templates") {
                continue;
            }
            if entry["type"] == "folder" {
                if name.to_ascii_lowercase().ends_with(".rpcanvas") { continue; }
                walk(&entry["children"], skip_templates, out);
            } else if name.ends_with(".md") {
                let size = entry["size"].as_u64().unwrap_or(0);
                if size <= 2 * 1024 * 1024 {
                    out.push(DocFile {
                        relative: entry["id"].as_str().unwrap_or(name).to_owned(),
                        size,
                        mtime: entry["modifiedAt"].as_f64().unwrap_or(0.0),
                    });
                }
            }
        }
    }
    walk(&tree, skip_templates, &mut out);
    out.sort_by(|a, b| a.relative.cmp(&b.relative));
    Ok(out)
}

fn failure(code: &str, message: &str) -> MethodError {
    MethodError::coded(code, message)
}

fn cap_utf8(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_owned();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn owner(catalog: &Value, role: &str, method: &str) -> bool {
    catalog["applets"].as_array().into_iter().flatten().any(|applet| {
        applet["id"] == APPLET_ID
            && applet["providers"].as_array().into_iter().flatten().any(|p| p["role"] == role && p["method"] == method && p["resourceTypes"].as_array().into_iter().flatten().any(|t| t == "docs"))
    })
}

struct Selection {
    binding: String,
    resource: Value,
    catalog: Value,
    project: Option<Value>,
}

fn select(ctx: &Ctx, unavailable: (&str, &str)) -> Result<Selection, MethodError> {
    let resource_id = ctx.resource_id.clone().ok_or_else(|| MethodError::invalid("no Resource is selected"))?;
    let binding = bind(ctx)?;
    let resource = ctx.op("resources.get", json!({ "id": resource_id, "bindingRef": binding }))?;
    if resource.is_null() || resource["resourceType"] != "docs" {
        return Err(failure(unavailable.0, unavailable.1));
    }
    let catalog = ctx.op("resources.listCatalog", json!({ "bindingRef": binding }))?;
    let project = catalog["projects"].as_array().into_iter().flatten().find(|p| p["id"] == resource["projectId"]).cloned();
    Ok(Selection { binding, resource, catalog, project })
}

pub fn project_search_index(ctx: &Ctx, params: Value) -> R {
    let selection = select(ctx, ("docs_search_resource_unavailable", "Docs resource is unavailable"))?;
    if !owner(&selection.catalog, "search", &format!("{APPLET_ID}.projectSearchIndex")) {
        return Err(failure("docs_search_owner_unavailable", "Docs Search owner is unavailable"));
    }
    let project = selection.project.clone().ok_or_else(|| failure("docs_search_project_unavailable", "Docs project is unavailable"))?;
    let resource = &selection.resource;
    let config: Value = resource["configJson"].as_str().and_then(|t| serde_json::from_str(t).ok()).filter(Value::is_object).ok_or_else(|| failure("schema_error", "Docs resource config is invalid"))?;
    let folder = config["folderPath"].as_str().filter(|f| !f.is_empty()).ok_or_else(|| failure("schema_error", "Docs resource folderPath is invalid"))?.to_owned();
    let root = Root::open(ctx)?;
    let files = enumerate(&root, false, 10)?;
    let fingerprint_of = |files: &[DocFile]| {
        let value = json!({
            "resource": resource["id"], "resourceName": resource["name"], "config": resource["configJson"],
            "project": [project["id"], project["name"], project["folderPath"]], "root": folder, "missing": false,
            "files": files.iter().map(|f| json!([f.relative, f.size, f.mtime])).collect::<Vec<_>>(),
        });
        Sha256::digest(value.to_string().as_bytes()).iter().map(|b| format!("{b:02x}")).collect::<String>()
    };
    let fingerprint = fingerprint_of(&files);
    let operation = params["operation"].as_str().unwrap_or_default();
    if operation == "probeIndex" {
        return Ok(json!({ "fingerprint": fingerprint }));
    }
    let input = &params["params"];
    if input["expectedFingerprint"].as_str() != Some(fingerprint.as_str()) {
        return Err(failure("stale_context", "Docs Search fingerprint changed"));
    }
    let offset = input["offset"].as_u64().unwrap_or(0) as usize;
    let resource_id = resource["id"].as_str().unwrap_or_default();
    let mut rows = Vec::new();
    for file in &files {
        let Ok(content) = root.read_text(&file.relative) else { continue };
        let title = file.relative.rsplit('/').next().unwrap_or(&file.relative).trim_end_matches(".md").to_owned();
        rows.push(json!({
            "id": format!("docs:{resource_id}:{}", file.relative),
            "title": title,
            "subtitle": format!("{} · {}", resource["name"].as_str().unwrap_or_default(), file.relative),
            "body": cap_utf8(&content, 64 * 1024),
            "route": format!("/tab/resource/{resource_id}/docs"),
        }));
    }
    if fingerprint_of(&enumerate(&root, false, 10)?) != fingerprint {
        return Err(failure("stale_context", "Docs files changed during Search collection"));
    }
    if offset > rows.len() {
        return Err(failure("schema_error", "Docs Search offset is beyond the result set"));
    }
    let mut page: Vec<Value> = Vec::new();
    for row in rows.iter().skip(offset).take(100) {
        let mut candidate = page.clone();
        candidate.push(row.clone());
        let next = offset + candidate.len();
        if json!({ "fingerprint": fingerprint, "rows": candidate, "nextOffset": next, "done": next == rows.len() }).to_string().len() > 4 * 1024 * 1024 {
            if page.is_empty() {
                return Err(failure("frame_error", "One Docs Search row exceeds 4 MiB"));
            }
            break;
        }
        page.push(row.clone());
    }
    let next = offset + page.len();
    let _ = selection.binding;
    Ok(json!({ "fingerprint": fingerprint, "rows": page, "nextOffset": next, "done": next == rows.len() }))
}

pub fn extract_knowledge(ctx: &Ctx, params: Value) -> R {
    let selection = select(ctx, ("docs_provider_resource_unavailable", "docs_provider_resource_unavailable")).map_err(|e| MethodError::new(e.message))?;
    if !owner(&selection.catalog, "knowledge", &format!("{APPLET_ID}.extractKnowledge")) {
        return Err(MethodError::new("docs_provider_owner_unavailable"));
    }
    let input = &params["params"];
    let offset = input["offset"].as_u64().unwrap_or(0) as usize;
    let legacy = input["projection"] == "legacy-rag";
    let slug = input["sourceSlug"].as_str().unwrap_or_default().to_owned();
    if legacy && (slug.is_empty() || input["baseProjectId"].as_str().is_none_or(str::is_empty)) {
        return Err(MethodError::new("docs_provider_legacy_projection_requires_base"));
    }
    let config: Value = selection.resource["configJson"].as_str().and_then(|t| serde_json::from_str(t).ok()).filter(Value::is_object).unwrap_or(json!({}));
    if !legacy && !config["folderPath"].is_string() {
        return Ok(json!({ "items": [], "nextOffset": offset + 1, "done": true }));
    }
    let root = Root::open(ctx)?;
    let tree = match root.call("list", "", json!({ "options": { "depth": if legacy { 8 } else { 10 } } })) {
        Ok(tree) => tree,
        Err(_) => return Ok(json!({ "items": [], "nextOffset": offset + 1, "done": true })),
    };
    let mut files = Vec::new();
    fn walk(entries: &Value, legacy: bool, out: &mut Vec<String>) {
        for entry in entries.as_array().into_iter().flatten() {
            let name = entry["name"].as_str().unwrap_or_default();
            if entry["type"] == "folder" {
                if name.to_ascii_lowercase().ends_with(".rpcanvas") { continue; }
                if legacy || !(name.starts_with('.') || ["node_modules", "target", "dist", "build", ".git"].contains(&name)) {
                    walk(&entry["children"], legacy, out);
                }
            } else if name.ends_with(".md") && (legacy || !name.starts_with('.')) {
                out.push(entry["id"].as_str().unwrap_or(name).to_owned());
            }
        }
    }
    walk(&tree, legacy, &mut files);
    if !legacy {
        files.sort_by(|a, b| compare_unicode(a, b));
    }
    let mut rows = Vec::new();
    for file in files {
        let Ok(text) = root.read_text(&file) else { continue };
        if !legacy && text.trim().is_empty() {
            continue;
        }
        let title = file.rsplit('/').next().unwrap_or(&file).trim_end_matches(".md").to_owned();
        let uri = if legacy { format!("{slug}/{file}") } else { format!("rightplace/docs/{file}") };
        rows.push(json!({ "sourceItemId": file, "sourceUri": uri, "title": title, "text": text }));
    }
    let items: Vec<Value> = rows.iter().skip(offset).take(100).cloned().collect();
    let next = offset + items.len().max(1);
    Ok(json!({ "items": items.clone(), "nextOffset": next, "done": offset + items.len() >= rows.len() }))
}

fn numeric(s: &str) -> Option<f64> {
    let re = regex::Regex::new(r"(?i)^[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|inf(?:inity)?|nan)$").unwrap();
    re.is_match(s).then(|| s.parse::<f64>().unwrap_or(f64::NAN))
}

pub fn preview_source(ctx: &Ctx, params: Value) -> R {
    let selection = select(ctx, ("docs_resource_unavailable", "docs_resource_unavailable")).map_err(|e| MethodError::new(e.message))?;
    if selection.project.is_none() {
        return Err(MethodError::new("docs_project_unavailable"));
    }
    let root = Root::open(ctx)?;
    let mut rows = Vec::new();
    for file in enumerate(&root, true, 6)? {
        let name = file.relative.rsplit('/').next().unwrap_or(&file.relative).to_owned();
        let bare = name.trim_end_matches(".md").to_owned();
        let text = root.read_text(&file.relative).unwrap_or_default();
        let lines: Vec<&str> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
        let title = lines.iter().find(|l| l.starts_with("# ")).map(|h| h[2..].trim().to_owned()).unwrap_or_else(|| bare.clone());
        let body = lines.iter().filter(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#')).cloned().collect::<Vec<_>>().join(" ");
        let body = body.split_whitespace().collect::<Vec<_>>().join(" ");
        let excerpt = if body.chars().count() > 200 { format!("{}…", body.chars().take(200).collect::<String>()) } else { body };
        rows.push(json!({ "filename": name, "title": title, "excerpt": excerpt }));
    }
    let query = &params["query"];
    let field = |row: &Value, column: &str| row.get(column).and_then(Value::as_str).unwrap_or_default().to_lowercase();
    let mut filtered: Vec<Value> = rows
        .into_iter()
        .filter(|row| {
            query["filter"].as_array().into_iter().flatten().all(|f| field(row, f["columnId"].as_str().unwrap_or_default()).contains(&f["value"].as_str().unwrap_or_default().to_lowercase()))
        })
        .collect();
    if let Some(needle) = query["search"].as_str().filter(|s| !s.is_empty()).map(str::to_lowercase) {
        filtered.retain(|row| ["filename", "title", "excerpt"].iter().any(|c| field(row, c).contains(&needle)));
    }
    if let Some(column) = query["sort"]["columnId"].as_str() {
        let desc = query["sort"]["direction"] == "desc";
        filtered.sort_by(|a, b| {
            let (x, y) = (field(a, column), field(b, column));
            let ordering = match (numeric(&x), numeric(&y)) {
                (Some(m), Some(n)) => m.partial_cmp(&n).unwrap_or(std::cmp::Ordering::Equal),
                _ => compare_unicode(&x, &y),
            };
            if desc { ordering.reverse() } else { ordering }
        });
    }
    let page = query["page"].as_u64().unwrap_or(0);
    let size = query["pageSize"].as_u64().unwrap_or(50);
    let start = (page * size).min(u32::MAX as u64) as usize;
    let total = filtered.len();
    let items: Vec<Value> = filtered.into_iter().skip(start).take(size as usize).collect();
    let _ = relative;
    Ok(json!({ "items": items, "total": total }))
}
