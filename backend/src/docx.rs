//! `docx/read.ts` and `docx/edit.ts`. Text extraction and the two edits keep
//! the TypeScript algorithms over `word/document.xml` (paragraphs `w:p`,
//! own `w:t` text nodes, tracked-change locking). `docxToMarkdown` converts
//! the document tree directly with the rules mammoth's default style map and
//! turndown's options gave (ATX headings, `-   ` bullets, `**` / `*`,
//! inlined links, GFM tables); images are dropped with a warning, and the
//! output can differ from the JavaScript conversion in detail. Files are read
//! and written with `cmd_fs_read_file_base64` / `cmd_fs_write_file_base64`, as
//! `_io.ts` did (these methods always ran in the Node shared realm).

use std::io::{Cursor, Read, Write};

use base64::Engine as _;
use quick_xml::events::{BytesDecl, BytesEnd, BytesStart, BytesText, Event};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

use crate::root::{text, R};
use crate::shared::invoke;

const DOCUMENT_PART: &str = "word/document.xml";

#[derive(Clone, Debug)]
pub(super) enum Node {
    Element { name: String, attrs: Vec<(String, String)>, children: Vec<Node> },
    Text(String),
    /// Comments, processing instructions, CDATA and doctype, written back as read.
    Raw(Vec<u8>),
}

fn error(message: &str) -> MethodError {
    MethodError::new(message)
}

pub(super) fn parse(xml: &[u8]) -> Result<(Option<Vec<u8>>, Vec<Node>), MethodError> {
    let mut reader = quick_xml::Reader::from_reader(xml);
    reader.config_mut().trim_text(false);
    let mut stack: Vec<(String, Vec<(String, String)>, Vec<Node>)> = Vec::new();
    let mut roots: Vec<Node> = Vec::new();
    let mut declaration = None;
    let mut buf = Vec::new();
    let attrs_of = |start: &BytesStart| -> Vec<(String, String)> {
        start
            .attributes()
            .flatten()
            .map(|a| (String::from_utf8_lossy(a.key.as_ref()).into_owned(), a.normalized_value(quick_xml::XmlVersion::Implicit1_0).map(|v| v.into_owned()).unwrap_or_default()))
            .collect()
    };
    let push = |stack: &mut Vec<(String, Vec<(String, String)>, Vec<Node>)>, roots: &mut Vec<Node>, node: Node| match stack.last_mut() {
        Some((_, _, children)) => children.push(node),
        None => roots.push(node),
    };
    loop {
        match reader.read_event_into(&mut buf).map_err(|_| error("DOCX_INVALID: word/document.xml is not valid XML"))? {
            Event::Decl(decl) => declaration = Some(decl.to_vec()),
            Event::Start(start) => stack.push((String::from_utf8_lossy(start.name().as_ref()).into_owned(), attrs_of(&start), Vec::new())),
            Event::Empty(start) => {
                let node = Node::Element { name: String::from_utf8_lossy(start.name().as_ref()).into_owned(), attrs: attrs_of(&start), children: Vec::new() };
                push(&mut stack, &mut roots, node);
            }
            Event::End(_) => {
                let (name, attrs, children) = stack.pop().ok_or_else(|| error("DOCX_INVALID: word/document.xml is not valid XML"))?;
                push(&mut stack, &mut roots, Node::Element { name, attrs, children });
            }
            Event::Text(t) => {
                let value = t.decode().map(|v| v.into_owned()).unwrap_or_else(|_| String::from_utf8_lossy(&t).into_owned());
                push(&mut stack, &mut roots, Node::Text(value));
            }
            Event::GeneralRef(r) => {
                let name = String::from_utf8_lossy(&r).into_owned();
                let value = match name.as_str() {
                    "amp" => "&".to_owned(),
                    "lt" => "<".to_owned(),
                    "gt" => ">".to_owned(),
                    "quot" => "\"".to_owned(),
                    "apos" => "'".to_owned(),
                    other => other
                        .strip_prefix("#x")
                        .and_then(|h| u32::from_str_radix(h, 16).ok())
                        .or_else(|| other.strip_prefix('#').and_then(|d| d.parse().ok()))
                        .and_then(char::from_u32)
                        .map(String::from)
                        .unwrap_or_else(|| format!("&{other};")),
                };
                push(&mut stack, &mut roots, Node::Text(value));
            }
            Event::CData(c) => push(&mut stack, &mut roots, Node::Raw([b"<![CDATA[".as_slice(), &c, b"]]>"].concat())),
            Event::Comment(c) => push(&mut stack, &mut roots, Node::Raw([b"<!--".as_slice(), &c, b"-->"].concat())),
            Event::PI(p) => push(&mut stack, &mut roots, Node::Raw([b"<?".as_slice(), &p, b"?>"].concat())),
            Event::DocType(d) => push(&mut stack, &mut roots, Node::Raw([b"<!DOCTYPE ".as_slice(), &d, b">"].concat())),
            Event::Eof => break,
        }
        buf.clear();
    }
    Ok((declaration, roots))
}

