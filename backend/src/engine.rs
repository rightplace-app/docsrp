//! `docs-engine.ts`: wiki links, backlinks, tags, templates and unlinked
//! mentions. Node always read the folder through `cmd_fs_list_entries` /
//! `cmd_fs_read_file` on absolute paths under `folderPath` (none of these
//! methods is in `browserIsolatedMethods`, so they ran shared); the same
//! commands go through `core.invoke` here.
//!
//! Intended differences, forced by the runtime:
//! - `getBacklinks` / `getTags` without `folderPath`: Node used the folder the
//!   last `scanLinks` of the same sidecar process recorded
//!   (`LINK_ROOT_BY_PROJECT`), if a Docs Resource of the project was
//!   configured there. A Wasm instance lives for one call, so the module uses
//!   the configured folder of the selected Docs Resource of that project,
//!   read with the same `cmd_get_project` / `cmd_list_resources_by_type`
//!   calls.
//! - `getTemplate` expands `{{date}}` / `{{time}}` in UTC unless the caller
//!   passes `tzOffsetMinutes` (the runner has no time zone database).

use regex::Regex;
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

use crate::lock::with_lock;
use crate::root::{compare_unicode, R};
use crate::shared::{invoke, AbsPath};

pub struct ScannedFile {
    pub relative: String,
    pub content: String,
}

pub struct Link {
    pub source_file: String,
    pub target: String,
    pub anchor: Option<String>,
    pub line: usize,
}

/// `isMissing`: `ENOENT`, or a `Cannot resolve` message naming a missing path.
/// Notes larger than this are read for links and tags no more: reading them on every change would
/// cost seconds, and the bridged read refuses text above the runner frame (16 MiB). They are still
/// listed by name.
pub(crate) const INDEX_CONTENT_MAX_BYTES: u64 = 4 << 20;

/// A read refused for its size (method result or runner frame limit).
pub(crate) fn too_large(error: &MethodError) -> bool {
    error.message.contains("exceeds the") && error.message.contains("size limit")
}

pub(crate) fn missing(error: &MethodError) -> bool {
    let message = error.message.to_lowercase();
    error.code.as_deref() == Some("ENOENT")
        || (error.message.contains("Cannot resolve") && (message.contains("no such file") || message.contains("os error 2") || message.contains("not found")))
}

/// `absoluteRoot(folderPath)`.
pub(crate) fn absolute_root(folder: Option<&str>) -> Result<AbsPath, MethodError> {
    let parsed = folder.filter(|f| !f.is_empty()).and_then(AbsPath::parse).ok_or_else(|| MethodError::new("docs_folder_path_must_be_absolute"))?;
    if folder.is_some_and(|f| f.contains('\0')) {
        return Err(MethodError::new("docs_folder_path_contains_nul"));
    }
    Ok(parsed)
}

/// `assertInsideRoot(root, target)`.
fn inside(root: &AbsPath, target: &AbsPath) -> Result<(), MethodError> {
    if root.contains(target) { Ok(()) } else { Err(MethodError::new("docs_path_escapes_folder")) }
}

pub(crate) struct Entry {
    pub name: String,
    pub folder: bool,
    /// File size in bytes and last modification in ms since the epoch, as `cmd_fs_list_entries` reports them (files only).
    pub size: Option<u64>,
    pub modified: Option<u64>,
}

/// A Markdown file found by the listing, with what the listing says about it.
pub(crate) struct Found {
    pub absolute: AbsPath,
    pub relative: String,
    pub size: Option<u64>,
    pub modified: Option<u64>,
}

/// `listDirectory`: `cmd_fs_list_entries` at depth 1, every entry checked.
pub(crate) fn list_directory(ctx: &Ctx, root: &AbsPath, directory: &AbsPath) -> Result<Vec<Entry>, MethodError> {
    inside(root, directory)?;
    let value = invoke(ctx, "cmd_fs_list_entries", json!({ "path": directory.render(), "basePath": root.render(), "depth": 1 }))?;
    let invalid = || MethodError::new("docs_fs_list_entries_invalid_result");
    let entries = value.as_array().ok_or_else(invalid)?;
    entries
        .iter()
        .map(|entry| {
            let name = entry.get("name").and_then(Value::as_str).filter(|n| !n.is_empty());
            match (entry.is_object(), entry.get("id").and_then(Value::as_str), name, entry.get("type").and_then(Value::as_str)) {
                (true, Some(_), Some(name), Some(kind @ ("file" | "folder"))) => Ok(Entry {
                    name: name.to_owned(),
                    folder: kind == "folder",
                    size: entry.get("size").and_then(Value::as_u64),
                    modified: entry.get("modifiedAt").and_then(Value::as_u64),
                }),
                _ => Err(invalid()),
            }
        })
        .collect()
}

