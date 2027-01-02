//! `runSheetCommand`: the copied Spreadsheet page's commands on a Docs
//! `.csv` file through the row-index window backend (owner decision
//! 2026-11-25, one backend for every size; design
//! docs/superpowers/specs/2026-11-25-docs-large-csv-mode-design.md).
//!
//! - Reads: Core's CSV engine (`ctx.sdk.csv`, the `csv.*` rows) reads the
//!   real file on a read lease (no per-call copy) and keeps its row index;
//!   a window parses only its rows.
//! - Edits: written to a per-device journal in the Applet KV (`storage.*`,
//!   `appcache.db`, never synced) before they are acknowledged, then
//!   mirrored to the engine's overlay. The CSV is not touched.
//! - Save (`cmd_sheet_flush`, the adapter's 1.5 s flush): Core's streamed
//!   write (sibling temporary file, fsync, rename) of the patched file the
//!   engine produces in packets, split to fit the file stream. Edited rows
//!   are re-encoded, and every other row keeps its bytes.
//! - Recovery: a journal whose base stamp no longer matches the file is
//!   cleared when every journal cell already equals the file (a save that
//!   renamed before the clear), otherwise held until the user applies or
//!   discards it (`docs_csv_recover`). A journal that does not parse is kept
//!   under a `corrupt` key and never applied.
//!
//! The layout companion holds formatting and views. Undo and redo use the
//! raw cell values and publish their cursor with the edit journal.

use rp_applet_guest::{Ctx, MethodError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

use crate::lock::with_lock;
use crate::root::{bind, root_relative, text, Root, R};

#[path = "sheet_structure.rs"]
mod structure;
use structure::StructuralEdit;
#[path = "sheet_columns.rs"]
mod columns;

/// The single sheet of a CSV file.
const SHEET_ID: &str = "csv";
/// Rows per journal block key (a KV value holds at most 1 MB).
const BLOCK_ROWS: usize = 100;
/// The first window an open returns.
const FIRST_WINDOW: usize = 200;
/// Core's byte limit for a single file-stream append.
const MAX_STREAM_APPEND_BYTES: usize = 1024 * 1024;
/// The smallest grid shown, as the original Spreadsheet's new sheet
/// (`_sheets` defaults `col_count 26`, `row_count 100`, store.rs).
const MIN_ROWS: u64 = 100;
const MIN_COLS: u64 = 26;
const HISTORY_LIMIT: usize = 200;
const HISTORY_CELL_WINDOW: usize = 200;
/// The Applet KV families kept per CSV path (`<family>:<rel>` and its parts):
/// the edit journal and its blocks, unreadable and kept-aside journals, the
/// undo history and its entries, unsaved formatting and the last stamp seen.
const PATH_KEY_FAMILIES: [&str; 8] = ["csvj", "csvj-corrupt", "csvj-corrupt-seen", "csvj-kept", "csvh", "csvh-entry", "csvl", "csvseen"];
const CHANGED_ON_DISK: &str = "csv_changed_on_disk: This file changed on disk. Reload it to see the latest version.";

fn coded(message: &str) -> MethodError {
    MethodError::new(message.to_owned())
}

/// What a CSV sheet supports (the copied UI gates on these). Formatting
/// (styles, column widths, views) is on when the file has a layout
/// (`<name>.csv.layout.json`).
fn capabilities(formatting: bool) -> Value {
    json!({ "formulas": true, "cellStyles": formatting, "undo": true, "redo": true, "views": formatting, "multiSheet": false, "formatting": formatting })
}

/// An empty layout: the original engine's layout tables as JSON, keyed like
/// the UI's `GridData` (owner decision 2026-11-25: a text file next to the CSV).
fn empty_layout() -> Value {
    json!({ "version": 1, "colWidths": {}, "rowHeights": {}, "cellStyles": {}, "views": [], "columns": [] })
}

pub(crate) fn sha256_hex(text: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

fn replace_style(styles: &mut Map<String, Value>, key: &str, value: Option<&Value>) {
    match value {
        Some(value) => { styles.insert(key.to_owned(), value.clone()); }
        None => { styles.remove(key); }
    }
}

/// An empty style removes the cell's formatting.
fn style_is_empty(style: &Value) -> bool {
    match style {
        Value::Null => true,
        Value::Object(map) => map.values().all(Value::is_null),
        _ => false,
    }
}

/// Layout files above this size are not written (Core's `writeText` takes
/// 4 MB per request, with room for JSON escaping); the edits stay unsaved
/// and the user is told, never dropped.
const MAX_LAYOUT_BYTES: usize = 3_900_000;

/// Sorted keys at every level (`serde_json` here keeps insertion order).
fn canonical(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            Value::Object(keys.into_iter().map(|k| (k.clone(), canonical(&map[k]))).collect())
        }
        Value::Array(items) => Value::Array(items.iter().map(canonical).collect()),
        other => other.clone(),
    }
}

/// The bytes of a layout file (owner rule, 2026-11-25, for sync): sorted
/// keys, views by (sortOrder, id) without timestamps, columns by
/// (colIndex, id), compact UTF-8; the same layout gives the same bytes.
fn layout_bytes(layout: &Value, csv_sha256: Option<&str>) -> Result<String, MethodError> {
    let mut out = layout.clone();
    out["version"] = json!(1);
    for key in ["colWidths", "rowHeights", "cellStyles"] {
        if !out[key].is_object() {
            out[key] = json!({});
        }
    }
    let mut views: Vec<Value> = out["views"].as_array().cloned().unwrap_or_default();
    for view in &mut views {
        if let Some(map) = view.as_object_mut() {
            map.remove("createdAt");
            map.remove("updatedAt");
        }
    }
    views.sort_by(|a, b| (a["sortOrder"].as_i64().unwrap_or(0), a["id"].as_str().unwrap_or("")).cmp(&(b["sortOrder"].as_i64().unwrap_or(0), b["id"].as_str().unwrap_or(""))));
    out["views"] = Value::Array(views);
    let mut columns: Vec<Value> = out["columns"].as_array().cloned().unwrap_or_default();
    columns.sort_by(|a, b| (a["colIndex"].as_i64().unwrap_or(0), a["id"].as_str().unwrap_or("")).cmp(&(b["colIndex"].as_i64().unwrap_or(0), b["id"].as_str().unwrap_or(""))));
    out["columns"] = Value::Array(columns);
    match csv_sha256 {
        Some(sha) => out["csvSha256"] = json!(sha),
        None => {}
    }
    serde_json::to_string(&canonical(&out)).map_err(|e| MethodError::new(e.to_string()))
}

/// Views as the UI's `SheetView` (timestamps are not stored in the file).
fn ui_views(layout: &Value) -> Value {
    let mut views = layout["views"].as_array().cloned().unwrap_or_default();
    for view in &mut views {
        for key in ["createdAt", "updatedAt"] {
            if view[key].is_null() {
                view[key] = json!(0);
            }
        }
    }
    Value::Array(views)
}

/// Where a file's layout came from.
#[derive(Clone, Debug, PartialEq)]
enum LayoutSource {
    /// `<name>.csv.layout.json` with the SHA-256 of the text read.
    Json(String),
    /// Turned on now; no file yet.
    New,
}

/// One CSV file of the selected Docs Resource.
struct CsvSheet<'a> {
    ctx: &'a Ctx,
    root: Root<'a>,
    binding: String,
    resource: String,
    /// Docs-root relative path (Core root ops, journal keys).
    rel: String,
    /// Absolute path and Docs root (Core streamed write).
    path: String,
    base: String,
    title: String,
    /// The read lease on the file for `csv.*`, taken once per invocation.
    lease: std::cell::RefCell<Option<String>>,
}

#[derive(Clone, Default)]
struct HistoryCursor {
    undo: Vec<String>,
    redo: Vec<String>,
}
serde_struct!(HistoryCursor { undo: Vec<String> => "undo", redo: Vec<String> => "redo" });

impl HistoryCursor {
    fn is_empty(&self) -> bool {
        self.undo.is_empty() && self.redo.is_empty()
    }

    fn contains(&self, id: &str) -> bool {
        self.undo.iter().chain(&self.redo).any(|entry| entry == id)
    }
}

struct CellHistoryEntry {
    before: Vec<(u64, u64, String)>,
    after: Vec<(u64, u64, String)>,
}
serde_struct!(CellHistoryEntry { before: Vec<(u64, u64, String)> => "before", after: Vec<(u64, u64, String)> => "after" });

struct StyleChange {
    before: Option<Value>,
    after: Option<Value>,
}
serde_struct!(StyleChange { before: Option<Value> => "before", after: Option<Value> => "after" });

struct StyleHistoryEntry {
    styles: BTreeMap<String, StyleChange>,
}
serde_struct!(StyleHistoryEntry { styles: BTreeMap<String, StyleChange> => "styles" });

/// Untagged: written as its variant's own shape; read by trying `Cells`,
/// then `Styles`, as the derive did.
enum HistoryEntry {
    Cells(CellHistoryEntry),
    Styles(StyleHistoryEntry),
}

impl Serialize for HistoryEntry {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            HistoryEntry::Cells(entry) => entry.serialize(serializer),
            HistoryEntry::Styles(entry) => entry.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for HistoryEntry {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        // The derive buffers the input and tries each variant in order.
        let buffer = crate::serde_shape::Buffer::deserialize(deserializer)?;
        if let Ok(entry) = CellHistoryEntry::deserialize(&buffer) {
            return Ok(HistoryEntry::Cells(entry));
        }
        if let Ok(entry) = StyleHistoryEntry::deserialize(&buffer) {
            return Ok(HistoryEntry::Styles(entry));
        }
        Err(serde::de::Error::custom("data did not match any variant of untagged enum HistoryEntry"))
    }
}

/// The journal header: base stamp of the file the edits apply to, version,
/// grown grid size and the block keys in use.
#[derive(Default, Clone)]
struct Journal {
    base: String,
    version: u64,
    row_count: u64,
    col_count: u64,
    blocks: Vec<u64>,
    /// Each edited block is staged at its new revision before publishing the
    /// header. Missing revisions refer to the original unversioned block keys.
    block_revisions: BTreeMap<u64, u64>,
    updated_at: i64,
    history: Option<HistoryCursor>,
    save_sha: Option<String>,
    layout_revision: Option<String>,
    structure: Option<StructuralEdit>,
}

impl Journal {
    fn parse(text: &str) -> Option<Self> {
        let value: Value = serde_json::from_str(text).ok()?;
        Some(Self {
            base: value["base"].as_str()?.to_owned(),
            version: value["version"].as_u64()?,
            row_count: value["rowCount"].as_u64().unwrap_or(0),
            col_count: value["colCount"].as_u64().unwrap_or(0),
            blocks: value["blocks"].as_array()?.iter().filter_map(Value::as_u64).collect(),
            block_revisions: match value.get("blockRevisions") {
                Some(revisions) => serde_json::from_value(revisions.clone()).ok()?,
                None => BTreeMap::new(),
            },
            updated_at: value["updatedAt"].as_i64().unwrap_or(0),
            history: match value.get("history").filter(|history| !history.is_null()) {
                Some(history) => Some(serde_json::from_value(history.clone()).ok()?),
                None => None,
            },
            save_sha: value["saveSha"].as_str().map(str::to_owned),
            layout_revision: match value.get("layoutRevision").filter(|revision| !revision.is_null()) {
                Some(revision) => Some(revision.as_str()?.to_owned()),
                None => None,
            },
            structure: match value.get("structure").filter(|entry| !entry.is_null()) {
                Some(entry) => Some(serde_json::from_value(entry.clone()).ok()?),
                None => None,
            },
        })
    }

    fn to_json(&self) -> Value {
        json!({ "base": self.base, "version": self.version, "rowCount": self.row_count, "colCount": self.col_count, "blocks": self.blocks, "blockRevisions": self.block_revisions, "updatedAt": self.updated_at, "history": self.history, "saveSha": self.save_sha, "layoutRevision": self.layout_revision, "structure": self.structure })
    }

    fn has_cell_edits(&self) -> bool {
        !self.blocks.is_empty() || self.row_count > 0 || self.col_count > 0 || self.structure.is_some()
    }

    fn version_text(&self) -> String {
        self.version.to_string()
    }
}

impl<'a> CsvSheet<'a> {
    fn new(ctx: &'a Ctx, params: &Value) -> Result<Self, MethodError> {
        let base = text(params, "basePath")?;
        let path = text(params, "path")?;
        let rel = root_relative(&base, &path)?;
        if !rel.to_ascii_lowercase().ends_with(".csv") {
            return Err(MethodError::invalid("runSheetCommand needs a .csv file"));
        }
        let resource = ctx.resource_id.as_deref().ok_or_else(|| MethodError::new("Missing Docs resource"))?.to_owned();
        let binding = bind(ctx)?;
        let title = params.get("title").and_then(Value::as_str).map(str::to_owned)
            .unwrap_or_else(|| rel.rsplit('/').next().unwrap_or("Sheet 1").trim_end_matches(".csv").to_owned());
        Ok(Self { ctx, root: Root::open(ctx)?, binding, resource, rel, path, base, title, lease: Default::default() })
    }

    // ── File and worker ─────────────────────────────────────────────────

    /// `size:modifiedAt` of the CSV, from Core's root `stat`.
    fn stamp(&self) -> Result<String, MethodError> {
        self.file_stamp(&self.rel)
    }

    fn file_stamp(&self, path: &str) -> Result<String, MethodError> {
        let stat = self.root.call("stat", path, json!({}))?;
        Ok(Self::metadata_stamp(&stat))
    }

    fn metadata_stamp(stat: &Value) -> String {
        format!("{}:{}", stat["size"].as_u64().unwrap_or(0), stat["modifiedAt"].as_u64().unwrap_or(0))
    }

    fn watch_stamp(&self) -> Result<Option<String>, MethodError> {
        let Some(stat) = self.root.stat_if_present(&self.rel)? else { return Ok(None) };
        let layout_stamp = self.root.stat_if_present(&self.layout_rel())?
            .as_ref().map(Self::metadata_stamp).unwrap_or_default();
        Ok(Some(format!("{}|{layout_stamp}", Self::metadata_stamp(&stat))))
    }

    /// One `ctx.sdk.csv` call on this file. `command` keeps the engine's
    /// command name (`docs_csv_<verb>`), mapped to its row here.
    fn worker_raw(&self, command: &str, mut args: Value) -> R {
        let row = match command {
            "docs_csv_rows" => "csv.rows",
            "docs_csv_view_rows" => "csv.viewRows",
            "docs_csv_get_cells" => "csv.getCells",
            "docs_csv_load_journal" => "csv.loadJournal",
            "docs_csv_set" => "csv.set",
            "docs_csv_check_journal" => "csv.checkJournal",
            "docs_csv_save_chunk" => "csv.saveChunk",
            "docs_csv_structure_chunk" => "csv.structureChunk",
            "docs_csv_export_chunk" => "csv.exportChunk",
            "docs_csv_export" => "csv.export",
            other => return Err(MethodError::new(format!("unknown CSV command {other}"))),
        };
        args["leaseId"] = json!(self.lease_id()?);
        Ok(self.ctx.op(row, args)?)
    }

    fn lease_id(&self) -> Result<String, MethodError> {
        if let Some(id) = self.lease.borrow().as_ref() {
            return Ok(id.clone());
        }
        let lease = self.root.call("leaseFile", &self.rel, json!({ "access": "read" }))?;
        let id = lease["leaseId"].as_str().ok_or_else(|| MethodError::new("parse_error: CSV file lease is unavailable"))?.to_owned();
        *self.lease.borrow_mut() = Some(id.clone());
        Ok(id)
    }

    /// A worker command that needs the overlay of `journal` (`None` = no
    /// unsaved edits); on `needJournal` the journal is loaded and retried.
    fn worker(&self, command: &str, args: Value, journal: Option<&Journal>) -> R {
        let version = journal.map(Journal::version_text).unwrap_or_default();
        let mut with_version = args.clone();
        with_version["journalVersion"] = json!(version);
        let reply = self.worker_raw(command, with_version.clone())?;
        if reply["needJournal"] != true {
            return Ok(reply);
        }
        let edits = match journal {
            Some(journal) => self.journal_edits(journal)?,
            None => Vec::new(),
        };
        let body = json!({ "version": version, "rowCount": journal.map(|j| j.row_count).unwrap_or(0),
                           "colCount": journal.map(|j| j.col_count).unwrap_or(0), "edits": edits });
        self.worker_raw("docs_csv_load_journal", json!({ "journal": body }))?;
        let reply = self.worker_raw(command, with_version)?;
        if reply["needJournal"] == true {
            return Err(MethodError::new("The sheet's unsaved edits could not be loaded."));
        }
        Ok(reply)
    }

