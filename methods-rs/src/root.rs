//! The `docs-root` resource root and path helpers shared by every method.
//! The selected Resource's root, granted by Core, is the authority; the
//! absolute `path` / `basePath` the view sends are only turned into
//! root-relative paths (the isolated `rootRelative` of `fs-ops.ts`).

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

pub type R = Result<Value, MethodError>;
pub const APPLET_ID: &str = "@rightplace/docs";
pub const PROFILE_ID: &str = "docs-root";

/// Above this many bytes, text is written in pieces (`Root::stream_text`). JSON escaping can
/// nearly double a request, so it stays well under the 12 MiB operation request limit.
pub const STREAM_TEXT_BYTES: usize = 5 << 20;
const STREAM_PIECE_BYTES: usize = 2 << 20;

/// `text` cut into pieces of at most `max` bytes, at character boundaries.
pub fn text_pieces(text: &str, max: usize) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let mut end = rest.len().min(max);
        while !rest.is_char_boundary(end) {
            end -= 1;
        }
        pieces.push(&rest[..end]);
        rest = &rest[end..];
    }
    pieces
}

pub struct Root<'a> {
    ctx: &'a Ctx,
    grant: String,
}

impl<'a> Root<'a> {
    pub fn open(ctx: &'a Ctx) -> Result<Self, MethodError> {
        let opened = ctx.op("localFs.openResourceRoot", json!({ "profileId": PROFILE_ID }))?;
        let grant = opened["rootGrantId"].as_str().ok_or_else(|| MethodError::new("docs root is unavailable"))?.to_owned();
        Ok(Self { ctx, grant })
    }

    pub fn call(&self, operation: &str, path: &str, extra: Value) -> R {
        let mut params = json!({ "rootGrantId": self.grant, "path": path });
        if let Value::Object(fields) = extra {
            for (key, value) in fields {
                params[key] = value;
            }
        }
        Ok(self.ctx.op(&format!("localFs.resourceRoot.{operation}"), params)?)
    }

    /// Root metadata, with an absent entry distinguished from a failed operation.
    pub fn stat_if_present(&self, path: &str) -> Result<Option<Value>, MethodError> {
        match self.ctx.op("localFs.resourceRoot.stat", json!({ "rootGrantId": self.grant, "path": path })) {
            Ok(stat) => Ok(Some(stat)),
            Err(error) if error.owner_code() == Some("not_found") => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// `root.listEntries(path, options)`: `{name, isDir}` for files and directories.
    pub fn list_entries(&self, path: &str, options: Value) -> Result<Vec<(String, bool)>, MethodError> {
        let entries = self.call("listEntries", path, json!({ "options": options }))?;
        Ok(entries
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|entry| {
                let name = entry["name"].as_str()?.to_owned();
                match entry["type"].as_str()? {
                    "file" => Some((name, false)),
                    "directory" => Some((name, true)),
                    _ => None,
                }
            })
            .collect())
    }

    pub fn read_text(&self, path: &str) -> Result<String, MethodError> {
        let text = self.call("readText", path, json!({}))?;
        match text {
            Value::String(s) => Ok(s),
            other => Ok(other.get("content").and_then(Value::as_str).unwrap_or_default().to_owned()),
        }
    }

    pub fn write_text(&self, path: &str, content: &str, overwrite: bool) -> Result<(), MethodError> {
        if content.len() > STREAM_TEXT_BYTES {
            return self.stream_text(path, content, overwrite);
        }
        self.call("writeText", path, json!({ "content": content, "overwrite": overwrite }))?;
        Ok(())
    }

    /// Text larger than one operation request (12 MiB, rp-applet-portable `max_op_payload_bytes`)
    /// is written through a Core write lease in pieces, as the CSV copy does
    /// (`csv_files::copy`); the file is replaced only by the final commit.
    fn stream_text(&self, path: &str, content: &str, overwrite: bool) -> Result<(), MethodError> {
        let lease = self.call("leaseFile", path, json!({ "access": "write" }))?;
        let opened = self.ctx.op("localFs.beginWrite", json!({ "leaseId": lease["leaseId"], "overwrite": overwrite }))?;
        let session = opened["sessionId"]
            .as_str()
            .ok_or_else(|| MethodError::new("File save could not start"))?
            .to_owned();
        let written = (|| {
            for piece in text_pieces(content, STREAM_PIECE_BYTES) {
                self.ctx.op("localFs.appendText", json!({ "sessionId": session, "content": piece }))?;
            }
            self.ctx.op("localFs.commitWrite", json!({ "sessionId": session }))?;
            Ok(())
        })();
        if written.is_err() {
            let _ = self.ctx.op("localFs.abortWrite", json!({ "sessionId": session }));
        }
        written
    }

    pub fn exists(&self, path: &str) -> Result<bool, MethodError> {
        Ok(self.call("exists", path, json!({}))?.as_bool().unwrap_or(false))
    }

}

/// Split an absolute path into normalized components; `None` if relative or
/// containing NUL.
fn components(path: &str) -> Option<Vec<String>> {
    if path.contains('\0') {
        return None;
    }
    let unified = path.replace('\\', "/");
    let absolute = unified.starts_with('/') || unified.as_bytes().get(1) == Some(&b':');
    if !absolute {
        return None;
    }
    let mut out: Vec<String> = Vec::new();
    for part in unified.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            other => out.push(other.to_owned()),
        }
    }
    Some(out)
}