/// `readText`: `cmd_fs_read_file`, whose reply must carry string `content`.
pub(crate) fn read_text(ctx: &Ctx, root: &AbsPath, file: &AbsPath) -> Result<String, MethodError> {
    inside(root, file)?;
    let value = invoke(ctx, "cmd_fs_read_file", json!({ "path": file.render(), "basePath": root.render() }))?;
    if !value.is_object() {
        return Err(MethodError::new("docs_fs_read_file_result_invalid"));
    }
    value.get("content").and_then(Value::as_str).map(str::to_owned).ok_or_else(|| MethodError::new("docs_fs_read_file_invalid_result"))
}

/// `collectMarkdownFiles`: depth ≤ 5, subfolders (sorted) before files,
/// dot-names skipped, `media` and `_templates` skipped at the top only.
pub(crate) fn collect_markdown(ctx: &Ctx, root: &AbsPath, directory: &AbsPath, rel_dir: &str, depth: usize, out: &mut Vec<Found>) -> Result<(), MethodError> {
    if depth > 5 {
        return Ok(());
    }
    let entries = match list_directory(ctx, root, directory) {
        Ok(entries) => entries,
        Err(error) if depth == 0 && missing(&error) => return Ok(()),
        Err(error) => return Err(error),
    };
    let order = |a: &&Entry, b: &&Entry| compare_unicode(&a.name.to_lowercase(), &b.name.to_lowercase());
    let mut folders: Vec<&Entry> = entries.iter().filter(|e| e.folder).collect();
    let mut files: Vec<&Entry> = entries.iter().filter(|e| !e.folder).collect();
    folders.sort_by(order);
    files.sort_by(order);
    let sep = root.separator();
    let join = |name: &str| if rel_dir.is_empty() { name.to_owned() } else { format!("{rel_dir}{sep}{name}") };
    for folder in folders {
        if folder.name.starts_with('.') || (depth == 0 && (folder.name == "media" || folder.name == "_templates")) {
            continue;
        }
        let absolute = directory.join(&folder.name);
        inside(root, &absolute)?;
        collect_markdown(ctx, root, &absolute, &join(&folder.name), depth + 1, out)?;
    }
    for file in files {
        if file.name.starts_with('.') || !file.name.ends_with(".md") {
            continue;
        }
        let absolute = directory.join(&file.name);
        inside(root, &absolute)?;
        out.push(Found { absolute, relative: join(&file.name), size: file.size, modified: file.modified });
    }
    Ok(())
}

pub(crate) fn lines(content: &str) -> impl Iterator<Item = &str> {
    content.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l))
}

/// The wiki-link pattern of `scanFolder` (also used by the link index).
pub(crate) fn link_regex() -> Regex {
    Regex::new(r"\[\[([^\]|#]+?)(?:#([^\]|]+?))?(?:\|[^\]]+?)?\]\]").unwrap()
}

/// The tag pattern of `getTags` (also used by the link index).
pub(crate) fn tag_regex() -> Regex {
    Regex::new(r"(?:^|\s)#([a-zA-Z0-9][a-zA-Z0-9_-]*)").unwrap()
}

/// `scanFolder`: every Markdown file's text and wiki links; a file that
/// vanished between the listing and the read is skipped.
fn scan(ctx: &Ctx, root: &AbsPath) -> Result<(Vec<ScannedFile>, Vec<Link>), MethodError> {
    let mut discovered = Vec::new();
    collect_markdown(ctx, root, root, "", 0, &mut discovered)?;
    let link_re = link_regex();
    let mut files = Vec::new();
    let mut links = Vec::new();
    for Found { absolute, relative, size, .. } in discovered {
        // A note too large to read is kept without links (see INDEX_CONTENT_MAX_BYTES).
        let content = if size.is_some_and(|size| size > INDEX_CONTENT_MAX_BYTES) {
            String::new()
        } else {
            match read_text(ctx, root, &absolute) {
                Ok(content) => content,
                Err(error) if missing(&error) => continue,
                Err(error) if too_large(&error) => String::new(),
                Err(error) => return Err(error),
            }
        };
        for (index, line) in lines(&content).enumerate() {
            for captures in link_re.captures_iter(line) {
                let target = captures.get(1).map(|m| m.as_str().trim()).unwrap_or_default();
                if target.is_empty() {
                    continue;
                }
                links.push(Link {
                    source_file: relative.clone(),
                    target: target.to_owned(),
                    anchor: captures.get(2).map(|m| m.as_str().trim().to_owned()),
                    line: index + 1,
                });
            }
        }
        files.push(ScannedFile { relative, content });
    }
    Ok((files, links))
}

