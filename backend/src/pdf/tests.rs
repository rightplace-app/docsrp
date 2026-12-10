//! TS-vs-Rust parity of the PDF methods. `pdf-parity.json` was recorded by
//! running the Node-era handlers (`1314f3df5^:applets/docs/src/methods/pdf/*.ts`,
//! unmodified, with pdf-lib 1.17.1 and zod) the way `defineMethod` ran them
//! (params parse, `run`, returns parse) over a fake `ctx.invoke` that served
//! the fixture files and scripted command replies. Each case is replayed:
//! every command call must match, and so must the result or the error
//! message. A written PDF is compared by a summary that the recorder
//! computed by loading pdf-lib's output with pdf-lib, and that `summarize`
//! computes here from this module's output with lopdf: page count, boxes,
//! rotation, the decoded content operators (resource names without their
//! numeric suffix), fonts, images (with decoded-sample hashes and `SMask`)
//! and fill opacities. The recorder wrote with `cmd_fs_write_binary`; the
//! module writes the same bytes with `cmd_fs_write_file_base64`.

use std::cell::RefCell;
use std::rc::Rc;

use base64::Engine as _;
use lopdf::{Document, Object};
use regex::Regex;
use rp_applet_guest::testing::{set_op_handler, set_realm};
use rp_applet_guest::Ctx;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use super::doc::{deref, inherited};

fn ctx() -> Ctx {
    Ctx { applet_id: crate::root::APPLET_ID.to_owned(), resource_id: Some("R1".to_owned()) }
}

fn b64(text: &str) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD.decode(text).unwrap()
}

/// A JSON number as JavaScript prints it (integral values as integers).
fn jn(value: f64) -> Value {
    if value.fract() == 0.0 { json!(value as i64) } else { json!(value) }
}

fn number(object: &Object) -> f64 {
    match object {
        Object::Integer(i) => *i as f64,
        // As written in the file (lopdf reads reals as `f32`).
        Object::Real(r) => format!("{r}").parse().unwrap(),
        other => panic!("not a number: {other:?}"),
    }
}

fn rounded(doc: &Document, object: Option<Object>) -> Value {
    match object.as_ref().and_then(|o| deref(doc, o)) {
        Some(Object::Array(items)) => Value::Array(items.iter().map(|v| jn((number(deref(doc, v).unwrap()) * 1000.0).round() / 1000.0)).collect()),
        _ => Value::Null,
    }
}

fn name(doc: &Document, object: Option<&Object>) -> Value {
    match object.and_then(|o| deref(doc, o)) {
        Some(Object::Name(n)) => json!(format!("/{}", String::from_utf8_lossy(n))),
        _ => Value::Null,
    }
}

fn decoded(stream: &lopdf::Stream) -> Vec<u8> {
    match stream.dict.get(b"Filter").ok() {
        None => stream.content.clone(),
        Some(Object::Name(n)) if n == b"DCTDecode" => stream.content.clone(),
        Some(_) => stream.decompressed_content().unwrap(),
    }
}

fn image_of(doc: &Document, stream: &lopdf::Stream) -> Value {
    let get = |key: &[u8]| stream.dict.get(key).ok();
    let smask = match get(b"SMask").and_then(|o| deref(doc, o)) {
        Some(Object::Stream(s)) => image_of(doc, s),
        _ => Value::Null,
    };
    json!({
        "w": jn(number(get(b"Width").unwrap())),
        "h": jn(number(get(b"Height").unwrap())),
        "cs": name(doc, get(b"ColorSpace")),
        "bpc": jn(number(get(b"BitsPerComponent").unwrap())),
        "filter": name(doc, get(b"Filter")),
        "decode": rounded(doc, get(b"Decode").cloned()),
        "sha": Sha256::digest(decoded(stream)).iter().map(|b| format!("{b:02x}")).collect::<String>(),
        "smask": smask,
    })
}

fn normalize(text: &str) -> String {
    let suffix = Regex::new(r"^/([A-Za-z][\w.+-]*?)-\d+$").unwrap();
    text.split_whitespace().map(|t| suffix.replace(t, "/$1").into_owned()).collect::<Vec<_>>().join(" ")
}

