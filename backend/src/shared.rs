//! The Node shared realm: `ctx.invoke(cmd, args)` through the `core.invoke`
//! command bridge (desktop-design.md §23.1), and the `node:path` helpers the
//! shared code used on absolute paths.
//!
//! On Node, `listEntries`, `readFile`, `writeFile` and `initResource` branched
//! on the realm (`surfaces.includes("sdk.localFs.resourceRoot")`); every other
//! file, clipboard, change-notice, docs-engine and docx method always called
//! `cmd_*`. Only those four are in `browserIsolatedMethods`, so the others
//! always ran shared on Node and run shared here.

use rp_applet_guest::{Ctx, MethodError, Realm};
use serde_json::{json, Map, Value};

use crate::root::R;

/// The Node shared realm (no `sdk.localFs.resourceRoot` surface).
pub fn is_shared(ctx: &Ctx) -> bool {
    ctx.realm() == Realm::Shared
}

/// `ctx.invoke(cmd, args)`.
pub fn invoke(ctx: &Ctx, cmd: &str, args: Value) -> R {
    Ok(ctx.op("core.invoke", json!({ "cmd": cmd, "args": args }))?)
}

/// The keys the method's Zod `params` schema declared, in schema order (Zod
/// dropped every other key before `run`).
pub fn pick(params: &Value, keys: &[&str]) -> Value {
    let mut out = Map::new();
    for key in keys {
        if let Some(value) = params.get(*key) {
            out.insert((*key).to_owned(), value.clone());
        }
    }
    Value::Object(out)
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
        assert_eq!(pick(&json!({ "b": 1, "a": 2, "z": 3 }), &["a", "b", "c"]), json!({ "a": 2, "b": 1 }));
    }
}