fn link_json(link: &Link) -> Value {
    json!({ "sourceResourceId": "local", "sourceFile": link.source_file, "target": link.target, "anchor": link.anchor, "line": link.line })
}

/// `withQueue(PROJECT_SCAN_QUEUES, projectId, ...)`: one scan per project at a time.
pub(crate) fn project_locked<T>(ctx: &Ctx, params: &Value, action: impl FnOnce() -> Result<T, MethodError>) -> Result<T, MethodError> {
    let project = params["projectId"].as_str().filter(|p| !p.is_empty()).unwrap_or(ctx.resource_id.as_deref().unwrap_or("-"));
    with_lock(ctx, &format!("project-scan:{project}"), action)
}

fn folder_param(params: &Value) -> Option<&str> {
    params.get("folderPath").and_then(Value::as_str)
}

pub fn scan_links(ctx: &Ctx, params: Value) -> R {
    project_locked(ctx, &params, || {
        let root = absolute_root(folder_param(&params))?;
        let (_, links) = scan(ctx, &root)?;
        Ok(Value::Array(links.iter().map(link_json).collect()))
    })
}

fn strip_md(name: &str) -> &str {
    name.strip_suffix(".md").unwrap_or(name)
}

/// `parseConfig` without throwing: `None` where it threw.
fn parsed_config(config_json: &str) -> Option<serde_json::Map<String, Value>> {
    let config: serde_json::Map<String, Value> = serde_json::from_str::<Value>(config_json).ok()?.as_object()?.clone();
    match config.get("folderPath") {
        Some(Value::String(folder)) if !folder.trim().is_empty() => Some(config),
        Some(_) => None,
        None => Some(config),
    }
}

/// `resourceConfiguredRoot(resource, project)`.
fn configured_root(resource: &Value, project_folder: &str) -> Option<AbsPath> {
    if resource["resourceType"] != "docs" {
        return None;
    }
    let config = parsed_config(resource["configJson"].as_str()?)?;
    let configured = config.get("folderPath")?.as_str()?;
    let project = AbsPath::parse(project_folder)?;
    match AbsPath::parse(configured) {
        Some(absolute) => Some(absolute),
        None => {
            let resolved = AbsPath::parse(&format!("{}{}{configured}", project.render(), project.separator()))?;
            project.contains(&resolved).then_some(resolved)
        }
    }
}

/// `implicitConfiguredRoot` (see the module notes): the configured folder of
/// the selected Docs Resource in `projectId`; `None` on any failure.
fn implicit_root(ctx: &Ctx, project_id: &str) -> Option<AbsPath> {
    let selected = ctx.resource_id.as_deref()?;
    let project = invoke(ctx, "cmd_get_project", json!({ "id": project_id })).ok()?;
    if !project.is_object() || project["id"].as_str() != Some(project_id) {
        return None;
    }
    let project_folder = project["folderPath"].as_str()?.to_owned();
    let rows = invoke(ctx, "cmd_list_resources_by_type", json!({ "resourceType": "docs" })).ok()?;
    rows.as_array()?
        .iter()
        .filter(|row| row.is_object() && row["projectId"].as_str() == Some(project_id) && row["id"].as_str() == Some(selected))
        .find_map(|row| configured_root(row, &project_folder))
}

/// `resolveIndexRoot`: `folderPath` when given, else the implicit root.
pub(crate) fn index_root(ctx: &Ctx, params: &Value) -> Result<Option<AbsPath>, MethodError> {
    match params.get("folderPath").filter(|v| !v.is_null()) {
        Some(folder) => absolute_root(folder.as_str()).map(Some),
        None => Ok(implicit_root(ctx, params["projectId"].as_str().unwrap_or_default())),
    }
}

pub fn get_backlinks(ctx: &Ctx, params: Value) -> R {
    let Some(root) = index_root(ctx, &params)? else { return Ok(json!([])) };
    let target = strip_md(params["fileName"].as_str().unwrap_or_default()).to_lowercase();
    project_locked(ctx, &params, || {
        let (_, links) = scan(ctx, &root)?;
        Ok(Value::Array(
            links
                .iter()
                .filter(|l| l.target.to_lowercase() == target)
                .map(|l| json!({ "sourceResourceId": "local", "sourceFile": l.source_file, "line": l.line, "snippet": format!("[[{}]]", l.target) }))
                .collect(),
        ))
    })
}