/// The recorder's `summarize`, over lopdf.
fn summarize(bytes: &[u8]) -> Value {
    let doc = Document::load_mem(bytes).expect("the module wrote a PDF lopdf can read back");
    let pages: Vec<Value> = doc
        .page_iter()
        .map(|id| {
            let page = doc.get_dictionary(id).unwrap();
            let streams: Vec<&lopdf::Stream> = match page.get(b"Contents").ok().and_then(|c| deref(&doc, c)) {
                Some(Object::Array(items)) => items.iter().filter_map(|i| deref(&doc, i)).filter_map(|o| o.as_stream().ok()).collect(),
                Some(Object::Stream(s)) => vec![s],
                _ => Vec::new(),
            };
            let text = streams.iter().map(|s| decoded(s).iter().map(|b| *b as char).collect::<String>()).collect::<Vec<_>>().join("\n");
            let resources = inherited(&doc, page, b"Resources").and_then(|r| deref(&doc, &r).and_then(|o| o.as_dict().ok()).cloned());
            let sub = |key: &[u8]| -> Vec<Object> {
                match resources.as_ref().and_then(|r| r.get(key).ok()).and_then(|v| deref(&doc, v)) {
                    Some(Object::Dictionary(d)) => d.iter().filter_map(|(_, v)| deref(&doc, v).cloned()).collect(),
                    _ => Vec::new(),
                }
            };
            let mut fonts: Vec<String> = sub(b"Font").iter().map(|f| name(&doc, f.as_dict().unwrap().get(b"BaseFont").ok()).as_str().unwrap().to_owned()).collect();
            fonts.sort();
            let mut images: Vec<Value> = sub(b"XObject").iter().filter_map(|x| x.as_stream().ok()).map(|s| image_of(&doc, s)).collect();
            images.sort_by(|a, b| a["sha"].as_str().cmp(&b["sha"].as_str()));
            let opacity: Vec<Value> = sub(b"ExtGState").iter().map(|g| g.as_dict().unwrap().get(b"ca").ok().map(|v| jn(number(v))).unwrap_or(Value::Null)).collect();
            json!({
                "mediaBox": rounded(&doc, inherited(&doc, page, b"MediaBox")),
                "cropBox": rounded(&doc, inherited(&doc, page, b"CropBox")),
                "rotate": inherited(&doc, page, b"Rotate").map(|r| jn(number(&r))).unwrap_or(Value::Null),
                "content": normalize(&text),
                "fonts": fonts,
                "images": images,
                "opacity": opacity,
            })
        })
        .collect();
    json!({ "pageCount": pages.len(), "pages": pages })
}

fn parity() -> Value {
    serde_json::from_str(include_str!("../../pdf-parity.json")).unwrap()
}

/// Replay one recorded case; returns the calls (writes summarized) and the outcome.
fn replay(files: &Map<String, Value>, case: &Value) -> (Vec<Value>, Result<Value, rp_applet_guest::MethodError>) {
    let calls: Rc<RefCell<Vec<Value>>> = Rc::default();
    let sink = calls.clone();
    let files = files.clone();
    let commands = case["commands"].clone();
    set_op_handler(crate::shared::via_commands("/d", move |op, params| {
        assert_eq!(op, "core.invoke");
        let cmd = params["cmd"].as_str().unwrap().to_owned();
        let args = params["args"].clone();
        if cmd == "cmd_fs_write_file_base64" {
            let summary = summarize(&b64(args["base64"].as_str().unwrap()));
            sink.borrow_mut().push(json!({ "cmd": "write", "path": args["path"], "basePath": args["basePath"], "summary": summary }));
            return Ok(Value::Null);
        }
        sink.borrow_mut().push(json!({ "cmd": cmd, "args": args }));
        if cmd == "cmd_fs_read_file_base64" {
            return match files.get(args["path"].as_str().unwrap()) {
                Some(content) => Ok(content.clone()),
                None => Err(("failed".into(), "Cannot read file: No such file or directory (os error 2)".into())),
            };
        }
        match commands.get(&cmd) {
            Some(reply) if reply.get("err").is_some() => Err(("failed".into(), reply["err"].as_str().unwrap().into())),
            Some(reply) => Ok(reply["ok"].clone()),
            None => panic!("unexpected {cmd}"),
        }
    }));
    set_realm(rp_applet_guest::Realm::Shared);
    let verb = case["verb"].as_str().unwrap();
    let handler = crate::RP_METHODS.iter().find(|(v, _)| *v == verb).unwrap_or_else(|| panic!("{verb} is not exported")).1;
    let outcome = handler(&ctx(), case["params"].clone());
    let recorded = calls.borrow().clone();
    (recorded, outcome)
}

