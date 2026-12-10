//! Step 1d of the Obsidian design: the per-device link index, the only new storage. It lives in the
//! Applet's KV (`storage.*`: `appcache.db`, per Docs Resource, never synced, outside the Docs
//! folder), is rebuilt from the `.md` files whenever it is missing, stale or wrong, and loses
//! nothing when it is deleted (the files are the truth, rule 43).
//!
//! Layout: `docs.linkIndex.v1:meta` names the build; `docs.linkIndex.v1:{build}:chunk:{n}` hold the
//! files (each chunk at most 900 KB). A write puts the new chunks down first and the meta last, so a
//! reader only ever sees a complete build and an interrupted write leaves harmless orphan chunks,
//! removed by the next write. An unknown version, another root, a missing or unreadable chunk or a
//! wrong file count deletes everything under the prefix and rebuilds.
//!
//! Staleness: a file is read again when its size or modification time (from the host listing,
//! `cmd_fs_list_entries`) differs from the indexed values, or the listing gives no modification time.
//! Same-size edits inside the timestamp resolution can be missed until the next change: documented
//! weaker check (design open item 7); `rebuildLinkIndex` repairs it.
//!
//! The existing readers (`scanLinks`, `getBacklinks`, `getTags`, `getUnlinkedMentions`) are NOT
//! index-backed yet: their recorded TypeScript parity cases fix their host calls. The new readers
//! (`listNotes` now; links, graph and rename planning later) use this index.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet};

use crate::engine::{absolute_root, collect_markdown, index_root, lines, link_regex, missing, project_locked, read_text, tag_regex, too_large, Found, INDEX_CONTENT_MAX_BYTES};
use crate::link_resolve::Resolver;
use crate::root::{compare_unicode, R};
use crate::shared::AbsPath;

pub const VERSION: u32 = 1;
const PREFIX: &str = "docs.linkIndex.v1:";
const META_KEY: &str = "docs.linkIndex.v1:meta";
/// One KV value is at most 1 MB; chunks stay under this.
const CHUNK_BYTES: usize = 900_000;


#[derive(Clone, Debug, PartialEq)]
pub struct IndexedLink {
    pub target: String,
    pub anchor: Option<String>,
    pub line: usize,
    pub embed: bool,
}
serde_struct!(IndexedLink { target: String => "target", anchor: Option<String> => "anchor", line: usize => "line", embed: bool => "embed" });

#[derive(Clone, Debug, PartialEq)]
pub struct IndexedFile {
    /// Path under the Docs root, `/` or `\` as the root renders it.
    pub rel: String,
    pub mtime: Option<u64>,
    pub size: Option<u64>,
    /// The file name without `.md`.
    pub title: String,
    pub links: Vec<IndexedLink>,
    pub tags: Vec<String>,
}
serde_struct!(IndexedFile {
    rel: String => "rel",
    mtime: Option<u64> => "mtime",
    size: Option<u64> => "size",
    title: String => "title",
    links: Vec<IndexedLink> => "links",
    tags: Vec<String> => "tags",
});

#[derive(Debug)]
struct Meta {
    version: u32,
    built_at: u64,
    root_key: String,
    build: String,
    chunks: usize,
    files: usize,
}
serde_struct!(Meta {
    version: u32 => "version",
    built_at: u64 => "builtAt",
    root_key: String => "rootKey",
    build: String => "build",
    chunks: usize => "chunks",
    files: usize => "files",
});

fn kv_get(ctx: &Ctx, key: &str) -> Result<Option<String>, MethodError> {
    Ok(ctx.op("storage.get", json!({ "key": key }))?.as_str().map(str::to_owned))
}

fn kv_set(ctx: &Ctx, key: &str, value: &str) -> Result<(), MethodError> {
    ctx.op("storage.set", json!({ "key": key, "value": value }))?;
    Ok(())
}

fn kv_delete(ctx: &Ctx, key: &str) -> Result<(), MethodError> {
    ctx.op("storage.delete", json!({ "key": key }))?;
    Ok(())
}

fn kv_keys(ctx: &Ctx) -> Result<Vec<String>, MethodError> {
    Ok(ctx
        .op("storage.list", json!({ "prefix": PREFIX }))?
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect())
}

fn chunk_key(build: &str, n: usize) -> String {
    format!("{PREFIX}{build}:chunk:{n}")
}