pub fn get_tags(ctx: &Ctx, params: Value) -> R {
    let Some(root) = index_root(ctx, &params)? else { return Ok(json!([])) };
    let files = project_locked(ctx, &params, || Ok(scan(ctx, &root)?.0))?;
    let tag_re = tag_regex();
    let mut by_tag: std::collections::BTreeMap<String, std::collections::BTreeSet<String>> = Default::default();
    for file in &files {
        for line in lines(&file.content) {
            for captures in tag_re.captures_iter(line) {
                by_tag.entry(captures[1].to_owned()).or_default().insert(file.relative.clone());
            }
        }
    }
    let mut tags: Vec<(String, Vec<String>)> = by_tag.into_iter().map(|(tag, files)| (tag, files.into_iter().collect())).collect();
    tags.sort_by(|a, b| compare_unicode(&a.0, &b.0));
    Ok(Value::Array(
        tags.into_iter()
            .map(|(tag, mut files)| {
                files.sort_by(|a, b| compare_unicode(a, b));
                json!({ "tag": tag, "count": files.len(), "files": files.iter().map(|f| json!({ "resourceId": "local", "file": f })).collect::<Vec<_>>() })
            })
            .collect(),
    ))
}

pub fn list_templates(ctx: &Ctx, params: Value) -> R {
    let root = absolute_root(folder_param(&params))?;
    let entries = match list_directory(ctx, &root, &root.join("_templates")) {
        Ok(entries) => entries,
        Err(error) if missing(&error) => return Ok(json!([])),
        Err(error) => return Err(error),
    };
    let mut templates: Vec<(String, String)> = entries
        .into_iter()
        .filter(|e| !e.folder && e.name.ends_with(".md") && !e.name.starts_with('.'))
        .map(|e| (e.name[..e.name.len() - 3].to_owned(), e.name))
        .collect();
    templates.sort_by(|a, b| compare_unicode(&a.0, &b.0));
    Ok(Value::Array(templates.into_iter().map(|(name, file)| json!({ "name": name, "fileName": file })).collect()))
}

/// Local date and time as `YYYY-MM-DD` and `HH:MM`. The runner has no time
/// zone database; `tzOffsetMinutes` (minutes east of UTC) may be supplied
/// by the caller, otherwise UTC is used.
fn date_time(offset_minutes: i64) -> (String, String) {
    let ms = rp_applet_guest::now_ms() as i64 + offset_minutes * 60_000;
    let days = ms.div_euclid(86_400_000);
    let seconds = ms.rem_euclid(86_400_000) / 1000;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (format!("{year:04}-{month:02}-{day:02}"), format!("{:02}:{:02}", seconds / 3600, (seconds % 3600) / 60))
}

pub fn get_template(ctx: &Ctx, params: Value) -> R {
    let root = absolute_root(folder_param(&params))?;
    let name = params["templateName"].as_str().unwrap_or_default().to_owned();
    if name.is_empty() || name.contains(['\0', '/', '\\']) || name.contains("..") {
        return Err(MethodError::new("docs_template_name_invalid"));
    }
    let file = if name.ends_with(".md") { name.clone() } else { format!("{name}.md") };
    if file == ".md" {
        return Err(MethodError::new("docs_template_name_invalid"));
    }
    let content = read_text(ctx, &root, &root.join("_templates").join(&file))?;
    let (date, time) = date_time(params["tzOffsetMinutes"].as_i64().unwrap_or(0));
    let project = params["projectName"].as_str().unwrap_or_default();
    Ok(json!(content
        .replace("{{date}}", &date)
        .replace("{{time}}", &time)
        .replace("{{datetime}}", &format!("{date} {time}"))
        .replace("{{project}}", project)
        .replace("{{title}}", strip_md(&name))))
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || matches!(c, '\u{0300}'..='\u{036F}')
}

/// Case-insensitive whole-word occurrence (the TypeScript lookarounds
/// `(?<![\p{L}\p{N}\p{M}_])...(?![\p{L}\p{N}\p{M}_])`).
fn mentions(line: &str, name: &str) -> bool {
    let haystack: Vec<char> = line.chars().collect();
    let needle: Vec<char> = name.to_lowercase().chars().collect();
    let lower: Vec<char> = line.to_lowercase().chars().collect();
    if needle.is_empty() || lower.len() != haystack.len() {
        return line.to_lowercase().contains(&name.to_lowercase());
    }
    (0..=lower.len().saturating_sub(needle.len())).any(|i| {
        lower[i..].starts_with(&needle)
            && (i == 0 || !is_word(haystack[i - 1]))
            && haystack.get(i + needle.len()).is_none_or(|c| !is_word(*c))
    })
}