fn write_nodes(writer: &mut quick_xml::Writer<Vec<u8>>, nodes: &[Node]) {
    for node in nodes {
        match node {
            Node::Element { name, attrs, children } => {
                let mut start = BytesStart::new(name.as_str());
                for (k, v) in attrs {
                    start.push_attribute((k.as_str(), v.as_str()));
                }
                if children.is_empty() {
                    let _ = writer.write_event(Event::Empty(start));
                } else {
                    let _ = writer.write_event(Event::Start(start));
                    write_nodes(writer, children);
                    let _ = writer.write_event(Event::End(BytesEnd::new(name.as_str())));
                }
            }
            Node::Text(t) => {
                let _ = writer.write_event(Event::Text(BytesText::new(t)));
            }
            Node::Raw(raw) => {
                let _ = writer.get_mut().write_all(raw);
            }
        }
    }
}

fn serialize(declaration: &Option<Vec<u8>>, nodes: &[Node]) -> Vec<u8> {
    let mut writer = quick_xml::Writer::new(Vec::new());
    match declaration {
        Some(decl) => {
            let _ = writer.get_mut().write_all(b"<?");
            let _ = writer.get_mut().write_all(decl);
            let _ = writer.get_mut().write_all(b"?>");
        }
        None => {
            let _ = writer.write_event(Event::Decl(BytesDecl::new("1.0", Some("UTF-8"), Some("yes"))));
            let _ = writer.get_mut().write_all(b"\n");
        }
    }
    write_nodes(&mut writer, nodes);
    writer.into_inner()
}

/// A path through the tree: child indexes from the roots.
type NodePath = Vec<usize>;

fn node_at<'a>(nodes: &'a [Node], path: &[usize]) -> &'a Node {
    let mut node = &nodes[path[0]];
    for &i in &path[1..] {
        let Node::Element { children, .. } = node else { unreachable!() };
        node = &children[i];
    }
    node
}

fn node_at_mut<'a>(nodes: &'a mut [Node], path: &[usize]) -> &'a mut Node {
    let mut node = &mut nodes[path[0]];
    for &i in &path[1..] {
        let Node::Element { children, .. } = node else { unreachable!() };
        node = &mut children[i];
    }
    node
}

fn name_of<'a>(nodes: &'a [Node], path: &[usize]) -> &'a str {
    match node_at(nodes, path) {
        Node::Element { name, .. } => name,
        _ => "",
    }
}

/// Every element named `tag` in document order.
fn find_all(nodes: &[Node], tag: &str, prefix: &mut NodePath, out: &mut Vec<NodePath>) {
    for (i, node) in nodes.iter().enumerate() {
        if let Node::Element { name, children, .. } = node {
            prefix.push(i);
            if name == tag {
                out.push(prefix.clone());
            }
            find_all(children, tag, prefix, out);
            prefix.pop();
        }
    }
}

struct Doc {
    declaration: Option<Vec<u8>>,
    nodes: Vec<Node>,
    entries: Vec<(String, Vec<u8>)>,
}

impl Doc {
    fn paragraphs(&self) -> Vec<NodePath> {
        let mut out = Vec::new();
        find_all(&self.nodes, "w:p", &mut Vec::new(), &mut out);
        out
    }

