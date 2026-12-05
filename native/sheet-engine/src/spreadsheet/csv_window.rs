//! Docs CSV sheets read through a row index instead of a store (owner
//! decision 2026-11-25: one window backend for every size; design
//! docs/superpowers/specs/2026-11-25-docs-large-csv-mode-design.md).
//!
//! The CSV file stays the only copy of the cells. The worker keeps, per open
//! file, the byte offset of every row (`CsvIndex`) and the unsaved edits
//! (`Overlay`, mirrored from the Docs method's journal). A window parses only
//! its rows; formulas are evaluated by the original `formula::evaluate` with
//! a resolver that reads cells through the index. Saving produces the file
//! with the edited rows re-encoded and every other row's bytes unchanged.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::formula;
use super::types::col_to_letter;

#[path = "csv_view.rs"]
mod view;
use view::CachedView;

/// At most this many rows in one window reply.
pub const MAX_WINDOW_ROWS: usize = 500;
/// At most this many cells in one window reply (the Excel viewer's cap), so
/// a wide sheet returns fewer rows and stays far under the 16 MB frame.
pub const MAX_WINDOW_CELLS: usize = 50_000;
/// At most this many bytes in a worker save reply. The Applet splits this for Core.
pub const MAX_CHUNK_BYTES: usize = 3_000_000;
/// Files kept open at once (`excel/cache.rs` keeps three workbooks).
const CAPACITY: usize = 3;
/// Fits Core's atomic file stream append.
const EXPORT_CHUNK_BYTES: usize = 1024 * 1024;

/// Where every row of a CSV file starts, and how the file is written.
#[derive(Debug, Clone, PartialEq)]
pub struct CsvIndex {
    pub starts: Vec<u64>,
    pub len: u64,
    /// The widest row's field count.
    pub cols: usize,
    /// Rows end with CRLF (judged by the first row end).
    pub crlf: bool,
    /// The last row ends with a newline.
    pub trailing_newline: bool,
    /// The file is valid UTF-8; otherwise it opens read-only.
    pub utf8: bool,
    /// The file starts with a UTF-8 byte order mark (kept on save).
    pub bom: bool,
}

const BOM: &[u8] = b"\xEF\xBB\xBF";

impl CsvIndex {
    pub fn rows(&self) -> usize {
        self.starts.len()
    }

    /// Byte range of row `i` including its newline.
    fn range(&self, i: usize) -> (u64, u64) {
        let end = self.starts.get(i + 1).copied().unwrap_or(self.len);
        (self.starts[i], end)
    }
}

/// Quote-aware scan: a newline inside quotes does not end a row.
pub fn build_index(bytes: &[u8]) -> CsvIndex {
    let mut starts = Vec::new();
    if !bytes.is_empty() && bytes != BOM {
        starts.push(0u64);
    }
    let mut quoted = false;
    let mut fields = 1usize;
    let mut cols = 0usize;
    let mut crlf: Option<bool> = None;
    for (i, &b) in bytes.iter().enumerate() {
        match b {
            b'"' => quoted = !quoted,
            b',' if !quoted => fields += 1,
            b'\n' if !quoted => {
                if crlf.is_none() {
                    crlf = Some(i > 0 && bytes[i - 1] == b'\r');
                }
                cols = cols.max(fields);
                fields = 1;
                if i + 1 < bytes.len() {
                    starts.push(i as u64 + 1);
                }
            }
            _ => {}
        }
    }
    let trailing_newline = bytes.last() == Some(&b'\n');
    if !starts.is_empty() && !trailing_newline {
        cols = cols.max(fields);
    }
    CsvIndex {
        starts,
        len: bytes.len() as u64,
        cols,
        crlf: crlf.unwrap_or(false),
        trailing_newline,
        utf8: std::str::from_utf8(bytes).is_ok(),
        bom: bytes.starts_with(BOM),
    }
}

/// Parse CSV bytes (one or more whole rows) into fields.
pub fn parse_rows(bytes: &[u8]) -> Vec<Vec<String>> {
    let mut reader = csv::ReaderBuilder::new().has_headers(false).flexible(true).from_reader(bytes);
    reader
        .byte_records()
        .filter_map(Result::ok)
        .map(|record| record.iter().map(|field| String::from_utf8_lossy(field).into_owned()).collect())
        .collect()
}

/// One CSV row from fields, without a newline (minimal quoting).
pub fn encode_row(fields: &[String]) -> Vec<u8> {
    let mut writer = csv::WriterBuilder::new().has_headers(false).flexible(true).terminator(csv::Terminator::Any(b'\n')).from_writer(Vec::new());
    if fields.is_empty() {
        return Vec::new();
    }
    let _ = writer.write_record(fields);
    let mut bytes = writer.into_inner().unwrap_or_default();
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
    }
    bytes
}

/// Unsaved edits of one file: cell values by (row, col), and the grid size
/// they may have grown.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Overlay {
    pub version: String,
    pub cells: BTreeMap<(usize, usize), String>,
    pub row_count: usize,
    pub col_count: usize,
}

impl Overlay {
    /// From the Docs journal: `{version, rowCount, colCount, edits: [[row, col, value]]}`.
    pub fn from_json(value: &Value) -> Result<Self, String> {
        let mut overlay = Overlay {
            version: value.get("version").and_then(Value::as_str).unwrap_or("").to_owned(),
            row_count: value.get("rowCount").and_then(Value::as_u64).unwrap_or(0) as usize,
            col_count: value.get("colCount").and_then(Value::as_u64).unwrap_or(0) as usize,
            ..Default::default()
        };
        for edit in value.get("edits").and_then(Value::as_array).into_iter().flatten() {
            let row = edit.get(0).and_then(Value::as_u64).ok_or("invalid_argument: journal edit row")? as usize;
            let col = edit.get(1).and_then(Value::as_u64).ok_or("invalid_argument: journal edit col")? as usize;
            let text = edit.get(2).and_then(Value::as_str).ok_or("invalid_argument: journal edit value")?;
            overlay.cells.insert((row, col), text.to_owned());
        }
        Ok(overlay)
    }

    fn rows_by_index(&self) -> BTreeMap<usize, Vec<(usize, &str)>> {
        let mut rows: BTreeMap<usize, Vec<(usize, &str)>> = BTreeMap::new();
        for ((row, col), text) in &self.cells {
            rows.entry(*row).or_default().push((*col, text.as_str()));
        }
        rows
    }
}

/// `(size, modified ns)` of a file: the identity the index is valid for.
pub type Stamp = (u64, u128);