pub fn get_unlinked_mentions(ctx: &Ctx, params: Value) -> R {
    project_locked(ctx, &params, || {
        let root = absolute_root(folder_param(&params))?;
        let (files, links) = scan(ctx, &root)?;
        let doc = strip_md(params["fileName"].as_str().unwrap_or_default()).to_owned();
        if doc.is_empty() {
            return Ok(json!([]));
        }
        let norm = doc.to_lowercase();
        let linked: std::collections::HashSet<&str> = links.iter().filter(|l| l.target.to_lowercase() == norm).map(|l| l.source_file.as_str()).collect();
        let wiki = Regex::new(&format!(r"(?i)\[\[[^\]]*{}[^\]]*\]\]", regex::escape(&doc))).unwrap();
        let mut out = Vec::new();
        for file in &files {
            let stem = if file.relative.to_lowercase().ends_with(".md") { &file.relative[..file.relative.len() - 3] } else { &file.relative };
            if stem.to_lowercase() == norm || linked.contains(file.relative.as_str()) {
                continue;
            }
            for (index, line) in lines(&file.content).enumerate() {
                if mentions(line, &doc) && !wiki.is_match(line) {
                    out.push(json!({ "sourceResourceId": "local", "sourceFile": file.relative, "line": index + 1, "snippet": line.trim() }));
                }
            }
        }
        Ok(Value::Array(out))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::cell::RefCell;
    use std::rc::Rc;

    #[test]
    fn mention_boundaries_and_dates() {
        assert!(mentions("see Roadmap today", "roadmap"));
        assert!(!mentions("see Roadmaps today", "roadmap"));
        assert!(!mentions("my_roadmap", "roadmap"));
        assert_eq!(date_time(0).0.len(), 10);
    }

    /// Without `folderPath`, the selected Docs Resource's configured folder
    /// (relative to the project) is scanned; another project's row or a
    /// relative path escaping the project gives no root.
    #[test]
    fn implicit_root_is_the_selected_resource_folder() {
        let seen: Rc<RefCell<Vec<Value>>> = Rc::default();
        let sink = seen.clone();
        set_op_handler(move |op, params| {
            sink.borrow_mut().push(json!({ "op": op, "params": params }));
            Ok(match params["cmd"].as_str() {
                Some("cmd_get_project") => json!({ "id": "P1", "folderPath": "/proj" }),
                Some("cmd_list_resources_by_type") => json!([
                    { "id": "R0", "projectId": "P1", "resourceType": "docs", "configJson": "{\"folderPath\":\"other\"}" },
                    { "id": "R1", "projectId": "P2", "resourceType": "docs", "configJson": "{\"folderPath\":\"wrong\"}" },
                    { "id": "R1", "projectId": "P1", "resourceType": "docs", "configJson": "{\"folderPath\":\"rightplace/docs/r1\"}" },
                ]),
                Some("cmd_fs_list_entries") => json!([]),
                _ => json!({ "lockRef": "L" }),
            })
        });
        let ctx = Ctx { applet_id: "@rightplace/docs".into(), resource_id: Some("R1".into()) };
        assert_eq!(get_tags(&ctx, json!({ "projectId": "P1" })).unwrap(), json!([]));
        let list = seen.borrow().iter().find(|c| c["params"]["cmd"] == "cmd_fs_list_entries").cloned().unwrap();
        assert_eq!(list["params"]["args"], json!({ "path": "/proj/rightplace/docs/r1", "basePath": "/proj/rightplace/docs/r1", "depth": 1 }));
        assert_eq!(seen.borrow()[0]["params"], json!({ "cmd": "cmd_get_project", "args": { "id": "P1" } }));
        assert!(configured_root(&json!({ "resourceType": "docs", "configJson": "{\"folderPath\":\"../x\"}" }), "/proj").is_none());
        assert!(configured_root(&json!({ "resourceType": "docs", "configJson": "{\"folderPath\":\"\"}" }), "/proj").is_none());
        assert_eq!(configured_root(&json!({ "resourceType": "docs", "configJson": "{\"folderPath\":\"/abs/d\"}" }), "/proj").unwrap().render(), "/abs/d");
        // No selected Resource: nothing to scan, no calls.
        seen.borrow_mut().clear();
        assert_eq!(get_backlinks(&Ctx::default(), json!({ "projectId": "P1", "fileName": "a" })).unwrap(), json!([]));
        assert!(seen.borrow().is_empty());
    }
}