    /// `w:t` descendants whose nearest `w:p` ancestor is `p`.
    fn own_text_nodes(&self, p: &NodePath) -> Vec<NodePath> {
        let mut all = Vec::new();
        let Node::Element { children, .. } = node_at(&self.nodes, p) else { return all };
        let mut prefix = p.clone();
        find_all(children, "w:t", &mut prefix, &mut all);
        all.into_iter()
            .filter(|t| (p.len()..t.len()).rev().find(|&len| name_of(&self.nodes, &t[..len]) == "w:p").map(|len| &t[..len]) == Some(p.as_slice()))
            .collect()
    }

    fn text_of(&self, t: &NodePath) -> String {
        match node_at(&self.nodes, t) {
            Node::Element { children, .. } => children.iter().filter_map(|c| if let Node::Text(s) = c { Some(s.as_str()) } else { None }).collect(),
            _ => String::new(),
        }
    }

    fn is_locked(&self, p: &NodePath) -> bool {
        let ancestor = (1..p.len()).any(|len| matches!(name_of(&self.nodes, &p[..len]), "w:ins" | "w:del"));
        if ancestor {
            return true;
        }
        let mut found = Vec::new();
        if let Node::Element { children, .. } = node_at(&self.nodes, p) {
            find_all(children, "w:ins", &mut p.clone(), &mut found);
            find_all(children, "w:del", &mut p.clone(), &mut found);
        }
        !found.is_empty()
    }

    fn set_text_preserve(&mut self, t: &NodePath, text: &str) {
        if let Node::Element { attrs, children, .. } = node_at_mut(&mut self.nodes, t) {
            *children = vec![Node::Text(text.to_owned())];
            if text.is_empty() || text.starts_with(char::is_whitespace) || text.ends_with(char::is_whitespace) {
                attrs.retain(|(k, _)| k != "xml:space");
                attrs.push(("xml:space".into(), "preserve".into()));
            }
        }
    }

    fn to_bytes(&self) -> Result<Vec<u8>, MethodError> {
        let xml = serialize(&self.declaration, &self.nodes);
        let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in &self.entries {
            let data = if name == DOCUMENT_PART { &xml } else { bytes };
            out.start_file(name.as_str(), options).map_err(|e| error(&format!("DOCX_INVALID: {e}")))?;
            out.write_all(data).map_err(|e| error(&format!("DOCX_INVALID: {e}")))?;
        }
        Ok(out.finish().map_err(|e| error(&format!("DOCX_INVALID: {e}")))?.into_inner())
    }
}

fn load(bytes: &[u8]) -> Result<Doc, MethodError> {
    if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
        return Err(error("DOCX_LEGACY_OR_ENCRYPTED: legacy .doc or password-protected document — save as .docx first"));
    }
    if !bytes.starts_with(&[0x50, 0x4B, 0x03, 0x04]) {
        return Err(error("DOCX_INVALID: not a .docx (zip) file"));
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| error("DOCX_INVALID: not a .docx (zip) file"))?;
    let mut entries = Vec::new();
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|_| error("DOCX_INVALID: not a .docx (zip) file"))?;
        if file.is_dir() {
            continue;
        }
        let mut data = Vec::new();
        file.read_to_end(&mut data).map_err(|_| error("DOCX_INVALID: not a .docx (zip) file"))?;
        entries.push((file.name().to_owned(), data));
    }
    let document = entries.iter().find(|(name, _)| name == DOCUMENT_PART).ok_or_else(|| error("DOCX_INVALID: missing word/document.xml"))?;
    let (declaration, nodes) = parse(&document.1)?;
    Ok(Doc { declaration, nodes, entries })
}

/// `readFileBytes` of `_io.ts`: `cmd_fs_read_file_base64`, decoded.
fn read_bytes(ctx: &Ctx, path: &str, base_path: &str) -> Result<Vec<u8>, MethodError> {
    let encoded = invoke(ctx, "cmd_fs_read_file_base64", json!({ "path": path, "basePath": base_path }))?;
    base64::engine::general_purpose::STANDARD.decode(encoded.as_str().unwrap_or_default()).map_err(|_| error("DOCX_INVALID: file could not be read"))
}

/// `writeFileBytes`: `cmd_fs_write_file_base64`.
fn write_bytes(ctx: &Ctx, path: &str, base_path: &str, bytes: &[u8]) -> Result<(), MethodError> {
    invoke(ctx, "cmd_fs_write_file_base64", json!({ "path": path, "basePath": base_path, "base64": base64::engine::general_purpose::STANDARD.encode(bytes) }))?;
    Ok(())
}