#[test]
fn replays_every_recorded_pdf_case() {
    let parity = parity();
    let files = parity["files"].as_object().unwrap();
    let cases = parity["cases"].as_array().unwrap();
    // renderPage, pageCount and rotatePages called Core commands when recorded; they are
    // covered by `page_ops_use_the_module_and_the_render_row` instead.
    let moved = ["renderPage", "pageCount", "rotatePages"];
    let cases: Vec<&Value> = cases.iter().filter(|c| !moved.contains(&c["verb"].as_str().unwrap())).collect();
    let verbs: std::collections::BTreeSet<&str> = cases.iter().map(|c| c["verb"].as_str().unwrap()).collect();
    assert_eq!(verbs.len(), 11, "every other PDF method has a recorded case");
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let (calls, outcome) = replay(files, case);
        assert_eq!(calls.len(), case["calls"].as_array().unwrap().len(), "{name}: number of calls\n{calls:#?}");
        for (got, want) in calls.iter().zip(case["calls"].as_array().unwrap()) {
            assert_eq!(got, want, "{name}: call");
        }
        match (&case["error"], outcome) {
            (Value::Null, Ok(result)) => assert_eq!(result, case["result"], "{name}: result"),
            (Value::String(message), Err(err)) if message.starts_with("Failed to parse PDF document") => {
                assert!(err.message.starts_with("Failed to parse PDF document"), "{name}: {}", err.message)
            }
            (Value::String(message), Err(err)) => assert_eq!(&err.message, message, "{name}: error"),
            (expected, got) => panic!("{name}: expected {expected:?}, got {got:?}"),
        }
    }
}

/// renderPage leases the file and calls `pdf.renderPage`; pageCount and rotatePages run in the
/// module (rotation sets /Rotate on the chosen 0-based pages, or on every page); a degree that is
/// not a multiple of 90 is refused with Zod's issue in the details.
#[test]
fn page_ops_use_the_module_and_the_render_row() {
    let parity = parity();
    let source = parity["files"]["/d/base.pdf"].clone();
    let seen: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
    let sink = seen.clone();
    set_op_handler(crate::shared::via_commands("/d", move |op, params| {
        sink.borrow_mut().push((op.to_owned(), params.clone()));
        match (op, params["cmd"].as_str()) {
            ("pdf.renderPage", _) => Ok(json!({ "ok": true, "pngBase64": "x", "width": 4, "height": 5 })),
            ("core.invoke", Some("cmd_fs_read_file_base64")) => Ok(source.clone()),
            ("core.invoke", Some("cmd_fs_write_file_base64")) => Ok(Value::Null),
            other => panic!("unexpected {other:?}"),
        }
    }));
    let rendered = super::render_page(&ctx(), json!({ "inputPath": "/d/base.pdf", "basePath": "/d", "page": 1 })).unwrap();
    assert_eq!(rendered, json!({ "ok": true, "pngBase64": "x", "width": 4, "height": 5 }));
    let render = seen.borrow().iter().find(|(op, _)| op == "pdf.renderPage").cloned().unwrap();
    assert_eq!(render.1, json!({ "leaseId": "lease:/d/base.pdf", "page": 1 }));

    let counted = super::page_count(&ctx(), json!({ "inputPath": "/d/base.pdf", "basePath": "/d" })).unwrap();
    let pages = counted["pages"].as_u64().unwrap();
    assert!(pages >= 1);

    let rotated = super::rotate_pages(&ctx(), json!({ "inputPath": "/d/base.pdf", "outputPath": "/d/o.pdf", "basePath": "/d", "degrees": -90, "pages": [0] })).unwrap();
    assert_eq!(rotated, json!({ "ok": true, "outputPath": "/d/o.pdf", "pages": pages }));
    let written = seen.borrow().iter().rev().find(|(_, p)| p["cmd"] == "cmd_fs_write_file_base64").cloned().unwrap();
    let doc = lopdf::Document::load_mem(&b64(written.1["args"]["base64"].as_str().unwrap())).unwrap();
    let first = *doc.get_pages().get(&1).unwrap();
    assert_eq!(doc.get_object(first).unwrap().as_dict().unwrap().get(b"Rotate").unwrap().as_i64().unwrap(), 270);

    let err = super::rotate_pages(&ctx(), json!({ "inputPath": "a", "outputPath": "b", "basePath": "c", "degrees": 30 })).unwrap_err();
    assert_eq!(err.code.as_deref(), Some("METHOD_VALIDATION_FAILED"));
    assert_eq!(err.details.as_ref().unwrap()["message"], "degrees must be a multiple of 90");
    assert_eq!(err.details.as_ref().unwrap()["issueLines"][0], "degrees: degrees must be a multiple of 90");
}

