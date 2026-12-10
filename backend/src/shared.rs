//! Files by absolute path under a `basePath` (the Docs folder), over the Resource's
//! `docs-root` rows, and the `node:path` helpers the module uses on absolute paths.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::json;

use crate::root::R;

/// A file's bytes as base64, by absolute path under `base`.
pub fn read_base64(ctx: &Ctx, path: &str, base: &str) -> R {
    crate::root::Root::open(ctx)?.call("readBinaryBase64", &crate::root::root_relative(base, path)?, json!({}))
}

/// Replace a file with base64 bytes, by absolute path under `base`.
pub fn write_base64(ctx: &Ctx, path: &str, base: &str, encoded: &str) -> Result<(), MethodError> {
    crate::root::Root::open(ctx)?.call("writeBinary", &crate::root::root_relative(base, path)?, json!({ "dataBase64": encoded, "overwrite": true }))?;
    Ok(())
}

/// A read lease on a file, by absolute path under `base` (for rows that take `leaseId`).
pub fn read_lease(ctx: &Ctx, path: &str, base: &str) -> R {
    let lease = crate::root::Root::open(ctx)?.call("leaseFile", &crate::root::root_relative(base, path)?, json!({ "access": "read" }))?;
    Ok(lease["leaseId"].clone())
}

/// A project's folder (`projects.list`), or `None`.
pub fn project_folder(ctx: &Ctx, project_id: &str) -> Option<String> {
    let projects = ctx.op("projects.list", json!({})).ok()?;
    projects.as_array()?.iter().find(|p| p["id"].as_str() == Some(project_id))?["folderPath"].as_str().map(str::to_owned)
}


/// A failed `config.returns.parse(result)` of `defineMethod`.
pub fn invalid_returns() -> MethodError {
    MethodError::coded("METHOD_VALIDATION_FAILED", "Validation failed for returns")
}

/// An absolute local path split as `node:path` resolves it: `/`-rooted POSIX,
/// or a Windows drive path (`\` or `/` separators).
#[derive(Clone, Debug, PartialEq)]
pub struct AbsPath {
    drive: Option<String>,
    parts: Vec<String>,
}

impl AbsPath {
    /// `path.resolve(p)` of an absolute path; `None` when `p` is relative.
    pub fn parse(path: &str) -> Option<Self> {
        let (drive, rest, separators): (Option<String>, &str, &[char]) = if path.starts_with('/') {
            (None, path, &['/'])
        } else if path.len() >= 3 && path.as_bytes()[0].is_ascii_alphabetic() && path.as_bytes()[1] == b':' && matches!(path.as_bytes()[2], b'/' | b'\\') {
            (Some(path[..2].to_uppercase()), &path[2..], &['/', '\\'])
        } else {
            return None;
        };
        let mut parts: Vec<String> = Vec::new();
        for part in rest.split(separators) {
            match part {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                other => parts.push(other.to_owned()),
            }
        }
        Some(Self { drive, parts })
    }

    pub fn separator(&self) -> char {
        if self.drive.is_some() { '\\' } else { '/' }
    }

    /// `path.join(self, name)`, resolved.
    pub fn join(&self, name: &str) -> Self {
        let text = format!("{}{}{name}", self.render(), self.separator());
        Self::parse(&text).unwrap_or_else(|| self.clone())
    }

    /// `isWithin(self, child)`: equal, or below.
    pub fn contains(&self, child: &Self) -> bool {
        self.drive == child.drive && child.parts.len() >= self.parts.len() && self.parts.iter().zip(&child.parts).all(|(a, b)| a == b)
    }

