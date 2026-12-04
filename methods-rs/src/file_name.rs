//! The one file-name rule of Docs (Obsidian design Step 1b; research §10.2), the engine side of
//! `shared/docs-editor/lib/file-name.ts`. Both run the same vectors
//! (`shared/docs-editor/lib/file-name-vectors.json`), so the UI and an agent or script get the
//! same refusal. Checks run in this order and the first failure wins: empty, dot_name,
//! forbidden_char, link_char, leading_dot, trailing_dot_or_space, reserved, too_long.
//! link_char and leading_dot apply only to the kinds with a hidden extension (markdown, sheet,
//! canvas); the OS rules apply to every entry, folders included.
use rp_applet_guest::MethodError;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Markdown,
    Sheet,
    Canvas,
    Other,
    Folder,
}

impl Kind {
    pub fn of(name: &str, is_folder: bool) -> Self {
        if is_folder {
            return Kind::Folder;
        }
        let lower = name.to_lowercase();
        if lower.ends_with(".md") {
            Kind::Markdown
        } else if lower.ends_with(".csv") {
            Kind::Sheet
        } else if lower.ends_with(".rpcanvas") {
            Kind::Canvas
        } else {
            Kind::Other
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Kind::Markdown => ".md",
            Kind::Sheet => ".csv",
            Kind::Canvas => ".rpcanvas",
            Kind::Other | Kind::Folder => "",
        }
    }

    fn hides_extension(self) -> bool {
        !self.extension().is_empty()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub code: &'static str,
    pub detail: Option<String>,
}

const MAX_NAME_BYTES: usize = 255;
const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "COM¹", "COM²",
    "COM³", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "LPT¹", "LPT²", "LPT³",
];

fn is_forbidden(c: char) -> bool {
    matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c <= '\u{1F}' || c == '\u{7F}'
}

fn is_link_breaking(c: char) -> bool {
    matches!(c, '[' | ']' | '#' | '^')
}

/// `name` is the full entry name with its extension.
pub fn check(name: &str, kind: Kind) -> Option<Problem> {
    let extension = kind.extension();
    let stem = if !extension.is_empty() && name.to_lowercase().ends_with(extension) {
        // The extension is ASCII, so its byte length is also the byte length of the matched tail.
        &name[..name.len() - extension.len()]
    } else {
        name
    };
    let problem = |code: &'static str, detail: Option<String>| Some(Problem { code, detail });
    if stem.is_empty() || name.is_empty() {
        return problem("empty", None);
    }
    if name == "." || name == ".." {
        return problem("dot_name", None);
    }
    if let Some(c) = name.chars().find(|c| is_forbidden(*c)) {
        return problem("forbidden_char", Some(c.to_string()));
    }
    if kind.hides_extension() {
        if let Some(c) = name.chars().find(|c| is_link_breaking(*c)) {
            return problem("link_char", Some(c.to_string()));
        }
        if stem.starts_with('.') {
            return problem("leading_dot", None);
        }
    }
    if stem.ends_with('.') || stem.ends_with(' ') {
        return problem("trailing_dot_or_space", None);
    }
    let first = name.split('.').next().unwrap_or("").to_uppercase();
    if RESERVED.contains(&first.as_str()) {
        return problem("reserved", Some(first));
    }
    if name.len() > MAX_NAME_BYTES {
        return problem("too_long", None);
    }
    None
}

/// The refusal an agent or script gets from `rename`, `createFile`, `createFolder` and `createDocument`.
pub fn refuse(problem: &Problem) -> MethodError {
    let detail = problem.detail.as_deref().map(|d| format!(" ({})", d.escape_debug())).unwrap_or_default();
    MethodError::invalid(format!("That file name can't be used: {}{detail}.", problem.code))
}