pub fn stamp_of(path: &Path) -> Result<Stamp, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("parse_error: CSV file unavailable: {e}"))?;
    let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
    Ok((meta.len(), modified))
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum StructureOp {
    InsertRows,
    DeleteRows,
    InsertCols,
    DeleteCols,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
struct StructureEdit {
    op: StructureOp,
    at: usize,
    count: usize,
}

impl StructureEdit {
    fn validate(self, index: &CsvIndex) -> Result<(), String> {
        let extent = match self.op {
            StructureOp::InsertRows | StructureOp::DeleteRows => index.rows().max(100),
            StructureOp::InsertCols | StructureOp::DeleteCols => index.cols.max(26),
        };
        let allow_end = matches!(self.op, StructureOp::InsertRows | StructureOp::InsertCols);
        if self.count == 0 || self.count > 10_000 || self.at > extent || (!allow_end && self.at == extent) {
            return Err("invalid_argument: CSV structure range is outside the sheet".into());
        }
        Ok(())
    }
}

#[derive(PartialEq, Eq)]
enum SaveKey {
    Overlay(String),
    ExportLossy(String),
    Structure(StructureEdit),
}

/// Preserve each record's original line ending and the original field bytes.
fn row_body(bytes: &[u8]) -> (&[u8], &[u8]) {
    for ending in [b"\r\n".as_slice(), b"\n".as_slice()] {
        if let Some(body) = bytes.strip_suffix(ending) {
            return (body, ending);
        }
    }
    (bytes, b"")
}

fn raw_fields(row: &[u8]) -> Vec<&[u8]> {
    let mut fields = Vec::new();
    let mut start = 0;
    let mut quoted = false;
    for (offset, &byte) in row.iter().enumerate() {
        match byte {
            b'"' => quoted = !quoted,
            b',' if !quoted => {
                fields.push(&row[start..offset]);
                start = offset + 1;
            }
            _ => {}
        }
    }
    fields.push(&row[start..]);
    fields
}

fn reshape(bytes: &[u8], index: &CsvIndex, edit: StructureEdit) -> Result<Vec<u8>, String> {
    edit.validate(index)?;
    let rows = index.rows();
    let mut out = Vec::with_capacity(bytes.len());
    if index.bom {
        out.extend_from_slice(BOM);
    }
    let line_ending = if index.crlf { b"\r\n".as_slice() } else { b"\n".as_slice() };
    let record = |row: usize| -> (&[u8], &[u8]) {
        let (from, to) = index.range(row);
        let from = if row == 0 && index.bom { BOM.len() } else { from as usize };
        row_body(&bytes[from..to as usize])
    };
    let out_rows = match edit.op {
        StructureOp::InsertRows => rows.max(edit.at) + edit.count,
        StructureOp::DeleteRows => rows - edit.count.min(rows.saturating_sub(edit.at)),
        StructureOp::InsertCols => rows.max(1),
        StructureOp::DeleteCols => rows,
    };
    for row in 0..out_rows {
        let ending = match edit.op {
            StructureOp::InsertRows | StructureOp::DeleteRows => {
                let source = match edit.op {
                    StructureOp::InsertRows if row >= edit.at => row.checked_sub(edit.count)
                        .filter(|source| *source >= edit.at),
                    StructureOp::DeleteRows if row >= edit.at => Some(row + edit.count),
                    _ => Some(row),
                };
                if let Some(source) = source.filter(|source| *source < rows) {
                    let (body, ending) = record(source);
                    out.extend_from_slice(body);
                    ending
                } else {
                    // A quoted empty field remains a physical row in CSV readers.
                    out.extend_from_slice(b"\"\"");
                    b""
                }
            }
            StructureOp::InsertCols | StructureOp::DeleteCols => {
                let (body, ending) = if row < rows { record(row) } else { (b"".as_slice(), b"".as_slice()) };
                let mut fields = if row < rows { raw_fields(body) } else { Vec::new() };
                // Appending beyond the physical width materializes the
                // virtual columns on one row; keep other ragged rows.
                if matches!(edit.op, StructureOp::InsertCols) && row == 0 && edit.at > index.cols {
                    fields.resize(edit.at, b"");
                }
                let changed = match edit.op {
                    StructureOp::InsertCols if edit.at <= fields.len() => {
                        fields.splice(edit.at..edit.at, std::iter::repeat_n(b"".as_slice(), edit.count));
                        true
                    }
                    StructureOp::DeleteCols if edit.at < fields.len() => {
                        fields.drain(edit.at..(edit.at + edit.count).min(fields.len()));
                        true
                    }
                    _ => false,
                };
                if !changed {
                    out.extend_from_slice(body);
                } else if fields.len() <= 1 && fields.first().is_none_or(|field| field.is_empty()) {
                    out.extend_from_slice(b"\"\"");
                } else {
                    for (col, field) in fields.iter().enumerate() {
                        if col > 0 {
                            out.push(b',');
                        }
                        out.extend_from_slice(field);
                    }
                }
                ending
            }
        };
        if row + 1 < out_rows || index.trailing_newline || rows == 0 {
            out.extend_from_slice(if ending.is_empty() { line_ending } else { ending });
        }
    }
    Ok(out)
}

/// One open file: its index, a handle for window reads, and the overlay.
pub struct OpenFile {
    pub path: PathBuf,
    pub stamp: Stamp,
    pub index: CsvIndex,
    pub overlay: Overlay,
    file: File,
    /// The bytes prepared for the last save or structure operation.
    saved: Option<(SaveKey, Vec<u8>)>,
    /// SHA-256 (hex) of the file's bytes: the base a layout file records
    /// (`<name>.csv.layout.json` `csvSha256`), the same on every device.
    /// Computed on first request (`wantSha`), only when a layout needs it.
    sha256: Option<String>,
    view: Option<CachedView>,
}

impl OpenFile {
    pub fn open(path: &Path) -> Result<Self, String> {
        let stamp = stamp_of(path)?;
        let bytes = std::fs::read(path).map_err(|e| format!("parse_error: CSV file unreadable: {e}"))?;
        let index = build_index(&bytes);
        let file = File::open(path).map_err(|e| format!("parse_error: CSV file unreadable: {e}"))?;
        Ok(Self { path: path.to_owned(), stamp, index, overlay: Overlay::default(), file, saved: None, sha256: None, view: None })
    }

    /// The file's SHA-256 (hex), read and hashed once per stamp.
    pub fn sha256(&mut self) -> Result<String, String> {
        if let Some(sha) = &self.sha256 {
            return Ok(sha.clone());
        }
        let bytes = std::fs::read(&self.path).map_err(|e| format!("parse_error: CSV file unreadable: {e}"))?;
        let sha = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(&bytes));
        self.sha256 = Some(sha.clone());
        Ok(sha)
    }

    fn revision(&self) -> String {
        format!("{}:{}:{}", self.stamp.0, self.stamp.1, self.overlay.version)
    }

    pub fn row_count(&self) -> usize {
        self.index.rows().max(self.overlay.row_count).max(self.overlay.cells.keys().map(|(r, _)| r + 1).max().unwrap_or(0))
    }

    pub fn col_count(&self) -> usize {
        self.index.cols.max(self.overlay.col_count).max(self.overlay.cells.keys().map(|(_, c)| c + 1).max().unwrap_or(0))
    }

    fn read_range(&mut self, from: u64, to: u64) -> Result<Vec<u8>, String> {
        let mut buf = vec![0u8; (to - from) as usize];
        self.file.seek(SeekFrom::Start(from)).map_err(|e| format!("parse_error: CSV read: {e}"))?;
        self.file.read_exact(&mut buf).map_err(|e| format!("parse_error: CSV read: {e}"))?;
        Ok(buf)
    }

    /// The file's own fields of rows `from..to` (without the overlay).
    pub fn file_rows(&mut self, from: usize, to: usize) -> Result<Vec<Vec<String>>, String> {
        let to = to.min(self.index.rows());
        if from >= to {
            return Ok(Vec::new());
        }
        let (mut start, _) = self.index.range(from);
        if from == 0 && self.index.bom {
            start += BOM.len() as u64;
        }
        let (_, end) = self.index.range(to - 1);
        let bytes = self.read_range(start, end)?;
        let mut rows = Vec::new();
        let mut segment_start = 0;
        for row in from..to {
            let (row_start, row_end) = self.index.range(row);
            let relative_start = row_start.saturating_sub(start) as usize;
            let relative_end = (row_end - start) as usize;
            // The CSV reader skips physical blank records. Split around them
            // so later records retain their real indices in the window.
            if row_body(&bytes[relative_start..relative_end]).0.is_empty() {
                rows.extend(parse_rows(&bytes[segment_start..relative_start]));
                rows.push(Vec::new());
                segment_start = relative_end;
            }
        }
        rows.extend(parse_rows(&bytes[segment_start..]));
        rows.resize(to - from, Vec::new());
        Ok(rows)
    }

    /// One cell with the overlay applied.
    fn cell(&mut self, cache: &mut HashMap<usize, Vec<String>>, col: usize, row: usize) -> Option<String> {
        if let Some(text) = self.overlay.cells.get(&(row, col)) {
            return Some(text.clone());
        }
        if !cache.contains_key(&row) {
            let fields = self.file_rows(row, row + 1).ok().and_then(|mut rows| rows.pop()).unwrap_or_default();
            cache.insert(row, fields);
        }
        cache.get(&row).and_then(|fields| fields.get(col)).filter(|text| !text.is_empty()).cloned()
    }

    /// Read sparse raw values for inverse edits without evaluating formulas or
    /// materializing a grid window. An unreadable row must fail the edit.
    fn raw_cells(&mut self, coordinates: &[(usize, usize)]) -> Result<Vec<String>, String> {
        let mut rows = HashMap::new();
        let mut cells = Vec::with_capacity(coordinates.len());
        for &(row, col) in coordinates {
            if let Some(value) = self.overlay.cells.get(&(row, col)) {
                cells.push(value.clone());
                continue;
            }
            if row >= self.index.rows() {
                cells.push(String::new());
                continue;
            }
            if !rows.contains_key(&row) {
                let fields = self.file_rows(row, row + 1)?.pop().unwrap_or_default();
                rows.insert(row, fields);
            }
            cells.push(rows[&row].get(col).cloned().unwrap_or_default());
        }
        Ok(cells)
    }

    /// Rows `from..from+count` as grid rows: `{rowIndex, cells: {A: {raw, display}}}`,
    /// formulas evaluated by the original engine's evaluator.
    pub fn window(&mut self, from: usize, count: usize) -> Result<Vec<Value>, String> {
        let cols = self.col_count().max(1);
        let count = self.window_limit(count, cols);
        let to = (from + count).min(self.row_count());
        if from >= to {
            return Ok(Vec::new());
        }
        let mut cache: HashMap<usize, Vec<String>> = HashMap::new();
        for (offset, fields) in self.file_rows(from, to)?.into_iter().enumerate() {
            cache.insert(from + offset, fields);
        }
        let mut out = Vec::with_capacity(to - from);
        for row in from..to {
            let result = self.grid_row(&mut cache, row, cols);
            if result["cells"].as_object().is_some_and(|cells| !cells.is_empty()) {
                out.push(result);
            }
        }
        Ok(out)
    }

    fn window_limit(&self, count: usize, cols: usize) -> usize {
        count.min(MAX_WINDOW_ROWS).min((MAX_WINDOW_CELLS / cols).max(1))
    }

    fn cell_display(&mut self, cache: &mut HashMap<usize, Vec<String>>, col: usize, row: usize) -> String {
        let Some(raw) = self.cell(cache, col, row) else { return String::new(); };
        self.display_value(cache, &raw, col, row)
    }

    fn display_value(&mut self, cache: &mut HashMap<usize, Vec<String>>, raw: &str, col: usize, row: usize) -> String {
        if raw.starts_with('=') { self.evaluate(cache, raw, col, row) } else { raw.to_owned() }
    }

    fn grid_row(&mut self, cache: &mut HashMap<usize, Vec<String>>, row: usize, cols: usize) -> Value {
        let mut cells = Map::new();
        for col in 0..cols {
            let Some(raw) = self.cell(cache, col, row) else { continue };
            let display = self.display_value(cache, &raw, col, row);
            cells.insert(col_to_letter(col as i64), json!({ "raw": raw, "display": display }));
        }
        json!({ "rowIndex": row, "cells": cells })
    }

    fn evaluate(&mut self, cache: &mut HashMap<usize, Vec<String>>, raw: &str, col: usize, row: usize) -> String {
        // `formula::evaluate` takes a `Fn` resolver; cells are read through
        // a RefCell so the resolver can fill the row cache on demand.
        let this = std::cell::RefCell::new((&mut *self, &mut *cache));
        let resolve = |c: i64, r: i64| -> Option<String> {
            if c < 0 || r < 0 {
                return None;
            }
            let mut guard = this.borrow_mut();
            let (file, cache) = &mut *guard;
            file.cell(cache, c as usize, r as usize)
        };
        let mut evaluating = HashSet::new();
        let mut memo = HashMap::new();
        formula::evaluate(&resolve, raw, &mut evaluating, &mut memo, col as i64, row as i64)
    }

    /// The whole file with the overlay applied: edited rows re-encoded with
    /// the file's newline (and its BOM on row 0), every other row's bytes
    /// copied unchanged.
    pub fn patched(&mut self) -> Result<Vec<u8>, String> {
        let newline: &[u8] = if self.index.crlf { b"\r\n" } else { b"\n" };
        let edits: BTreeMap<usize, Vec<(usize, String)>> = self
            .overlay
            .rows_by_index()
            .into_iter()
            .map(|(row, cells)| (row, cells.into_iter().map(|(c, t)| (c, t.to_owned())).collect()))
            .collect();
        let rows = self.row_count();
        let file_rows = self.index.rows();
        let mut out = Vec::with_capacity(self.index.len as usize + edits.len() * 64);
        // Start of the current run of unchanged file rows.
        let mut run: Option<u64> = None;
        for row in 0..rows {
            let edited = edits.get(&row);
            if row < file_rows && edited.is_none() {
                run.get_or_insert(self.index.starts[row]);
                continue;
            }
            if let Some(start) = run.take() {
                let end = if row < file_rows { self.index.starts[row] } else { self.index.len };
                out.extend(self.read_range(start, end)?);
            }
            if !out.is_empty() && !out.ends_with(b"\n") {
                out.extend_from_slice(newline);
            }
            let mut fields = if row < file_rows { self.file_rows(row, row + 1)?.pop().unwrap_or_default() } else { Vec::new() };
            for (col, text) in edited.into_iter().flatten() {
                if fields.len() <= *col {
                    if text.is_empty() {
                        continue;
                    }
                    fields.resize(col + 1, String::new());
                }
                fields[*col] = text.clone();
            }
            if row == 0 && self.index.bom {
                out.extend_from_slice(BOM);
            }
            out.extend(encode_row(&fields));
            let last = row + 1 == rows;
            if !last || file_rows == 0 || self.index.trailing_newline {
                out.extend_from_slice(newline);
            }
        }
        if let Some(start) = run.take() {
            out.extend(self.read_range(start, self.index.len)?);
        }
        Ok(out)
    }

    /// The next save chunk at byte `offset` of the patched file, cut on a
    /// UTF-8 boundary. The patched bytes are built once per overlay version.
    pub fn save_chunk(&mut self, offset: usize) -> Result<(String, bool, usize), String> {
        if !self.index.utf8 {
            return Err("read_only: this CSV is not UTF-8 text, so Docs cannot save it".into());
        }
        let key = SaveKey::Overlay(self.overlay.version.clone());
        if self.saved.as_ref().is_none_or(|(saved, _)| *saved != key) {
            self.saved = Some((key, self.patched()?));
        }
        self.saved_chunk(offset, MAX_CHUNK_BYTES)
    }

    fn structure_chunk(&mut self, edit: StructureEdit, base_sha: &str, offset: usize) -> Result<(String, bool, usize), String> {
        if !self.index.utf8 {
            return Err("read_only: this CSV is not UTF-8 text, so Docs cannot save it".into());
        }
        if self.sha256()? != base_sha {
            return Err("csv_changed_on_disk: This file changed on disk.".into());
        }
        let key = SaveKey::Structure(edit);
        if self.saved.as_ref().is_none_or(|(saved, _)| *saved != key) {
            let input = self.read_range(0, self.index.len)?;
            let input_sha = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(&input));
            if input_sha != base_sha {
                return Err("csv_changed_on_disk: This file changed on disk.".into());
            }
            self.saved = Some((key, reshape(&input, &self.index, edit)?));
        }
        self.saved_chunk(offset, MAX_CHUNK_BYTES)
    }

    fn export_chunk(&mut self, offset: usize, required_revision: Option<&str>) -> Result<Value, String> {
        let revision = self.revision();
        if required_revision.is_some_and(|expected| expected != revision) {
            return Err("csv_changed_on_disk: The CSV changed during export.".into());
        }
        let key = if self.index.utf8 {
            SaveKey::Overlay(self.overlay.version.clone())
        } else {
            SaveKey::ExportLossy(self.overlay.version.clone())
        };
        if self.saved.as_ref().is_none_or(|(saved, _)| *saved != key) {
            let mut bytes = self.patched()?;
            // Match the text export for an older file that is not UTF-8.
            if !self.index.utf8 {
                bytes = String::from_utf8_lossy(&bytes).into_owned().into_bytes();
            }
            self.saved = Some((key, bytes));
        }
        let (text, done, total) = self.saved_chunk(offset, EXPORT_CHUNK_BYTES)?;
        Ok(json!({ "text": text, "done": done, "next": offset + text.len(), "total": total, "revision": revision }))
    }

    fn saved_chunk(&self, offset: usize, limit: usize) -> Result<(String, bool, usize), String> {
        let bytes = &self.saved.as_ref().ok_or("invalid_argument: no prepared CSV")?.1;
        if offset > bytes.len() || (offset < bytes.len() && (bytes[offset] & 0xC0) == 0x80) {
            return Err("invalid_argument: CSV save offset".into());
        }
        let mut end = offset.saturating_add(limit).min(bytes.len());
        while end < bytes.len() && (bytes[end] & 0xC0) == 0x80 {
            end -= 1;
        }
        let text = std::str::from_utf8(&bytes[offset..end]).map_err(|_| "read_only: the edited CSV is not UTF-8 text")?;
        Ok((text.to_owned(), end >= bytes.len(), bytes.len()))
    }

    /// Whether every overlay cell already equals the file's cell (a save that
    /// renamed the file but did not clear the journal).
    pub fn overlay_matches_file(&mut self) -> Result<bool, String> {
        let edits: Vec<((usize, usize), String)> = self.overlay.cells.iter().map(|(k, v)| (*k, v.clone())).collect();
        let mut cache = HashMap::new();
        for ((row, col), text) in edits {
            if row >= self.index.rows() {
                if !text.is_empty() {
                    return Ok(false);
                }
                continue;
            }
            if !cache.contains_key(&row) {
                cache.insert(row, self.file_rows(row, row + 1)?.pop().unwrap_or_default());
            }
            let current = cache.get(&row).and_then(|f: &Vec<String>| f.get(col)).cloned().unwrap_or_default();
            if current != text {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

fn files() -> &'static Mutex<Vec<OpenFile>> {
    static FILES: std::sync::OnceLock<Mutex<Vec<OpenFile>>> = std::sync::OnceLock::new();
    FILES.get_or_init(|| Mutex::new(Vec::new()))
}

/// Run `f` on the open file at `path`, opening or re-indexing it when its
/// stamp changed (the overlay is then dropped: the method re-sends it).
pub fn with_file<T>(path: &Path, f: impl FnOnce(&mut OpenFile) -> Result<T, String>) -> Result<T, String> {
    let key = path.canonicalize().map_err(|e| format!("parse_error: CSV file unavailable: {e}"))?;
    let stamp = stamp_of(&key)?;
    let mut open = files().lock().map_err(|_| "parse_error: CSV cache poisoned")?;
    let position = open.iter().position(|file| file.path == key);
    let mut entry = match position {
        Some(i) if open[i].stamp == stamp => open.remove(i),
        Some(i) => {
            open.remove(i);
            OpenFile::open(&key)?
        }
        None => OpenFile::open(&key)?,
    };
    let result = f(&mut entry);
    open.push(entry);
    while open.len() > CAPACITY {
        open.remove(0);
    }
    result
}

/// An old Docs layout file (`<name>.csv.layout.sqlite`, the original
/// engine's tables) as the JSON layout shape (`<name>.csv.layout.json`):
/// `{version, colWidths, rowHeights, cellStyles, views, columns}`, keyed like
/// the UI's `GridData` (`"col"`, `"col:row"`). Read-only and `immutable`, so
/// SQLite writes nothing next to the file; undo history is not imported.
pub fn import_layout(path: &Path) -> Result<Value, String> {
    use rusqlite::{Connection, OpenFlags};
    let uri = format!("file:{}?immutable=1", path.to_string_lossy().replace('?', "%3f").replace('#', "%23"));
    let conn = Connection::open_with_flags(&uri, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI)
        .map_err(|e| format!("parse_error: layout file unreadable: {e}"))?;
    let has = |table: &str| -> bool {
        conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)", [table], |r| r.get(0)).unwrap_or(false)
    };
    if !has("_sheets") {
        return Err("parse_error: not a Docs layout file".into());
    }
    let sheet: Option<String> = conn
        .query_row("SELECT id FROM _sheets ORDER BY sort_order, created_at LIMIT 1", [], |r| r.get(0))
        .ok();
    let Some(sheet) = sheet else { return Ok(json!({ "version": 1 })) };
    let pairs = |sql: &str| -> Result<Map<String, Value>, String> {
        let mut out = Map::new();
        let mut stmt = conn.prepare(sql).map_err(|e| format!("parse_error: layout: {e}"))?;
        let rows = stmt
            .query_map([&sheet], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
            .map_err(|e| format!("parse_error: layout: {e}"))?;
        for row in rows.flatten() {
            out.insert(row.0.to_string(), json!(row.1));
        }
        Ok(out)
    };
    let col_widths = if has("_col_widths") { pairs("SELECT col, width FROM _col_widths WHERE sheet_id = ?1")? } else { Map::new() };
    let row_heights = if has("_row_heights") { pairs("SELECT row, height FROM _row_heights WHERE sheet_id = ?1")? } else { Map::new() };
    let mut cell_styles = Map::new();
    if has("_cell_styles") {
        let mut stmt = conn.prepare("SELECT col, row, style FROM _cell_styles WHERE sheet_id = ?1").map_err(|e| format!("parse_error: layout: {e}"))?;
        let rows = stmt
            .query_map([&sheet], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)))
            .map_err(|e| format!("parse_error: layout: {e}"))?;
        for (col, row, style) in rows.flatten() {
            if let Ok(value) = serde_json::from_str::<Value>(&style) {
                cell_styles.insert(format!("{col}:{row}"), value);
            }
        }
    }
    let mut views = Vec::new();
    if has("_views") {
        let mut stmt = conn
            .prepare("SELECT id, name, config_json, sort_order, created_at, updated_at FROM _views WHERE sheet_id = ?1 ORDER BY sort_order")
            .map_err(|e| format!("parse_error: layout: {e}"))?;
        let rows = stmt
            .query_map([&sheet], |r| {
                Ok(json!({ "id": r.get::<_, String>(0)?, "sheetId": "csv", "name": r.get::<_, String>(1)?, "configJson": r.get::<_, String>(2)?,
                           "sortOrder": r.get::<_, i64>(3)?, "createdAt": r.get::<_, i64>(4)?, "updatedAt": r.get::<_, i64>(5)? }))
            })
            .map_err(|e| format!("parse_error: layout: {e}"))?;
        views.extend(rows.flatten());
    }
    Ok(json!({ "version": 1, "colWidths": col_widths, "rowHeights": row_heights, "cellStyles": cell_styles, "views": views, "columns": [] }))
}