/// `fileExists`: the read primitive succeeds.
fn file_exists(ctx: &Ctx, path: &str, base_path: &str) -> bool {
    invoke(ctx, "cmd_fs_read_file_base64", json!({ "path": path, "basePath": base_path })).is_ok()
}

fn path_and_base(params: &Value) -> Result<(String, String), MethodError> {
    Ok((text(params, "path")?, text(params, "basePath")?))
}

pub fn extract_text(ctx: &Ctx, params: Value) -> R {
    let (path, base) = path_and_base(&params)?;
    let doc = load(&read_bytes(ctx, &path, &base)?)?;
    let mut texts = Vec::new();
    let mut paragraphs = Vec::new();
    for (index, p) in doc.paragraphs().iter().enumerate() {
        let text: String = doc.own_text_nodes(p).iter().map(|t| doc.text_of(t)).collect();
        paragraphs.push(json!({ "index": index, "text": text, "locked": doc.is_locked(p) }));
        texts.push(text);
    }
    Ok(json!({ "ok": true, "text": texts.join("\n"), "paragraphs": paragraphs }))
}

pub fn to_markdown(ctx: &Ctx, params: Value) -> R {
    let (source_abs, base) = path_and_base(&params)?;
    let bytes = read_bytes(ctx, &source_abs, &base)?;
    // Fail fast on legacy/encrypted input, as the TypeScript did before mammoth.
    let doc = load(&bytes)?;
    let out_abs = params.get("outPath").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| {
        let lower = source_abs.to_lowercase();
        if lower.ends_with(".docx") { format!("{}.md", &source_abs[..source_abs.len() - 5]) } else { source_abs.clone() }
    });
    let overwrite = params.get("overwrite").and_then(Value::as_bool).unwrap_or(false);
    if !overwrite && file_exists(ctx, &out_abs, &base) {
        return Err(error(&format!("DOCX_OUT_EXISTS: {out_abs} already exists (pass overwrite:true to replace)")));
    }
    let (markdown, warnings) = markdown::convert(&doc.nodes, &doc.entries);
    let markdown: String = markdown.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim().to_owned();
    write_bytes(ctx, &out_abs, &base, markdown.as_bytes())?;
    let warnings: Vec<Value> = warnings.into_iter().map(|w| json!(format!("warning: {w}"))).collect();
    Ok(json!({ "ok": true, "outPath": out_abs, "warnings": warnings }))
}

fn count(haystack: &str, re: &regex::Regex) -> usize {
    re.find_iter(haystack).count()
}

pub fn replace_text(ctx: &Ctx, params: Value) -> R {
    let (path, base) = path_and_base(&params)?;
    let find = text(&params, "find")?;
    if find.is_empty() {
        return Err(MethodError::invalid("`find` must not be empty"));
    }
    let replace = params["replace"].as_str().unwrap_or_default().to_owned();
    let match_case = params["matchCase"].as_bool().unwrap_or(false);
    let max = params["maxReplacements"].as_u64().unwrap_or(u64::MAX) as usize;
    let re = regex::RegexBuilder::new(&regex::escape(&find)).case_insensitive(!match_case).build().unwrap();
    let mut doc = load(&read_bytes(ctx, &path, &base)?)?;
    let (mut replacements, mut skipped_cross, mut skipped_locked) = (0usize, 0usize, 0usize);
    for p in doc.paragraphs() {
        let own = doc.own_text_nodes(&p);
        if own.is_empty() {
            continue;
        }
        let joined: String = own.iter().map(|t| doc.text_of(t)).collect();
        let total = count(&joined, &re);
        if total == 0 {
            continue;
        }
        if doc.is_locked(&p) {
            skipped_locked += total;
            continue;
        }
        let mut in_run = 0;
        for t in &own {
            let current = doc.text_of(t);
            let n = count(&current, &re);
            if n == 0 {
                continue;
            }
            in_run += n;
            let budget = max.saturating_sub(replacements);
            if budget == 0 {
                continue;
            }
            let mut used = 0;
            let out = re.replace_all(&current, |caps: &regex::Captures| {
                if used < budget {
                    used += 1;
                    replace.clone()
                } else {
                    caps[0].to_owned()
                }
            });
            if used > 0 {
                let out = out.into_owned();
                doc.set_text_preserve(t, &out);
                replacements += used;
            }
        }
        skipped_cross += total.saturating_sub(in_run);
        if replacements >= max {
            break;
        }
    }
    if replacements > 0 {
        write_bytes(ctx, &path, &base, &doc.to_bytes()?)?;
    }
    Ok(json!({ "ok": true, "replacements": replacements, "skippedCrossRun": skipped_cross, "skippedLocked": skipped_locked }))
}

