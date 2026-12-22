//! `createFromData`: items handed over from another Applet (`ctx.sdk.dataTypes`), or given by an
//! agent, become one new Markdown file. The items are untrusted whoever calls: nothing in them
//! chooses a path outside `folder`, and an existing file is never replaced.
use crate::file_name::{check_path, numbered_name, portable_name};
use crate::lock::with_lock;
use crate::root::{absolute, relative, text, Root, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

const MAX_ITEMS: usize = 50;
const MAX_NAME_CHARS: usize = 80;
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

    let base = text(&input, "basePath")?;
    let folder = text(&input, "folder")?;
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
                Ok(()) => return Ok(json!({ "path": absolute(&base, &candidate) })),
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
        assert_eq!(made, json!({ "path": "/d/notes/Label.md" }));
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
        assert_eq!(call("", items, Value::Null).unwrap(), json!({ "path": "/d/Label (3).md" }));
        assert_eq!(files.borrow().len(), 2);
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