/// The `docs_csv_*` worker commands (`dispatch_readonly_file`).
/// Args: `journalVersion` names the overlay the method's journal holds; a
/// command that needs the overlay answers `{needJournal: true}` when the
/// worker holds another version.
pub fn dispatch(path: &Path, command: &str, args: &Value) -> Result<Value, String> {
    let wanted = args.get("journalVersion").and_then(Value::as_str).unwrap_or("").to_owned();
    with_file(path, |file| {
        let need = |file: &OpenFile| file.overlay.version != wanted;
        match command {
            "docs_csv_load_journal" => {
                file.overlay = Overlay::from_json(args.get("journal").unwrap_or(&Value::Null))?;
                file.saved = None;
                file.view = None;
                Ok(json!({ "ok": true }))
            }
            "docs_csv_open" | "docs_csv_rows" => {
                if need(file) {
                    return Ok(json!({ "needJournal": true }));
                }
                let from = args.get("from").and_then(Value::as_u64).unwrap_or(0) as usize;
                let count = args.get("count").and_then(Value::as_u64).unwrap_or(200) as usize;
                Ok(json!({
                    "rowCount": file.row_count(),
                    "colCount": file.col_count(),
                    "readOnly": !file.index.utf8,
                    "sha256": if args.get("wantSha") == Some(&Value::Bool(true)) { Value::String(file.sha256()?) } else { Value::Null },
                    "from": from,
                    "rows": file.window(from, count)?,
                }))
            }
            "docs_csv_view_rows" => {
                if need(file) {
                    return Ok(json!({ "needJournal": true }));
                }
                let spec = serde_json::from_value(args["view"].clone())
                    .map_err(|_| "invalid_argument: CSV view rules are invalid")?;
                let from = args["from"].as_u64().unwrap_or(0) as usize;
                let count = args["count"].as_u64().unwrap_or(200) as usize;
                if args["orderOnly"] == true {
                    file.view_order(spec, from, count)
                } else {
                    file.view_window(spec, from, count)
                }
            }
            "docs_csv_get_cells" => {
                if need(file) {
                    return Ok(json!({ "needJournal": true }));
                }
                if !file.index.utf8 {
                    return Err("read_only: this CSV is not UTF-8 text, so Docs cannot edit it".into());
                }
                let coordinates = args["coordinates"].as_array().ok_or("invalid_argument: CSV cell coordinates")?;
                if coordinates.len() > MAX_WINDOW_ROWS {
                    return Err("invalid_argument: too many CSV cell coordinates".into());
                }
                let index = |value: &Value| {
                    value.as_u64().and_then(|v| usize::try_from(v).ok()).ok_or("invalid_argument: CSV cell index")
                };
                let coordinates = coordinates.iter().map(|item| {
                    Ok((index(&item[0])?, index(&item[1])?))
                }).collect::<Result<Vec<_>, &str>>()?;
                Ok(json!({ "values": file.raw_cells(&coordinates)? }))
            }
            "docs_csv_set" => {
                let base = args.get("baseVersion").and_then(Value::as_str).unwrap_or("");
                if file.overlay.version != base {
                    return Ok(json!({ "needJournal": true }));
                }
                if !file.index.utf8 {
                    return Err("read_only: this CSV is not UTF-8 text, so Docs cannot edit it".into());
                }
                let next = Overlay::from_json(&json!({ "edits": args.get("edits").cloned().unwrap_or(json!([])) }))?;
                file.overlay.cells.extend(next.cells);
                file.overlay.row_count = file.overlay.row_count.max(args.get("rowCount").and_then(Value::as_u64).unwrap_or(0) as usize);
                file.overlay.col_count = file.overlay.col_count.max(args.get("colCount").and_then(Value::as_u64).unwrap_or(0) as usize);
                file.overlay.version = args.get("version").and_then(Value::as_str).unwrap_or("").to_owned();
                file.saved = None;
                file.view = None;
                Ok(json!({ "ok": true, "rowCount": file.row_count(), "colCount": file.col_count() }))
            }
            "docs_csv_save_chunk" => {
                if need(file) {
                    return Ok(json!({ "needJournal": true }));
                }
                let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
                let (text, done, total) = file.save_chunk(offset)?;
                // The saved file's hash, for the layout's `csvSha256`.
                let sha256 = if done && args.get("wantSha") == Some(&Value::Bool(true)) {
                    file.saved.as_ref().map(|(_, bytes)| hex::encode(<sha2::Sha256 as sha2::Digest>::digest(bytes)))
                } else {
                    None
                };
                Ok(json!({ "text": text, "done": done, "next": offset + text.len(), "total": total, "sha256": sha256 }))
            }
            "docs_csv_structure_chunk" => {
                let edit = serde_json::from_value(args["edit"].clone())
                    .map_err(|_| "invalid_argument: CSV structure operation")?;
                let base = args["baseSha"].as_str().ok_or("invalid_argument: CSV structure base hash")?;
                let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
                let (text, done, _) = file.structure_chunk(edit, base, offset)?;
                let sha256 = if done {
                    file.saved.as_ref().map(|(_, bytes)| hex::encode(<sha2::Sha256 as sha2::Digest>::digest(bytes)))
                } else {
                    None
                };
                Ok(json!({ "text": text, "done": done, "next": offset + text.len(), "sha256": sha256 }))
            }
            "docs_csv_check_journal" => {
                // The journal was written against another file stamp.
                if need(file) {
                    return Ok(json!({ "needJournal": true }));
                }
                Ok(json!({ "matches": file.overlay_matches_file()? }))
            }
            "docs_csv_export_chunk" => {
                if need(file) {
                    return Ok(json!({ "needJournal": true }));
                }
                let offset = args["offset"].as_u64().unwrap_or(0) as usize;
                file.export_chunk(offset, args["revision"].as_str())
            }
            "docs_csv_export" => {
                // The whole patched text, for Export CSV (bounded by the frame).
                if need(file) {
                    return Ok(json!({ "needJournal": true }));
                }
                let bytes = file.patched()?;
                if bytes.len() > MAX_CHUNK_BYTES {
                    return Err("too_large: Export is available for CSV files up to 3 MB for now".into());
                }
                Ok(json!({ "csv": String::from_utf8_lossy(&bytes) }))
            }
            other => Err(format!("parse_error: unsupported CSV operation {other}")),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str, bytes: &[u8]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("csv-window-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    fn overlay(version: &str, edits: Value) -> Overlay {
        Overlay::from_json(&json!({ "version": version, "edits": edits })).unwrap()
    }

    #[test]
    fn index_handles_quoted_newlines_crlf_bom_and_no_trailing_newline() {
        let index = build_index(b"\xEF\xBB\xBFa,b\r\n\"x\r\ny\",2\r\n3,4,5");
        assert_eq!(index.starts, vec![0, 8, 18]);
        assert!(index.bom);
        assert_eq!((index.rows(), index.cols, index.crlf, index.trailing_newline, index.utf8), (3, 3, true, false, true));
        assert_eq!(build_index(b"").rows(), 0);
        assert_eq!(build_index(b"a\n").rows(), 1);
        assert!(!build_index(b"a,\xff\n").utf8);
    }

    #[test]
    fn structural_edits_preserve_quoted_fields_bom_and_newline_policy() {
        let input = b"\xEF\xBB\xBFa,b,c\r\n\"x,y\",\"m\r\nn\",3\r\n4,\"quote\"\"here\",6";
        let index = build_index(input);
        let edit = |op, at, count| reshape(input, &index, StructureEdit { op, at, count }).unwrap();
        assert_eq!(edit(StructureOp::InsertRows, 1, 1),
            b"\xEF\xBB\xBFa,b,c\r\n\"\"\r\n\"x,y\",\"m\r\nn\",3\r\n4,\"quote\"\"here\",6");
        assert_eq!(edit(StructureOp::DeleteRows, 0, 1),
            b"\xEF\xBB\xBF\"x,y\",\"m\r\nn\",3\r\n4,\"quote\"\"here\",6");
        assert_eq!(edit(StructureOp::InsertCols, 1, 1),
            b"\xEF\xBB\xBFa,,b,c\r\n\"x,y\",,\"m\r\nn\",3\r\n4,,\"quote\"\"here\",6");
        assert_eq!(edit(StructureOp::DeleteCols, 1, 1),
            b"\xEF\xBB\xBFa,c\r\n\"x,y\",3\r\n4,6");
    }

    #[test]
    fn structure_materializes_virtual_space_without_widening_every_row() {
        let input = b"a,b\r\n1\r\n";
        let index = build_index(input);
        let append_col = StructureEdit { op: StructureOp::InsertCols, at: 26, count: 1 };
        let output = reshape(input, &index, append_col).unwrap();
        let updated = build_index(&output);
        assert_eq!((updated.rows(), updated.cols), (2, 27));
        assert!(output.ends_with(b"\r\n1\r\n"));
        let append_row = StructureEdit { op: StructureOp::InsertRows, at: 100, count: 1 };
        assert_eq!(build_index(&reshape(input, &index, append_row).unwrap()).rows(), 101);
        assert!(reshape(input, &index, StructureEdit { at: 101, ..append_row }).is_err());
        assert!(reshape(input, &index, StructureEdit { count: 0, ..append_row }).is_err());
        let remove_all = StructureEdit { op: StructureOp::DeleteRows, at: 0, count: 2 };
        assert!(reshape(input, &index, remove_all).unwrap().is_empty());
        assert_eq!(build_index(BOM).rows(), 0);
        let empty_insert = StructureEdit { op: StructureOp::InsertCols, at: 0, count: 1 };
        let empty = reshape(b"", &build_index(b""), empty_insert).unwrap();
        assert_eq!(build_index(&empty).cols, 1);
    }

    #[test]
    fn a_physical_blank_record_does_not_move_later_cells_in_a_window() {
        let path = temp("a.csv", b"A,B\r\n\r\n\"multi\r\nline\",test\r\ntail\r\n");
        let mut file = OpenFile::open(&path).unwrap();
        let rows = file.window(0, 10).unwrap();
        assert_eq!(rows.iter().map(|row| row["rowIndex"].as_u64().unwrap()).collect::<Vec<_>>(), [0, 2, 3]);
        assert_eq!(rows[1]["cells"]["A"]["raw"], "multi\r\nline");
        assert_eq!(rows[2]["cells"]["A"]["raw"], "tail");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_structure_chunk_rejects_a_changed_base_and_never_modifies_the_file() {
        let input = b"one,2\ntwo,3\n";
        let path = temp("a.csv", input);
        let base_sha = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(input));
        let edit = json!({ "op": "delete_rows", "at": 0, "count": 1 });
        let output = dispatch(&path, "docs_csv_structure_chunk", &json!({ "edit": edit, "baseSha": base_sha })).unwrap();
        assert_eq!(output["text"], "two,3\n");
        assert_eq!(output["done"], true);
        assert_eq!(std::fs::read(&path).unwrap(), input);
        std::fs::write(&path, b"other content\n").unwrap();
        assert!(dispatch(&path, "docs_csv_structure_chunk", &json!({ "edit": edit, "baseSha": base_sha }))
            .unwrap_err().contains("csv_changed_on_disk"));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn windows_formulas_and_overlay() {
        let path = temp("a.csv", b"n,v\none,1\ntwo,2\nsum,=SUM(B2:B3)\n");
        let mut file = OpenFile::open(&path).unwrap();
        let rows = file.window(0, 10).unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[3]["cells"]["B"]["display"], "3");
        file.overlay = overlay("1", json!([[1, 1, "10"], [5, 0, "new"]]));
        let rows = file.window(1, 10).unwrap();
        assert_eq!(rows[0]["cells"]["B"]["raw"], "10");
        assert_eq!(rows[2]["cells"]["B"]["display"], "12", "formula sees the overlay");
        assert_eq!(file.row_count(), 6);
        assert_eq!(rows.last().unwrap()["rowIndex"], 5);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn sparse_reads_keep_formulas_and_pending_edits_as_raw_values() {
        let path = temp("history.csv", b"A,B\r\n1,=A2+1\r\n3,4\r\n");
        let _ = dispatch(&path, "docs_csv_load_journal", &json!({
            "journal": { "version": "pending", "edits": [[2, 0, "pending value"]] }
        })).unwrap();
        let coordinates = json!([[1, 1], [2, 0], [2, 1], [99, 0]]);
        let values = dispatch(&path, "docs_csv_get_cells", &json!({
            "journalVersion": "pending", "coordinates": coordinates
        })).unwrap();
        assert_eq!(values["values"], json!(["=A2+1", "pending value", "4", ""]));
    }

    #[test]
    fn window_respects_the_cell_cap() {
        let mut csv = String::new();
        for _ in 0..10 {
            csv.push_str(&vec!["x"; 10_000].join(","));
            csv.push('\n');
        }
        let path = temp("w.csv", csv.as_bytes());
        let mut file = OpenFile::open(&path).unwrap();
        assert_eq!(file.window(0, 500).unwrap().len(), MAX_WINDOW_CELLS / 10_000);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn patched_changes_only_edited_rows_and_keeps_crlf() {
        let original = b"id,note\r\n1,\"a, b\"\r\n2,  spaced  \r\n3,x\r\n";
        let path = temp("p.csv", original);
        let mut file = OpenFile::open(&path).unwrap();
        file.overlay = overlay("1", json!([[2, 1, "edited, with comma"]]));
        let out = file.patched().unwrap();
        assert_eq!(out, b"id,note\r\n1,\"a, b\"\r\n2,\"edited, with comma\"\r\n3,x\r\n".to_vec());
        // Appending rows and a cell past the row's end.
        file.overlay = overlay("2", json!([[4, 2, "z"], [0, 0, "ID"]]));
        let out = file.patched().unwrap();
        assert_eq!(out, b"ID,note\r\n1,\"a, b\"\r\n2,  spaced  \r\n3,x\r\n,,z\r\n".to_vec());
        // No edits: byte-identical.
        file.overlay = overlay("3", json!([]));
        assert_eq!(file.patched().unwrap(), original.to_vec());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn bom_is_hidden_in_cells_and_kept_on_save() {
        let path = temp("bom.csv", b"\xEF\xBB\xBFa,b\n1,2\n");
        let mut file = OpenFile::open(&path).unwrap();
        assert_eq!(file.window(0, 1).unwrap()[0]["cells"]["A"]["raw"], "a");
        file.overlay = overlay("1", json!([[0, 0, "A"]]));
        assert_eq!(file.patched().unwrap(), b"\xEF\xBB\xBFA,b\n1,2\n".to_vec());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn patched_without_trailing_newline() {
        let path = temp("t.csv", b"a,b\n1,2");
        let mut file = OpenFile::open(&path).unwrap();
        file.overlay = overlay("1", json!([[1, 0, "9"]]));
        assert_eq!(file.patched().unwrap(), b"a,b\n9,2".to_vec());
        file.overlay = overlay("2", json!([[2, 0, "new"]]));
        assert_eq!(file.patched().unwrap(), b"a,b\n1,2\nnew".to_vec());
        let empty = temp("e.csv", b"");
        let mut file = OpenFile::open(&empty).unwrap();
        file.overlay = overlay("1", json!([[0, 1, "q"]]));
        assert_eq!(file.patched().unwrap(), b",q\n".to_vec());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
        let _ = std::fs::remove_dir_all(empty.parent().unwrap());
    }

    #[test]
    fn export_packets_fill_the_native_write_budget_without_splitting_utf8() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("large.csv");
        let plain = format!("{}界,ready\r\n{}", "a".repeat(EXPORT_CHUNK_BYTES - 2), "9,more\r\n".repeat(450_000));
        std::fs::write(&path, &plain).unwrap();
        let mut file = OpenFile::open(&path).unwrap();
        let mut offset = 0;
        let mut revision: Option<String> = None;
        let mut output = String::new();
        loop {
            let packet = file.export_chunk(offset, revision.as_deref()).unwrap();
            let text = packet["text"].as_str().unwrap();
            assert!(text.len() <= EXPORT_CHUNK_BYTES);
            assert_eq!(packet["next"].as_u64().unwrap() as usize, offset + text.len());
            if offset == 0 {
                assert_eq!(text.len(), EXPORT_CHUNK_BYTES - 2);
                revision = Some(packet["revision"].as_str().unwrap().to_owned());
            }
            output.push_str(text);
            offset += text.len();
            if packet["done"] == true { break; }
        }
        assert_eq!(output, plain);
        assert_eq!(std::fs::read_to_string(path).unwrap(), plain);
    }

    #[test]
    fn export_packets_refuse_a_different_file_revision() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("changed.csv");
        std::fs::write(&path, "first,record\r\n").unwrap();
        let first = OpenFile::open(&path).unwrap().export_chunk(0, None).unwrap();
        std::fs::write(&path, "changed,record\r\nsecond,record\r\n").unwrap();
        let next = OpenFile::open(&path).unwrap().export_chunk(4, first["revision"].as_str()).unwrap_err();
        assert!(next.contains("csv_changed_on_disk"));
    }

    #[test]
    fn save_chunks_cover_the_file_and_respect_utf8() {
        let mut csv = String::new();
        while csv.len() < MAX_CHUNK_BYTES * 2 + 100 {
            csv.push_str("한글,é,x\n");
        }
        let path = temp("u.csv", csv.as_bytes());
        let mut file = OpenFile::open(&path).unwrap();
        let mut offset = 0;
        let mut joined = String::new();
        loop {
            let (text, done, total) = file.save_chunk(offset).unwrap();
            assert!(text.len() <= MAX_CHUNK_BYTES);
            offset += text.len();
            joined.push_str(&text);
            assert_eq!(total, csv.len());
            if done {
                break;
            }
        }
        assert_eq!(joined, csv);
        let bad = temp("b.csv", b"a,\xff\n");
        let mut file = OpenFile::open(&bad).unwrap();
        assert!(file.save_chunk(0).unwrap_err().starts_with("read_only"));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
        let _ = std::fs::remove_dir_all(bad.parent().unwrap());
    }

    #[test]
    fn imports_an_old_layout_file_read_only() {
        use rusqlite::Connection;
        let dir = std::env::temp_dir().join(format!("csv-layout-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("B.csv.layout.sqlite");
        {
            let conn = Connection::open(&path).unwrap();
            super::super::store::init_schema(&conn).unwrap();
            conn.execute_batch(
                "INSERT INTO _sheets (id, name, sort_order, col_count, row_count, created_at, updated_at) VALUES ('s', 'B', 0, 26, 100, 1, 1);
                 INSERT INTO _col_widths VALUES ('s', 1, 140);
                 INSERT INTO _cell_styles VALUES ('s', 0, 2, '{\"bold\":true}');
                 INSERT INTO _views (id, sheet_id, name, config_json, sort_order, created_at, updated_at) VALUES ('v1', 's', 'Mine', '{}', 0, 1, 1);
                 INSERT INTO _history (sheet_id, action_type, undo_data, redo_data, created_at) VALUES ('s', 'x', '{}', '{}', 1);",
            )
            .unwrap();
        }
        let before = std::fs::read(&path).unwrap();
        let layout = import_layout(&path).unwrap();
        assert_eq!(layout["colWidths"]["1"], 140);
        assert_eq!(layout["cellStyles"]["0:2"]["bold"], true);
        assert_eq!(layout["views"][0]["name"], "Mine");
        assert!(layout.get("history").is_none(), "undo history is not imported");
        assert_eq!(std::fs::read(&path).unwrap(), before, "the old file is not changed");
        let names: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names.len(), 1, "no -wal/-shm/-journal next to it: {names:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dispatch_journal_versions_and_reindex_on_change() {
        let path = temp("d.csv", b"a\n1\n");
        let open = dispatch(&path, "docs_csv_open", &json!({ "journalVersion": "" })).unwrap();
        assert_eq!((open["rowCount"].clone(), open["colCount"].clone()), (json!(2), json!(1)));
        assert_eq!(dispatch(&path, "docs_csv_rows", &json!({ "journalVersion": "v1" })).unwrap()["needJournal"], true);
        dispatch(&path, "docs_csv_load_journal", &json!({ "journal": { "version": "v1", "edits": [[1, 0, "x"]] } })).unwrap();
        let rows = dispatch(&path, "docs_csv_rows", &json!({ "journalVersion": "v1" })).unwrap();
        assert_eq!(rows["rows"][1]["cells"]["A"]["raw"], "x");
        let set = dispatch(&path, "docs_csv_set", &json!({ "baseVersion": "v1", "version": "v2", "edits": [[2, 0, "y"]] })).unwrap();
        assert_eq!(set["rowCount"], 3);
        assert_eq!(dispatch(&path, "docs_csv_set", &json!({ "baseVersion": "v1", "version": "v3", "edits": [] })).unwrap()["needJournal"], true);
        let chunk = dispatch(&path, "docs_csv_save_chunk", &json!({ "journalVersion": "v2", "offset": 0 })).unwrap();
        assert_eq!((chunk["text"].as_str(), chunk["done"].clone()), (Some("a\nx\ny\n"), json!(true)));
        // A changed file drops the overlay: the method must send its journal again.
        std::thread::sleep(std::time::Duration::from_millis(5));
        std::fs::write(&path, "a\nx\ny\n").unwrap();
        assert_eq!(dispatch(&path, "docs_csv_rows", &json!({ "journalVersion": "v2" })).unwrap()["needJournal"], true);
        dispatch(&path, "docs_csv_load_journal", &json!({ "journal": { "version": "v2", "edits": [[1, 0, "x"], [2, 0, "y"]] } })).unwrap();
        assert_eq!(dispatch(&path, "docs_csv_check_journal", &json!({ "journalVersion": "v2" })).unwrap()["matches"], true);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