/// Deletes every index key (an index that cannot be trusted is rebuilt, never repaired).
fn purge_all(ctx: &Ctx) -> Result<(), MethodError> {
    for key in kv_keys(ctx)? {
        kv_delete(ctx, &key)?;
    }
    Ok(())
}

/// Deletes the chunks of every build except `keep` (leftovers of earlier or interrupted builds).
fn purge_other_builds(ctx: &Ctx, keep: &str) -> Result<(), MethodError> {
    let keep_prefix = format!("{PREFIX}{keep}:");
    for key in kv_keys(ctx)? {
        if key != META_KEY && !key.starts_with(&keep_prefix) {
            kv_delete(ctx, &key)?;
        }
    }
    Ok(())
}

/// The stored index when it is complete and for this root; otherwise everything is deleted and `None`.
fn load(ctx: &Ctx, root_key: &str) -> Result<Option<Vec<IndexedFile>>, MethodError> {
    let Some(raw) = kv_get(ctx, META_KEY)? else { return Ok(None) };
    let meta = serde_json::from_str::<Meta>(&raw).ok().filter(|m| m.version == VERSION && m.root_key == root_key);
    let Some(meta) = meta else {
        purge_all(ctx)?;
        return Ok(None);
    };
    let mut files = Vec::with_capacity(meta.files);
    for n in 0..meta.chunks {
        let chunk = kv_get(ctx, &chunk_key(&meta.build, n))?.and_then(|text| serde_json::from_str::<Vec<IndexedFile>>(&text).ok());
        match chunk {
            Some(mut part) => files.append(&mut part),
            None => {
                purge_all(ctx)?;
                return Ok(None);
            }
        }
    }
    if files.len() != meta.files {
        purge_all(ctx)?;
        return Ok(None);
    }
    Ok(Some(files))
}

/// Writes a complete new build: chunks first, the meta last, then the older builds go.
fn write_build(ctx: &Ctx, files: &[IndexedFile], root_key: &str, chunk_bytes: usize) -> Result<(), MethodError> {
    let build = rp_applet_guest::uuid_v4();
    let mut chunks: Vec<String> = Vec::new();
    let mut current: Vec<String> = Vec::new();
    let mut size = 2;
    for file in files {
        let text = serde_json::to_string(file).map_err(|e| MethodError::new(format!("link index: {e}")))?;
        if !current.is_empty() && size + text.len() + 1 > chunk_bytes {
            chunks.push(format!("[{}]", current.join(",")));
            current.clear();
            size = 2;
        }
        size += text.len() + 1;
        current.push(text);
    }
    if !current.is_empty() {
        chunks.push(format!("[{}]", current.join(",")));
    }
    for (n, chunk) in chunks.iter().enumerate() {
        kv_set(ctx, &chunk_key(&build, n), chunk)?;
    }
    let meta = Meta {
        version: VERSION,
        built_at: rp_applet_guest::now_ms() as u64,
        root_key: root_key.to_owned(),
        build: build.clone(),
        chunks: chunks.len(),
        files: files.len(),
    };
    kv_set(ctx, META_KEY, &serde_json::to_string(&meta).map_err(|e| MethodError::new(format!("link index: {e}")))?)?;
    purge_other_builds(ctx, &build)
}

/// What one Markdown file contributes: its wiki links (same pattern and line numbers as
/// `scanLinks`, plus whether the link is an embed `![[...]]`) and its tags (as `getTags`).
fn index_file(found: &Found, content: &str) -> IndexedFile {
    let link_re = link_regex();
    let tag_re = tag_regex();
    let mut links = Vec::new();
    let mut tags = BTreeSet::new();
    for (index, line) in lines(content).enumerate() {
        for captures in link_re.captures_iter(line) {
            let target = captures.get(1).map(|m| m.as_str().trim()).unwrap_or_default();
            if target.is_empty() {
                continue;
            }
            let start = captures.get(0).map(|m| m.start()).unwrap_or(0);
            links.push(IndexedLink {
                target: target.to_owned(),
                anchor: captures.get(2).map(|m| m.as_str().trim().to_owned()),
                line: index + 1,
                embed: line[..start].ends_with('!'),
            });
        }
        for captures in tag_re.captures_iter(line) {
            tags.insert(captures[1].to_owned());
        }
    }
    let name = found.relative.rsplit(['/', '\\']).next().unwrap_or(&found.relative);
    IndexedFile {
        rel: found.relative.clone(),
        mtime: found.modified,
        size: found.size,
        title: name.strip_suffix(".md").unwrap_or(name).to_owned(),
        links,
        tags: tags.into_iter().collect(),
    }
}