pub fn set_paragraph_text(ctx: &Ctx, params: Value) -> R {
    let (path, base) = path_and_base(&params)?;
    let index = params["paragraphIndex"].as_u64().ok_or_else(|| MethodError::invalid("`paragraphIndex` is required"))? as usize;
    let new_text = params["text"].as_str().unwrap_or_default().to_owned();
    let mut doc = load(&read_bytes(ctx, &path, &base)?)?;
    let paragraphs = doc.paragraphs();
    let p = paragraphs.get(index).cloned().ok_or_else(|| error(&format!("DOCX_PARAGRAPH_OOB: index {index}, document has {} paragraphs", paragraphs.len())))?;
    if doc.is_locked(&p) {
        return Err(error("DOCX_TRACKED_CHANGES: paragraph is inside a tracked-changes region"));
    }
    let own = doc.own_text_nodes(&p);
    if own.is_empty() {
        if let Node::Element { children, .. } = node_at_mut(&mut doc.nodes, &p) {
            children.push(Node::Element {
                name: "w:r".into(),
                attrs: Vec::new(),
                children: vec![Node::Element { name: "w:t".into(), attrs: Vec::new(), children: Vec::new() }],
            });
            let mut t = p.clone();
            t.push(children.len() - 1);
            t.push(0);
            doc.set_text_preserve(&t, &new_text);
        }
    } else {
        doc.set_text_preserve(&own[0], &new_text);
        let run_of = |t: &NodePath| (1..t.len()).rev().find(|&len| name_of(&doc.nodes, &t[..len]) == "w:r").map(|len| t[..len].to_vec());
        let keep = run_of(&own[0]);
        // Remove the other text nodes (or their runs), deepest paths last so
        // indexes of earlier siblings stay valid: walk in reverse order.
        let mut removals: Vec<NodePath> = own[1..].iter().map(|t| match run_of(t) { Some(run) if Some(&run) != keep.as_ref() => run, _ => t.clone() }).collect();
        removals.sort();
        removals.dedup();
        for target in removals.into_iter().rev() {
            let (parent, last) = target.split_at(target.len() - 1);
            if parent.is_empty() {
                continue;
            }
            if let Node::Element { children, .. } = node_at_mut(&mut doc.nodes, parent) {
                if last[0] < children.len() {
                    children.remove(last[0]);
                }
            }
        }
    }
    write_bytes(ctx, &path, &base, &doc.to_bytes()?)?;
    Ok(json!({ "ok": true }))
}

/// docx → Markdown over the parsed `word/document.xml`.
mod markdown {
    use super::{parse, Node};
    use std::collections::HashMap;