    // ── Journal (Applet KV, per device) ─────────────────────────────────

    fn key(&self) -> String {
        format!("csvj:{}", self.rel)
    }

    fn block_key(&self, block: u64, revision: Option<u64>) -> String {
        match revision {
            Some(revision) => format!("csvj:{}:{block}:v{revision}", self.rel),
            None => format!("csvj:{}:{block}", self.rel),
        }
    }

    fn journal_block_key(&self, journal: &Journal, block: u64) -> String {
        self.block_key(block, journal.block_revisions.get(&block).copied())
    }

    fn kv_get(&self, key: &str) -> Result<Option<String>, MethodError> {
        let value = self.ctx.op("storage.get", json!({ "key": key }))?;
        Ok(value.as_str().map(str::to_owned))
    }

    fn kv_set(&self, key: &str, value: &Value) -> Result<(), MethodError> {
        self.ctx.op("storage.set", json!({ "key": key, "value": value.to_string() }))?;
        Ok(())
    }

    fn kv_delete(&self, key: &str) -> Result<(), MethodError> {
        self.ctx.op("storage.delete", json!({ "key": key }))?;
        Ok(())
    }

    /// A value larger than one KV entry (1 MB per `storage.set`): parts of at
    /// most 900 KB under `<key>#<n>`, then a header `{parts}` under `key`.
    fn kv_set_big(&self, key: &str, text: &str) -> Result<(), MethodError> {
        const PART: usize = 900_000;
        let old = self.kv_get(key)?.and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["parts"].as_u64()).unwrap_or(0);
        let mut parts = 0u64;
        let mut start = 0;
        while start < text.len() {
            let mut end = (start + PART).min(text.len());
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            self.ctx.op("storage.set", json!({ "key": format!("{key}#{parts}"), "value": &text[start..end] }))?;
            parts += 1;
            start = end;
        }
        self.kv_set(key, &json!({ "parts": parts }))?;
        for stale in parts..old {
            self.kv_delete(&format!("{key}#{stale}"))?;
        }
        Ok(())
    }

    fn kv_get_big(&self, key: &str) -> Result<Option<String>, MethodError> {
        let Some(header) = self.kv_get(key)? else { return Ok(None) };
        let Some(parts) = serde_json::from_str::<Value>(&header).ok().and_then(|v| v["parts"].as_u64()) else { return Ok(None) };
        let mut text = String::new();
        for n in 0..parts {
            text.push_str(&self.kv_get(&format!("{key}#{n}"))?.ok_or_else(|| coded("layout_invalid: Unsaved formatting is incomplete."))?);
        }
        Ok(Some(text))
    }

    fn kv_delete_big(&self, key: &str) -> Result<(), MethodError> {
        let parts = self.kv_get(key)?.and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["parts"].as_u64()).unwrap_or(0);
        for n in 0..parts {
            self.kv_delete(&format!("{key}#{n}"))?;
        }
        self.kv_delete(key)
    }

    /// The journal, or `Err(corrupt)` text when the header does not parse.
    fn journal(&self) -> Result<Result<Option<Journal>, String>, MethodError> {
        Ok(match self.kv_get(&self.key())? {
            None => Ok(None),
            Some(text) => Journal::parse(&text).map(Some).ok_or(text),
        })
    }

    fn block(&self, journal: &Journal, block: u64) -> Result<Map<String, Value>, MethodError> {
        if !journal.blocks.contains(&block) {
            return Ok(Map::new());
        }
        self.kv_get(&self.journal_block_key(journal, block))?
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|value| value.get("cells").and_then(Value::as_object).cloned())
            .ok_or_else(|| coded("csv_journal_incomplete: The saved edit journal is incomplete."))
    }

    /// `[[row, col, value]]` of every journal cell.
    fn journal_edits(&self, journal: &Journal) -> Result<Vec<Value>, MethodError> {
        let mut edits = Vec::new();
        for block in &journal.blocks {
            for (key, value) in self.block(journal, *block)? {
                let mut parts = key.split(':');
                let (Some(row), Some(col)) = (parts.next().and_then(|r| r.parse::<u64>().ok()), parts.next().and_then(|c| c.parse::<u64>().ok())) else { continue };
                edits.push(json!([row, col, value.as_str().unwrap_or_default()]));
            }
        }
        Ok(edits)
    }

    fn clear_journal(&self, journal: &Journal) -> Result<(), MethodError> {
        // Stop publishing the journal before removing its immutable blocks.
        self.kv_delete(&self.key())?;
        self.remove_cell_blocks(journal);
        if let Some(revision) = journal.layout_revision.as_deref() {
            let _ = self.kv_delete_big(&self.layout_revision_key(revision));
        }
        Ok(())
    }

    fn remove_cell_blocks(&self, journal: &Journal) {
        for block in &journal.blocks {
            let _ = self.kv_delete(&self.journal_block_key(journal, *block));
        }
    }

    /// The CSV can finish saving before its layout. Keep the formatting
    /// reference until its own save has finished.
    fn finish_cells(&self, stamp: &str, mut journal: Journal, keep_history: bool) -> Result<JournalState, MethodError> {
        if !keep_history {
            journal.history = None;
        }
        if journal.layout_revision.is_none() {
            self.finish_saved_history(stamp, &journal)?;
            self.clear_journal(&journal)?;
            return Ok(JournalState::None);
        }
        let mut pending_layout = journal.clone();
        pending_layout.base = stamp.to_owned();
        pending_layout.version += 1;
        pending_layout.blocks.clear();
        pending_layout.block_revisions.clear();
        pending_layout.row_count = 0;
        pending_layout.col_count = 0;
        pending_layout.save_sha = None;
        pending_layout.structure = None;
        self.kv_set(&self.key(), &pending_layout.to_json())?;
        self.remove_cell_blocks(&journal);
        Ok(JournalState::Ready(pending_layout))
    }

    /// Keep an unreadable journal aside (reported, never applied).
    fn set_aside(&self, raw: &str) -> Result<(), MethodError> {
        self.kv_set(&format!("csvj-corrupt:{}:{}", self.rel, now_ms()), &json!(raw))?;
        self.kv_delete(&self.key())
    }

    fn history_key(&self) -> String {
        format!("csvh:{}", self.rel)
    }

    fn history_entry_key(&self, id: &str) -> String {
        format!("csvh-entry:{}:{id}", self.rel)
    }

    fn saved_history(&self, stamp: &str) -> Result<HistoryCursor, MethodError> {
        let saved = self.kv_get(&self.history_key())?
            .and_then(|text| serde_json::from_str::<Value>(&text).ok());
        match saved {
            Some(saved) if saved["base"] == stamp => Ok(
                serde_json::from_value(saved["history"].clone()).unwrap_or_default()
            ),
            _ => Ok(HistoryCursor::default()),
        }
    }

    fn history_cursor(&self, journal: &Journal) -> Result<HistoryCursor, MethodError> {
        match &journal.history {
            Some(history) => Ok(history.clone()),
            None => self.saved_history(&journal.base),
        }
    }

    fn finish_saved_history(&self, stamp: &str, journal: &Journal) -> Result<(), MethodError> {
        let Some(cursor) = journal.history.as_ref() else { return Ok(()) };
        let key = self.history_key();
        let previous = self.kv_get(&key)?.and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|value| serde_json::from_value::<HistoryCursor>(value["history"].clone()).ok());
        self.kv_set(&key, &json!({ "base": stamp, "history": cursor }))?;
        if let Some(previous) = previous {
            for id in previous.undo.iter().chain(&previous.redo).filter(|id| !cursor.contains(id)) {
                let _ = self.kv_delete_big(&self.history_entry_key(id));
            }
        }
        Ok(())
    }

    /// The journal the file can use now: reconciled against the file's
    /// current stamp. `Pending` = held for the user's decision.
    fn usable_journal(&self, stamp: &str) -> Result<JournalState, MethodError> {
        let journal = match self.journal()? {
            Ok(None) => return Ok(JournalState::None),
            Ok(Some(journal)) => journal,
            Err(raw) => {
                self.set_aside(&raw)?;
                return Ok(JournalState::Corrupt);
            }
        };
        if let Some(edited_structure) = &journal.structure {
            let actual = self.file_sha()?;
            if journal.save_sha.as_deref() == Some(actual.as_str()) {
                return self.finish_cells(stamp, journal, true);
            }
            if edited_structure.base_sha() != actual {
                return Ok(JournalState::Pending(journal));
            }
            return Ok(JournalState::Ready(journal));
        }
        if journal.base == stamp {
            return Ok(JournalState::Ready(journal));
        }
        if !journal.has_cell_edits() {
            return self.finish_cells(stamp, journal, false);
        }
        // The file changed after the edits: a finished save whose clear was
        // interrupted, or an outside change.
        let check = self.worker("docs_csv_check_journal", json!({}), Some(&journal))?;
        if check["matches"] == true {
            let keep_history = match journal.save_sha.as_deref() {
                Some(expected) => self.current_csv_sha()?.as_deref() == Some(expected),
                None => false,
            };
            return self.finish_cells(stamp, journal, keep_history);
        }
        Ok(JournalState::Pending(journal))
    }

    // ── Commands ────────────────────────────────────────────────────────

    fn sheet_row(&self, rows: u64, cols: u64) -> Value {
        let now = now_ms();
        json!({ "id": SHEET_ID, "name": self.title, "sortOrder": 0, "colCount": cols, "rowCount": rows, "createdAt": now, "updatedAt": now })
    }

    /// Rows `from..from+count`; while a journal is held for the user, the
    /// file alone is shown.
    fn read_journal(&self) -> Result<Option<Journal>, MethodError> {
        let stamp = self.stamp()?;
        match self.usable_journal(&stamp)? {
            JournalState::Ready(journal) if journal.structure.is_none() => Ok(Some(journal)),
            _ => Ok(None),
        }
    }

    fn window(&self, from: u64, count: u64) -> R {
        let journal = self.read_journal()?;
        let reply = self.worker("docs_csv_rows", json!({ "from": from, "count": count }), journal.as_ref())?;
        let rows = reply["rowCount"].as_u64().unwrap_or(0).max(MIN_ROWS);
        let cols = reply["colCount"].as_u64().unwrap_or(0).max(MIN_COLS);
        Ok(json!({ "from": from, "rows": reply["rows"], "rowCount": rows, "colCount": cols, "readOnly": reply["readOnly"] }))
    }

    fn view_window(&self, args: &Value) -> R {
        let from = u64_arg(args, "from")?;
        let count = u64_arg(args, "count")?;
        let view = args.get("view").filter(|view| view.is_object())
            .ok_or_else(|| MethodError::invalid("CSV view rules are required."))?;
        let journal = self.read_journal()?;
        self.worker("docs_csv_view_rows", json!({
            "from": from,
            "count": count,
            "view": view,
            "orderOnly": args["orderOnly"] == true,
        }), journal.as_ref())
    }

    fn grid(&self) -> R {
        let layout = self.layout()?.map(|(layout, _)| layout);
        self.grid_with(layout.as_ref())
    }

    /// The first window with the layout's styles and widths (read once).
    fn grid_with(&self, layout: Option<&Value>) -> R {
        let window = self.window(0, FIRST_WINDOW as u64)?;
        let empty = empty_layout();
        let layout = layout.unwrap_or(&empty);
        let cols = window["colCount"].as_u64().unwrap_or(0) as usize;
        // `GridData.colWidths`: one entry per column, `null` = default width.
        let widths = layout["colWidths"].as_object().cloned().unwrap_or_default();
        let span = widths.keys().filter_map(|k| k.parse::<usize>().ok()).map(|c| c + 1).max().unwrap_or(0).max(cols);
        let col_widths: Vec<Value> = (0..span).map(|c| widths.get(&c.to_string()).cloned().unwrap_or(Value::Null)).collect();
        // Styles outside the current grid (the CSV lost rows or columns, e.g.
        // changed on another device: `csvSha256` differs) are not shown but
        // stay in the file; nothing is dropped.
        let rows = window["rowCount"].as_u64().unwrap_or(0);
        let cols_now = window["colCount"].as_u64().unwrap_or(0);
        let styles: Map<String, Value> = layout["cellStyles"].as_object().cloned().unwrap_or_default().into_iter()
            .filter(|(key, _)| {
                let mut parts = key.split(':').map(|p| p.parse::<u64>().ok());
                matches!((parts.next().flatten(), parts.next().flatten()), (Some(c), Some(r)) if c < cols_now && r < rows)
            })
            .collect();
        Ok(json!({ "rows": window["rows"], "colWidths": col_widths, "colCount": window["colCount"], "rowCount": window["rowCount"], "cellStyles": styles }))
    }

    // ── Layout (formatting) ─────────────────────────────────────────────

    fn layout_rel(&self) -> String {
        crate::csv::json_companion(&self.rel)
    }

    fn layout_key(&self) -> String {
        format!("csvl:{}", self.rel)
    }

    fn layout_revision_key(&self, revision: &str) -> String {
        format!("{}:revision:{revision}", self.layout_key())
    }

    fn pending_layout(&self) -> Result<Option<(String, String)>, MethodError> {
        let journal = self.journal()?.ok().flatten();
        let revision = journal.as_ref().and_then(|journal| journal.layout_revision.as_deref());
        let key = revision.map(|revision| self.layout_revision_key(revision)).unwrap_or_else(|| self.layout_key());
        match self.kv_get_big(&key)? {
            Some(text) => Ok(Some((key, text))),
            None if revision.is_some() => Err(coded("layout_invalid: Unsaved formatting is incomplete.")),
            None => Ok(None),
        }
    }

    /// The file's layout: unsaved layout edits (KV, per device) first, then
    /// the JSON file, then an old SQLite layout imported read-only. `None` =
    /// formatting is off for this file.
    fn layout(&self) -> Result<Option<(Value, LayoutSource)>, MethodError> {
        let structural = self.journal()?.ok().flatten().is_some_and(|journal| journal.structure.is_some());
        if structural {
            self.usable_journal(&self.stamp()?)?;
        }
        let pending_layout = match self.journal()?.ok().flatten() {
            Some(journal) if journal.structure.is_some() => None,
            _ => self.pending_layout()?,
        };
        if let Some((_, text)) = pending_layout {
            let pending: Value = serde_json::from_str(&text)
                .map_err(|_| coded("layout_invalid: Unsaved formatting could not be read."))?;
            if !pending["layout"].is_object() {
                return Err(coded("layout_invalid: Unsaved formatting could not be read."));
            }
            let source = match pending["base"].as_str() {
                Some("new") | None => LayoutSource::New,
                Some(sha) => LayoutSource::Json(sha.to_owned()),
            };
            return Ok(Some((pending["layout"].clone(), source)));
        }
        let json_rel = self.layout_rel();
        if self.root.exists(&json_rel)? {
            let text = self.root.read_text(&json_rel)?;
            let layout: Value = serde_json::from_str(&text).map_err(|_| coded("layout_invalid: The sheet's layout file could not be read."))?;
            return Ok(Some((layout, LayoutSource::Json(sha256_hex(&text)))));
        }
        Ok(None)
    }

    /// Keep a layout edit and its history visible through the same header.
    fn publish_layout(&self, mut journal: Journal, layout: &Value, source: &LayoutSource) -> R {
        let base = match source {
            LayoutSource::Json(sha) => sha.as_str(),
            LayoutSource::New => "new",
        };
        let id = rp_applet_guest::uuid_v4();
        let key = self.layout_revision_key(&id);
        let replaced = journal.layout_revision.replace(id)
            .map(|old| self.layout_revision_key(&old)).unwrap_or_else(|| self.layout_key());
        journal.updated_at = now_ms();
        self.kv_set_big(&key, &json!({
            "base": base, "layout": layout, "updatedAt": journal.updated_at
        }).to_string())?;
        if let Err(error) = self.kv_set(&self.key(), &journal.to_json()) {
            if let Ok(Ok(current)) = self.journal() {
                let published = current.and_then(|current| current.layout_revision);
                if published != journal.layout_revision {
                    let _ = self.kv_delete_big(&key);
                }
            }
            return Err(error);
        }
        let _ = self.kv_delete_big(&replaced);
        Ok(Value::Null)
    }

    fn set_layout(&self, layout: &Value, source: &LayoutSource) -> Result<(), MethodError> {
        let journal = match self.journal()? {
            Ok(Some(journal)) if journal.structure.is_none() => journal,
            Ok(Some(_)) => return Err(coded("csv_recovery_pending: Finish the pending row or column change first.")),
            Ok(None) => Journal { base: self.stamp()?, ..Default::default() },
            Err(_) => return Err(coded("csv_journal_incomplete: The saved edit journal is incomplete.")),
        };
        self.publish_layout(journal, layout, source)?;
        Ok(())
    }

    fn edit_layout(&self, change: impl FnOnce(&mut Value) -> Result<Value, MethodError>) -> R {
        let (mut layout, source) = self.layout()?.ok_or_else(|| coded("formatting_off: Turn on formatting for this sheet first."))?;
        let result = change(&mut layout)?;
        self.set_layout(&layout, &source)?;
        Ok(result)
    }

    /// "Turn on formatting": create the layout file (from an old SQLite
    /// layout when there is one; the old file is never changed or deleted).
    fn turn_on_formatting(&self) -> R {
        match self.layout()? {
            Some((_, LayoutSource::Json(_))) => {}
            Some((layout, source)) => {
                self.set_layout(&layout, &source)?;
                self.save_layout(self.current_csv_sha()?.as_deref())?;
            }
            None => {
                self.set_layout(&empty_layout(), &LayoutSource::New)?;
                self.save_layout(self.current_csv_sha()?.as_deref())?;
            }
        }
        Ok(capabilities(true))
    }

    /// Write unsaved layout edits with Core's atomic write (a `.tmpXXXXXX`
    /// temporary file, fsync, rename), compare-and-swap on the text last
    /// read. `csv_sha256`: the CSV the layout is saved against. Skipped when
    /// the bytes equal the file (no churn for sync).
    fn save_layout(&self, csv_sha256: Option<&str>) -> Result<bool, MethodError> {
        let Some((key, text)) = self.pending_layout()? else { return Ok(false) };
        let pending: Value = serde_json::from_str(&text).map_err(|_| coded("layout_invalid: Unsaved formatting could not be read."))?;
        let content = layout_bytes(&pending["layout"], csv_sha256.or_else(|| pending["layout"]["csvSha256"].as_str()))?;
        if content.len() > MAX_LAYOUT_BYTES {
            return Err(coded("layout_too_large: This sheet has too much formatting to save (about 3.9 MB). Your formatting is kept on this device; remove some formatting to save it."));
        }
        let rel = self.layout_rel();
        let base = pending["base"].as_str().unwrap_or("new").to_owned();
        let wanted_sha = sha256_hex(&content);
        let matches_file = || -> Result<bool, MethodError> {
            Ok(self.root.exists(&rel)? && sha256_hex(&self.root.read_text(&rel)?) == wanted_sha)
        };
        let changed = if base == wanted_sha && matches_file()? {
            false
        } else {
            let written = match base.as_str() {
                "new" | "sqlite" => self.root.call("writeText", &rel, json!({ "content": content, "overwrite": false })),
                sha => self.root.call("writeText", &rel, json!({ "content": content, "overwrite": true, "expectedSha256": sha })),
            };
            // The write may have completed before the journal was cleared.
            // Confirm the exact bytes before treating a stale base as saved.
            if written.is_err() && !matches_file()? {
                return Err(coded("layout_changed_on_disk: This sheet's formatting changed on disk. Reload the file to see the latest version."));
            }
            true
        };
        if let Ok(Some(mut journal)) = self.journal()? {
            if journal.layout_revision.take().is_some() {
                if journal.has_cell_edits() {
                    self.kv_set(&self.key(), &journal.to_json())?;
                } else {
                    let stamp = self.stamp()?;
                    if journal.base == stamp {
                        self.finish_saved_history(&stamp, &journal)?;
                    }
                    self.clear_journal(&journal)?;
                }
            }
        }
        let _ = self.kv_delete_big(&key);
        Ok(changed)
    }

    /// SHA-256 of the CSV as it is on disk (the worker's index).
    fn current_csv_sha(&self) -> Result<Option<String>, MethodError> {
        Ok(self.worker("docs_csv_rows", json!({ "from": 0, "count": 1, "wantSha": true }), None).ok().and_then(|r| r["sha256"].as_str().map(str::to_owned)))
    }

    /// A conflict copy of the layout next to the sheet
    /// (`<name> (conflict).csv.layout.json`, `(conflict 2)`, …), root-relative.
    fn layout_conflict(&self) -> Result<Option<String>, MethodError> {
        let (dir, file) = match self.rel.rfind('/') {
            Some(i) => (&self.rel[..i], &self.rel[i + 1..]),
            None => ("", self.rel.as_str()),
        };
        let stem = &file[..file.len() - 4];
        let prefix = format!("{stem} (conflict");
        let found = self.root.list_entries(dir, json!({}))?.into_iter().filter(|(_, is_dir)| !is_dir).map(|(name, _)| name).find(|name| {
            name.ends_with(").csv.layout.json")
                && name.starts_with(&prefix)
                && name[prefix.len()..name.len() - ").csv.layout.json".len()].chars().all(|c| c == ' ' || c.is_ascii_digit())
        });
        Ok(found.map(|name| if dir.is_empty() { name } else { format!("{dir}/{name}") }))
    }

    fn set_styles(&self, args: &Value) -> R {
        let (mut layout, source) = self.layout()?.ok_or_else(|| coded("formatting_off: Turn on formatting for this sheet first."))?;
        let styles = layout["cellStyles"].as_object_mut().ok_or_else(|| coded("layout_invalid: The sheet's cell styles could not be read."))?;
        let mut changes = BTreeMap::new();
        for edit in args["edits"].as_array().into_iter().flatten() {
            let key = format!("{}:{}", u64_arg(edit, "col")?, u64_arg(edit, "row")?);
            let after = (!style_is_empty(&edit["style"])).then(|| edit["style"].clone());
            let change = changes.entry(key.clone()).or_insert_with(|| StyleChange {
                before: styles.get(&key).filter(|style| !style_is_empty(style)).cloned(),
                after: None,
            });
            change.after = after;
            replace_style(styles, &key, change.after.as_ref());
        }
        changes.retain(|_, change| change.before != change.after);
        if changes.is_empty() {
            return Ok(Value::Null);
        }
        let journal = match self.journal_for_edit()? {
            Some(journal) => journal,
            None => Journal { base: self.stamp()?, ..Default::default() },
        };
        self.record_history(journal, &StyleHistoryEntry { styles: changes }, |journal| {
            if self.stamp()? != journal.base {
                return Err(coded(CHANGED_ON_DISK));
            }
            self.publish_layout(journal, &layout, &source)
        })
    }

    fn set_col_width(&self, args: &Value) -> R {
        let col = u64_arg(args, "col")?;
        let width = args.get("width").and_then(Value::as_i64).ok_or_else(|| MethodError::invalid("invalid width"))?;
        self.edit_layout(|layout| {
            if !layout["colWidths"].is_object() {
                layout["colWidths"] = json!({});
            }
            layout["colWidths"][col.to_string()] = json!(width);
            Ok(Value::Null)
        })
    }

    fn views(&self) -> R {
        Ok(self.layout()?.map(|(layout, _)| ui_views(&layout)).unwrap_or_else(|| json!([])))
    }

    /// `store.rs` `save_view`: update by id, or append with the next sort order.
    fn save_view(&self, args: &Value) -> R {
        let name = args["name"].as_str().ok_or_else(|| MethodError::invalid("invalid name"))?.to_owned();
        let config = args["configJson"].as_str().unwrap_or("{}").to_owned();
        let id = args["id"].as_str().map(str::to_owned).unwrap_or_else(rp_applet_guest::uuid_v4);
        self.edit_layout(|layout| {
            if !layout["views"].is_array() {
                layout["views"] = json!([]);
            }
            let views = layout["views"].as_array_mut().expect("array above");
            let now = now_ms();
            if let Some(view) = views.iter_mut().find(|v| v["id"] == id.as_str()) {
                view["name"] = json!(name);
                view["configJson"] = json!(config);
                view["updatedAt"] = json!(now);
                return Ok(view.clone());
            }
            let order = views.iter().filter_map(|v| v["sortOrder"].as_i64()).max().unwrap_or(-1) + 1;
            let view = json!({ "id": id, "sheetId": SHEET_ID, "name": name, "configJson": config, "sortOrder": order, "createdAt": now, "updatedAt": now });
            views.push(view.clone());
            Ok(view)
        })
    }

    fn delete_view(&self, args: &Value) -> R {
        let id = args["viewId"].as_str().ok_or_else(|| MethodError::invalid("invalid viewId"))?.to_owned();
        self.edit_layout(|layout| {
            if let Some(views) = layout["views"].as_array_mut() {
                views.retain(|v| v["id"] != id.as_str());
            }
            Ok(Value::Null)
        })
    }

    fn init(&self) -> R {
        let layout = self.layout()?.map(|(layout, _)| layout);
        let grid = self.grid_with(layout.as_ref())?;
        let now = now_ms();
        let rows = grid["rowCount"].as_u64().unwrap_or(0);
        let cols = grid["colCount"].as_u64().unwrap_or(0);
        let stamp = self.watch_stamp()?.ok_or_else(|| MethodError::coded("resource_file_unavailable", "The CSV file is unavailable"))?;
        self.kv_set(&format!("csvseen:{}", self.rel), &json!(stamp))?;
        Ok(json!({
            "meta": { "title": self.title, "schemaVersion": 1, "createdAt": now, "updatedAt": now },
            "sheets": [self.sheet_row(rows, cols)],
            "firstSheetId": SHEET_ID,
            "grid": grid,
            "views": layout.as_ref().map(ui_views).unwrap_or_else(|| json!([])),
            "columns": layout.as_ref().map(columns::columns).unwrap_or_else(|| json!([])),
            "formatting": layout.is_some(),
        }))
    }

    fn journal_for_edit(&self) -> Result<Option<Journal>, MethodError> {
        let stamp = self.stamp()?;
        match self.usable_journal(&stamp)? {
            JournalState::Ready(journal) if journal.structure.is_none() => Ok(Some(journal)),
            JournalState::Ready(_) => Err(coded("csv_recovery_pending: Finish the pending row or column change first.")),
            JournalState::None | JournalState::Corrupt => Ok(None),
            JournalState::Pending(_) => Err(coded("csv_recovery_pending: Unsaved edits from before are waiting: apply or discard them first.")),
        }
    }

    fn raw_cells(&self, edits: &[(u64, u64, String)], journal: Option<&Journal>) -> Result<Vec<String>, MethodError> {
        let mut values = Vec::with_capacity(edits.len());
        for group in edits.chunks(HISTORY_CELL_WINDOW) {
            let coords: Vec<_> = group.iter().map(|(row, col, _)| [*row, *col]).collect();
            let reply = self.worker("docs_csv_get_cells", json!({ "coordinates": coords }), journal)?;
            let batch: Vec<String> = serde_json::from_value(reply["values"].clone())
                .map_err(|_| coded("csv_history_read_failed: The current cell values could not be read."))?;
            if batch.len() != group.len() {
                return Err(coded("csv_history_read_failed: The current cell values could not be read."));
            }
            values.extend(batch);
        }
        Ok(values)
    }

    fn edit(&self, edits: &[(u64, u64, String)], grow: (u64, u64)) -> R {
        let previous = self.journal_for_edit()?;
        let journal = match &previous {
            Some(journal) => journal.clone(),
            None => Journal { base: self.stamp()?, ..Default::default() },
        };
        let edits: Vec<_> = edits.iter().map(|(row, col, value)| ((*row, *col), value.clone()))
            .collect::<BTreeMap<_, _>>().into_iter().map(|((row, col), value)| (row, col, value)).collect();
        let before = self.raw_cells(&edits, previous.as_ref())?;
        let changes: Vec<_> = edits.into_iter().zip(before)
            .filter(|((_, _, after), before)| after != before).collect();
        if changes.is_empty() {
            return Ok(Value::Null);
        }
        let entry = CellHistoryEntry {
            before: changes.iter().map(|((row, col, _), value)| (*row, *col, value.clone())).collect(),
            after: changes.into_iter().map(|(edit, _)| edit).collect(),
        };
        self.record_history(journal, &entry, |journal| {
            self.publish_edits(previous.as_ref(), journal, &entry.after, grow)
        })
    }

    fn record_history(
        &self,
        mut journal: Journal,
        entry: &impl Serialize,
        publish: impl FnOnce(Journal) -> R,
    ) -> R {
        let mut cursor = self.history_cursor(&journal)?;
        let id = rp_applet_guest::uuid_v4();
        let entry_json = serde_json::to_string(entry).map_err(|err| MethodError::new(err.to_string()))?;
        self.kv_set_big(&self.history_entry_key(&id), &entry_json)?;
        let mut obsolete = std::mem::take(&mut cursor.redo);
        cursor.undo.push(id.clone());
        if cursor.undo.len() > HISTORY_LIMIT {
            obsolete.push(cursor.undo.remove(0));
        }
        journal.history = Some(cursor);
        let base = journal.base.clone();
        if let Err(error) = publish(journal) {
            // The new journal might have been published before a worker or
            // transport failure. Only delete the frame if the header can be
            // read and does not reference it.
            if let Ok(Ok(header)) = self.journal() {
                let referenced = header.and_then(|journal| journal.history)
                    .is_some_and(|history| history.contains(&id));
                if !referenced {
                    let _ = self.kv_delete_big(&self.history_entry_key(&id));
                }
            }
            return Err(error);
        }
        let saved = self.saved_history(&base).unwrap_or_default();
        for id in obsolete.iter().filter(|id| !saved.contains(id)) {
            let _ = self.kv_delete_big(&self.history_entry_key(id));
        }
        Ok(Value::Null)
    }

    fn move_history(&self, redo: bool) -> R {
        let previous = self.journal_for_edit()?;
        let mut journal = match &previous {
            Some(journal) => journal.clone(),
            None => Journal { base: self.stamp()?, ..Default::default() },
        };
        let mut cursor = self.history_cursor(&journal)?;
        let origin = if redo { &mut cursor.redo } else { &mut cursor.undo };
        let Some(id) = origin.pop() else { return Ok(Value::Bool(false)) };
        let entry: HistoryEntry = self.kv_get_big(&self.history_entry_key(&id))?
            .and_then(|text| serde_json::from_str(&text).ok())
            .ok_or_else(|| coded("csv_history_unavailable: The history entry could not be read."))?;
        let target = if redo { &mut cursor.undo } else { &mut cursor.redo };
        target.push(id);
        journal.history = Some(cursor);
        match entry {
            HistoryEntry::Cells(entry) => {
                let (compare, apply) = if redo { (&entry.before, &entry.after) } else { (&entry.after, &entry.before) };
                let actual = self.raw_cells(compare, previous.as_ref())?;
                if actual.iter().zip(compare).any(|(value, (_, _, expected))| value != expected) {
                    return Err(coded(CHANGED_ON_DISK));
                }
                self.publish_edits(previous.as_ref(), journal, apply, (0, 0))?;
            }
            HistoryEntry::Styles(entry) => {
                let changed = || coded("layout_changed_on_disk: The sheet's formatting changed. Reload it before using history.");
                let (mut layout, source) = self.layout()?.ok_or_else(changed)?;
                let styles = layout["cellStyles"].as_object_mut().ok_or_else(changed)?;
                for (key, change) in &entry.styles {
                    let (compare, apply) = if redo { (&change.before, &change.after) } else { (&change.after, &change.before) };
                    if styles.get(key).filter(|style| !style_is_empty(style)) != compare.as_ref() {
                        return Err(changed());
                    }
                    replace_style(styles, key, apply.as_ref());
                }
                if self.stamp()? != journal.base {
                    return Err(coded(CHANGED_ON_DISK));
                }
                self.publish_layout(journal, &layout, &source)?;
            }
        }
        Ok(Value::Bool(true))
    }

    /// Publish the new journal and its history together, then refresh the
    /// worker's derived overlay. `edits`: `(row, col, value)`.
    fn publish_edits(&self, previous: Option<&Journal>, mut journal: Journal, edits: &[(u64, u64, String)], grow: (u64, u64)) -> R {
        if self.stamp()? != journal.base {
            return Err(coded(CHANGED_ON_DISK));
        }
        journal.version += 1;
        journal.save_sha = None;
        journal.updated_at = now_ms();
        journal.row_count = journal.row_count.max(grow.0);
        journal.col_count = journal.col_count.max(grow.1);
        let mut by_block: BTreeMap<u64, Vec<&(u64, u64, String)>> = BTreeMap::new();
        for edit in edits {
            by_block.entry(edit.0 / BLOCK_ROWS as u64).or_default().push(edit);
        }
        let mut staged = Vec::new();
        let mut replaced = Vec::new();
        let stage_blocks = (|| -> Result<(), MethodError> {
            for (block, cells) in by_block {
                let mut stored = self.block(&journal, block)?;
                for (row, col, value) in cells {
                    stored.insert(format!("{row}:{col}"), json!(value));
                }
                if journal.blocks.contains(&block) {
                    replaced.push(self.journal_block_key(&journal, block));
                } else {
                    journal.blocks.push(block);
                }
                let key = self.block_key(block, Some(journal.version));
                staged.push(key.clone());
                self.kv_set(&key, &json!({ "cells": stored }))?;
                journal.block_revisions.insert(block, journal.version);
            }
            Ok(())
        })();
        if let Err(error) = stage_blocks {
            for key in staged {
                let _ = self.kv_delete(&key);
            }
            return Err(error);
        }
        // The header is the commit point. If its reply fails, keep both sets
        // of blocks so whichever header was committed still has its data.
        self.kv_set(&self.key(), &journal.to_json())?;
        for key in replaced {
            let _ = self.kv_delete(&key);
        }
        let wire: Vec<Value> = edits.iter().map(|(r, c, v)| json!([r, c, v])).collect();
        let base_version = previous.map(Journal::version_text).unwrap_or_default();
        let reply = self.worker_raw(
            "docs_csv_set",
            json!({ "journalVersion": base_version, "baseVersion": base_version, "version": journal.version_text(), "edits": wire, "rowCount": grow.0, "colCount": grow.1 }),
        )?;
        if reply["needJournal"] == true {
            // The worker restarted or holds another file stamp: give it the
            // whole journal (which already holds these edits).
            self.worker("docs_csv_rows", json!({ "from": 0, "count": 1 }), Some(&journal))?;
        }
        Ok(Value::Null)
    }

    fn append_csv_text(&self, session: &str, text: &str) -> Result<(), MethodError> {
        let mut start = 0;
        while start < text.len() {
            let mut end = start.saturating_add(MAX_STREAM_APPEND_BYTES).min(text.len());
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            self.ctx.op("localFs.appendText", json!({ "sessionId": session, "content": &text[start..end], "bindingRef": self.binding }))?;
            start = end;
        }
        Ok(())
    }

    /// Write the patched file, then clear the journal.
    fn save(&self) -> R {
        let stamp = self.stamp()?;
        let journal = match self.usable_journal(&stamp)? {
            JournalState::Ready(journal) if journal.has_cell_edits() => journal,
            JournalState::Pending(_) => return Err(coded(CHANGED_ON_DISK)),
            _ => return Ok(json!({ "result": null, "csvChanged": false })),
        };
        // The saved file's hash only when a layout will record it.
        let structure = journal.structure.clone();
        if structure.is_some() {
            self.check_layout_before_structure()?;
        }
        let want_commit_sha = structure.is_some() || journal.history.as_ref().is_some_and(|history| !history.is_empty());
        let want_sha = want_commit_sha || self.pending_layout()?.is_some();
        let chunk_at = |offset| match &structure {
            Some(edit) => self.structural_chunk(edit, offset),
            None => self.worker("docs_csv_save_chunk", json!({ "offset": offset, "wantSha": want_sha }), Some(&journal)),
        };
        let first = chunk_at(0)?;
        let write_receipt = |sha: Option<&str>| -> Result<(), MethodError> {
            if want_commit_sha {
                let sha = sha.ok_or_else(|| coded("The saved CSV fingerprint could not be read."))?;
                let mut receipt = journal.clone();
                receipt.save_sha = Some(sha.to_owned());
                self.kv_set(&self.key(), &receipt.to_json())?;
            }
            Ok(())
        };
        let mut csv_sha = first["sha256"].as_str().map(str::to_owned);
        if first["done"] == true {
            // A file that fits one chunk: Core's root writeText (a `.tmpXXXXXX`
            // temporary file in the same folder, fsync, rename).
            if self.stamp()? != stamp {
                return Err(coded(CHANGED_ON_DISK));
            }
            write_receipt(csv_sha.as_deref())?;
            if let Some(edit) = &structure {
                self.check_layout_before_structure()?;
                self.write_structural_inline(edit.base_sha(), &first["text"])?;
            } else {
                self.root.call("writeText", &self.rel, json!({ "content": first["text"].as_str().unwrap_or_default(), "overwrite": true }))?;
            }
        } else {
            // A larger file: split each worker reply to fit Core's write stream. The stream opens
            // on a write lease of the file (`begin_structural_write`): the framed tier takes no
            // other form of `localFs.beginWrite`.
            let begun = self.begin_structural_write()?;
            let session = begun["sessionId"].as_str().ok_or_else(|| MethodError::new("save could not start"))?.to_owned();
            let streamed = (|| -> Result<(), MethodError> {
                let mut chunk = first.clone();
                loop {
                    let text = chunk["text"].as_str().unwrap_or_default();
                    self.append_csv_text(&session, text)?;
                    if chunk["done"] == true {
                        csv_sha = chunk["sha256"].as_str().map(str::to_owned);
                        break;
                    }
                    let offset = chunk["next"].as_u64().unwrap_or(0);
                    chunk = chunk_at(offset)?;
                }
                // The file must still be the one the edits were made on.
                if self.stamp()? != stamp {
                    return Err(coded(CHANGED_ON_DISK));
                }
                if let Some(edit) = &structure {
                    self.check_layout_before_structure()?;
                    if self.file_sha()? != edit.base_sha() {
                        return Err(coded(CHANGED_ON_DISK));
                    }
                }
                write_receipt(csv_sha.as_deref())?;
                self.ctx.op("localFs.commitWrite", json!({ "sessionId": session, "bindingRef": self.binding }))?;
                Ok(())
            })();
            if let Err(error) = streamed {
                let _ = self.ctx.op("localFs.abortWrite", json!({ "sessionId": session, "bindingRef": self.binding }));
                return Err(error);
            }
        }
        // Committed: the file holds the edits. A crash before this clear is
        // reconciled on the next open (`usable_journal`).
        self.finish_cells(&self.stamp()?, journal, true)?;
        Ok(json!({ "result": null, "csvChanged": true, "csvSha256": csv_sha }))
    }

    fn flush(&self) -> R {
        let cells = self.save()?;
        let csv_sha = match cells["csvSha256"].as_str() {
            Some(sha) => Some(sha.to_owned()),
            None if self.pending_layout()?.is_some() => self.current_csv_sha()?,
            None => None,
        };
        let layout = self.save_layout(csv_sha.as_deref())?;
        Ok(json!({ "result": null, "csvChanged": cells["csvChanged"] == true || layout }))
    }

    /// Fallback for writes that have no Core content notification.
    fn watch(&self) -> R {
        let stamp = self.watch_stamp()?;
        let seen_key = format!("csvseen:{}", self.rel);
        let seen = self.kv_get(&seen_key)?;
        let Some(stamp) = stamp else {
            // Force a refresh when the file returns, even if its metadata is unchanged.
            if seen.is_some() {
                self.kv_delete(&seen_key)?;
            }
            return Ok(json!({ "mode": "poll", "fileMissing": true }));
        };
        if seen.and_then(|text| serde_json::from_str::<String>(&text).ok()).as_deref() != Some(stamp.as_str()) {
            self.ctx.op(
                "eventEmit",
                json!({ "name": "@rightplace/docs.sheetChanged", "payload": { "resourceId": self.resource, "path": self.rel }, "bindingRef": self.binding }),
            )?;
            self.kv_set(&seen_key, &json!(stamp))?;
        }
        Ok(json!({ "mode": "poll" }))
    }

    /// `{pending: {cells, since}?, corrupt: bool}` for the host's banner.
    /// The open file was renamed (outside Docs, by sync or in Docs): the
    /// per-device keys of `from` move to this path, so unsaved edits, undo
    /// history and unsaved formatting follow the file. Nothing moves while a
    /// file is still at `from` (a copy, not a rename) or when this path
    /// already has a journal of its own. The journal header is written last
    /// and the old keys are deleted after every new key is in place, so an
    /// interruption leaves the old journal whole.
    fn follow_rename(&self, args: &Value) -> R {
        let from = root_relative(&self.base, &text(args, "from")?)?;
        if from == self.rel || !from.to_ascii_lowercase().ends_with(".csv") {
            return Ok(json!({ "moved": 0 }));
        }
        // A case-only rename finds the file at `from` on a case-insensitive disk.
        if !from.eq_ignore_ascii_case(&self.rel) && self.root.stat_if_present(&from)?.is_some() {
            return Ok(json!({ "moved": 0, "reason": "source_present" }));
        }
        if self.kv_get(&self.key())?.is_some() {
            return Ok(json!({ "moved": 0, "reason": "target_has_journal" }));
        }
        let header = format!("csvj:{from}");
        let mut moves = Vec::new();
        for family in PATH_KEY_FAMILIES {
            let keys = self.ctx.op("storage.list", json!({ "prefix": format!("{family}:{from}") }))?;
            for key in keys.as_array().into_iter().flatten().filter_map(Value::as_str) {
                if let Some(rest) = path_key_rest(key, family, &from) {
                    moves.push((key.to_owned(), format!("{family}:{}{rest}", self.rel)));
                }
            }
        }
        moves.sort_by_key(|(old, _)| *old == header);
        for (old, new) in &moves {
            if let Some(value) = self.kv_get(old)? {
                self.ctx.op("storage.set", json!({ "key": new, "value": value }))?;
            }
        }
        for (old, _) in &moves {
            self.kv_delete(old)?;
        }
        Ok(json!({ "moved": moves.len() }))
    }

    fn status(&self) -> R {
        let corrupt = self.ctx.op("storage.list", json!({ "prefix": format!("csvj-corrupt:{}:", self.rel) }))?
            .as_array().map(|keys| !keys.is_empty()).unwrap_or(false);
        let stamp = self.stamp()?;
        let layout_conflict = self.layout_conflict()?;
        let mut status = match self.usable_journal(&stamp)? {
            JournalState::Pending(journal) => json!({ "pending": { "cells": self.journal_edits(&journal)?.len(), "since": journal.updated_at, "structure": journal.structure.is_some() }, "corrupt": corrupt }),
            // Unsaved edits that still match the file: from an earlier session
            // unless this view made them (the page decides, sheet-methods.ts).
            JournalState::Ready(journal) => json!({ "unsaved": { "cells": self.journal_edits(&journal)?.len(), "since": journal.updated_at, "structure": journal.structure.is_some() }, "corrupt": corrupt }),
            JournalState::Corrupt => json!({ "corrupt": true }),
            JournalState::None => json!({ "corrupt": corrupt }),
        };
        if let Some(copy) = layout_conflict {
            status["layoutConflict"] = json!(copy.rsplit('/').next().unwrap_or(&copy));
        }
        Ok(status)
    }

    /// The user's decision (sheet-strings.ts dialogs):
    /// - `restore`: unsaved edits from an earlier session are saved now;
    /// - `discard`: they are dropped;
    /// - `apply`: edits held after an outside change are applied by row and
    ///   column to the current file, then saved ("Reload and restore");
    /// - `keep_aside`: the held edits are kept under a `kept` key, never
    ///   applied or deleted, and editing continues on the current file;
    /// - `dismiss_corrupt`: unreadable journals stay kept, no longer reported.
    fn recover(&self, decision: &str) -> R {
        if decision == "dismiss_corrupt" {
            let keys = self.ctx.op("storage.list", json!({ "prefix": format!("csvj-corrupt:{}:", self.rel) }))?;
            for key in keys.as_array().into_iter().flatten().filter_map(Value::as_str) {
                if let Some(raw) = self.kv_get(key)? {
                    self.ctx.op("storage.set", json!({ "key": key.replacen("csvj-corrupt:", "csvj-corrupt-seen:", 1), "value": raw }))?;
                }
                self.kv_delete(key)?;
            }
            return Ok(Value::Null);
        }
        if decision == "use_layout_copy" || decision == "keep_layout" {
            let Some(copy) = self.layout_conflict()? else { return Ok(Value::Null) };
            if decision == "use_layout_copy" {
                let text = self.root.read_text(&copy)?;
                let layout: Value = serde_json::from_str(&text).map_err(|_| coded("layout_invalid: The other version of the formatting could not be read."))?;
                let source = match self.layout()? {
                    Some((_, LayoutSource::Json(sha))) => LayoutSource::Json(sha),
                    _ => LayoutSource::New,
                };
                self.set_layout(&layout, &source)?;
                self.save_layout(self.current_csv_sha()?.as_deref())?;
            }
            // The user chose: the copy is removed (moved to the trash by Core's delete).
            self.root.call("delete", &copy, json!({}))?;
            return Ok(Value::Null);
        }
        let stamp = self.stamp()?;
        match (decision, self.usable_journal(&stamp)?) {
            ("restore", JournalState::Ready(_)) => {
                self.flush()?;
            }
            ("discard", JournalState::Ready(journal) | JournalState::Pending(journal)) => self.clear_journal(&journal)?,
            ("apply", JournalState::Pending(journal)) if journal.structure.is_some() => {
                return Err(coded(CHANGED_ON_DISK));
            }
            ("keep_aside", JournalState::Pending(journal)) if journal.structure.is_some() => {
                return self.archive_structure(&journal);
            }
            ("apply", JournalState::Pending(mut journal)) => {
                journal.base = stamp;
                journal.history = None;
                journal.save_sha = None;
                journal.version += 1;
                self.kv_set(&self.key(), &journal.to_json())?;
                self.flush()?;
            }
            ("keep_aside", JournalState::Pending(journal)) => {
                let edits = self.journal_edits(&journal)?;
                let mut archived = journal.to_json();
                archived["layoutRevision"] = Value::Null;
                self.kv_set(&format!("csvj-kept:{}:{}", self.rel, now_ms()), &json!({ "journal": archived, "edits": edits }))?;
                self.finish_cells(&stamp, journal, false)?;
            }
            ("restore" | "discard" | "apply" | "keep_aside", _) => {}
            _ => return Err(MethodError::invalid("unknown recovery decision")),
        }
        Ok(Value::Null)
    }

    /// Import CSV text into this sheet: the file becomes the text.
    fn import(&self, text: &str) -> R {
        let stamp = self.stamp()?;
        let journal = match self.usable_journal(&stamp)? {
            JournalState::Ready(journal) | JournalState::Pending(journal) if journal.structure.is_none() => Some(journal),
            JournalState::Ready(_) | JournalState::Pending(_) => return Err(coded("csv_recovery_pending: Finish the pending row or column change first.")),
            _ => None,
        };
        // On a write lease of the file, as the save (`begin_structural_write`).
        let begun = self.begin_structural_write()?;
        let session = begun["sessionId"].as_str().ok_or_else(|| MethodError::new("import could not start"))?.to_owned();
        let written = (|| -> Result<(), MethodError> {
            self.append_csv_text(&session, text)?;
            self.ctx.op("localFs.commitWrite", json!({ "sessionId": session, "bindingRef": self.binding }))?;
            Ok(())
        })();
        if let Err(error) = written {
            let _ = self.ctx.op("localFs.abortWrite", json!({ "sessionId": session, "bindingRef": self.binding }));
            return Err(error);
        }
        if let Some(journal) = journal {
            self.finish_cells(&self.stamp()?, journal, false)?;
        }
        let window = self.window(0, 1)?;
        Ok(json!({ "rowsImported": window["rowCount"], "colsCreated": window["colCount"] }))
    }

    fn export_chunk(&self, args: &Value) -> R {
        let offset = u64_arg(args, "offset")?;
        let revision = args["revision"].as_str();
        if offset > 0 && revision.is_none() {
            return Err(MethodError::invalid("A CSV export revision is required."));
        }
        let journal = self.read_journal()?;
        self.worker("docs_csv_export_chunk", json!({ "offset": offset, "revision": revision }), journal.as_ref())
    }

    /// Export to a file the user chooses, in this one call: the system Save dialog, a write
    /// stream on the chosen file's lease, then the engine's export packets appended as they
    /// come. The text never crosses a method boundary whole, so a CSV of any size is written
    /// (the former page path sent the whole text to `saveTextAs` and failed over its payload
    /// limit). `null` when the user cancels.
    fn save_export_as(&self, args: &Value) -> R {
        let mut request = json!({ "filters": [{ "name": "CSV Files", "extensions": ["csv"] }] });
        if let Some(name) = args.get("defaultFileName").and_then(Value::as_str) {
            request["defaultFileName"] = json!(name);
        }
        let picked = self.ctx.op("localFs.saveFile", request)?;
        let (Some(lease), Some(path)) = (picked["leaseId"].as_str(), picked["path"].as_str()) else {
            return Ok(Value::Null);
        };
        let opened = self.ctx.op(
            "localFs.beginWrite",
            json!({ "leaseId": lease, "path": path, "basePath": crate::files::parent_of(path), "overwrite": true }),
        )?;
        let session = opened["sessionId"].as_str().ok_or_else(|| MethodError::new("export could not start"))?.to_owned();
        let written = (|| -> Result<(), MethodError> {
            let mut offset = 0u64;
            let mut revision: Option<String> = None;
            loop {
                let packet = self.export_chunk(&json!({ "offset": offset, "revision": revision }))?;
                let packet_revision = packet["revision"].as_str().map(str::to_owned);
                if revision.is_some() && packet_revision != revision {
                    return Err(MethodError::new("The CSV changed during export."));
                }
                revision = packet_revision;
                let text = packet["text"].as_str().unwrap_or_default();
                for piece in crate::root::text_pieces(text, 1 << 20) {
                    self.ctx.op("localFs.appendText", json!({ "sessionId": session, "content": piece }))?;
                }
                if packet["done"] == true {
                    break;
                }
                match packet["next"].as_u64() {
                    Some(next) if next > offset => offset = next,
                    _ => return Err(MethodError::new("The CSV export returned an incomplete packet.")),
                }
            }
            self.ctx.op("localFs.commitWrite", json!({ "sessionId": session }))?;
            Ok(())
        })();
        if let Err(error) = written {
            let _ = self.ctx.op("localFs.abortWrite", json!({ "sessionId": session }));
            return Err(error);
        }
        Ok(json!({ "name": picked["name"], "path": path }))
    }

    fn export(&self) -> R {
        let stamp = self.stamp()?;
        let journal = match self.usable_journal(&stamp)? {
            JournalState::Ready(journal) => Some(journal),
            _ => None,
        };
        let reply = self.worker("docs_csv_export", json!({}), journal.as_ref())?;
        Ok(json!({ "csv": reply["csv"] }))
    }
}