/// Lists the folder, re-reads only the changed files and writes a new build when anything changed.
fn refresh(ctx: &Ctx, root: &AbsPath, chunk_bytes: usize) -> Result<Vec<IndexedFile>, MethodError> {
    let root_key = root.render();
    let mut found = Vec::new();
    collect_markdown(ctx, root, root, "", 0, &mut found)?;
    let previous = load(ctx, &root_key)?;
    let mut changed = previous.is_none();
    let old: HashMap<String, IndexedFile> = previous.unwrap_or_default().into_iter().map(|file| (file.rel.clone(), file)).collect();
    let mut seen: HashSet<&str> = HashSet::new();
    let mut files = Vec::with_capacity(found.len());
    for entry in &found {
        seen.insert(entry.relative.as_str());
        match old.get(&entry.relative) {
            Some(indexed) if entry.modified.is_some() && indexed.mtime == entry.modified && indexed.size == entry.size => files.push(indexed.clone()),
            _ => {
                changed = true;
                // A note too large to read in one call is listed by name only (no links or tags), so
                // one large file never stops the `[[` suggestions and link resolution for its folder.
                if entry.size.is_some_and(|size| size > INDEX_CONTENT_MAX_BYTES) {
                    files.push(index_file(entry, ""));
                    continue;
                }
                match read_text(ctx, root, &entry.absolute) {
                    Ok(content) => files.push(index_file(entry, &content)),
                    // A file that vanished between the listing and the read is skipped, as `scanLinks` does.
                    Err(error) if missing(&error) => {}
                    Err(error) if too_large(&error) => files.push(index_file(entry, "")),
                    Err(error) => return Err(error),
                }
            }
        }
    }
    if old.keys().any(|rel| !seen.contains(rel.as_str())) {
        changed = true;
    }
    if changed {
        write_build(ctx, &files, &root_key, chunk_bytes)?;
    }
    Ok(files)
}

/// Deletes the index and builds it again from the files.
fn rebuild(ctx: &Ctx, root: &AbsPath, chunk_bytes: usize) -> Result<Vec<IndexedFile>, MethodError> {
    purge_all(ctx)?;
    refresh(ctx, root, chunk_bytes)
}

fn folder_of(rel: &str) -> &str {
    rel.rfind(['/', '\\']).map(|i| &rel[..i]).unwrap_or("")
}

/// `listNotes`: every Markdown note of the Docs folder (name without `.md`, path, folder), from the
/// index, for the `[[` suggestions and the link resolver. Sorted by path, case-insensitive.
pub fn list_notes(ctx: &Ctx, params: Value) -> R {
    let Some(root) = index_root(ctx, &params)? else { return Ok(json!([])) };
    let files = project_locked(ctx, &params, || refresh(ctx, &root, CHUNK_BYTES))?;
    let mut notes: Vec<&IndexedFile> = files.iter().collect();
    if let Some(source) = params.get("linkSource").and_then(Value::as_str) {
        use unicode_normalization::UnicodeNormalization;
        let fold = |value: &str| value.nfc().collect::<String>().to_lowercase().replace('\\', "/");
        let source = fold(source);
        let query = fold(params.get("query").and_then(Value::as_str).unwrap_or("").trim());
        let parts = |path: &str| path.split('/').filter(|s| !s.is_empty()).map(str::to_owned).collect::<Vec<_>>();
        let origin = parts(folder_of(&source));
        notes.retain(|file| {
            let path = fold(&file.rel);
            path != source && (query.is_empty() || path.contains(&query))
        });
        notes.sort_by_cached_key(|file| {
            let path = fold(&file.rel);
            let folder = parts(folder_of(&path));
            let shared = origin.iter().zip(&folder).take_while(|(a, b)| a == b).count();
            let distance = origin.len() + folder.len() - 2 * shared;
            let title = fold(&file.title);
            let rank = if query.is_empty() || title == query { 0 } else if title.starts_with(&query) { 1 }
                else if title.contains(&query) { 2 } else { 3 };
            (rank, distance, path)
        });
        notes.truncate(20);
    } else {
        notes.sort_by(|a, b| compare_unicode(&a.rel.to_lowercase(), &b.rel.to_lowercase()));
    }
    Ok(Value::Array(notes.into_iter().map(|f| json!({ "rel": f.rel, "name": f.title, "folder": folder_of(&f.rel) })).collect()))
}