    fn attr<'a>(attrs: &'a [(String, String)], key: &str) -> Option<&'a str> {
        attrs.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    fn child<'a>(node: &'a Node, name: &str) -> Option<&'a Node> {
        match node {
            Node::Element { children, .. } => children.iter().find(|c| matches!(c, Node::Element { name: n, .. } if n == name)),
            _ => None,
        }
    }

    fn val(node: Option<&Node>) -> Option<&str> {
        match node {
            Some(Node::Element { attrs, .. }) => attr(attrs, "w:val"),
            _ => None,
        }
    }

    fn on(node: Option<&Node>) -> bool {
        node.is_some() && !matches!(val(node), Some("0" | "false" | "none"))
    }

    struct Context {
        links: HashMap<String, String>,
        styles: HashMap<String, String>,
        ordered: HashMap<(String, String), bool>,
        warnings: Vec<String>,
    }

    fn part(entries: &[(String, Vec<u8>)], name: &str) -> Vec<Node> {
        entries.iter().find(|(n, _)| n == name).and_then(|(_, b)| parse(b).ok()).map(|(_, nodes)| nodes).unwrap_or_default()
    }

    fn walk<'a>(nodes: &'a [Node], out: &mut Vec<&'a Node>, name: &str) {
        for node in nodes {
            if let Node::Element { name: n, children, .. } = node {
                if n == name {
                    out.push(node);
                }
                walk(children, out, name);
            }
        }
    }

    fn context(entries: &[(String, Vec<u8>)]) -> Context {
        let mut links = HashMap::new();
        let rels = part(entries, "word/_rels/document.xml.rels");
        let mut found = Vec::new();
        walk(&rels, &mut found, "Relationship");
        for rel in found {
            if let Node::Element { attrs, .. } = rel {
                if let (Some(id), Some(target)) = (attr(attrs, "Id"), attr(attrs, "Target")) {
                    links.insert(id.to_owned(), target.to_owned());
                }
            }
        }
        let mut styles = HashMap::new();
        let styles_part = part(entries, "word/styles.xml");
        let mut found = Vec::new();
        walk(&styles_part, &mut found, "w:style");
        for style in found {
            if let Node::Element { attrs, .. } = style {
                if let (Some(id), Some(name)) = (attr(attrs, "w:styleId"), val(child(style, "w:name"))) {
                    styles.insert(id.to_owned(), name.to_owned());
                }
            }
        }
        // numId → abstractNumId, then (abstractNumId, ilvl) → numFmt.
        let numbering = part(entries, "word/numbering.xml");
        let mut abstract_fmt: HashMap<(String, String), bool> = HashMap::new();
        let mut found = Vec::new();
        walk(&numbering, &mut found, "w:abstractNum");
        for abs in found {
            if let Node::Element { attrs, children, .. } = abs {
                let id = attr(attrs, "w:abstractNumId").unwrap_or_default().to_owned();
                for lvl in children {
                    if let Node::Element { name, attrs: lvl_attrs, .. } = lvl {
                        if name == "w:lvl" {
                            let ilvl = attr(lvl_attrs, "w:ilvl").unwrap_or("0").to_owned();
                            let fmt = val(child(lvl, "w:numFmt")).unwrap_or("bullet");
                            abstract_fmt.insert((id.clone(), ilvl), fmt != "bullet");
                        }
                    }
                }
            }
        }
        let mut ordered = HashMap::new();
        let mut found = Vec::new();
        walk(&numbering, &mut found, "w:num");
        for num in found {
            if let Node::Element { attrs, .. } = num {
                let num_id = attr(attrs, "w:numId").unwrap_or_default().to_owned();
                let abs = val(child(num, "w:abstractNumId")).unwrap_or_default().to_owned();
                for ((a, ilvl), is_ordered) in &abstract_fmt {
                    if *a == abs {
                        ordered.insert((num_id.clone(), ilvl.clone()), *is_ordered);
                    }
                }
            }
        }
        Context { links, styles, ordered, warnings: Vec::new() }
    }

    /// turndown's escaping of Markdown syntax in text.
    fn escape(text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        for c in text.chars() {
            if matches!(c, '\\' | '*' | '_' | '`' | '[' | ']') {
                out.push('\\');
            }
            out.push(c);
        }
        out
    }

    fn inline(node: &Node, ctx: &mut Context, out: &mut String) {
        let Node::Element { name, attrs, children } = node else { return };
        match name.as_str() {
            "w:r" => {
                let props = child(node, "w:rPr");
                let bold = props.is_some_and(|p| on(child(p, "w:b")));
                let italic = props.is_some_and(|p| on(child(p, "w:i")));
                let mut text = String::new();
                for c in children {
                    match c {
                        Node::Element { name, children: tc, .. } if name == "w:t" => {
                            for t in tc {
                                if let Node::Text(s) = t {
                                    text.push_str(&escape(s));
                                }
                            }
                        }
                        Node::Element { name, .. } if name == "w:tab" => text.push('\t'),
                        Node::Element { name, .. } if name == "w:br" || name == "w:cr" => text.push_str("  \n"),
                        Node::Element { name, .. } if name == "w:drawing" || name == "w:pict" => ctx.warnings.push("an image was not converted".into()),
                        _ => {}
                    }
                }
                if text.trim().is_empty() {
                    out.push_str(&text);
                    return;
                }
                let (lead, rest) = text.split_at(text.len() - text.trim_start().len());
                let core = rest.trim_end();
                let trail = &rest[core.len()..];
                let wrapped = match (bold, italic) {
                    (true, true) => format!("***{core}***"),
                    (true, false) => format!("**{core}**"),
                    (false, true) => format!("*{core}*"),
                    _ => core.to_owned(),
                };
                out.push_str(lead);
                out.push_str(&wrapped);
                out.push_str(trail);
            }
            "w:hyperlink" => {
                let mut label = String::new();
                for c in children {
                    inline(c, ctx, &mut label);
                }
                let target = attr(attrs, "r:id").and_then(|id| ctx.links.get(id).cloned()).or_else(|| attr(attrs, "w:anchor").map(|a| format!("#{a}")));
                match target {
                    Some(href) => out.push_str(&format!("[{label}]({href})")),
                    None => out.push_str(&label),
                }
            }
            "w:ins" | "w:smartTag" | "w:sdt" | "w:sdtContent" | "w:fldSimple" => {
                for c in children {
                    inline(c, ctx, out);
                }
            }
            _ => {}
        }
    }

    fn paragraph_text(p: &Node, ctx: &mut Context) -> String {
        let mut text = String::new();
        if let Node::Element { children, .. } = p {
            for c in children {
                inline(c, ctx, &mut text);
            }
        }
        text.trim().to_owned()
    }

    fn heading_level(p: &Node, ctx: &Context) -> Option<usize> {
        let style_id = val(child(p, "w:pPr").and_then(|pr| child(pr, "w:pStyle")))?;
        let name = ctx.styles.get(style_id).map(String::as_str).unwrap_or(style_id).to_lowercase().replace(' ', "");
        if name == "title" {
            return Some(1);
        }
        name.strip_prefix("heading").and_then(|n| n.parse::<usize>().ok()).filter(|n| (1..=6).contains(n))
    }

    fn table(tbl: &Node, ctx: &mut Context) -> String {
        let mut rows: Vec<Vec<String>> = Vec::new();
        if let Node::Element { children, .. } = tbl {
            for tr in children.iter().filter(|c| matches!(c, Node::Element { name, .. } if name == "w:tr")) {
                let mut cells = Vec::new();
                if let Node::Element { children: tcs, .. } = tr {
                    for tc in tcs.iter().filter(|c| matches!(c, Node::Element { name, .. } if name == "w:tc")) {
                        let mut parts = Vec::new();
                        if let Node::Element { children: ps, .. } = tc {
                            for p in ps.iter().filter(|c| matches!(c, Node::Element { name, .. } if name == "w:p")) {
                                let text = paragraph_text(p, ctx);
                                if !text.is_empty() {
                                    parts.push(text);
                                }
                            }
                        }
                        cells.push(parts.join(" ").replace('|', "\\|").replace('\n', " "));
                    }
                }
                rows.push(cells);
            }
        }
        let width = rows.iter().map(Vec::len).max().unwrap_or(0);
        if width == 0 {
            return String::new();
        }
        let line = |cells: &[String]| {
            let mut padded: Vec<String> = cells.to_vec();
            padded.resize(width, String::new());
            format!("| {} |", padded.join(" | "))
        };
        let mut out = vec![line(&rows[0]), format!("| {} |", vec!["---"; width].join(" | "))];
        for row in &rows[1..] {
            out.push(line(row));
        }
        out.join("\n")
    }

    pub fn convert(nodes: &[Node], entries: &[(String, Vec<u8>)]) -> (String, Vec<String>) {
        let mut ctx = context(entries);
        let mut body = Vec::new();
        walk(nodes, &mut body, "w:body");
        let mut blocks: Vec<String> = Vec::new();
        let mut list_counter: HashMap<(String, String), usize> = HashMap::new();
        // Block-level containers (tracked insertions, content controls) hold
        // paragraphs and tables of their own.
        fn blocks_of<'a>(nodes: &'a [Node], out: &mut Vec<&'a Node>) {
            for node in nodes {
                match node {
                    Node::Element { name, children, .. } if matches!(name.as_str(), "w:ins" | "w:sdt" | "w:sdtContent" | "w:customXml") => blocks_of(children, out),
                    other => out.push(other),
                }
            }
        }
        if let Some(Node::Element { children, .. }) = body.first() {
            let mut flat = Vec::new();
            blocks_of(children, &mut flat);
            for block in flat {
                match block {
                    Node::Element { name, .. } if name == "w:p" => {
                        let text = paragraph_text(block, &mut ctx);
                        let num = child(block, "w:pPr").and_then(|pr| child(pr, "w:numPr"));
                        if let Some(num) = num {
                            let num_id = val(child(num, "w:numId")).unwrap_or("0").to_owned();
                            let ilvl = val(child(num, "w:ilvl")).unwrap_or("0").to_owned();
                            let depth: usize = ilvl.parse().unwrap_or(0);
                            let ordered = ctx.ordered.get(&(num_id.clone(), ilvl.clone())).copied().unwrap_or(false);
                            let indent = "    ".repeat(depth);
                            let marker = if ordered {
                                let n = list_counter.entry((num_id, ilvl)).or_insert(0);
                                *n += 1;
                                format!("{n}.  ")
                            } else {
                                "-   ".to_owned()
                            };
                            let item = format!("{indent}{marker}{text}");
                            // Consecutive list items form one block.
                            match blocks.last_mut() {
                                Some(last) if last.trim_start().starts_with(['-', '1', '2', '3', '4', '5', '6', '7', '8', '9']) && last.contains("  ") => {
                                    last.push('\n');
                                    last.push_str(&item);
                                }
                                _ => blocks.push(item),
                            }
                            continue;
                        }
                        list_counter.clear();
                        if text.is_empty() {
                            continue;
                        }
                        match heading_level(block, &ctx) {
                            Some(level) => blocks.push(format!("{} {text}", "#".repeat(level))),
                            None => blocks.push(text),
                        }
                    }
                    Node::Element { name, .. } if name == "w:tbl" => {
                        list_counter.clear();
                        let t = table(block, &mut ctx);
                        if !t.is_empty() {
                            blocks.push(t);
                        }
                    }
                    _ => {}
                }
            }
        }
        (blocks.join("\n\n"), ctx.warnings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Vec<u8> {
        let document = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="r"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title &amp; more</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t xml:space="preserve"> and plain</w:t></w:r></w:p>
<w:p><w:r><w:t>Hel</w:t></w:r><w:r><w:t>lo world</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>b</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:ins><w:p><w:r><w:t>tracked</w:t></w:r></w:p></w:ins>
</w:body></w:document>"#;
        let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        out.start_file("[Content_Types].xml", options).unwrap();
        out.write_all(b"<Types/>").unwrap();
        out.start_file(DOCUMENT_PART, options).unwrap();
        out.write_all(document.as_bytes()).unwrap();
        out.finish().unwrap().into_inner()
    }

    #[test]
    fn paragraphs_locking_markdown_and_round_trip() {
        let doc = load(&sample()).unwrap();
        let paragraphs = doc.paragraphs();
        let texts: Vec<String> = paragraphs.iter().map(|p| doc.own_text_nodes(p).iter().map(|t| doc.text_of(t)).collect()).collect();
        assert_eq!(texts, vec!["Title & more", "Bold and plain", "Hello world", "a", "b", "1", "2", "tracked"]);
        assert!(doc.is_locked(&paragraphs[7]));
        assert!(!doc.is_locked(&paragraphs[2]));
        let (markdown, _) = markdown::convert(&doc.nodes, &doc.entries);
        assert_eq!(markdown, "# Title & more\n\n**Bold** and plain\n\nHello world\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\ntracked");
        let bytes = doc.to_bytes().unwrap();
        let again = load(&bytes).unwrap();
        let first: String = again.own_text_nodes(&again.paragraphs()[0]).iter().map(|t| again.text_of(t)).collect();
        assert_eq!(first, "Title & more");
        assert_eq!(again.entries.len(), 2);
    }

    #[test]
    fn refuses_legacy_and_non_zip() {
        assert!(load(&[0xD0, 0xCF, 0x11, 0xE0, 0]).err().unwrap().message.starts_with("DOCX_LEGACY_OR_ENCRYPTED"));
        assert!(load(b"hello").err().unwrap().message.starts_with("DOCX_INVALID"));
    }
}
