//! CSV layout companions store the formatting that cell data cannot represent.
//! SQLite is the legacy format. New layouts are JSON.
use base64::{engine::general_purpose::STANDARD, Engine};
use rp_applet_guest::MethodError;
use serde_json::json;

use crate::root::Root;

pub fn companion(path: &str) -> String { format!("{path}.layout.sqlite") }

pub fn json_companion(path: &str) -> String { format!("{path}.layout.json") }

pub fn is_layout(data: &str) -> bool {
    // The SQLite signature and application id distinguish Docs layouts from other databases.
    let Some(prefix) = data.get(..96).and_then(|prefix| STANDARD.decode(prefix).ok()) else { return false; };
    prefix.starts_with(b"SQLite format 3\0") && prefix.get(68..72) == Some(&1380991820_i32.to_be_bytes()[..])
}

pub fn read_layout(root: &Root, path: &str) -> Result<Option<String>, MethodError> {
    let layout_path = companion(path);
    if !root.exists(&layout_path)? { return Ok(None); }
    let data = root.call("readBinaryBase64", &layout_path, json!({}))?;
    let bytes = data.as_str().filter(|bytes| is_layout(bytes))
        .ok_or_else(|| MethodError::new("The layout database is unreadable. Cell values are available."))?;
    Ok(Some(bytes.to_owned()))
}