/// Read nodes and directed relationships from a single refreshed resource snapshot.
pub fn get_link_graph(ctx: &Ctx, params: Value) -> R {
    let root = absolute_root(params.get("folderPath").and_then(Value::as_str))?;
    let files = project_locked(ctx, &params, || refresh(ctx, &root, CHUNK_BYTES))?;
    let rels: Vec<&str> = files.iter().map(|file| file.rel.as_str()).collect();
    let resolver = Resolver::new(&rels);
    let nodes: Vec<Value> = files.iter().map(|file| json!({ "id": file.rel.replace('\\', "/"), "name": file.title })).collect();
    let mut links = Vec::new();
    for (source, file) in files.iter().enumerate() {
        let mut counts = std::collections::BTreeMap::new();
        for link in &file.links {
            if let Some(target) = resolver.resolve(&link.target).first() {
                let counts = counts.entry(target).or_insert((0usize, 0usize));
                if link.embed { counts.1 += 1; } else { counts.0 += 1; }
            }
        }
        for (target, (references, embeds)) in counts {
            links.push(json!({ "from": nodes[source]["id"], "to": nodes[target]["id"], "references": references, "embeds": embeds }));
        }
    }
    Ok(json!({ "nodes": nodes, "links": links }))
}

/// `getNoteLinks`: the links of one note and the links that point at it, from the index. `fileName`
/// is the note's path under the Docs root. A link resolves like a chip does (exact path, unique name,
/// shortest path); a link tied between notes counts for the first of them.
pub fn get_note_links(ctx: &Ctx, params: Value) -> R {
    let Some(root) = index_root(ctx, &params)? else { return Ok(json!({ "note": null, "outgoing": [], "backlinks": [] })) };
    let wanted = params["fileName"].as_str().unwrap_or_default().replace('\\', "/").trim_start_matches('/').to_lowercase();
    let files = project_locked(ctx, &params, || refresh(ctx, &root, CHUNK_BYTES))?;
    let Some(this) = files.iter().position(|f| f.rel.replace('\\', "/").to_lowercase() == wanted) else {
        return Ok(json!({ "note": null, "outgoing": [], "backlinks": [] }));
    };
    let rels: Vec<&str> = files.iter().map(|f| f.rel.as_str()).collect();
    let resolver = Resolver::new(&rels);
    let link_json = |link: &IndexedLink| json!({ "target": link.target, "anchor": link.anchor, "line": link.line, "embed": link.embed });
    let outgoing: Vec<Value> = files[this]
        .links
        .iter()
        .map(|link| {
            let found = resolver.resolve(&link.target).first();
            let mut entry = link_json(link);
            entry["resolved"] = json!(found.is_some());
            entry["rel"] = json!(found.map(|i| files[i].rel.as_str()));
            entry
        })
        .collect();
    let mut backlinks = Vec::new();
    for (index, file) in files.iter().enumerate() {
        if index == this {
            continue;
        }
        for link in &file.links {
            if resolver.resolve(&link.target).first() == Some(this) {
                let mut entry = link_json(link);
                entry["sourceFile"] = json!(file.rel);
                entry["name"] = json!(file.title);
                backlinks.push(entry);
            }
        }
    }
    Ok(json!({ "note": { "rel": files[this].rel, "name": files[this].title }, "outgoing": outgoing, "backlinks": backlinks }))
}

