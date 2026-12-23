//! `createFromData`: items handed over from another Applet (`ctx.sdk.dataTypes`), sent by the person
//! from Core's right-click menu (`cmd_data_send`: only `items` and `source`), or given by an agent,
//! become one new Markdown file. The items are untrusted whoever calls: nothing in them
//! chooses a path outside `folder`, and an existing file is never replaced.
use crate::file_name::{check_path, numbered_name, portable_name};
use crate::lock::with_lock;
use crate::root::{absolute, relative, text, Root, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

const MAX_ITEMS: usize = 50;
const MAX_NAME_CHARS: usize = 80;
/// The longest `open` address Core takes from a method.
const MAX_ADDRESS: usize = 2048;
const URL_TYPE: &str = "@rightplace/core:url";
const IMAGE_URL_TYPE: &str = "@rightplace/core:image-url";

fn filled<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str).filter(|text| !text.trim().is_empty())
}

/// An address inside `<…>` or `(…)`: characters that would end it early are percent-encoded.
fn address(url: &str) -> String {
    url.trim()
        .chars()
        .map(|c| match c {
            ' ' | '(' | ')' | '<' | '>' | '\\' => format!("%{:02X}", c as u32),
            c if c.is_control() => String::new(),
            c => c.to_string(),
        })
        .collect()
}

fn item_markdown(item: &Value) -> String {
    if let Some(markdown) = filled(item, "markdown") {
        return markdown.trim_end().to_owned();
    }
    match (&item["value"], item["type"].as_str().unwrap_or_default()) {
        (Value::String(url), URL_TYPE) => format!("<{}>", address(url)),
        (Value::String(url), IMAGE_URL_TYPE) => format!("![]({})", address(url)),
        (Value::String(text), _) => text.trim_end().to_owned(),
        (value, _) => format!("```json\n{}\n```", serde_json::to_string_pretty(value).unwrap_or_default()),
    }
}

/// `Source: [title](url)`; only a web address is written as a link.
fn source_line(source: &Value) -> Option<String> {
    let title = filled(source, "title").map(|title| {
        let one_line = title.split_whitespace().collect::<Vec<_>>().join(" ");
        one_line.replace('\\', "\\\\").replace('[', "\\[").replace(']', "\\]")
    });
    let url = filled(source, "url")
        .map(address)
        .filter(|url| url.starts_with("https://") || url.starts_with("http://"));
    match (title, url) {
        (Some(title), Some(url)) => Some(format!("Source: [{title}]({url})")),
        (Some(title), None) => Some(format!("Source: {title}")),
        (None, Some(url)) => Some(format!("Source: <{url}>")),
        (None, None) => None,
    }
}

/// A file name made from text the items carry. Besides what no file system takes, the characters
/// Docs refuses because they break a `[[link]]` become spaces.
fn file_name(items: &[Value], source: &Value) -> String {
    let wanted = filled(&items[0], "label").or_else(|| filled(source, "title")).unwrap_or("Untitled");
    let spaced: String = wanted
        .chars()
        .map(|c| if c.is_control() || r#"/\:*?"<>|[]#^"#.contains(c) { ' ' } else { c })
        .collect();
    let collapsed = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = collapsed.trim_start_matches(['.', ' ']).chars().take(MAX_NAME_CHARS).collect();
    let stem = cut.trim_end_matches(['.', ' ']);
    portable_name(&format!("{}.md", if stem.is_empty() { "Untitled" } else { stem }))
}

/// `encodeURIComponent`.
fn encoded(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => (b as char).to_string(),
            b => format!("%{b:02X}"),
        })
        .collect()
}