    pub fn render(&self) -> String {
        let sep = self.separator();
        let body = self.parts.join(&sep.to_string());
        match &self.drive {
            Some(drive) => format!("{drive}{sep}{body}"),
            None => format!("/{body}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_resolve_like_node_path() {
        assert_eq!(AbsPath::parse("/p/docs/").unwrap().render(), "/p/docs");
        assert_eq!(AbsPath::parse("/p/./docs/../x").unwrap().render(), "/p/x");
        assert_eq!(AbsPath::parse("/..").unwrap().render(), "/");
        assert_eq!(AbsPath::parse("/").unwrap().join("a.md").render(), "/a.md");
        assert_eq!(AbsPath::parse("c:\\p\\d").unwrap().join("x").render(), "C:\\p\\d\\x");
        assert!(AbsPath::parse("rel/x").is_none());
        let root = AbsPath::parse("/p/docs").unwrap();
        assert!(root.contains(&root.join("a/b")));
        assert!(root.contains(&root));
        assert!(!root.contains(&AbsPath::parse("/p/docsx").unwrap()));
        assert!(!root.contains(&root.join("../x")));
    }
}

/// Tests: answer the `docs-root` rows with a fake written for the former file commands
/// (`core.invoke` + `cmd_fs_*` on absolute paths under `base`), so the fakes keep their world.
#[cfg(test)]
pub fn via_commands(
    base: &'static str,
    mut inner: impl FnMut(&str, &serde_json::Value) -> Result<serde_json::Value, (String, String)> + 'static,
) -> impl FnMut(&str, &serde_json::Value) -> Result<serde_json::Value, (String, String)> + 'static {
    use serde_json::Value;
    let abs = move |rel: &str| if rel.is_empty() { base.to_owned() } else { format!("{base}/{rel}") };
    let rel_of = move |p: &str| p.strip_prefix(base).map(|r| r.trim_start_matches('/').to_owned()).unwrap_or_else(|| p.to_owned());
    move |op, params| {
        let Some(row) = op.strip_prefix("localFs.resourceRoot.") else {
            return match op {
                "localFs.openResourceRoot" => Ok(json!({ "rootGrantId": "g" })),
                _ => inner(op, params),
            };
        };
        let path = abs(params["path"].as_str().unwrap_or_default());
        let mut cmd = |name: &str, args: Value| inner("core.invoke", &json!({ "cmd": name, "args": args }));
        match row {
            "listEntries" => {
                let listed = cmd("cmd_fs_list_entries", json!({ "path": path, "basePath": base, "depth": 1 }))?;
                Ok(Value::Array(listed.as_array().cloned().unwrap_or_default().into_iter().map(|mut e| {
                    if e["type"] == "folder" { e["type"] = json!("directory"); }
                    e
                }).collect()))
            }
            "readText" => Ok(cmd("cmd_fs_read_file", json!({ "path": path, "basePath": base }))?["content"].clone()),
            "readBinaryBase64" => cmd("cmd_fs_read_file_base64", json!({ "path": path, "basePath": base })),
            "writeBinary" => cmd("cmd_fs_write_file_base64", json!({ "path": path, "basePath": base, "base64": params["dataBase64"] })),
            "writeText" => cmd("cmd_fs_write_file", json!({ "path": path, "basePath": base, "content": params["content"] })),
            "stat" => cmd("cmd_fs_stat", json!({ "path": path, "basePath": base })),
            "mkdir" => cmd("cmd_fs_create_folder", json!({ "path": path, "basePath": base })),
            "delete" => cmd("cmd_fs_delete", json!({ "path": path, "basePath": base })),
            "rename" => cmd("cmd_fs_rename", json!({ "oldPath": path, "newPath": abs(params["to"].as_str().unwrap_or_default()), "basePath": base })),
            "leaseFile" => Ok(json!({ "leaseId": format!("lease:{path}"), "path": path })),
            "copyInto" | "moveInto" => {
                let sources: Vec<String> = params["sources"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|s| abs(s)).collect();
                let name = if row == "copyInto" { "cmd_fs_copy_files" } else { "cmd_fs_move_files" };
                let created = cmd(name, json!({ "sourcePaths": sources, "destDir": path, "basePath": base }))?;
                Ok(Value::Array(created.as_array().into_iter().flatten().filter_map(Value::as_str).map(|p| json!(rel_of(p))).collect()))
            }
            _ => inner(op, params),
        }
    }
}
