//! `searchDocs` and `linkAudit`: what an agent asks about a whole Docs folder. Both read the
//! Markdown files of the selected Resource's root when they are called and keep nothing, so an
//! answer is never older than the files.

use std::collections::{BTreeMap, HashMap, HashSet};

use regex::Regex;
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};
use unicode_normalization::UnicodeNormalization;

use crate::engine::{is_word, lines, link_regex, missing, too_large, INDEX_CONTENT_MAX_BYTES};
use crate::link_resolve::Resolver;
use crate::root::{Root, R};

/// Core's listing goes at most this deep.
const DEPTH: u64 = 10;
/// Lines of one document in a search answer, so that one long document does not fill it.
const LINES_PER_DOC: usize = 10;
/// Lines of a document that has the words, but never on one line.
const SPREAD_LINES: usize = 3;
const SNIPPET_CHARS: usize = 200;

fn fold(text: &str) -> String {
    text.nfc().collect::<String>().to_lowercase()
}

struct Library {
    /// Markdown files: path under the root with `/`, and size.
    docs: Vec<(String, u64)>,
    /// Every file and folder, folded: what a link may point at.
    paths: HashSet<String>,
    names: HashSet<String>,
}

/// The files of the folder from one listing. Names with a leading dot and `node_modules` are left
/// out; templates and the `media` folder are no documents, but links may point into them.
fn library(root: &Root) -> Result<Library, MethodError> {
    fn walk(entries: &Value, is_doc_folder: bool, out: &mut Library) {
        for entry in entries.as_array().into_iter().flatten() {
            let name = entry["name"].as_str().unwrap_or_default();
            if name.is_empty() || name.starts_with('.') || name == "node_modules" {
                continue;
            }
            let path = entry["id"].as_str().unwrap_or(name).replace('\\', "/");
            out.paths.insert(fold(&path));
            out.names.insert(fold(name));
            if entry["type"] == "folder" {
                // A canvas is a folder of its own files; only the canvas itself is a target.
                if !name.to_ascii_lowercase().ends_with(".rpcanvas") {
                    walk(&entry["children"], is_doc_folder && name != "media" && name != "_templates", out);
                }
            } else if is_doc_folder && name.to_ascii_lowercase().ends_with(".md") {
                out.docs.push((path, entry["size"].as_u64().unwrap_or(0)));
            }
        }
    }
    let tree = root.call("list", "", json!({ "options": { "depth": DEPTH } }))?;
    let mut out = Library { docs: Vec::new(), paths: HashSet::new(), names: HashSet::new() };
    walk(&tree, true, &mut out);
    out.docs.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

enum Text {
    Is(String),
    TooLarge,
    Gone,
}

fn text_of(root: &Root, (path, size): &(String, u64)) -> Result<Text, MethodError> {
    if *size > INDEX_CONTENT_MAX_BYTES {
        return Ok(Text::TooLarge);
    }
    match root.read_text(path) {
        Ok(text) => Ok(Text::Is(text)),
        Err(error) if missing(&error) || error.code.as_deref() == Some("not_found") => Ok(Text::Gone),
        Err(error) if too_large(&error) => Ok(Text::TooLarge),
        Err(error) => Err(error),
    }
}

/// At most `SNIPPET_CHARS` of a line, around the character at `at`.
fn snippet(line: &str, at: usize) -> String {
    let chars: Vec<char> = line.trim().chars().collect();
    if chars.len() <= SNIPPET_CHARS {
        return chars.into_iter().collect();
    }
    let start = at.saturating_sub(SNIPPET_CHARS / 3).min(chars.len() - SNIPPET_CHARS);
    let end = start + SNIPPET_CHARS;
    let cut: String = chars[start..end].iter().collect();
    format!("{}{}{}", if start > 0 { "…" } else { "" }, cut.trim(), if end < chars.len() { "…" } else { "" })
}

/// Where the first of `words` stands in the trimmed line, in characters.
fn first_at(line: &str, words: &[String]) -> usize {
    let line = fold(line.trim());
    words.iter().filter_map(|word| line.find(word.as_str())).min().map_or(0, |byte| line[..byte].chars().count())
}

pub fn search_docs(ctx: &Ctx, params: Value) -> R {
    let words: Vec<String> = fold(params["query"].as_str().unwrap_or_default()).split_whitespace().map(str::to_owned).collect();
    let within = params["pathContains"].as_str().map(|p| fold(&p.replace('\\', "/"))).filter(|p| !p.is_empty());
    let limit = params["limit"].as_u64().unwrap_or(50).clamp(1, 200) as usize;
    if words.is_empty() && within.is_none() {
        return Err(MethodError::coded("invalid_argument", "Give query, pathContains or both."));
    }
    let root = Root::open(ctx)?;
    // By the path first, then documents with all words on one line, then those with the words apart.
    let (mut by_path, mut on_a_line, mut apart) = (Vec::new(), Vec::new(), Vec::new());
    let mut skipped = Vec::new();
    for doc in library(&root)?.docs {
        let path = fold(&doc.0);
        if within.as_ref().is_some_and(|part| !path.contains(part.as_str())) {
            continue;
        }
        let in_path = words.iter().all(|word| path.contains(word.as_str()));
        if words.is_empty() {
            by_path.push(json!({ "path": doc.0, "snippet": "" }));
            continue;
        }
        let text = match text_of(&root, &doc)? {
            Text::Is(text) => text,
            Text::Gone => continue,
            Text::TooLarge => {
                skipped.push(doc.0.clone());
                String::new()
            }
        };
        let hit = |number: usize, line: &str| json!({ "path": doc.0, "snippet": snippet(line, first_at(line, &words)), "lineNumber": number + 1 });
        if in_path {
            let first = lines(&text).find(|line| !line.trim().is_empty()).unwrap_or_default();
            by_path.push(json!({ "path": doc.0, "snippet": snippet(first, 0) }));
        }
        let (mut full, mut some) = (Vec::new(), Vec::new());
        let mut found: HashSet<&str> = words.iter().map(String::as_str).filter(|word| path.contains(word)).collect();
        for (number, line) in lines(&text).enumerate() {
            let folded = fold(line);
            let here: Vec<&str> = words.iter().map(String::as_str).filter(|word| folded.contains(word)).collect();
            if here.len() == words.len() {
                full.push(hit(number, line));
                if full.len() == LINES_PER_DOC {
                    break;
                }
            } else if here.iter().any(|word| !found.contains(word)) && some.len() < SPREAD_LINES {
                // A line that brings a word this document had not shown yet.
                some.push(hit(number, line));
            }
            found.extend(here);
        }
        if !full.is_empty() {
            on_a_line.append(&mut full);
        } else if !in_path && found.len() == words.len() {
            apart.append(&mut some);
        }
    }
    let mut matches = by_path;
    matches.append(&mut on_a_line);
    matches.append(&mut apart);
    let truncated = matches.len() > limit;
    matches.truncate(limit);
    let mut out = json!({ "ok": true, "matches": matches, "truncated": truncated });
    if !skipped.is_empty() {
        out["skipped"] = json!(skipped);
    }
    Ok(out)
}

// ── linkAudit ────────────────────────────────────────────────────────

/// The lines with code blanked out: `[[ -f x ]]` in a script is no link.
fn without_code(text: &str) -> Vec<String> {
    let mut fence: Option<String> = None;
    lines(text)
        .map(|line| {
            let start = line.trim_start();
            let mark: String = start.chars().take_while(|c| *c == '`' || *c == '~').collect();
            match &fence {
                Some(open) => {
                    if mark.len() >= open.len() && mark.starts_with(&open[..1]) && start[mark.len()..].trim().is_empty() {
                        fence = None;
                    }
                    String::new()
                }
                None if mark.len() >= 3 && !(mark.starts_with('`') && start[mark.len()..].contains('`')) => {
                    fence = Some(mark);
                    String::new()
                }
                None => blank_code_spans(line),
            }
        })
        .collect()
}

/// `a `code` b` with the code replaced by spaces. A backtick without its pair stays.
fn blank_code_spans(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(at) = rest.find('`') {
        let run = rest[at..].bytes().take_while(|b| *b == b'`').count();
        let after = &rest[at + run..];
        let close = after.match_indices('`').map(|(i, _)| i).find(|&i| {
            (i == 0 || after.as_bytes()[i - 1] != b'`') && after[i..].bytes().take_while(|b| *b == b'`').count() == run
        });
        out.push_str(&rest[..at]);
        match close {
            Some(close) => {
                out.push(' ');
                rest = &after[close + run..];
            }
            None => {
                out.push_str(&rest[at..at + run]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%').then(|| text.get(i + 1..i + 3)).flatten().and_then(|pair| u8::from_str_radix(pair, 16).ok());
        out.push(hex.unwrap_or(bytes[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_owned())
}

/// The path under the root a Markdown link `[text](href)` of `source` points at; `None` for web and
/// other addresses, a place in the same document, and anything outside the folder.
fn linked_path(source: &str, href: &str) -> Option<String> {
    let scheme = href.find(':').is_some_and(|at| href[..at].chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c)));
    let bare = href.split(['#', '?']).next().unwrap_or_default();
    if scheme || bare.is_empty() || bare.starts_with('/') {
        return None;
    }
    let mut parts: Vec<String> = source.split('/').map(str::to_owned).collect();
    parts.pop();
    for part in percent_decoded(bare).replace('\\', "/").split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other.to_owned()),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Whether a name can be looked for in text: not `a`, `01` or a date.
fn can_be_mentioned(name: &str) -> bool {
    name.chars().any(char::is_alphabetic) && name.chars().next().is_some_and(is_word) && name.chars().count() >= if name.is_ascii() { 3 } else { 2 }
}

/// The document names, by their first word, the longest first.
struct Names(HashMap<String, Vec<(String, usize)>>);

impl Names {
    fn new(titles: &[String]) -> Self {
        let mut by_word: HashMap<String, Vec<(String, usize)>> = HashMap::new();
        let mut seen = HashSet::new();
        for (doc, title) in titles.iter().enumerate() {
            let name = fold(title);
            if can_be_mentioned(&name) && seen.insert(name.clone()) {
                by_word.entry(name.chars().take_while(|c| is_word(*c)).collect()).or_default().push((name, doc));
            }
        }
        for names in by_word.values_mut() {
            names.sort_by_key(|(name, _)| std::cmp::Reverse(name.len()));
        }
        Self(by_word)
    }

    /// The documents whose whole name stands in the line.
    fn in_line(&self, line: &str) -> Vec<usize> {
        let line = fold(line);
        let mut out = Vec::new();
        let mut at = 0;
        while at < line.len() {
            let word: String = line[at..].chars().take_while(|c| is_word(*c)).collect();
            if word.is_empty() {
                at += line[at..].chars().next().map_or(1, char::len_utf8);
                continue;
            }
            let found = self.0.get(&word).and_then(|names| {
                names.iter().find(|(name, _)| line[at..].starts_with(name.as_str()) && line[at + name.len()..].chars().next().is_none_or(|c| !is_word(c)))
            });
            at += match found {
                Some((name, doc)) => {
                    if !out.contains(doc) {
                        out.push(*doc);
                    }
                    name.len()
                }
                None => word.len(),
            };
        }
        out
    }
}

fn title_of(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name[..name.len() - 3].to_owned()
}

pub fn link_audit(ctx: &Ctx, params: Value) -> R {
    let limit = params["limit"].as_u64().unwrap_or(100).clamp(1, 500) as usize;
    let root = Root::open(ctx)?;
    let library = library(&root)?;
    let rels: Vec<&str> = library.docs.iter().map(|(path, _)| path.as_str()).collect();
    let titles: Vec<String> = rels.iter().map(|path| title_of(path)).collect();
    let resolver = Resolver::new(&rels);
    let by_path: HashMap<String, usize> = rels.iter().enumerate().map(|(i, path)| (fold(path), i)).collect();
    let names = Names::new(&titles);
    let wiki = link_regex();
    let markdown = Regex::new(r#"\[[^\[\]]*\]\((?:<([^<>]+)>|([^()\s]+(?:\([^()\s]*\)[^()\s]*)*))(?:\s+(?:"[^"]*"|'[^']*'))?\)"#).unwrap();

    let mut linked_to = vec![false; rels.len()];
    let (mut broken, mut mentions, mut skipped) = (Vec::new(), Vec::new(), Vec::new());
    for (this, doc) in library.docs.iter().enumerate() {
        let text = match text_of(&root, doc)? {
            Text::Is(text) => text,
            Text::Gone => continue,
            Text::TooLarge => {
                skipped.push(doc.0.clone());
                continue;
            }
        };
        let mut links_to = HashSet::from([this]);
        let mut named: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for (number, line) in without_code(&text).iter().enumerate() {
            let mut dead = |target: &str| broken.push(json!({ "path": doc.0, "lineNumber": number + 1, "target": target }));
            for link in wiki.captures_iter(line) {
                let target = link[1].trim();
                if target.is_empty() {
                    continue;
                }
                match resolver.resolve(target).first() {
                    Some(note) => {
                        links_to.insert(note);
                    }
                    None => {
                        // Another kind of file (a picture, a sheet, a canvas): by its path or its name.
                        let file = fold(&target.replace('\\', "/"));
                        let file = file.trim_start_matches('/');
                        if !library.paths.contains(file) && !library.names.contains(file) {
                            dead(target);
                        }
                    }
                }
            }
            for link in markdown.captures_iter(line) {
                let href = link.get(1).or(link.get(2)).map_or("", |m| m.as_str());
                let Some(path) = linked_path(&doc.0, href) else { continue };
                let path = fold(&path);
                match by_path.get(&path) {
                    Some(note) => {
                        links_to.insert(*note);
                    }
                    None if library.paths.contains(&path) => {}
                    None => dead(href),
                }
            }
            let prose = markdown.replace_all(&wiki.replace_all(line, " ").into_owned(), " ").into_owned();
            for note in names.in_line(&prose) {
                named.entry(number).or_default().push(note);
            }
        }
        for (number, notes) in named {
            // A document that links to the other one anywhere needs no second link.
            for note in notes.into_iter().filter(|note| !links_to.contains(note)) {
                let line = lines(&text).nth(number).unwrap_or_default();
                mentions.push(json!({ "path": doc.0, "lineNumber": number + 1, "doc": rels[note], "snippet": snippet(line, first_at(line, &[fold(&titles[note])])) }));
            }
        }
        for note in links_to {
            if note != this {
                linked_to[note] = true;
            }
        }
    }
    // The start page of a Docs folder is where one comes from, not a lost document.
    let orphans: Vec<&str> = rels.iter().zip(&linked_to).filter(|(path, linked)| !**linked && !path.eq_ignore_ascii_case("HOME.md")).map(|(path, _)| *path).collect();

    let counts = (broken.len(), orphans.len(), mentions.len());
    let truncated = counts.0.max(counts.1).max(counts.2) > limit;
    let mut out = json!({
        "ok": true,
        "docs": rels.len(),
        "brokenLinks": counts.0,
        "orphanDocs": counts.1,
        "unlinkedMentions": counts.2,
        "truncated": truncated,
        "broken": broken.into_iter().take(limit).collect::<Vec<_>>(),
        "orphans": orphans.into_iter().take(limit).collect::<Vec<_>>(),
        "mentions": mentions.into_iter().take(limit).collect::<Vec<_>>(),
    });
    if !skipped.is_empty() {
        out["skipped"] = json!(skipped);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;

    /// A Docs folder; a path ending in `/` is an empty folder.
    fn folder(files: &[(&str, &str)]) {
        fn tree(files: &[(String, String)], base: &str) -> Value {
            let mut children: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
            let mut out = Vec::new();
            for (path, text) in files {
                match path.split_once('/') {
                    Some((name, rest)) => children.entry(name.into()).or_default().push((rest.into(), text.clone())),
                    None if path.is_empty() => {}
                    None => {
                        let size = if text == "LARGE" { INDEX_CONTENT_MAX_BYTES + 1 } else { text.len() as u64 };
                        out.push(json!({ "id": format!("{base}{path}"), "name": path, "type": "file", "size": size }));
                    }
                }
            }
            for (name, inside) in children {
                out.push(json!({ "id": format!("{base}{name}"), "name": name, "type": "folder", "children": tree(&inside, &format!("{base}{name}/")) }));
            }
            Value::Array(out)
        }
        let files: Vec<(String, String)> = files.iter().map(|(p, t)| ((*p).into(), (*t).into())).collect();
        set_op_handler(move |op, p| match op {
            "localFs.openResourceRoot" => Ok(json!({ "rootGrantId": "G" })),
            "localFs.resourceRoot.list" => Ok(tree(&files, "")),
            "localFs.resourceRoot.readText" => {
                let path = p["path"].as_str().unwrap();
                let text = &files.iter().find(|(name, _)| name == path).unwrap_or_else(|| panic!("read {path}")).1;
                match text.as_str() {
                    "LARGE" => panic!("{path} was read"),
                    "GONE" => Err(("ENOENT".into(), "gone".into())),
                    text => Ok(json!(text)),
                }
            }
            other => panic!("unexpected {other}"),
        });
    }

    fn call(run: fn(&Ctx, Value) -> R, mut params: Value) -> Value {
        params["resourceId"] = json!("R1");
        run(&Ctx { applet_id: crate::root::APPLET_ID.into(), resource_id: Some("R1".into()) }, params).unwrap()
    }

    fn found(out: &Value) -> Vec<(String, u64)> {
        out["matches"].as_array().unwrap().iter().map(|m| (m["path"].as_str().unwrap().to_owned(), m["lineNumber"].as_u64().unwrap_or(0))).collect()
    }

    #[test]
    fn search_finds_names_lines_and_words_that_stand_apart() {
        folder(&[
            ("Pricing.md", "# Plans\nnothing else"),
            ("Sales/Q1.md", "Intro\r\nThe new PRICING for 2026 is out\r\n"),
            ("Sales/Q2.md", "pricing first\n\n\nmuch later 2026\npricing again"),
            ("other.md", "only 2026"),
            ("data.csv", "pricing 2026"),
            (".hidden/x.md", "pricing 2026"),
            ("_templates/t.md", "pricing 2026"),
        ]);
        let out = call(search_docs, json!({ "query": "pricing" }));
        assert_eq!(found(&out), [("Pricing.md".into(), 0), ("Sales/Q1.md".into(), 2), ("Sales/Q2.md".into(), 1), ("Sales/Q2.md".into(), 5)]);
        assert_eq!(out["matches"][0]["snippet"], "# Plans");
        assert_eq!(out["matches"][1]["snippet"], "The new PRICING for 2026 is out");
        assert_eq!((&out["ok"], &out["truncated"]), (&json!(true), &json!(false)));
        let out = call(search_docs, json!({ "query": "2026 Pricing" }));
        assert_eq!(found(&out), [("Sales/Q1.md".into(), 2), ("Sales/Q2.md".into(), 1), ("Sales/Q2.md".into(), 4)]);
        assert_eq!(found(&call(search_docs, json!({ "pathContains": "sales/" }))), [("Sales/Q1.md".into(), 0), ("Sales/Q2.md".into(), 0)]);
        assert_eq!(found(&call(search_docs, json!({ "query": "2026", "pathContains": "q1" }))), [("Sales/Q1.md".into(), 2)]);
        assert_eq!(found(&call(search_docs, json!({ "query": "absent" }))), []);
    }

    #[test]
    fn search_keeps_to_its_limits() {
        let long = format!("{}여기 회의록 있음{}", "가".repeat(500), "나".repeat(500));
        let many = "word\n".repeat(30);
        folder(&[("a.md", &many), ("b.md", &long), ("huge.md", "LARGE"), ("gone.md", "GONE")]);
        assert_eq!(found(&call(search_docs, json!({ "query": "word" }))).len(), LINES_PER_DOC);
        let out = call(search_docs, json!({ "query": "word", "limit": 3 }));
        assert_eq!((found(&out).len(), &out["truncated"], &out["skipped"]), (3, &json!(true), &json!(["huge.md"])));
        // macOS gives Korean names and text decomposed; the query is composed.
        let out = call(search_docs, json!({ "query": "회의록".nfd().collect::<String>() }));
        let shown = out["matches"][0]["snippet"].as_str().unwrap();
        assert!(shown.contains("회의록") && shown.chars().count() <= SNIPPET_CHARS + 2 && shown.starts_with('…') && shown.ends_with('…'));
        let none = search_docs(&Ctx { applet_id: String::new(), resource_id: Some("R1".into()) }, json!({ "query": "  " }));
        assert_eq!(none.unwrap_err().code.as_deref(), Some("invalid_argument"));
    }

    #[test]
    fn audit_names_broken_links_only() {
        folder(&[
            ("HOME.md", "[[Plan]] [[Notes/Idea|the idea]] [[Gone]] ![[photo.png]] [[Board.rpcanvas]] [[missing.png]]"),
            ("Plan.md", "[a](Notes/Idea.md#part) [b](<Notes/My Note.md>) [c](Notes/My%20Note.md) [d](https://x.test/a.md) [e](#here) [f](mailto:a@x.test) ![g](media/photo.png)\n[h](Notes/none.md \"t\") [i](../outside.md) [j](/abs.md)"),
            ("Notes/Idea.md", "```sh\nif [[ -f x ]]; then\n```\n`[[code]]` and ``[[a`b]]`` [back](../Plan.md) [folder](../Notes)"),
            ("Notes/My Note.md", "[[Plan#Top]]\n~~~\n[[no]]\n~~~\n[[dead]]"),
            ("media/photo.png", ""),
            ("Board.rpcanvas/page.json", ""),
        ]);
        let out = call(link_audit, json!({}));
        let broken: Vec<(&str, u64, &str)> = out["broken"].as_array().unwrap().iter().map(|b| (b["path"].as_str().unwrap(), b["lineNumber"].as_u64().unwrap(), b["target"].as_str().unwrap())).collect();
        assert_eq!(broken, [("HOME.md", 1, "Gone"), ("HOME.md", 1, "missing.png"), ("Notes/My Note.md", 5, "dead"), ("Plan.md", 2, "Notes/none.md")]);
        assert_eq!((&out["brokenLinks"], &out["orphanDocs"], &out["docs"]), (&json!(4), &json!(0), &json!(4)));
    }

    #[test]
    fn audit_names_orphans_and_mentions() {
        folder(&[
            ("HOME.md", "Start"),
            ("Alone.md", "[[Alone]] is about the Road Map and the roadmap. road map2"),
            ("Road.md", "[[Alone]]\nThe road map, the Road Map"),
            ("Road Map.md", "`Alone` in code; see [Alone](https://x.test) and alone\n2026-01-02 is a day"),
            ("2026-01-02.md", "회의록 참고, 회의록을 보라"),
            ("Linked.md", "[[Road Map]] and the road map"),
            ("회의록.md", ""),
            ("huge.md", "LARGE"),
        ]);
        let out = call(link_audit, json!({}));
        assert_eq!(out["orphans"], json!(["2026-01-02.md", "Linked.md", "Road.md", "huge.md", "회의록.md"]));
        let mentions: Vec<(&str, u64, &str)> = out["mentions"].as_array().unwrap().iter().map(|m| (m["path"].as_str().unwrap(), m["lineNumber"].as_u64().unwrap(), m["doc"].as_str().unwrap())).collect();
        assert_eq!(mentions, [("2026-01-02.md", 1, "회의록.md"), ("Alone.md", 1, "Road Map.md"), ("Alone.md", 1, "Road.md"), ("Road Map.md", 1, "Alone.md"), ("Road.md", 2, "Road Map.md")]);
        assert_eq!(out["skipped"], json!(["huge.md"]));
        let out = call(link_audit, json!({ "limit": 1 }));
        assert_eq!((&out["orphanDocs"], out["orphans"].as_array().unwrap().len(), &out["truncated"]), (&json!(5), 1, &json!(true)));
    }
}