enum JournalState {
    None,
    Ready(Journal),
    Pending(Journal),
    Corrupt,
}

/// The part of `key` after `<family>:<rel>` when the key belongs to the CSV
/// at `rel`: nothing, or `:`/`#` and a block, revision, id or part number.
/// Every CSV path ends in `.csv`, so a key of another file whose path starts
/// with `rel` keeps a dot after it and is not matched.
fn path_key_rest<'k>(key: &'k str, family: &str, rel: &str) -> Option<&'k str> {
    let rest = key.strip_prefix(family)?.strip_prefix(':')?.strip_prefix(rel)?;
    (rest.is_empty() || (rest.starts_with([':', '#']) && !rest.contains('.'))).then_some(rest)
}

fn now_ms() -> i64 {
    rp_applet_guest::now_ms() as i64
}

fn u64_arg(args: &Value, key: &str) -> Result<u64, MethodError> {
    args.get(key).and_then(Value::as_u64).ok_or_else(|| MethodError::invalid(format!("invalid {key}")))
}

fn cell_edits(command: &str, args: &Value) -> Result<Vec<(u64, u64, String)>, MethodError> {
    let one = |edit: &Value, value: Option<&str>| -> Result<(u64, u64, String), MethodError> {
        Ok((u64_arg(edit, "row")?, u64_arg(edit, "col")?, value.or_else(|| edit.get("value").and_then(Value::as_str)).unwrap_or_default().to_owned()))
    };
    match command {
        "cmd_sheet_set_cell" => Ok(vec![one(args, None)?]),
        "cmd_sheet_set_cells_batch" => args["edits"].as_array().into_iter().flatten().map(|e| one(e, None)).collect(),
        "cmd_sheet_clear_cells" => args["cells"].as_array().into_iter().flatten().map(|e| one(e, Some(""))).collect(),
        _ => Ok(Vec::new()),
    }
}