/// `rebuildLinkIndex`: the manual rebuild ("Rebuild link index"); answers what it found.
pub fn rebuild_link_index(ctx: &Ctx, params: Value) -> R {
    let root = absolute_root(params.get("folderPath").and_then(Value::as_str))?;
    let files = project_locked(ctx, &params, || rebuild(ctx, &root, CHUNK_BYTES))?;
    let links: usize = files.iter().map(|f| f.links.len()).sum();
    let tags: BTreeSet<&str> = files.iter().flat_map(|f| f.tags.iter().map(String::as_str)).collect();
    Ok(json!({ "files": files.len(), "links": links, "tags": tags.len() }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::{set_op_handler, set_realm};
    use rp_applet_guest::Realm;
    use std::cell::RefCell;
    use std::collections::BTreeMap;
    use std::rc::Rc;

    /// An in-memory Docs folder and KV behind the host operations.
    #[derive(Default)]
    struct World {
        /// path under `/d` -> (text, size, modified)
        files: BTreeMap<String, (String, u64, u64)>,
        kv: BTreeMap<String, String>,
        reads: Vec<String>,
        /// Fail the n-th storage.set (counting from 1) to cut a write short.
        fail_set_at: Option<usize>,
        sets: usize,
    }

    type Shared = Rc<RefCell<World>>;

    fn install(world: &Shared) {
        let w = world.clone();
        set_realm(Realm::Shared);
        set_op_handler(crate::shared::via_commands("/d", move |op, params| {
            let mut w = w.borrow_mut();
            match op {
                "lock.acquire" => Ok(json!({ "lockRef": "L" })),
                "lock.release" => Ok(json!(null)),
                "storage.get" => Ok(w.kv.get(params["key"].as_str().unwrap()).map(|v| json!(v)).unwrap_or(json!(null))),
                "storage.set" => {
                    w.sets += 1;
                    if w.fail_set_at == Some(w.sets) {
                        return Err(("failed".into(), "cut".into()));
                    }
                    w.kv.insert(params["key"].as_str().unwrap().to_owned(), params["value"].as_str().unwrap().to_owned());
                    Ok(json!(null))
                }
                "storage.delete" => {
                    w.kv.remove(params["key"].as_str().unwrap());
                    Ok(json!(null))
                }
                "storage.list" => {
                    let prefix = params["prefix"].as_str().unwrap();
                    Ok(json!(w.kv.keys().filter(|k| k.starts_with(prefix)).cloned().collect::<Vec<_>>()))
                }
                "core.invoke" => {
                    let args = &params["args"];
                    match params["cmd"].as_str().unwrap() {
                        "cmd_fs_list_entries" => {
                            let dir = args["path"].as_str().unwrap().trim_end_matches('/').to_owned();
                            let prefix = format!("{dir}/");
                            let mut seen = BTreeMap::new();
                            for (path, (_, size, modified)) in &w.files {
                                let Some(rest) = path.strip_prefix(&prefix) else { continue };
                                match rest.split_once('/') {
                                    None => {
                                        seen.insert(rest.to_owned(), json!({ "id": path, "name": rest, "type": "file", "size": size, "modifiedAt": modified }));
                                    }
                                    Some((folder, _)) => {
                                        seen.insert(folder.to_owned(), json!({ "id": format!("{prefix}{folder}"), "name": folder, "type": "folder" }));
                                    }
                                }
                            }
                            Ok(Value::Array(seen.into_values().collect()))
                        }
                        "cmd_fs_read_file" => {
                            let path = args["path"].as_str().unwrap().to_owned();
                            w.reads.push(path.clone());
                            match w.files.get(&path) {
                                Some((text, _, _)) => Ok(json!({ "content": text })),
                                None => Err(("ENOENT".into(), "Cannot resolve: no such file".into())),
                            }
                        }
                        other => panic!("unexpected command {other}"),
                    }
                }
                other => panic!("unexpected op {other}"),
            }
        }));
    }

    fn put(world: &Shared, path: &str, text: &str, modified: u64) {
        world.borrow_mut().files.insert(format!("/d/{path}"), (text.to_owned(), text.len() as u64, modified));
    }

    fn ctx() -> Ctx {
        Ctx { applet_id: "@rightplace/docs".to_owned(), resource_id: Some("R1".to_owned()) }
    }

    fn root() -> AbsPath {
        AbsPath::parse("/d").unwrap()
    }

    fn sample() -> Shared {
        let world: Shared = Rc::default();
        put(&world, "Home.md", "# Home\nSee [[Plan]] and ![[Logo]] #start\n", 10);
        put(&world, "Plan.md", "Back to [[Home#Top|home]]\n[[Plan]] #start #q1\n", 20);
        put(&world, "Notes/Idea.md", "[[Plan]]\n", 30);
        put(&world, "Notes/photo.png", "x", 40);
        install(&world);
        world
    }

    #[test]
    fn a_note_over_the_content_limit_is_listed_by_name_without_a_read() {
        let world = sample();
        world.borrow_mut().files.insert("/d/Big.md".to_owned(), ("[[Plan]]".to_owned(), INDEX_CONTENT_MAX_BYTES + 1, 50));
        let files = refresh(&ctx(), &root(), CHUNK_BYTES).unwrap();
        let big = files.iter().find(|f| f.rel == "Big.md").unwrap();
        assert_eq!(big.title, "Big");
        assert!(big.links.is_empty() && big.tags.is_empty());
        assert!(!world.borrow().reads.iter().any(|path| path.ends_with("Big.md")));
        assert_eq!(files.len(), 4);
    }

    #[test]
    fn the_first_call_builds_and_the_second_reads_no_file() {
        let world = sample();
        let files = refresh(&ctx(), &root(), CHUNK_BYTES).unwrap();
        assert_eq!(files.iter().map(|f| f.rel.as_str()).collect::<Vec<_>>(), vec!["Notes/Idea.md", "Home.md", "Plan.md"]);
        assert_eq!(world.borrow().reads.len(), 3);
        let home = files.iter().find(|f| f.rel == "Home.md").unwrap();
        assert_eq!(home.title, "Home");
        assert_eq!(home.links[0], IndexedLink { target: "Plan".into(), anchor: None, line: 2, embed: false });
        assert!(home.links[1].embed && home.links[1].target == "Logo");
        assert_eq!(home.tags, vec!["start"]);
        let plan = files.iter().find(|f| f.rel == "Plan.md").unwrap();
        assert_eq!(plan.links[0].anchor.as_deref(), Some("Top"));
        assert_eq!(plan.tags, vec!["q1", "start"]);
        // Only the meta and the chunks of one build exist.
        let keys: Vec<String> = world.borrow().kv.keys().cloned().collect();
        assert_eq!(keys.iter().filter(|k| k.ends_with(":meta")).count(), 1);
        assert!(keys.iter().all(|k| k.starts_with(PREFIX)));
        // A second call: same listing, nothing read, nothing written.
        let sets = world.borrow().sets;
        let again = refresh(&ctx(), &root(), CHUNK_BYTES).unwrap();
        assert_eq!(again, files);
        assert_eq!(world.borrow().reads.len(), 3);
        assert_eq!(world.borrow().sets, sets);
    }

    #[test]
    fn only_changed_new_and_deleted_files_are_handled() {
        let world = sample();
        refresh(&ctx(), &root(), CHUNK_BYTES).unwrap();
        world.borrow_mut().reads.clear();
        put(&world, "Plan.md", "Now links [[Home]]\n", 21);
        put(&world, "New.md", "[[Plan]]\n", 50);
        world.borrow_mut().files.remove("/d/Notes/Idea.md");
        let files = refresh(&ctx(), &root(), CHUNK_BYTES).unwrap();
        assert_eq!(world.borrow().reads, vec!["/d/New.md", "/d/Plan.md"]);
        let mut rels: Vec<&str> = files.iter().map(|f| f.rel.as_str()).collect();
        rels.sort();
        assert_eq!(rels, vec!["Home.md", "New.md", "Plan.md"]);
        assert_eq!(files.iter().find(|f| f.rel == "Plan.md").unwrap().links[0].target, "Home");
        // The written index is the refreshed one (read back without reading files).
        world.borrow_mut().reads.clear();
        assert_eq!(refresh(&ctx(), &root(), CHUNK_BYTES).unwrap(), files);
        assert!(world.borrow().reads.is_empty());
    }

    #[test]
    fn an_unreadable_chunk_a_new_version_or_another_root_rebuild_from_the_files() {
        for damage in ["chunk", "version", "root", "count"] {
            let world = sample();
            let before = refresh(&ctx(), &root(), CHUNK_BYTES).unwrap();
            {
                let mut w = world.borrow_mut();
                match damage {
                    "chunk" => {
                        let key = w.kv.keys().find(|k| k.contains(":chunk:")).cloned().unwrap();
                        w.kv.insert(key, "not json".into());
                    }
                    "version" | "root" | "count" => {
                        let mut meta: Value = serde_json::from_str(&w.kv[META_KEY]).unwrap();
                        match damage {
                            "version" => meta["version"] = json!(99),
                            "root" => meta["rootKey"] = json!("/elsewhere"),
                            _ => meta["files"] = json!(1),
                        }
                        w.kv.insert(META_KEY.into(), meta.to_string());
                    }
                    _ => unreachable!(),
                }
                w.reads.clear();
            }
            let after = refresh(&ctx(), &root(), CHUNK_BYTES).unwrap();
            assert_eq!(after, before, "{damage}");
            assert_eq!(world.borrow().reads.len(), 3, "{damage}: every file is read again");
            // And the rebuilt index is whole again.
            world.borrow_mut().reads.clear();
            refresh(&ctx(), &root(), CHUNK_BYTES).unwrap();
            assert!(world.borrow().reads.is_empty(), "{damage}");
        }
    }

    #[test]
    fn an_interrupted_write_leaves_the_old_index_readable_and_is_cleaned_up_later() {
        let world = sample();
        let first = refresh(&ctx(), &root(), 150).unwrap();
        let old_keys: Vec<String> = world.borrow().kv.keys().cloned().collect();
        assert!(old_keys.iter().filter(|k| k.contains(":chunk:")).count() > 1, "small chunks split the index");
        // A change, then a write that is cut after the first new chunk (the meta is never reached).
        put(&world, "Plan.md", "changed [[Home]] more text so the entry grows a lot\n", 99);
        let sets = world.borrow().sets;
        world.borrow_mut().fail_set_at = Some(sets + 2);
        assert!(refresh(&ctx(), &root(), 150).is_err());
        world.borrow_mut().fail_set_at = None;
        // The meta still names the old build and its chunks are all still there.
        let meta: Value = serde_json::from_str(&world.borrow().kv[META_KEY]).unwrap();
        assert!(old_keys.iter().any(|k| k.contains(meta["build"].as_str().unwrap())));
        assert!(load(&ctx(), &root().render()).unwrap().is_some());
        assert_ne!(first.len(), 0);
        // The next refresh completes and leaves exactly one build.
        refresh(&ctx(), &root(), 150).unwrap();
        let keys: Vec<String> = world.borrow().kv.keys().cloned().collect();
        let meta: Value = serde_json::from_str(&world.borrow().kv[META_KEY]).unwrap();
        let build = meta["build"].as_str().unwrap();
        assert!(keys.iter().all(|k| k == META_KEY || k.starts_with(&format!("{PREFIX}{build}:"))), "{keys:?}");
    }

    #[test]
    fn graph_reads_one_index_and_preserves_direction_and_self_links() {
        let world = sample();
        let graph = get_link_graph(&ctx(), json!({ "projectId": "P1", "folderPath": "/d" })).unwrap();
        assert_eq!(graph["nodes"].as_array().unwrap().len(), 3);
        let links = graph["links"].as_array().unwrap();
        for (from, to) in [("Plan.md", "Home.md"), ("Home.md", "Plan.md"), ("Plan.md", "Plan.md"), ("Notes/Idea.md", "Plan.md")] {
            assert!(links.iter().any(|edge| edge["from"] == from && edge["to"] == to));
        }
        assert!(!links.iter().any(|edge| edge["to"] == "Logo"));
        assert_eq!(world.borrow().reads.len(), 3);
    }

    #[test]
    fn note_links_resolve_outgoing_and_backlinks_from_the_index() {
        let world = sample();
        let plan = get_note_links(&ctx(), json!({ "projectId": "P1", "folderPath": "/d", "fileName": "plan.md" })).unwrap();
        assert_eq!(plan["note"], json!({ "rel": "Plan.md", "name": "Plan" }));
        // Plan.md links to Home (anchor Top) and to itself.
        assert_eq!(plan["outgoing"][0], json!({ "target": "Home", "anchor": "Top", "line": 1, "embed": false, "resolved": true, "rel": "Home.md" }));
        assert_eq!(plan["outgoing"][1]["rel"], json!("Plan.md"));
        // Home.md and Notes/Idea.md link to Plan; its own self-link is not a backlink.
        let mut sources: Vec<&str> = plan["backlinks"].as_array().unwrap().iter().map(|b| b["sourceFile"].as_str().unwrap()).collect();
        sources.sort();
        assert_eq!(sources, vec!["Home.md", "Notes/Idea.md"]);
        let home = get_note_links(&ctx(), json!({ "projectId": "P1", "folderPath": "/d", "fileName": "Home.md" })).unwrap();
        // ![[Logo]] points at no note: unresolved, with no rel.
        assert_eq!(home["outgoing"][1], json!({ "target": "Logo", "anchor": null, "line": 2, "embed": true, "resolved": false, "rel": null }));
        assert_eq!(home["backlinks"][0]["sourceFile"], json!("Plan.md"));
        // An unknown note answers empty; nothing was read twice.
        let none = get_note_links(&ctx(), json!({ "projectId": "P1", "folderPath": "/d", "fileName": "Nope.md" })).unwrap();
        assert_eq!(none, json!({ "note": null, "outgoing": [], "backlinks": [] }));
        assert_eq!(world.borrow().reads.len(), 3);
    }

    #[test]
    fn link_picker_searches_beyond_nearby_notes() {
        let world = sample();
        put(&world, "Notes/Local.md", "", 41);
        for i in 0..24 { put(&world, &format!("Archive/Deep/{i}.md"), "", 50 + i); }
        let search = |query: &str| list_notes(&ctx(), json!({
            "projectId": "P1", "folderPath": "/d", "linkSource": "Notes/Idea.md", "query": query
        })).unwrap();
        let near = search("");
        assert_eq!(near.as_array().unwrap().len(), 20);
        assert_eq!(near[0]["rel"], "Notes/Local.md");
        assert_eq!(near[1]["rel"], "Home.md");
        assert_eq!(search("idea"), json!([]));
        assert_eq!(search("DEEP/9")[0]["rel"], "Archive/Deep/9.md");
    }

    #[test]
    fn list_notes_and_rebuild_answer_from_the_index() {
        let world = sample();
        let notes = list_notes(&ctx(), json!({ "projectId": "P1", "folderPath": "/d" })).unwrap();
        assert_eq!(
            notes,
            json!([
                { "rel": "Home.md", "name": "Home", "folder": "" },
                { "rel": "Notes/Idea.md", "name": "Idea", "folder": "Notes" },
                { "rel": "Plan.md", "name": "Plan", "folder": "" },
            ])
        );
        world.borrow_mut().reads.clear();
        list_notes(&ctx(), json!({ "projectId": "P1", "folderPath": "/d" })).unwrap();
        assert!(world.borrow().reads.is_empty());
        let rebuilt = rebuild_link_index(&ctx(), json!({ "projectId": "P1", "folderPath": "/d" })).unwrap();
        assert_eq!(rebuilt, json!({ "files": 3, "links": 5, "tags": 2 }));
        assert_eq!(world.borrow().reads.len(), 3, "a manual rebuild reads every file");
    }
}

#[cfg(test)]
mod serde_shape_tests {
    use super::*;

    /// The stored shape the derive wrote (`serde_shape.rs`).
    #[test]
    fn index_records_keep_their_shape() {
        let text = r#"{"rel":"a/b.md","mtime":1,"size":null,"title":"b","links":[{"target":"c","anchor":null,"line":2,"embed":true}],"tags":["t"]}"#;
        let file: IndexedFile = serde_json::from_str(text).unwrap();
        assert_eq!(serde_json::to_string(&file).unwrap(), text);
        let short: IndexedFile = serde_json::from_str(r#"{"tags":[],"links":[{"target":"c","line":2,"embed":false}],"title":"b","rel":"r"}"#).unwrap();
        assert_eq!((short.mtime, short.size, short.links[0].anchor.clone()), (None, None, None));
        let meta: Meta = serde_json::from_str(r#"{"version":1,"builtAt":5,"rootKey":"k","build":"b","chunks":2,"files":9}"#).unwrap();
        assert_eq!(serde_json::to_string(&meta).unwrap(), r#"{"version":1,"builtAt":5,"rootKey":"k","build":"b","chunks":2,"files":9}"#);
        assert!(serde_json::from_str::<Meta>(r#"{"version":1,"built_at":5,"rootKey":"k","build":"b","chunks":2,"files":9}"#).is_err());
        assert!(serde_json::from_str::<IndexedLink>(r#"{"target":"a","line":1,"line":2,"embed":true}"#).is_err());
    }
}