/// `rootRelative(basePath, path)`: "" for the root itself.
pub fn root_relative(base_path: &str, path: &str) -> Result<String, MethodError> {
    let (Some(base), Some(target)) = (components(base_path), components(path)) else {
        return Err(MethodError::new("docs_path_must_be_absolute"));
    };
    let same_root = |a: &str, b: &str| if cfg!(windows) || a.contains(':') { a.eq_ignore_ascii_case(b) } else { a == b };
    if target.len() < base.len() || !base.iter().zip(&target).all(|(a, b)| same_root(a, b)) {
        return Err(MethodError::new("docs_path_escapes_folder"));
    }
    Ok(target[base.len()..].join("/"))
}

/// The absolute form of a root-relative path, for ids the view keys on.
pub fn absolute(base_path: &str, relative: &str) -> String {
    let separator = if base_path.contains('\\') && !base_path.contains('/') { '\\' } else { '/' };
    let base = base_path.trim_end_matches(['/', '\\']);
    if relative.is_empty() {
        return base.to_owned();
    }
    format!("{base}{separator}{}", if separator == '\\' { relative.replace('/', "\\") } else { relative.to_owned() })
}

pub fn text(params: &Value, key: &str) -> Result<String, MethodError> {
    params.get(key).and_then(Value::as_str).map(str::to_owned).ok_or_else(|| MethodError::invalid(format!("`{key}` is required")))
}

/// The root-relative path named by `path` (or `key`) under `basePath`.
pub fn relative(params: &Value, key: &str) -> Result<String, MethodError> {
    root_relative(&text(params, "basePath")?, &text(params, key)?)
}

pub fn bind(ctx: &Ctx) -> Result<String, MethodError> {
    let bound = ctx.op("session.bindCurrent", json!({}))?;
    bound["bindingRef"].as_str().map(str::to_owned).ok_or_else(|| MethodError::new("session binding is unavailable"))
}

/// JavaScript `localeCompare`-free ordering used by the TypeScript:
/// compare code points, then length.
pub fn compare_unicode(a: &str, b: &str) -> std::cmp::Ordering {
    a.chars().cmp(b.chars())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_relative_matches_fs_ops() {
        assert_eq!(root_relative("/p/docs", "/p/docs").unwrap(), "");
        assert_eq!(root_relative("/p/docs/", "/p/docs/a/b.md").unwrap(), "a/b.md");
        assert_eq!(root_relative("/p/docs", "/p/docs/a/../b.md").unwrap(), "b.md");
        assert_eq!(root_relative("/p/docs", "/p/other").unwrap_err().message, "docs_path_escapes_folder");
        assert_eq!(root_relative("p", "/p").unwrap_err().message, "docs_path_must_be_absolute");
        assert_eq!(absolute("/p/docs", "a/b.md"), "/p/docs/a/b.md");
    }
}