/// The app address that opens `file` in a tab of its own, one tab for one file
/// (`docs-tab-path.ts`); the Docs page itself when that would be too long for the app.
fn open_address(resource: &str, file: &str) -> String {
    let tab = file.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, b| (hash ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
    let address = format!("rightplace://app/tab/resource/{resource}?docsTab=sent-{tab:016x}&file={}", encoded(file));
    if address.len() <= MAX_ADDRESS { address } else { format!("rightplace://app/resource/{resource}") }
}

pub fn create(ctx: &Ctx, input: Value) -> R {
    let refused = || MethodError::invalid("Validation failed for params");
    let items = input["items"].as_array().ok_or_else(refused)?;
    if items.is_empty() || items.len() > MAX_ITEMS {
        return Err(refused());
    }
    if items.iter().any(|item| item["type"].as_str().is_none() || item.get("value").is_none()) {
        return Err(refused());
    }
    let source = &input["source"];
    let mut parts: Vec<String> = items.iter().map(item_markdown).collect();
    parts.extend(source_line(source));
    let body = format!("{}\n", parts.join("\n\n"));

    // Core sends no folder: the file goes to the Docs folder itself, and its path is answered
    // relative to it. "/" stands for that folder while the path is checked.
    let given = input.get("basePath").map(|_| text(&input, "basePath")).transpose()?;
    let folder = input.get("folder").map_or_else(|| Ok(String::new()), |_| text(&input, "folder"))?;
    let base = given.clone().unwrap_or_else(|| "/".to_owned());
    let name = file_name(items, source);
    check_path(&name, false)?;
    let folder = relative(&json!({ "basePath": base, "path": format!("{base}/{folder}") }), "path")?;

    let root = Root::open(ctx)?;
    let resource = ctx.resource_id.as_deref().ok_or_else(|| MethodError::new("Missing Docs resource"))?;
    with_lock(ctx, &format!("docs-files:{resource}"), || {
        for n in 1u32..10_000 {
            let file = if n == 1 { name.clone() } else { numbered_name(&name, n) };
            let candidate = if folder.is_empty() { file } else { format!("{folder}/{file}") };
            if root.exists(&candidate)? {
                continue;
            }
            match root.write_text(&candidate, &body, false) {
                Ok(()) => {
                    let file = candidate.rsplit('/').next().unwrap_or(&candidate);
                    return Ok(json!({
                        "path": given.as_deref().map_or_else(|| candidate.clone(), |base| absolute(base, &candidate)),
                        "label": format!("Created {file}"),
                        "open": open_address(resource, &candidate),
                    }));
                }
                Err(error) if error.code.as_deref() == Some("conflict") => continue,
                Err(error) => return Err(error),
            }
        }
        Err(MethodError::new("no free file name"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::cell::RefCell;
    use std::rc::Rc;

    type Files = Rc<RefCell<Vec<(String, String)>>>;

    fn ctx() -> Ctx {
        Ctx { applet_id: crate::root::APPLET_ID.to_owned(), resource_id: Some("R1".to_owned()) }
    }

    /// A root that keeps what is written; `raced` names exist only when written to.
    fn fake_root(raced: &'static [&'static str]) -> Files {
        let files: Files = Default::default();
        let state = files.clone();
        set_op_handler(move |op, params| {
            let path = params["path"].as_str().unwrap_or_default().to_owned();
            match op {
                "lock.acquire" => Ok(json!({ "lockRef": "L1" })),
                "lock.release" => Ok(json!({ "released": true })),
                "localFs.openResourceRoot" => Ok(json!({ "rootGrantId": "g" })),
                "localFs.resourceRoot.exists" => Ok(json!(state.borrow().iter().any(|(name, _)| *name == path))),
                "localFs.resourceRoot.writeText" => {
                    assert_eq!(params["overwrite"], false);
                    if raced.contains(&path.as_str()) {
                        return Err(("conflict".to_owned(), "exists".to_owned()));
                    }
                    state.borrow_mut().push((path, params["content"].as_str().unwrap().to_owned()));
                    Ok(Value::Null)
                }
                other => panic!("unexpected {other} {params}"),
            }
        });
        files
    }

    fn item(kind: &str, value: Value, markdown: Option<&str>, label: Option<&str>) -> Value {
        json!({ "type": format!("@rightplace/core:{kind}"), "value": value, "markdown": markdown, "label": label })
    }

    fn call(folder: &str, items: Value, source: Value) -> R {
        create(&ctx(), json!({ "basePath": "/d", "folder": folder, "items": items, "source": source }))
    }

    fn named(label: &str) -> String {
        let files = fake_root(&[]);
        call("", json!([item("text", json!("x"), None, Some(label))]), Value::Null).unwrap();
        let name = files.borrow()[0].0.clone();
        name
    }

    #[test]
    fn a_text_item_becomes_a_file_with_its_markdown_and_source() {
        let files = fake_root(&[]);
        let made = call(
            "notes",
            json!([item("text", json!("hello"), Some("**hello**"), Some("Label"))]),
            json!({ "applet": "@acme/news", "title": "A [good] post", "url": "https://example.org/a (1)" }),
        )
        .unwrap();
        assert_eq!(made["path"], "/d/notes/Label.md");
        assert_eq!(
            files.borrow()[0],
            ("notes/Label.md".to_owned(), "**hello**\n\nSource: [A \\[good\\] post](https://example.org/a%20%281%29)\n".to_owned())
        );
    }

    #[test]
    fn a_taken_name_is_numbered_and_never_replaced() {
        let files = fake_root(&["Label (2).md"]);
        let items = json!([item("text", json!("hello"), None, Some("Label"))]);
        call("", items.clone(), Value::Null).unwrap();
        assert_eq!(call("", items, Value::Null).unwrap()["path"], "/d/Label (3).md");
        assert_eq!(files.borrow().len(), 2);
    }

    #[test]
    fn what_core_sends_goes_to_the_docs_folder_and_says_where_it_is() {
        let files = fake_root(&[]);
        let items = json!([item("text", json!("hi"), Some("hi"), Some("가 b"))]);
        let made = create(&ctx(), json!({ "items": items, "source": { "provider": "core-frame", "applet": "@acme/news" } })).unwrap();
        assert_eq!(files.borrow()[0], ("가 b.md".to_owned(), "hi\n".to_owned()));
        assert_eq!((&made["path"], &made["label"]), (&json!("가 b.md"), &json!("Created 가 b.md")));
        let open = made["open"].as_str().unwrap();
        assert!(open.starts_with("rightplace://app/tab/resource/R1?docsTab=sent-"), "{open}");
        assert!(open.ends_with("&file=%EA%B0%80%20b.md"), "{open}");
        assert_eq!(open_address("R1", &"가".repeat(400)), "rightplace://app/resource/R1");
        assert_eq!(open_address("R1", "a.md"), open_address("R1", "a.md"));
    }

    #[test]
    fn a_label_never_names_another_folder_or_a_refused_file() {
        assert_eq!(named("../a/b:c"), "a b c.md");
        assert_eq!(named("What is C#? [draft]"), "What is C draft.md");
        assert_eq!(named(".hidden. "), "hidden.md");
        assert_eq!(named("///"), "Untitled.md");
        assert_eq!(named("CON"), "CON_.md");
        assert_eq!(named(&"가".repeat(300)), format!("{}.md", "가".repeat(80)));
        assert!(named(&"😀".repeat(300)).len() <= 255);
    }

    #[test]
    fn a_folder_outside_the_docs_root_is_refused() {
        let files = fake_root(&[]);
        let error = call("../other", json!([item("text", json!("x"), None, None)]), Value::Null).unwrap_err();
        assert_eq!(error.message, "docs_path_escapes_folder");
        assert!(files.borrow().is_empty());
    }

    #[test]
    fn items_without_markdown_are_written_by_their_type() {
        let files = fake_root(&[]);
        let items = json!([
            item("url", json!("https://example.org/a"), None, None),
            item("image-url", json!("https://example.org/p (1).png"), None, None),
            item("people", json!({ "name": "Ann" }), None, None),
        ]);
        call("", items, json!({ "title": "People", "url": "javascript:x" })).unwrap();
        assert_eq!(
            files.borrow()[0],
            (
                "People.md".to_owned(),
                "<https://example.org/a>\n\n![](https://example.org/p%20%281%29.png)\n\n```json\n{\n  \"name\": \"Ann\"\n}\n```\n\nSource: People\n".to_owned()
            )
        );
    }

    #[test]
    fn no_items_too_many_and_malformed_items_are_refused() {
        set_op_handler(|op, _| panic!("no host call expected, got {op}"));
        let one = item("text", json!("x"), None, None);
        for items in [json!([]), json!(vec![one; 51]), json!([{ "value": "x" }]), json!([{ "type": "a" }]), json!("x")] {
            assert_eq!(call("", items, Value::Null).unwrap_err().message, "Validation failed for params");
        }
    }
}