pub fn run_sheet_command(ctx: &Ctx, params: Value) -> R {
    let command = text(&params, "command")?;
    let result = run_sheet_command_inner(ctx, &command, params);
    if let Err(error) = &result {
        // Passive diagnostic: the command and the error code only (no path, no cell values).
        let prefix = error.message.split(':').next().filter(|c| !c.contains(' ')).unwrap_or("-");
        ctx.log(&format!("[docs-sheet] {command} failed code={} prefix={prefix}", error.code.as_deref().unwrap_or("-")));
    }
    result
}

fn run_sheet_command_inner(ctx: &Ctx, command: &str, params: Value) -> R {
    let command = command.to_owned();
    let args = params.get("args").cloned().unwrap_or_else(|| json!({}));
    let sheet = CsvSheet::new(ctx, &params)?;
    let resource = sheet.resource.clone();
    with_lock(ctx, &format!("docs-files:{resource}"), || {
        let result = match command.as_str() {
            "cmd_sheet_get_capabilities" => capabilities(sheet.layout()?.is_some()),
            "cmd_sheet_bootstrap" | "cmd_sheet_watch_stop" => Value::Null,
            "cmd_sheet_open" => {
                let now = now_ms();
                json!({ "title": sheet.title, "schemaVersion": 1, "createdAt": now, "updatedAt": now })
            }
            "cmd_sheet_init" => sheet.init()?,
            "cmd_sheet_list_sheets" => {
                let window = sheet.window(0, 1)?;
                json!([sheet.sheet_row(window["rowCount"].as_u64().unwrap_or(0), window["colCount"].as_u64().unwrap_or(0))])
            }
            "cmd_sheet_get_grid" => sheet.grid()?,
            "cmd_sheet_get_rows" => sheet.window(u64_arg(&args, "from")?, args["count"].as_u64().unwrap_or(FIRST_WINDOW as u64))?,
            "cmd_sheet_get_view_rows" => sheet.view_window(&args)?,
            "cmd_sheet_get_views" => sheet.views()?,
            "cmd_sheet_get_columns" => sheet.layout()?.as_ref().map(|(layout, _)| columns::columns(layout)).unwrap_or_else(|| json!([])),
            "cmd_sheet_configure_column" => return sheet.change_column_configuration(&args),
            "cmd_sheet_set_cells_style_batch" => sheet.set_styles(&args)?,
            "cmd_sheet_set_col_width" => sheet.set_col_width(&args)?,
            "cmd_sheet_save_view" => sheet.save_view(&args)?,
            "cmd_sheet_delete_view" => sheet.delete_view(&args)?,
            "docs_csv_turn_on_formatting" => sheet.turn_on_formatting()?,
            "cmd_sheet_set_cell" | "cmd_sheet_set_cells_batch" | "cmd_sheet_clear_cells" => {
                let edits = cell_edits(&command, &args)?;
                let rows = edits.iter().map(|e| e.0 + 1).max().unwrap_or(0);
                let cols = edits.iter().map(|e| e.1 + 1).max().unwrap_or(0);
                sheet.edit(&edits, (rows, cols))?
            }
            "cmd_sheet_resize_grid" => {
                let previous = sheet.journal_for_edit()?;
                let journal = match &previous {
                    Some(journal) => journal.clone(),
                    None => Journal { base: sheet.stamp()?, ..Default::default() },
                };
                sheet.publish_edits(previous.as_ref(), journal, &[], (u64_arg(&args, "rowCount")?, u64_arg(&args, "colCount")?))?
            }
            "cmd_sheet_insert_rows" | "cmd_sheet_delete_rows" | "cmd_sheet_insert_cols" | "cmd_sheet_delete_cols" => {
                return sheet.change_structure(&command, &args);
            }
            "cmd_sheet_undo" | "cmd_sheet_redo" => sheet.move_history(command == "cmd_sheet_redo")?,
            "cmd_sheet_flush" => return sheet.flush(),
            "cmd_sheet_watch_start" => sheet.watch()?,
            "cmd_sheet_import_csv" => {
                let text = args["csvText"].as_str().ok_or_else(|| MethodError::invalid("csvText is required for a CSV file"))?.to_owned();
                let result = sheet.import(&text)?;
                return Ok(json!({ "result": result, "csvChanged": true }));
            }
            "cmd_sheet_export_csv" => sheet.export()?,
            "cmd_sheet_export_csv_chunk" => sheet.export_chunk(&args)?,
            "cmd_sheet_save_export_as" => sheet.save_export_as(&args)?,
            "docs_csv_status" => sheet.status()?,
            "docs_csv_recover" => sheet.recover(args["decision"].as_str().unwrap_or_default())?,
            "docs_csv_follow_rename" => {
                let moved = sheet.follow_rename(&args)?;
                ctx.log(&format!("[docs-sheet] follow_rename moved={} reason={}", moved["moved"], moved["reason"].as_str().unwrap_or("-")));
                moved
            }
            other => {
                let feature = other.trim_start_matches("cmd_sheet_").replace('_', " ");
                return Err(coded(&format!("not_available: {feature} is not available for CSV sheets yet.")));
            }
        };
        Ok(json!({ "result": result, "csvChanged": false }))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler_with_details;
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::rc::Rc;

    #[derive(Default)]
    struct World {
        kv: HashMap<String, String>,
        ops: Vec<String>,
        /// Stamps `stat` answers in turn (the last repeats).
        stamps: Vec<String>,
        stat_calls: usize,
        csv_missing: bool,
        stat_unavailable: bool,
        /// The worker's answer to `docs_csv_check_journal`.
        matches: bool,
        disk_sha: Option<String>,
        /// Worker overlay version, to answer `needJournal`.
        worker_version: String,
        worker_cells: BTreeMap<(u64, u64), String>,
        disk_cells: BTreeMap<(u64, u64), String>,
        appended: String,
        project: String,
        /// Docs-root files besides the CSV (layout files), by relative path.
        files: HashMap<String, String>,
        /// The patched CSV fits one save chunk.
        small: bool,
        failed_set: Option<String>,
        structure_result: Option<String>,
        fail_before_csv_write: bool,
        fail_after_csv_write: bool,
        csv_write_attempts: usize,
        conflict_next_layout: bool,
        fail_append: bool,
        structural_stream: bool,
        /// The second export packet carries another revision (the CSV changed mid-export).
        export_revision_changes: bool,
    }

    fn set_structure_fixture(world: &Rc<RefCell<World>>) -> String {
        let layout = json!({
            "version": 1,
            "colWidths": { "0": 80, "1": 120 },
            "rowHeights": { "1": 31, "2": 45 },
            "cellStyles": { "0:1": { "bold": true }, "1:2": { "italic": true } },
            "views": [{ "id": "v1", "sortOrder": 0, "configJson": r#"{"v":1,"sorts":[{"col":0,"dir":"asc"},{"col":1,"dir":"desc"}],"frozenRows":2,"future":true}"# }],
            "columns": [{ "id": "first", "colIndex": 0 }, { "id": "second", "colIndex": 1 }],
        }).to_string();
        let mut world = world.borrow_mut();
        world.files.insert("Budget.csv".into(), "a,b\r\n1,2\r\n3,4\r\n".into());
        world.files.insert("Budget.csv.layout.json".into(), layout.clone());
        world.structure_result = Some("b\r\n2\r\n4\r\n".into());
        layout
    }

    #[test]
    fn csv_stream_writes_respect_the_core_limit_without_splitting_utf8() {
        let world = world(&["14:1"]);
        let text = format!("{}界{}\n", "a".repeat(MAX_STREAM_APPEND_BYTES - 1), "b".repeat(MAX_STREAM_APPEND_BYTES));
        call("cmd_sheet_import_csv", json!({ "csvText": text })).unwrap();
        let world = world.borrow();
        assert_eq!(world.appended, text);
        assert_eq!(world.ops.iter().filter(|op| op.as_str() == "localFs.appendText").count(), 3);
    }

    #[test]
    fn large_structural_restore_streams_one_commit_from_the_existing_receipt() {
        let world = world(&["14:1"]);
        set_structure_fixture(&world);
        let result = "test,column\r\n".repeat(300_000);
        {
            let world = &mut *world.borrow_mut();
            world.structure_result = Some(result.clone());
            world.fail_append = true;
        }
        assert!(call("cmd_sheet_insert_rows", json!({ "atRow": 1, "count": 1 })).is_err());
        {
            let world = &mut *world.borrow_mut();
            assert_eq!(world.files["Budget.csv"], "a,b\r\n1,2\r\n3,4\r\n");
            assert!(world.kv.contains_key("csvj:Budget.csv"));
            assert!(world.ops.iter().any(|op| op == "localFs.abortWrite"));
            world.fail_append = false;
        }
        call("docs_csv_recover", json!({ "decision": "restore" })).unwrap();
        let world = &*world.borrow();
        assert_eq!(world.files["Budget.csv"], result);
        assert!(!world.kv.contains_key("csvj:Budget.csv"));
        assert_eq!(world.csv_write_attempts, 1);
    }

    #[test]
    fn structural_delete_shifts_layout_columns_and_clears_positional_history() {
        let world = world(&["14:1"]);
        set_structure_fixture(&world);
        world.borrow_mut().kv.insert("csvh:Budget.csv".into(),
            json!({ "base": "14:1", "history": { "undo": ["old"], "redo": [] } }).to_string());
        let result = call("cmd_sheet_delete_cols", json!({ "fromCol": 0, "count": 1 })).unwrap();
        assert_eq!(result["csvChanged"], true);
        let world = world.borrow();
        assert_eq!(world.files["Budget.csv"], "b\r\n2\r\n4\r\n");
        let layout: Value = serde_json::from_str(&world.files["Budget.csv.layout.json"]).unwrap();
        assert_eq!(layout["colWidths"], json!({ "0": 120 }));
        assert_eq!(layout["rowHeights"], json!({ "1": 31, "2": 45 }));
        assert_eq!(layout["cellStyles"], json!({ "0:2": { "italic": true } }));
        assert_eq!(layout["columns"], json!([{ "id": "second", "colIndex": 0 }]));
        let config: Value = serde_json::from_str(layout["views"][0]["configJson"].as_str().unwrap()).unwrap();
        assert_eq!(config["sorts"], json!([{ "col": 0, "dir": "desc" }]));
        assert_eq!(config["future"], true);
        assert_eq!(layout["csvSha256"], sha256_hex(&world.files["Budget.csv"]));
        assert!(!world.kv.contains_key("csvj:Budget.csv"));
        let history: Value = serde_json::from_str(&world.kv["csvh:Budget.csv"]).unwrap();
        assert_eq!(history["history"]["undo"], json!([]));
    }

    #[test]
    fn committed_csv_recovers_shifted_formatting_without_repeating_the_structure() {
        let world = world(&["14:1"]);
        let original_layout = set_structure_fixture(&world);
        {
            let world = &mut *world.borrow_mut();
            world.structure_result = Some("a,b\r\n\"\"\r\n1,2\r\n3,4\r\n".into());
            world.fail_after_csv_write = true;
        }
        assert!(call("cmd_sheet_insert_rows", json!({ "atRow": 1, "count": 1 })).is_err());
        {
            let world = &*world.borrow();
            assert_eq!(world.files["Budget.csv"], "a,b\r\n\"\"\r\n1,2\r\n3,4\r\n");
            assert_eq!(world.files["Budget.csv.layout.json"], original_layout);
            assert!(Journal::parse(&world.kv["csvj:Budget.csv"]).unwrap().structure.is_some());
        }
        world.borrow_mut().fail_after_csv_write = false;
        let status = call("docs_csv_status", json!({})).unwrap();
        assert!(status["result"]["unsaved"].is_object());
        call("docs_csv_recover", json!({ "decision": "restore" })).unwrap();
        let world = &*world.borrow();
        let layout: Value = serde_json::from_str(&world.files["Budget.csv.layout.json"]).unwrap();
        assert_eq!(layout["rowHeights"], json!({ "2": 31, "3": 45 }));
        assert_eq!(layout["cellStyles"], json!({ "0:2": { "bold": true }, "1:3": { "italic": true } }));
        assert!(!world.kv.contains_key("csvj:Budget.csv"));
        assert_eq!(world.csv_write_attempts, 1);
    }

    #[test]
    fn an_outside_csv_change_keeps_the_staged_structure_from_applying() {
        let world = world(&["14:1"]);
        let original_layout = set_structure_fixture(&world);
        world.borrow_mut().fail_before_csv_write = true;
        assert!(call("cmd_sheet_delete_cols", json!({ "fromCol": 0, "count": 1 })).is_err());
        {
            let world = &mut *world.borrow_mut();
            world.fail_before_csv_write = false;
            world.files.insert("Budget.csv".into(), "outside,change\r\n".into());
        }
        let status = call("docs_csv_status", json!({})).unwrap();
        assert_eq!(status["result"]["pending"]["structure"], true);
        assert!(call("docs_csv_recover", json!({ "decision": "apply" })).is_err());
        call("docs_csv_recover", json!({ "decision": "keep_aside" })).unwrap();
        let world = &*world.borrow();
        assert_eq!(world.files["Budget.csv"], "outside,change\r\n");
        assert_eq!(world.files["Budget.csv.layout.json"], original_layout);
        assert!(!world.kv.contains_key("csvj:Budget.csv"));
        assert!(world.kv.keys().any(|key| key.starts_with("csvj-kept:Budget.csv:")));
    }

    fn ctx() -> Ctx {
        Ctx { applet_id: "@rightplace/docs".into(), resource_id: Some("r1".into()) }
    }

    fn world(stamps: &[&str]) -> Rc<RefCell<World>> {
        let world = Rc::new(RefCell::new(World { stamps: stamps.iter().map(|s| s.to_string()).collect(), project: "/p".into(), ..Default::default() }));
        let w = world.clone();
        set_op_handler_with_details(move |name, params| {
            let mut w = w.borrow_mut();
            let label = match name {
                csv if csv_command(csv).is_some() => format!("job:{}", csv_command(csv).unwrap()),
                other => other.to_owned(),
            };
            w.ops.push(label);
            let path = params["path"].as_str().unwrap_or("").to_owned();
            let path = path.as_str();
            match name {
                "lock.acquire" => Ok(json!({ "lockRef": "L" })),
                "lock.release" | "eventEmit" | "localFs.abortWrite" => Ok(json!(null)),
                "session.bindCurrent" => Ok(json!({ "bindingRef": "B" })),
                "localFs.openResourceRoot" => Ok(json!({ "rootGrantId": "g" })),
                "resources.get" => Ok(json!({ "id": "r1", "projectId": "p1" })),
                "projects.list" => Ok(json!([{ "id": "p1", "folderPath": w.project }])),
                "localFs.resourceRoot.stat" => {
                    if w.stat_unavailable {
                        return Err(("failed".into(), "metadata unavailable".into(), Some(json!({ "kind": "native-capability", "code": "permission_denied" }))));
                    }
                    if (path == "Budget.csv" && w.csv_missing) || (path != "Budget.csv" && !w.files.contains_key(path)) {
                        return Err(("failed".into(), "resource root entry is unavailable".into(), Some(json!({ "kind": "native-capability", "code": "not_found" }))));
                    }
                    let i = w.stat_calls.min(w.stamps.len() - 1);
                    w.stat_calls += 1;
                    let (size, mtime) = w.stamps[i].split_once(':').unwrap();
                    Ok(json!({ "size": size.parse::<u64>().unwrap(), "modifiedAt": mtime.parse::<u64>().unwrap() }))
                }
                "storage.get" => Ok(w.kv.get(params["key"].as_str().unwrap()).map(|v| json!(v)).unwrap_or(Value::Null)),
                "storage.set" => {
                    assert!(params["value"].as_str().unwrap().len() <= 1_000_000, "storage.set holds at most 1 MB");
                    let key = params["key"].as_str().unwrap();
                    if w.failed_set.as_deref() == Some(key) {
                        return Err(("failed".into(), "journal write failed".into(), None));
                    }
                    w.kv.insert(key.into(), params["value"].as_str().unwrap().into());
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
                "localFs.resourceRoot.exists" => Ok(json!(path == "Budget.csv" || w.files.contains_key(path))),
                "localFs.resourceRoot.readText" => Ok(json!(w.files.get(path).cloned().unwrap_or_else(|| "a,b\n".into()))),
                "localFs.resourceRoot.writeText" => {
                    let content = params["content"].as_str().unwrap().to_owned();
                    if path == "Budget.csv.layout.json" && w.conflict_next_layout {
                        w.conflict_next_layout = false;
                        w.files.insert(path.into(), json!({ "version": 1, "colWidths": { "0": 173 } }).to_string());
                    }
                    let current = w.files.get(path).cloned();
                    if path == "Budget.csv" {
                        w.csv_write_attempts += 1;
                        if w.fail_before_csv_write {
                            return Err(("failed".into(), "stopped before CSV replacement".into(), None));
                        }
                    }
                    match (params["expectedSha256"].as_str(), &current, params["overwrite"] == true) {
                        (Some(sha), Some(text), _) if sha256_hex(text) != sha => return Err(("conflict".into(), "sha mismatch".into(), None)),
                        (None, Some(_), false) => return Err(("exists".into(), "file exists".into(), None)),
                        _ => {}
                    }
                    w.files.insert(path.to_owned(), content);
                    if path == "Budget.csv" && w.fail_after_csv_write {
                        return Err(("failed".into(), "stopped after CSV replacement".into(), None));
                    }
                    Ok(json!(null))
                }
                "localFs.resourceRoot.listEntries" => {
                    let mut names: Vec<Value> = w.files.keys().filter(|k| !k.contains('/')).map(|k| json!({ "name": k, "type": "file" })).collect();
                    names.push(json!({ "name": "Budget.csv", "type": "file" }));
                    Ok(json!(names))
                }
                "localFs.resourceRoot.delete" => {
                    w.files.remove(path);
                    Ok(json!(null))
                }
                "localFs.resourceRoot.leaseFile" => {
                    assert_eq!(path, "Budget.csv");
                    if params["access"] == "read" {
                        return Ok(json!({ "leaseId": "read-lease" }));
                    }
                    assert_eq!(params["access"], "write");
                    Ok(json!({ "leaseId": "lease" }))
                }
                "localFs.saveFile" => Ok(json!({ "leaseId": "pick-lease", "path": "/Users/me/out.csv", "name": "out.csv" })),
                "localFs.beginWrite" => {
                    w.structural_stream = params["leaseId"] == "lease";
                    w.appended.clear();
                    Ok(json!({ "sessionId": "S" }))
                }
                "localFs.appendText" => {
                    let text = params["content"].as_str().unwrap().to_owned();
                    assert!(text.len() <= MAX_STREAM_APPEND_BYTES, "Core bounds each file append to 1 MiB");
                    if w.fail_append {
                        return Err(("failed".into(), "interrupted append".into(), None));
                    }
                    w.appended.push_str(&text);
                    Ok(json!(null))
                }
                "localFs.commitWrite" => {
                    if w.structural_stream {
                        w.csv_write_attempts += 1;
                        let content = w.appended.clone();
                        w.files.insert("Budget.csv".into(), content);
                    } else if params["sessionId"] == "S" && w.ops.iter().any(|op| op == "localFs.saveFile") {
                        let content = w.appended.clone();
                        w.files.insert("/Users/me/out.csv".into(), content);
                    }
                    Ok(json!(null))
                }
                csv if csv_command(csv).is_some() => {
                    let command = csv_command(csv).unwrap();
                    let args = &params;
                    assert_eq!(args["leaseId"], "read-lease");
                    assert!(args.get("inputPath").is_none() && args.get("rootKind").is_none());
                    let wanted = args["journalVersion"].as_str().unwrap_or("").to_owned();
                    let result = match command {
                        "docs_csv_load_journal" => {
                            w.worker_version = args["journal"]["version"].as_str().unwrap().into();
                            w.worker_cells.clear();
                            for item in args["journal"]["edits"].as_array().unwrap() {
                                w.worker_cells.insert((item[0].as_u64().unwrap(), item[1].as_u64().unwrap()), item[2].as_str().unwrap().into());
                            }
                            json!({ "ok": true })
                        }
                        "docs_csv_set" if args["baseVersion"].as_str() != Some(w.worker_version.as_str()) => json!({ "needJournal": true }),
                        "docs_csv_set" => {
                            w.worker_version = args["version"].as_str().unwrap().into();
                            for item in args["edits"].as_array().unwrap() {
                                w.worker_cells.insert((item[0].as_u64().unwrap(), item[1].as_u64().unwrap()), item[2].as_str().unwrap().into());
                            }
                            json!({ "ok": true })
                        }
                        "docs_csv_structure_chunk" => {
                            let text = w.structure_result.as_deref().expect("planned CSV rewrite");
                            let input = &w.files["Budget.csv"];
                            assert_eq!(args["baseSha"], sha256_hex(input));
                            let offset = args["offset"].as_u64().unwrap() as usize;
                            let end = (offset + 3_000_000).min(text.len());
                            let sha = (end == text.len()).then(|| sha256_hex(text));
                            json!({ "done": end == text.len(), "text": &text[offset..end], "next": end, "sha256": sha })
                        }
                        "docs_csv_export_chunk" if args["offset"] == 0 => {
                            json!({ "text": "x,", "next": 2, "total": 6, "done": false, "revision": "source" })
                        }
                        "docs_csv_export_chunk" => {
                            assert_eq!(args["revision"], "source");
                            let revision = if w.export_revision_changes { "later" } else { "source" };
                            json!({ "text": "한\n", "next": 6, "total": 6, "done": true, "revision": revision })
                        }
                        _ if wanted != w.worker_version => json!({ "needJournal": true }),
                        "docs_csv_get_cells" => {
                            let values: Vec<_> = args["coordinates"].as_array().unwrap().iter().map(|item| {
                                let key = (item[0].as_u64().unwrap(), item[1].as_u64().unwrap());
                                w.worker_cells.get(&key).or_else(|| w.disk_cells.get(&key)).cloned().unwrap_or_default()
                            }).collect();
                            json!({ "values": values })
                        }
                        "docs_csv_rows" => {
                            let sha = w.disk_sha.clone().or_else(|| w.files.get("Budget.csv").map(|s| sha256_hex(s)));
                            json!({ "rowCount": 3, "colCount": 2, "rows": [], "readOnly": false, "sha256": sha.as_deref().unwrap_or("shaNow") })
                        }
                        "docs_csv_check_journal" => json!({ "matches": w.matches }),
                        "docs_csv_save_chunk" if args["offset"] == 0 && w.small => json!({ "text": "a,b\n1,2\n", "next": 8, "done": true, "sha256": "shaSmall" }),
                        "docs_csv_save_chunk" if args["offset"] == 0 => json!({ "text": "a,b\n", "next": 4, "done": false }),
                        "docs_csv_save_chunk" => json!({ "text": "1,2\n", "next": 8, "done": true, "sha256": "shaBig" }),
                        other => panic!("unexpected worker command {other}"),
                    };
                    Ok(result)
                }
                other => Err(("unsupported".into(), other.to_owned(), None)),
            }
        });
        world
    }

    /// The engine command name the fake answers for a `csv.*` row.
    fn csv_command(row: &str) -> Option<&'static str> {
        Some(match row {
            "csv.rows" => "docs_csv_rows",
            "csv.viewRows" => "docs_csv_view_rows",
            "csv.getCells" => "docs_csv_get_cells",
            "csv.loadJournal" => "docs_csv_load_journal",
            "csv.set" => "docs_csv_set",
            "csv.checkJournal" => "docs_csv_check_journal",
            "csv.saveChunk" => "docs_csv_save_chunk",
            "csv.structureChunk" => "docs_csv_structure_chunk",
            "csv.exportChunk" => "docs_csv_export_chunk",
            "csv.export" => "docs_csv_export",
            _ => return None,
        })
    }

    fn call(command: &str, args: Value) -> R {
        run_sheet_command(&ctx(), json!({ "path": "/p/rightplace/docs/r1/Budget.csv", "basePath": "/p/rightplace/docs/r1", "command": command, "args": args }))
    }

    #[test]
    fn save_export_as_streams_the_export_to_the_chosen_file() {
        let w = world(&["10:1"]);
        let reply = call("cmd_sheet_save_export_as", json!({ "defaultFileName": "Budget.csv" })).unwrap();
        assert_eq!(reply["result"]["path"], "/Users/me/out.csv");
        assert_eq!(w.borrow().files.get("/Users/me/out.csv").map(String::as_str), Some("x,한\n"));
        let ops = w.borrow().ops.clone();
        let order: Vec<&str> = ops.iter().map(String::as_str)
            .filter(|op| ["localFs.saveFile", "localFs.beginWrite", "localFs.appendText", "localFs.commitWrite"].contains(op)).collect();
        assert_eq!(order, ["localFs.saveFile", "localFs.beginWrite", "localFs.appendText", "localFs.appendText", "localFs.commitWrite"]);
    }

    #[test]
    fn save_export_as_aborts_when_the_csv_changes_between_packets() {
        let w = world(&["10:1"]);
        w.borrow_mut().export_revision_changes = true;
        let error = call("cmd_sheet_save_export_as", json!({})).unwrap_err();
        assert!(error.message.contains("changed during export"), "{}", error.message);
        assert!(w.borrow().ops.iter().any(|op| op == "localFs.abortWrite"));
        assert!(!w.borrow().files.contains_key("/Users/me/out.csv"));
    }

    /// The per-device keys of a CSV that was saved under `Old.csv`.
    fn old_keys(w: &Rc<RefCell<World>>) {
        let mut w = w.borrow_mut();
        for (key, value) in [
            ("csvj:Old.csv", json!({ "base": "23:1", "version": 2, "blocks": [0], "blockRevisions": { "0": 1 } }).to_string()),
            ("csvj:Old.csv:0:v1", json!({ "cells": { "0:1": "edited" } }).to_string()),
            ("csvh:Old.csv", json!({ "base": "23:1", "undo": ["e1"], "redo": [] }).to_string()),
            ("csvh-entry:Old.csv:0b6c0f1e-1d2a-4c3b-9a8e-111111111111", "{}".to_owned()),
            ("csvl:Old.csv", json!({ "parts": 1 }).to_string()),
            ("csvl:Old.csv#0", "{}".to_owned()),
            ("csvj-kept:Old.csv:1796800000000", "{}".to_owned()),
            ("csvseen:Old.csv", json!("23:1").to_string()),
            // Another file whose name starts with this one's.
            ("csvj:Old.csv:copy.csv", "{}".to_owned()),
            ("csvj:Old.csv.csv", "{}".to_owned()),
        ] {
            w.kv.insert(key.into(), value);
        }
    }

    #[test]
    fn a_renamed_csv_keeps_its_unsaved_edits_history_and_formatting() {
        let w = world(&["23:1"]);
        old_keys(&w);
        let reply = call("docs_csv_follow_rename", json!({ "from": "/p/rightplace/docs/r1/Old.csv" })).unwrap();
        assert_eq!(reply["result"]["moved"], 8);
        let kv = w.borrow().kv.clone();
        for key in ["csvj:Budget.csv", "csvj:Budget.csv:0:v1", "csvh:Budget.csv", "csvh-entry:Budget.csv:0b6c0f1e-1d2a-4c3b-9a8e-111111111111",
                    "csvl:Budget.csv", "csvl:Budget.csv#0", "csvj-kept:Budget.csv:1796800000000", "csvseen:Budget.csv"] {
            assert!(kv.contains_key(key), "{key} moved");
        }
        assert!(!kv.keys().any(|k| k.contains("Old.csv") && !k.starts_with("csvj:Old.csv:copy") && k != "csvj:Old.csv.csv"), "old keys removed: {kv:?}");
        assert!(kv.contains_key("csvj:Old.csv:copy.csv") && kv.contains_key("csvj:Old.csv.csv"), "other files untouched");
        // The moved journal is this file's: the stamp still matches, so it is unsaved, not held.
        let status = call("docs_csv_status", json!({})).unwrap();
        assert_eq!(status["result"]["unsaved"]["cells"], 1);
        // The header goes last among the writes, the deletes after every write.
        let ops: Vec<String> = w.borrow().ops.iter().filter(|o| o.starts_with("storage.set") || o.starts_with("storage.delete")).cloned().collect();
        let last_set = ops.iter().rposition(|o| o == "storage.set").unwrap();
        let first_delete = ops.iter().position(|o| o == "storage.delete").unwrap();
        assert!(last_set < first_delete);
    }

    #[test]
    fn nothing_moves_while_the_old_file_exists_or_the_new_path_has_its_own_journal() {
        let w = world(&["23:1"]);
        old_keys(&w);
        w.borrow_mut().files.insert("Old.csv".into(), "a,b\n".into());
        let reply = call("docs_csv_follow_rename", json!({ "from": "/p/rightplace/docs/r1/Old.csv" })).unwrap();
        assert_eq!(reply["result"], json!({ "moved": 0, "reason": "source_present" }));
        assert!(w.borrow().kv.contains_key("csvj:Old.csv"));

        w.borrow_mut().files.remove("Old.csv");
        w.borrow_mut().kv.insert("csvj:Budget.csv".into(), json!({ "base": "23:1", "version": 1, "blocks": [] }).to_string());
        let reply = call("docs_csv_follow_rename", json!({ "from": "/p/rightplace/docs/r1/Old.csv" })).unwrap();
        assert_eq!(reply["result"], json!({ "moved": 0, "reason": "target_has_journal" }));
        assert!(w.borrow().kv.contains_key("csvj:Old.csv:0:v1"));
    }

    #[test]
    fn configured_columns_persist_without_rewriting_csv_values() {
        let w = world(&["23:1"]);
        let source = "007,pending\r\n12,ready\r\n";
        w.borrow_mut().files.insert("Budget.csv".into(), source.into());

        let first = call("cmd_sheet_configure_column", json!({
            "col": 1, "patch": {
                "name": " Status ",
                "type": "singleSelect",
                "options": { "choices": [{ "id": "r", "label": "Ready" }] },
            },
        })).unwrap();
        assert_eq!(first["csvChanged"], true);
        assert_eq!(first["result"]["column"]["name"], "Status");
        assert_eq!(first["result"]["column"]["options"]["choices"][0]["label"], "Ready");
        let id = first["result"]["column"]["id"].clone();
        let init = call("cmd_sheet_init", json!({})).unwrap();
        assert_eq!(init["result"]["columns"], json!([first["result"]["column"]]));

        let update = call("cmd_sheet_configure_column", json!({
            "col": 1, "patch": { "type": "longText" },
        })).unwrap();
        assert_eq!(update["result"]["column"]["id"], id);
        assert_eq!(update["result"]["column"]["options"], json!({}));
        let same = call("cmd_sheet_configure_column", json!({
            "col": 1, "patch": { "type": "longText" },
        })).unwrap();
        assert_eq!(same["csvChanged"], false);
        call("cmd_sheet_configure_column", json!({ "col": 1, "patch": null })).unwrap();
        assert_eq!(call("cmd_sheet_get_columns", json!({})).unwrap()["result"], json!([]));
        let w = w.borrow();
        assert_eq!(w.files["Budget.csv"], source);
        assert_eq!(w.csv_write_attempts, 0);
        assert!(!w.kv.contains_key("csvj:Budget.csv"));
    }

    #[test]
    fn a_layout_conflict_does_not_acknowledge_a_retried_column_save() {
        let w = world(&["23:1"]);
        let source = "alpha,beta\r\n";
        let original = empty_layout().to_string();
        {
            let mut world = w.borrow_mut();
            world.files.insert("Budget.csv".into(), source.into());
            world.files.insert("Budget.csv.layout.json".into(), original.clone());
            world.conflict_next_layout = true;
        }
        let args = json!({ "col": 0, "patch": { "name": "Status", "type": "text" } });
        assert!(call("cmd_sheet_configure_column", args.clone()).is_err());
        let changed = w.borrow().files["Budget.csv.layout.json"].clone();
        assert_ne!(changed, original);
        assert!(call("cmd_sheet_configure_column", args.clone()).is_err());
        {
            let mut world = w.borrow_mut();
            assert_eq!(world.files["Budget.csv.layout.json"], changed);
            world.files.insert("Budget.csv.layout.json".into(), original);
        }
        assert_eq!(call("cmd_sheet_configure_column", args).unwrap()["csvChanged"], true);
        assert_eq!(w.borrow().files["Budget.csv"], source);
    }

    #[test]
    fn an_edit_is_journaled_before_the_worker_and_survives_a_worker_restart() {
        let w = world(&["10:1"]);
        call("cmd_sheet_set_cell", json!({ "col": 1, "row": 2, "value": "x" })).unwrap();
        {
            let w = w.borrow();
            let header = Journal::parse(&w.kv["csvj:Budget.csv"]).unwrap();
            assert_eq!((header.base.as_str(), header.version, header.blocks.clone()), ("10:1", 1, vec![0]));
            assert!(w.kv["csvj:Budget.csv:0:v1"].contains("\"2:1\":\"x\""));
            let set = w.ops.iter().position(|o| o == "job:docs_csv_set").unwrap();
            let journal = w.ops.iter().rposition(|o| o == "storage.set").unwrap();
            assert!(journal < set, "journal written before the worker: {:?}", w.ops);
        }
        // The worker lost its overlay: the next edit sends the whole journal.
        w.borrow_mut().worker_version = String::new();
        call("cmd_sheet_set_cells_batch", json!({ "edits": [{ "col": 0, "row": 250, "value": "y" }] })).unwrap();
        let w = w.borrow();
        assert!(w.ops.iter().any(|o| o == "job:docs_csv_load_journal"));
        assert_eq!(w.worker_version, "2");
        assert_eq!(Journal::parse(&w.kv["csvj:Budget.csv"]).unwrap().blocks, vec![0, 2]);
    }

    #[test]
    fn a_failed_batch_preserves_published_blocks_and_reads_legacy_journals() {
        let world = world(&["10:1"]);
        let original = {
            let mut w = world.borrow_mut();
            w.kv.insert("csvj:Budget.csv".into(), json!({ "base": "10:1", "version": 1, "blocks": [0] }).to_string());
            w.kv.insert("csvj:Budget.csv:0".into(), json!({ "cells": { "2:1": "original" } }).to_string());
            w.failed_set = Some("csvj:Budget.csv:2:v2".into());
            w.kv.clone()
        };
        let edits = json!({ "edits": [
            { "row": 2, "col": 1, "value": "replacement" },
            { "row": 250, "col": 0, "value": "new" },
        ]});
        assert_eq!(call("cmd_sheet_set_cells_batch", edits.clone()).unwrap_err().message, "journal write failed");
        assert_eq!(world.borrow().kv, original);
        world.borrow_mut().failed_set = None;
        call("cmd_sheet_set_cells_batch", edits).unwrap();
        let w = world.borrow();
        let header = Journal::parse(&w.kv["csvj:Budget.csv"]).unwrap();
        assert_eq!(header.block_revisions, BTreeMap::from([(0, 2), (2, 2)]));
        assert!(!w.kv.contains_key("csvj:Budget.csv:0"));
        assert_eq!(serde_json::from_str::<Value>(&w.kv["csvj:Budget.csv:0:v2"]).unwrap()["cells"]["2:1"], "replacement");
    }

    #[test]
    fn a_failed_header_write_leaves_the_previous_edit_visible() {
        let world = world(&["10:1"]);
        call("cmd_sheet_set_cell", json!({ "row": 2, "col": 1, "value": "original" })).unwrap();
        let original = world.borrow().kv["csvj:Budget.csv"].clone();
        world.borrow_mut().failed_set = Some("csvj:Budget.csv".into());
        let change = json!({ "row": 2, "col": 1, "value": "replacement" });
        assert_eq!(call("cmd_sheet_set_cell", change.clone()).unwrap_err().message, "journal write failed");
        {
            let w = world.borrow();
            assert_eq!(w.kv["csvj:Budget.csv"], original);
            assert!(w.kv["csvj:Budget.csv:0:v1"].contains("original"), "published block is unchanged");
        }
        world.borrow_mut().failed_set = None;
        call("cmd_sheet_set_cell", change).unwrap();
        let w = world.borrow();
        let header = Journal::parse(&w.kv["csvj:Budget.csv"]).unwrap();
        assert_eq!(header.block_revisions[&0], 2);
        assert!(!w.kv.contains_key("csvj:Budget.csv:0:v1"));
        assert!(w.kv["csvj:Budget.csv:0:v2"].contains("replacement"));
    }

    #[test]
    fn undo_and_redo_cover_a_batch_before_and_after_save() {
        let world = world(&["10:1"]);
        let original = BTreeMap::from([((2, 1), "=A3+1".to_owned()), ((250, 0), "keep".to_owned())]);
        world.borrow_mut().disk_cells = original.clone();
        let changed = BTreeMap::from([((2, 1), "new".to_owned()), ((250, 0), "".to_owned())]);
        let edits = json!({"edits": [
            {"row": 2, "col": 1, "value": "new"},
            {"row": 250, "col": 0, "value": ""},
        ]});
        call("cmd_sheet_set_cells_batch", edits).unwrap();
        assert_eq!(world.borrow().worker_cells, changed);
        assert_eq!(call("cmd_sheet_undo", json!({})).unwrap()["result"], true);
        assert_eq!(world.borrow().worker_cells, original);
        assert_eq!(call("cmd_sheet_redo", json!({})).unwrap()["result"], true);
        assert_eq!(world.borrow().worker_cells, changed);

        call("cmd_sheet_flush", json!({})).unwrap();
        {
            let mut w = world.borrow_mut();
            assert!(!w.kv.contains_key("csvj:Budget.csv"));
            assert!(w.kv.contains_key("csvh:Budget.csv"));
            w.disk_cells = changed;
            w.worker_version.clear();
            w.worker_cells.clear();
        }
        assert_eq!(call("cmd_sheet_undo", json!({})).unwrap()["result"], true);
        assert_eq!(world.borrow().worker_cells, original);
        call("cmd_sheet_set_cell", json!({"row": 2, "col": 1, "value": "different"})).unwrap();
        assert_eq!(call("cmd_sheet_redo", json!({})).unwrap()["result"], false);
    }

    #[test]
    fn an_interrupted_save_recovers_the_history_of_its_committed_bytes() {
        let world = world(&["10:1"]);
        call("cmd_sheet_set_cell", json!({ "row": 2, "col": 1, "value": "new" })).unwrap();
        {
            let mut w = world.borrow_mut();
            w.stamps = vec!["10:1".into(), "10:1".into(), "8:2".into()];
            w.stat_calls = 0;
            w.failed_set = Some("csvh:Budget.csv".into());
        }
        assert_eq!(call("cmd_sheet_flush", json!({})).unwrap_err().message, "journal write failed");
        {
            let mut w = world.borrow_mut();
            assert!(w.ops.iter().any(|o| o == "localFs.commitWrite"));
            assert_eq!(Journal::parse(&w.kv["csvj:Budget.csv"]).unwrap().save_sha.as_deref(), Some("shaBig"));
            w.failed_set = None;
            w.matches = true;
            w.disk_sha = Some("shaBig".into());
            w.disk_cells.insert((2, 1), "new".into());
            w.worker_version.clear();
            w.worker_cells.clear();
        }
        call("cmd_sheet_get_rows", json!({ "from": 0 })).unwrap();
        assert!(!world.borrow().kv.contains_key("csvj:Budget.csv"));
        assert_eq!(call("cmd_sheet_undo", json!({})).unwrap()["result"], true);
        assert_eq!(world.borrow().worker_cells[&(2, 1)], "");
    }

    #[test]
    fn outside_changes_prevent_undo_of_a_saved_edit() {
        let world = world(&["10:1"]);
        call("cmd_sheet_set_cell", json!({ "row": 2, "col": 1, "value": "new" })).unwrap();
        call("cmd_sheet_flush", json!({})).unwrap();
        {
            let mut w = world.borrow_mut();
            w.stamps = vec!["12:2".into()];
            w.disk_cells.insert((2, 1), "outside".into());
            w.worker_version.clear();
            w.worker_cells.clear();
        }
        assert_eq!(call("cmd_sheet_undo", json!({})).unwrap()["result"], false);
        assert!(!world.borrow().kv.contains_key("csvj:Budget.csv"));
    }

    #[test]
    fn watch_retries_after_a_missing_file_without_dropping_its_edits() {
        let w = world(&["10:1"]);
        call("cmd_sheet_watch_start", json!({})).unwrap();
        call("cmd_sheet_set_cell", json!({ "col": 1, "row": 2, "value": "pending" })).unwrap();
        let journal = w.borrow().kv["csvj:Budget.csv"].clone();
        w.borrow_mut().csv_missing = true;
        for _ in 0..2 {
            assert_eq!(call("cmd_sheet_watch_start", json!({})).unwrap()["result"],
                       json!({ "mode": "poll", "fileMissing": true }));
        }
        assert_eq!(w.borrow().kv["csvj:Budget.csv"], journal);
        assert!(!w.borrow().kv.contains_key("csvseen:Budget.csv"));

        w.borrow_mut().ops.clear();
        w.borrow_mut().csv_missing = false;
        assert_eq!(call("cmd_sheet_watch_start", json!({})).unwrap()["result"], json!({ "mode": "poll" }));
        assert!(w.borrow().ops.iter().any(|op| op == "eventEmit"));
        assert_eq!(w.borrow().kv["csvj:Budget.csv"], journal);

        w.borrow_mut().stat_unavailable = true;
        assert_eq!(call("cmd_sheet_watch_start", json!({})).unwrap_err().message, "metadata unavailable");
    }

    #[test]
    fn save_streams_commits_then_clears_the_journal() {
        let w = world(&["10:1"]);
        call("cmd_sheet_set_cell", json!({ "col": 0, "row": 1, "value": "1" })).unwrap();
        w.borrow_mut().ops.clear();
        // Before the stream, before the commit (unchanged), after the commit.
        w.borrow_mut().stamps = vec!["10:1".into(), "10:1".into(), "8:2".into()];
        w.borrow_mut().stat_calls = 0;
        let reply = call("cmd_sheet_flush", json!({})).unwrap();
        assert_eq!(reply["csvChanged"], true);
        let w = w.borrow();
        assert_eq!(w.appended, "a,b\n1,2\n");
        let order: Vec<&str> = w.ops.iter().map(String::as_str).filter(|o| ["localFs.beginWrite", "localFs.appendText", "localFs.commitWrite", "storage.delete"].contains(o)).collect();
        assert_eq!(order, ["localFs.beginWrite", "localFs.appendText", "localFs.appendText", "localFs.commitWrite", "storage.delete", "storage.delete"]);
        assert!(!w.kv.contains_key("csvj:Budget.csv"));
    }

    #[test]
    fn an_outside_change_during_a_save_aborts_and_keeps_the_journal() {
        let w = world(&["10:1"]);
        call("cmd_sheet_set_cell", json!({ "col": 0, "row": 1, "value": "1" })).unwrap();
        // Stat 1: before the stream (unchanged); stat 2: before the commit (changed).
        w.borrow_mut().stamps = vec!["10:1".into(), "11:9".into()];
        w.borrow_mut().stat_calls = 0;
        let error = call("cmd_sheet_flush", json!({})).unwrap_err();
        assert!(error.message.starts_with("csv_changed_on_disk"));
        let w = w.borrow();
        assert!(w.ops.iter().any(|o| o == "localFs.abortWrite"));
        assert!(!w.ops.iter().any(|o| o == "localFs.commitWrite"));
        assert!(w.kv.contains_key("csvj:Budget.csv"), "the journal is kept");
    }

    #[test]
    fn a_journal_from_before_a_finished_save_is_cleared_and_a_real_conflict_is_held() {
        // Crash after the rename, before the clear: the file already holds the edits.
        let w = world(&["10:1"]);
        call("cmd_sheet_set_cell", json!({ "col": 0, "row": 1, "value": "1" })).unwrap();
        w.borrow_mut().stamps = vec!["8:2".into()];
        w.borrow_mut().matches = true;
        call("cmd_sheet_get_rows", json!({ "from": 0 })).unwrap();
        assert!(!w.borrow().kv.contains_key("csvj:Budget.csv"));

        // An outside change: held for the user, edits refused until decided.
        let w = world(&["10:1"]);
        call("cmd_sheet_set_cell", json!({ "col": 0, "row": 1, "value": "1" })).unwrap();
        w.borrow_mut().stamps = vec!["8:2".into()];
        let status = call("docs_csv_status", json!({})).unwrap();
        assert_eq!(status["result"]["pending"]["cells"], 1);
        assert!(call("cmd_sheet_set_cell", json!({ "col": 0, "row": 0, "value": "z" })).unwrap_err().message.starts_with("csv_recovery_pending"));
        call("docs_csv_recover", json!({ "decision": "apply" })).unwrap();
        // Applied to the current file and saved: the journal is gone.
        assert!(w.borrow().ops.iter().any(|o| o == "localFs.commitWrite"));
        assert!(!w.borrow().kv.contains_key("csvj:Budget.csv"));
        call("cmd_sheet_set_cell", json!({ "col": 0, "row": 0, "value": "z" })).unwrap();
    }

    #[test]
    fn earlier_unsaved_edits_are_reported_and_restore_saves_them() {
        let w = world(&["10:1"]);
        call("cmd_sheet_set_cell", json!({ "col": 0, "row": 1, "value": "1" })).unwrap();
        assert_eq!(call("docs_csv_status", json!({})).unwrap()["result"]["unsaved"]["cells"], 1);
        call("docs_csv_recover", json!({ "decision": "restore" })).unwrap();
        assert!(w.borrow().ops.iter().any(|o| o == "localFs.commitWrite"));
        assert!(!w.borrow().kv.contains_key("csvj:Budget.csv"));
        assert!(call("docs_csv_status", json!({})).unwrap()["result"]["unsaved"].is_null());
    }

    #[test]
    fn keep_editing_sets_held_edits_aside_without_losing_them() {
        let w = world(&["10:1"]);
        call("cmd_sheet_set_cell", json!({ "col": 0, "row": 1, "value": "mine" })).unwrap();
        w.borrow_mut().stamps = vec!["8:2".into()];
        call("docs_csv_recover", json!({ "decision": "keep_aside" })).unwrap();
        let w = w.borrow();
        assert!(!w.kv.contains_key("csvj:Budget.csv"));
        assert!(w.kv.iter().any(|(k, v)| k.starts_with("csvj-kept:Budget.csv:") && v.contains("mine")));
        assert!(!w.ops.iter().any(|o| o == "localFs.commitWrite"));
    }

    #[test]
    fn a_corrupt_journal_is_set_aside_and_reported() {
        let w = world(&["10:1"]);
        w.borrow_mut().kv.insert("csvj:Budget.csv".into(), "not json".into());
        call("cmd_sheet_get_rows", json!({ "from": 0 })).unwrap();
        let status = call("docs_csv_status", json!({})).unwrap();
        assert_eq!(status["result"]["corrupt"], true);
        assert!(!w.borrow().kv.contains_key("csvj:Budget.csv"));
        assert!(w.borrow().kv.iter().any(|(k, v)| k.starts_with("csvj-corrupt:Budget.csv:") && v.contains("not json")));
        call("docs_csv_recover", json!({ "decision": "dismiss_corrupt" })).unwrap();
        assert_eq!(call("docs_csv_status", json!({})).unwrap()["result"]["corrupt"], false);
        assert!(w.borrow().kv.iter().any(|(k, v)| k.starts_with("csvj-corrupt-seen:Budget.csv:") && v.contains("not json")), "kept, not deleted");
    }

    #[test]
    fn unavailable_features_are_refused() {
        let _w = world(&["10:1"]);
        assert_eq!(call("cmd_sheet_undo", json!({})).unwrap()["result"], false);
        assert_eq!(call("cmd_sheet_get_capabilities", json!({})).unwrap()["result"]["cellStyles"], false);
    }

    #[test]
    fn formatting_is_off_until_turned_on_then_styles_save_and_reopen() {
        let w = world(&["10:1"]);
        assert_eq!(call("cmd_sheet_get_capabilities", json!({})).unwrap()["result"]["cellStyles"], false);
        assert!(call("cmd_sheet_set_cells_style_batch", json!({ "edits": [{ "col": 0, "row": 0, "style": { "bold": true } }] }))
            .unwrap_err().message.starts_with("formatting_off"));
        call("docs_csv_turn_on_formatting", json!({})).unwrap();
        assert!(w.borrow().files.contains_key("Budget.csv.layout.json"));
        assert_eq!(call("cmd_sheet_get_capabilities", json!({})).unwrap()["result"]["cellStyles"], true);
        call("cmd_sheet_set_cells_style_batch", json!({ "edits": [{ "col": 1, "row": 3, "style": { "bold": true, "bgColor": "#ffeeaa" } }] })).unwrap();
        call("cmd_sheet_set_col_width", json!({ "col": 2, "width": 180 })).unwrap();
        let view = call("cmd_sheet_save_view", json!({ "name": "Mine", "configJson": "{}" })).unwrap()["result"].clone();
        assert_eq!(call("cmd_sheet_flush", json!({})).unwrap()["csvChanged"], true);
        assert!(!w.borrow().kv.contains_key("csvl:Budget.csv"), "unsaved layout cleared after the write");
        let saved: Value = serde_json::from_str(&w.borrow().files["Budget.csv.layout.json"]).unwrap();
        assert_eq!(saved["cellStyles"]["1:3"]["bgColor"], "#ffeeaa");
        assert_eq!(saved["colWidths"]["2"], 180);
        let init = call("cmd_sheet_init", json!({})).unwrap()["result"].clone();
        assert_eq!(init["grid"]["cellStyles"]["1:3"]["bold"], true);
        assert_eq!(init["grid"]["colWidths"][2], 180);
        assert!(init["grid"]["colWidths"][0].is_null());
        assert_eq!(init["views"][0]["id"], view["id"]);
        assert_eq!(init["formatting"], true);
        call("cmd_sheet_set_cells_style_batch", json!({ "edits": [{ "col": 1, "row": 3, "style": {} }] })).unwrap();
        call("cmd_sheet_flush", json!({})).unwrap();
        let saved: Value = serde_json::from_str(&w.borrow().files["Budget.csv.layout.json"]).unwrap();
        assert!(saved["cellStyles"].get("1:3").is_none(), "an empty style removes the entry (store.rs)");
        call("cmd_sheet_set_cell", json!({ "col": 1, "row": 3, "value": "x" })).unwrap();
        assert!(!w.borrow().kv.contains_key("csvl:Budget.csv"), "cell edits do not touch the layout");
    }

    #[test]
    fn style_and_cell_edits_share_history_including_after_flush() {
        let w = world(&["10:1"]);
        call("docs_csv_turn_on_formatting", json!({})).unwrap();
        call("cmd_sheet_set_cell", json!({ "col": 0, "row": 1, "value": "changed" })).unwrap();
        call("cmd_sheet_set_cells_style_batch", json!({ "edits": [
            { "col": 0, "row": 1, "style": { "bold": true } }
        ] })).unwrap();
        call("cmd_sheet_flush", json!({})).unwrap();
        {
            let mut w = w.borrow_mut();
            w.disk_cells.insert((1, 0), "changed".into());
            let layout: Value = serde_json::from_str(&w.files["Budget.csv.layout.json"]).unwrap();
            assert_eq!(layout["cellStyles"]["0:1"]["bold"], true);
        }

        assert_eq!(call("cmd_sheet_undo", json!({})).unwrap()["result"], true);
        let grid = call("cmd_sheet_get_grid", json!({})).unwrap();
        assert!(grid["result"]["cellStyles"]["0:1"].is_null());
        assert_eq!(w.borrow().disk_cells[&(1, 0)], "changed");
        assert_eq!(call("cmd_sheet_undo", json!({})).unwrap()["result"], true);
        assert_eq!(w.borrow().worker_cells[&(1, 0)], "");
        assert_eq!(call("cmd_sheet_redo", json!({})).unwrap()["result"], true);
        assert_eq!(w.borrow().worker_cells[&(1, 0)], "changed");
        assert_eq!(call("cmd_sheet_redo", json!({})).unwrap()["result"], true);
        assert_eq!(call("cmd_sheet_get_grid", json!({})).unwrap()["result"]["cellStyles"]["0:1"]["bold"], true);
    }

    #[test]
    fn the_cell_save_preserves_pending_formatting_and_history() {
        let w = world(&["10:1"]);
        call("docs_csv_turn_on_formatting", json!({})).unwrap();
        let original_layout = w.borrow().files["Budget.csv.layout.json"].clone();
        call("cmd_sheet_set_cell", json!({ "col": 0, "row": 1, "value": "changed" })).unwrap();
        call("cmd_sheet_set_cells_style_batch", json!({ "edits": [
            { "col": 0, "row": 1, "style": { "bold": true } }
        ] })).unwrap();
        let ctx = ctx();
        let sheet = CsvSheet::new(&ctx, &json!({
            "path": "/p/rightplace/docs/r1/Budget.csv", "basePath": "/p/rightplace/docs/r1"
        })).unwrap();
        assert_eq!(sheet.save().unwrap()["csvChanged"], true);
        assert_eq!(w.borrow().files["Budget.csv.layout.json"], original_layout);
        let journal = Journal::parse(&w.borrow().kv["csvj:Budget.csv"]).unwrap();
        assert!(!journal.has_cell_edits());
        assert!(journal.layout_revision.is_some());
        assert_eq!(journal.history.unwrap().undo.len(), 2);
        assert!(call("docs_csv_status", json!({})).unwrap()["result"].get("unsaved").is_some());
        call("docs_csv_recover", json!({ "decision": "restore" })).unwrap();
        assert!(w.borrow().files["Budget.csv.layout.json"].contains("\"bold\":true"));
        assert!(w.borrow().kv.get("csvj:Budget.csv").is_none());
    }

    #[test]
    fn a_failed_header_write_keeps_the_last_published_layout() {
        let w = world(&["10:1"]);
        call("docs_csv_turn_on_formatting", json!({})).unwrap();
        call("cmd_sheet_set_cells_style_batch", json!({ "edits": [
            { "col": 0, "row": 1, "style": { "bold": true } }
        ] })).unwrap();
        let before = w.borrow().kv["csvj:Budget.csv"].clone();
        w.borrow_mut().failed_set = Some("csvj:Budget.csv".into());
        assert_eq!(call("cmd_sheet_set_cells_style_batch", json!({ "edits": [
            { "col": 0, "row": 1, "style": { "italic": true } }
        ] })).unwrap_err().message, "journal write failed");
        assert_eq!(w.borrow().kv["csvj:Budget.csv"], before);
        let actual = call("cmd_sheet_get_grid", json!({})).unwrap();
        assert_eq!(actual["result"]["cellStyles"]["0:1"], json!({ "bold": true }));
    }

    #[test]
    fn a_small_csv_is_written_with_root_write_text_not_the_streamed_write() {
        let w = world(&["10:1"]);
        w.borrow_mut().small = true;
        call("cmd_sheet_set_cell", json!({ "col": 0, "row": 1, "value": "1" })).unwrap();
        call("cmd_sheet_flush", json!({})).unwrap();
        let w = w.borrow();
        assert_eq!(w.files["Budget.csv"], "a,b\n1,2\n");
        assert!(!w.ops.iter().any(|o| o == "localFs.beginWrite"), "no streamed temp file (it would end in .csv)");
    }

    #[test]
    fn layout_bytes_are_deterministic_and_an_unchanged_layout_is_not_rewritten() {
        let a = json!({ "views": [{ "id": "b", "sortOrder": 1, "name": "B", "createdAt": 5, "updatedAt": 9 }, { "id": "a", "sortOrder": 0, "name": "A" }],
                        "cellStyles": { "1:0": { "italic": true, "bold": true } }, "colWidths": { "2": 80 } });
        let b = json!({ "colWidths": { "2": 80 }, "cellStyles": { "1:0": { "bold": true, "italic": true } },
                        "views": [{ "name": "A", "sortOrder": 0, "id": "a" }, { "updatedAt": 1, "name": "B", "id": "b", "sortOrder": 1 }] });
        let text = layout_bytes(&a, Some("x")).unwrap();
        assert_eq!(text, layout_bytes(&b, Some("x")).unwrap(), "same layout, same bytes");
        assert!(!text.contains("updatedAt") && !text.contains("createdAt"), "no volatile fields");
        assert!(text.find("\"a\"").unwrap() < text.find("\"b\"").unwrap(), "views by sortOrder");
        assert!(!text.contains('\n'));

        let w = world(&["10:1"]);
        call("docs_csv_turn_on_formatting", json!({})).unwrap();
        call("cmd_sheet_set_col_width", json!({ "col": 1, "width": 120 })).unwrap();
        call("cmd_sheet_flush", json!({})).unwrap();
        let first = w.borrow().files["Budget.csv.layout.json"].clone();
        assert!(first.contains("\"csvSha256\":\"shaNow\""), "the CSV the layout was saved against");
        let writes = w.borrow().ops.iter().filter(|o| *o == "localFs.resourceRoot.writeText").count();
        call("cmd_sheet_set_col_width", json!({ "col": 1, "width": 120 })).unwrap();
        call("cmd_sheet_flush", json!({})).unwrap();
        assert_eq!(w.borrow().ops.iter().filter(|o| *o == "localFs.resourceRoot.writeText").count(), writes, "same bytes: no write");
        assert_eq!(w.borrow().files["Budget.csv.layout.json"], first);
    }

    #[test]
    fn styles_outside_the_current_grid_are_hidden_not_dropped() {
        let w = world(&["10:1"]);
        w.borrow_mut().files.insert("Budget.csv.layout.json".into(),
            json!({ "version": 1, "csvSha256": "other-device", "cellStyles": { "0:0": { "bold": true }, "30:200": { "bold": true } } }).to_string());
        let grid = call("cmd_sheet_get_grid", json!({})).unwrap()["result"].clone();
        assert_eq!(grid["cellStyles"]["0:0"]["bold"], true);
        assert!(grid["cellStyles"].get("30:200").is_none(), "outside 26 x 100: not shown");
        call("cmd_sheet_set_col_width", json!({ "col": 0, "width": 50 })).unwrap();
        call("cmd_sheet_flush", json!({})).unwrap();
        assert!(w.borrow().files["Budget.csv.layout.json"].contains("\"30:200\""), "kept in the file");
    }

    #[test]
    fn a_layout_conflict_copy_is_reported_and_resolved_by_the_user() {
        let w = world(&["10:1"]);
        call("docs_csv_turn_on_formatting", json!({})).unwrap();
        w.borrow_mut().files.insert("Budget (conflict).csv.layout.json".into(), json!({ "version": 1, "colWidths": { "0": 77 } }).to_string());
        assert_eq!(call("docs_csv_status", json!({})).unwrap()["result"]["layoutConflict"], "Budget (conflict).csv.layout.json");
        call("docs_csv_recover", json!({ "decision": "use_layout_copy" })).unwrap();
        assert!(w.borrow().files["Budget.csv.layout.json"].contains("\"0\":77"));
        assert!(!w.borrow().files.contains_key("Budget (conflict).csv.layout.json"));
        w.borrow_mut().files.insert("Budget (conflict 2).csv.layout.json".into(), "{}".into());
        call("docs_csv_recover", json!({ "decision": "keep_layout" })).unwrap();
        assert!(!w.borrow().files.contains_key("Budget (conflict 2).csv.layout.json"));
        assert!(w.borrow().files["Budget.csv.layout.json"].contains("\"0\":77"), "current kept");
        assert!(call("docs_csv_status", json!({})).unwrap()["result"].get("layoutConflict").is_none());
    }

    #[test]
    fn a_layout_over_the_cap_is_refused_and_kept_on_the_device() {
        let w = world(&["10:1"]);
        call("docs_csv_turn_on_formatting", json!({})).unwrap();
        let edits: Vec<Value> = (0..60_000).map(|i| json!({ "col": i % 26, "row": i / 26, "style": { "bgColor": "#ffeeaa", "textColor": "#112233", "bold": true } })).collect();
        call("cmd_sheet_set_cells_style_batch", json!({ "edits": edits })).unwrap();
        assert!(call("cmd_sheet_flush", json!({})).unwrap_err().message.starts_with("layout_too_large"));
        assert!(Journal::parse(&w.borrow().kv["csvj:Budget.csv"]).unwrap().layout_revision.is_some());
    }

    #[test]
    fn a_layout_changed_on_disk_is_not_overwritten() {
        let w = world(&["10:1"]);
        call("docs_csv_turn_on_formatting", json!({})).unwrap();
        call("cmd_sheet_set_col_width", json!({ "col": 0, "width": 99 })).unwrap();
        w.borrow_mut().files.insert("Budget.csv.layout.json".into(), "{\"version\":1,\"cellStyles\":{}}".into());
        assert!(call("cmd_sheet_flush", json!({})).unwrap_err().message.starts_with("layout_changed_on_disk"));
        assert!(Journal::parse(&w.borrow().kv["csvj:Budget.csv"]).unwrap().layout_revision.is_some());
    }
}

#[cfg(test)]
mod serde_shape_tests {
    use super::*;

    /// History records keep the derive's shape; an entry is read as cells
    /// first, then styles (`serde_shape.rs`).
    #[test]
    fn history_records_keep_their_shape() {
        let cursor: HistoryCursor = serde_json::from_str(r#"{"redo":["b"],"undo":["a"]}"#).unwrap();
        assert_eq!(serde_json::to_string(&cursor).unwrap(), r#"{"undo":["a"],"redo":["b"]}"#);
        assert!(serde_json::from_str::<HistoryCursor>(r#"{"undo":[]}"#).is_err());
        let cells = r#"{"before":[[1,2,"x"]],"after":[[1,2,"y"]]}"#;
        let entry: HistoryEntry = serde_json::from_str(cells).unwrap();
        assert!(matches!(entry, HistoryEntry::Cells(_)));
        assert_eq!(serde_json::to_string(&entry).unwrap(), cells);
        let styles = r#"{"styles":{"0:0":{"before":null,"after":{"bold":true}}}}"#;
        let entry: HistoryEntry = serde_json::from_str(styles).unwrap();
        assert!(matches!(entry, HistoryEntry::Styles(_)));
        assert_eq!(serde_json::to_string(&entry).unwrap(), styles);
        // A repeated field fails the cells shape, as with the derive.
        let error = serde_json::from_str::<HistoryEntry>(r#"{"before":[],"before":[],"after":[]}"#).err().unwrap();
        assert_eq!(error.to_string(), "data did not match any variant of untagged enum HistoryEntry");
    }
}