/// The last component of a path, split on `/` or `\`.
pub fn last_component(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// Checks the last component of `path` and returns the refusal, if any.
pub fn check_path(path: &str, is_folder: bool) -> Result<(), MethodError> {
    let name = last_component(path);
    match check(name, Kind::of(name, is_folder)) {
        Some(problem) => Err(refuse(&problem)),
        None => Ok(()),
    }
}

// ── Portable names (doc 94 section 3.3, rule N2) ─────────────────────────────
// A name that enters Docs from outside is changed to the form the sync Mirror
// would give it (`lib/file-name.ts::portableName`, same vectors).

fn is_portable_refused(c: char) -> bool {
    matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c <= '\u{1F}'
}

fn is_portable_reserved(base: &str) -> bool {
    let upper = base.trim_end_matches(' ').to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| {
            upper.strip_prefix(prefix).is_some_and(|rest| matches!(rest, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"))
        })
}

fn cut_to_bytes(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(dot) if dot > 0 => (&name[..dot], &name[dot..]),
        _ => (name, ""),
    }
}

fn fit_name(stem: &str, suffix: &str, extension: &str) -> String {
    let fixed = suffix.len() + extension.len();
    if fixed >= MAX_NAME_BYTES {
        return cut_to_bytes(&format!("{stem}{suffix}{extension}"), MAX_NAME_BYTES).to_owned();
    }
    format!("{}{suffix}{extension}", cut_to_bytes(stem, MAX_NAME_BYTES - fixed))
}

/// The portable form of one path component (the Mirror's `portable_component`).
pub fn portable_name(component: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let composed: String = component.nfc().map(|c| if is_portable_refused(c) { '_' } else { c }).collect();
    let mut name = composed.trim_end_matches([' ', '.']).to_owned();
    if name.is_empty() {
        return "_".to_owned();
    }
    let base_len = name.find('.').unwrap_or(name.len());
    if is_portable_reserved(&name[..base_len]) {
        name.insert(base_len, '_');
    }
    if name.len() > MAX_NAME_BYTES {
        let (stem, extension) = split_extension(&name);
        let fitted = fit_name(stem, "", extension);
        let trimmed = fitted.trim_end_matches([' ', '.']);
        name = if trimmed.is_empty() { "_".to_owned() } else { trimmed.to_owned() };
    }
    name
}

/// `name` with ` (n)` before its extension, kept within 255 bytes.
pub fn numbered_name(name: &str, n: u32) -> String {
    let (stem, extension) = split_extension(name);
    fit_name(stem, &format!(" ({n})"), extension)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn kind(name: &str) -> Kind {
        match name {
            "markdown" => Kind::Markdown,
            "sheet" => Kind::Sheet,
            "canvas" => Kind::Canvas,
            "folder" => Kind::Folder,
            _ => Kind::Other,
        }
    }

    /// The same vectors the TypeScript rule runs (lib/file-name.test.ts).
    #[test]
    fn the_shared_vectors_hold() {
        let vectors: Value = serde_json::from_str(include_str!("../../../../shared/docs-editor/lib/file-name-vectors.json")).unwrap();
        let cases = vectors["cases"].as_array().unwrap();
        assert!(cases.len() > 100);
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let problem = check(name, kind(case["kind"].as_str().unwrap()));
            let label = format!("{:?} ({})", name.chars().take(20).collect::<String>(), case["kind"]);
            if case["ok"].as_bool() == Some(true) {
                assert_eq!(problem, None, "{label}");
            } else {
                let problem = problem.unwrap_or_else(|| panic!("{label} should be refused"));
                assert_eq!(Some(problem.code), case["code"].as_str(), "{label}");
                if let Some(char) = case["char"].as_str() {
                    assert_eq!(problem.detail.as_deref(), Some(char), "{label}");
                }
            }
        }
    }

    /// The engine methods refuse before any host call, so an agent cannot create a name the UI refuses.
    #[test]
    fn rename_and_create_refuse_before_any_host_call() {
        use rp_applet_guest::testing::{set_op_handler, set_realm};
        use rp_applet_guest::{Ctx, Realm};
        use serde_json::json;
        set_realm(Realm::Shared);
        set_op_handler(|op, _| panic!("no host call expected, got {op}"));
        let ctx = Ctx { applet_id: crate::root::APPLET_ID.to_owned(), resource_id: Some("R1".to_owned()) };
        let renamed = crate::files::rename(&ctx, json!({"oldPath":"/d/a.md","newPath":"/d/a:b.md","basePath":"/d"}));
        assert_eq!(renamed.unwrap_err().message, "That file name can't be used: forbidden_char (:).");
        let file = crate::files::create_file(&ctx, json!({"path":"/d/CON.md","basePath":"/d"}));
        assert_eq!(file.unwrap_err().message, "That file name can't be used: reserved (CON).");
        let folder = crate::files::create_folder(&ctx, json!({"path":"/d/Notes.","basePath":"/d"}));
        assert_eq!(folder.unwrap_err().message, "That file name can't be used: trailing_dot_or_space.");
        let document = crate::new_document::create(&ctx, json!({"path":"/d/Plan#1.md","basePath":"/d","kind":"Markdown"}));
        assert_eq!(document.unwrap_err().message, "That file name can't be used: link_char (#).");
    }

    #[test]
    fn paths_are_checked_by_their_last_component() {
        assert!(check_path("/docs/Notes/Plan.md", false).is_ok());
        assert!(check_path("C:\\docs\\Plan.md", false).is_ok());
        assert!(check_path("/docs/Notes/a:b.md", false).is_err());
        assert!(check_path("/docs/CON", true).is_err());
        assert_eq!(check_path("/docs/a#b.md", false).unwrap_err().message, "That file name can't be used: link_char (#).");
    }
    /// The portable vectors the TypeScript rule and the Mirror share.
    #[test]
    fn the_portable_vectors_hold() {
        let vectors: Value = serde_json::from_str(include_str!("../../../../shared/docs-editor/lib/portable-name-vectors.json")).unwrap();
        for case in vectors["cases"].as_array().unwrap() {
            let (input, output) = (case[0].as_str().unwrap(), case[1].as_str().unwrap());
            assert_eq!(portable_name(input), output, "{:?}", input.chars().take(20).collect::<String>());
            assert_eq!(portable_name(output), output);
        }
        let long = numbered_name(&format!("{}.md", "x".repeat(252)), 2);
        assert_eq!(long, format!("{} (2).md", "x".repeat(248)));
        assert_eq!(numbered_name("Budget_ 2026_.md", 2), "Budget_ 2026_ (2).md");
    }

}