/// A larger structural run on one document: page counts, rotation, boxes and
/// inherited entries through every structural method.
#[test]
fn structural_ops_keep_pages_rotation_and_boxes() {
    let parity = parity();
    let mut files = parity["files"].as_object().unwrap().clone();
    let written: Rc<RefCell<Map<String, Value>>> = Rc::default();
    let sink = written.clone();
    let source = files.clone();
    set_op_handler(crate::shared::via_commands("/d", move |_, params| {
        let args = &params["args"];
        let path = args["path"].as_str().unwrap().to_owned();
        match params["cmd"].as_str().unwrap() {
            "cmd_fs_write_file_base64" => {
                sink.borrow_mut().insert(path, args["base64"].clone());
                Ok(Value::Null)
            }
            _ => Ok(sink.borrow().get(&path).or_else(|| source.get(&path)).cloned().unwrap()),
        }
    }));
    let c = ctx();
    let base = |extra: Value| {
        let mut p = json!({ "basePath": "/d" });
        p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        p
    };
    // base.pdf: 200x300, 300x200 rotated 90, 400x400. inherit.pdf: 2 pages
    // inheriting MediaBox [0 0 500 700], Rotate 180 and Resources.
    let merged = super::merge(&c, base(json!({ "inputs": [{ "path": "/d/base.pdf" }, { "path": "/d/inherit.pdf" }, { "path": "/d/base.pdf" }], "outputPath": "/d/m.pdf" }))).unwrap();
    assert_eq!(merged["pages"], 8);
    let summary = |path: &str| summarize(&b64(written.borrow()[path].as_str().unwrap()));
    let m = summary("/d/m.pdf");
    let boxes: Vec<Value> = m["pages"].as_array().unwrap().iter().map(|p| json!([p["mediaBox"], p["rotate"]])).collect();
    assert_eq!(
        boxes,
        vec![
            json!([[0, 0, 200, 300], null]),
            json!([[0, 0, 300, 200], 90]),
            json!([[0, 0, 400, 400], null]),
            json!([[0, 0, 500, 700], 180]),
            json!([[10, 20, 310, 420], 180]),
            json!([[0, 0, 200, 300], null]),
            json!([[0, 0, 300, 200], 90]),
            json!([[0, 0, 400, 400], null]),
        ]
    );
    // The inherited Courier font travelled with the copied inherit.pdf page.
    assert_eq!(m["pages"][3]["fonts"], json!(["/Courier"]));
    files.insert("/d/m.pdf".into(), written.borrow()["/d/m.pdf"].clone());
    let reordered = super::reorder_pages(&c, base(json!({ "inputPath": "/d/m.pdf", "outputPath": "/d/r.pdf", "order": [4, 1] }))).unwrap();
    assert_eq!(reordered["pages"], 2);
    assert_eq!(summary("/d/r.pdf")["pages"][0]["cropBox"], json!([20, 30, 300, 400]));
    assert_eq!(super::delete_pages(&c, base(json!({ "inputPath": "/d/m.pdf", "outputPath": "/d/d.pdf", "pages": [0, 0, 7, 99] }))).unwrap()["pages"], 6);
    // pdf-lib's `save()` gives a document without pages a blank A4 page,
    // and the count is read after saving.
    assert_eq!(super::extract_pages(&c, base(json!({ "inputPath": "/d/m.pdf", "outputPath": "/d/e.pdf", "pages": [] }))).unwrap()["pages"], 1);
    assert_eq!(summary("/d/e.pdf")["pages"][0]["mediaBox"], json!([0, 0, 595.28, 841.89]));
    let split = super::split(&c, base(json!({ "inputPath": "/d/m.pdf", "outputPattern": "/d/s{i}.pdf", "ranges": [[0, 3], [3, 8]] }))).unwrap();
    assert_eq!(split["outputs"], json!(["/d/s0.pdf", "/d/s1.pdf"]));
    assert_eq!(summary("/d/s1.pdf")["pageCount"], 5);
    let cropped = super::crop_pages(&c, base(json!({ "inputPath": "/d/m.pdf", "outputPath": "/d/c.pdf", "pages": [3], "x": 1.5, "y": 2, "width": 10, "height": 20 }))).unwrap();
    assert_eq!(cropped["pages"], 8);
    let c_summary = summary("/d/c.pdf");
    assert_eq!(c_summary["pages"][3]["cropBox"], json!([1.5, 2, 11.5, 22]));
    assert_eq!(c_summary["pages"][2]["cropBox"], Value::Null);
}
