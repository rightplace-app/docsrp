//! TS-vs-Rust parity. `parity.json` was recorded by running the Node-era
//! TypeScript handlers (`1314f3df5^:applets/docs/src/methods/*.ts`) with the
//! real `host-ctx.ts` of that revision (`createHostCtx`, privileged for the
//! isolated cases) over a fake transport that records every RPC as the
//! portable operation it maps to (`host.tauriInvoke` is `core.invoke`) and
//! replays scripted replies. Each case is replayed here in the realm it was
//! recorded in: the operation requests must match exactly, and so must the
//! result or the error message. The L1 lock operations did not exist on
//! Node and are answered outside the recording.

use super::*;
use rp_applet_guest::testing::{set_op_handler, set_realm};
use std::cell::RefCell;
use std::rc::Rc;

fn ctx() -> Ctx {
    Ctx { applet_id: root::APPLET_ID.to_owned(), resource_id: Some("R1".to_owned()) }
}

#[test]
fn desktop_init_adopts_existing_notes_using_the_selected_resource_name() {
    let writes = Rc::new(RefCell::new(Vec::<(String, String)>::new()));
    let saved = writes.clone();
    set_realm(rp_applet_guest::Realm::Shared);
    set_op_handler(move |op, args| Ok(match op {
        "lock.acquire" | "lock.release" => json!({ "lockRef": "L1" }),
        "localFs.openResourceRoot" => json!({ "rootGrantId": "G1" }),
        "resource.getConfig" => json!({ "folderPath": "rightplace/docs/r1" }),
        "resources.get" => {
            assert_eq!(args, &json!({ "id": "R1" }));
            json!({ "id": "R1", "name": "Project notes", "resourceType": "docs" })
        }
        "localFs.resourceRoot.exists" => json!(saved.borrow().iter().any(|(path, _)| path == ".rightplacedoc")),
        "localFs.resourceRoot.listEntries" => json!([{ "name": "existing.md", "type": "file" }]),
        "localFs.resourceRoot.writeText" => {
            assert_eq!(args["overwrite"], false);
            saved.borrow_mut().push((args["path"].as_str().unwrap().into(), args["content"].as_str().unwrap().into()));
            Value::Null
        }
        other => panic!("unexpected operation {other}"),
    }));
    for _ in 0..2 {
        files::init_resource(&ctx(), json!({ "resourceId": "R1", "folderPath": "/project/rightplace/docs/r1" })).unwrap();
    }
    let writes = writes.borrow();
    assert_eq!(writes.iter().map(|(path, _)| path.as_str()).collect::<Vec<_>>(), [".index-html-seeded", ".rightplacedoc"]);
    let marker: Value = serde_json::from_str(&writes[1].1).unwrap();
    assert_eq!(marker["id"], "R1");
    assert_eq!(marker["name"], "Project notes");
}

#[test]
fn replays_every_recorded_typescript_case() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../parity.json")).unwrap();
    assert!(cases.len() >= 80);
    // Both realms of the four methods Node branched on are recorded.
    for verb in ["listEntries", "readFile", "writeFile"] {
        for isolated in [true, false] {
            assert!(cases.iter().any(|c| c["verb"] == verb && c["isolated"] == isolated), "{verb} isolated={isolated} has no recorded case");
        }
    }
    for case in cases {
        let name = case["name"].as_str().unwrap().to_owned();
        let verb = case["verb"].as_str().unwrap();
        let replies: Vec<Value> = case["replies"].as_array().unwrap().clone();
        let seen: Rc<RefCell<Vec<Value>>> = Rc::default();
        let queue = Rc::new(RefCell::new(replies.into_iter()));
        let (seen_in, queue_in) = (seen.clone(), queue.clone());
        set_op_handler(move |op, params| {
            if op.starts_with("lock.") {
                return Ok(json!({ "lockRef": "L1" }));
            }
            seen_in.borrow_mut().push(json!({ "op": op, "params": params }));
            match queue_in.borrow_mut().next() {
                Some(reply) if reply.get("err").is_some() => Err(("failed".into(), reply["err"].as_str().unwrap().into())),
                Some(reply) => Ok(reply["ok"].clone()),
                None => Ok(Value::Null),
            }
        });
        set_realm(if case["isolated"] == true { rp_applet_guest::Realm::Isolated } else { rp_applet_guest::Realm::Shared });
        let handler = RP_METHODS.iter().find(|(v, _)| *v == verb).unwrap().1;
        let outcome = handler(&ctx(), case["params"].clone());
        // `initResource` stamps the marker's `createdAt` with the clock; the
        // recording froze `Date.now()`.
        let mut calls = seen.borrow().clone();
        for call in &mut calls {
            if call["params"]["path"] == ".rightplacedoc" && call["params"]["content"].is_string() {
                let mut marker: Value = serde_json::from_str(call["params"]["content"].as_str().unwrap()).unwrap();
                marker["createdAt"] = json!(1_700_000_000_000i64);
                call["params"]["content"] = json!(serde_json::to_string_pretty(&marker).unwrap());
            }
        }
        assert_eq!(Value::Array(calls), case["calls"], "{name}: operation requests");
        match (&case["error"], outcome) {
            (Value::Null, Ok(result)) => assert_eq!(result, case["result"], "{name}: result"),
            (Value::String(message), Err(err)) => assert_eq!(&err.message, message, "{name}: error"),
            (expected, got) => panic!("{name}: expected {expected:?}, got {got:?}"),
        }
    }
}

/// The docx writes go to `cmd_fs_write_file_base64` with the caller's
/// absolute `path` / `basePath` (`_io.ts::writeFileBytes`); the rewritten
/// document carries the edit. Byte-for-byte parity with jszip's re-zip is not
/// expected.
#[test]
fn docx_writes_use_the_base64_command() {
    let fixture = parity_docx();
    let writes: Rc<RefCell<Vec<Value>>> = Rc::default();
    let sink = writes.clone();
    set_op_handler(move |op, params| {
        assert_eq!(op, "core.invoke");
        match params["cmd"].as_str().unwrap() {
            "cmd_fs_read_file_base64" if params["args"]["path"] == "/p/docs/r.docx" => Ok(json!(fixture)),
            "cmd_fs_read_file_base64" => Err(("failed".into(), "Cannot read file: No such file".into())),
            "cmd_fs_write_file_base64" => {
                sink.borrow_mut().push(params["args"].clone());
                Ok(Value::Null)
            }
            other => panic!("unexpected {other}"),
        }
    });
    set_realm(rp_applet_guest::Realm::Shared);
    let base = json!({ "path": "/p/docs/r.docx", "basePath": "/p/docs" });
    let replaced = docx::replace_text(&ctx(), json!({ "path": "/p/docs/r.docx", "basePath": "/p/docs", "find": "Roadmap", "replace": "Plan" })).unwrap();
    assert_eq!(replaced["replacements"], 1);
    docx::set_paragraph_text(&ctx(), json!({ "path": "/p/docs/r.docx", "basePath": "/p/docs", "paragraphIndex": 1, "text": "Only" })).unwrap();
    let converted = docx::to_markdown(&ctx(), base.clone()).unwrap();
    assert_eq!(converted["outPath"], "/p/docs/r.md");
    let writes = writes.borrow();
    assert_eq!(writes.len(), 3);
    for (write, path) in writes.iter().zip(["/p/docs/r.docx", "/p/docs/r.docx", "/p/docs/r.md"]) {
        assert_eq!(write["path"], path);
        assert_eq!(write["basePath"], "/p/docs");
    }
    use base64::Engine as _;
    let decode = |w: &Value| base64::engine::general_purpose::STANDARD.decode(w["base64"].as_str().unwrap()).unwrap();
    // The rewritten documents read back through docxExtractText.
    for (write, expected) in [(&writes[0], "Hello Plan\nSecond line"), (&writes[1], "Hello Roadmap\nOnly")] {
        let encoded = base64::engine::general_purpose::STANDARD.encode(decode(write));
        set_op_handler(move |_, _| Ok(json!(encoded)));
        assert_eq!(docx::extract_text(&ctx(), base.clone()).unwrap()["text"], expected);
    }
    assert!(String::from_utf8(decode(&writes[2])).unwrap().contains("Hello Roadmap"));
}

fn parity_docx() -> String {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../parity.json")).unwrap();
    cases.iter().find(|c| c["name"] == "docxExtractText").unwrap()["replies"][0]["ok"].as_str().unwrap().to_owned()
}

/// Excel reads go to `ctx.sdk.excel` with the lease and only the sheet
/// arguments; an error keeps the engine's prefix.
#[test]
fn excel_reads_use_the_core_excel_engine() {
    let seen = Rc::new(RefCell::new(Vec::<(String, Value)>::new()));
    let log = seen.clone();
    set_realm(rp_applet_guest::Realm::Shared);
    set_op_handler(move |op, args| {
        log.borrow_mut().push((op.to_owned(), args.clone()));
        match op {
            "localFs.openResourceRoot" => Ok(json!({ "rootGrantId": "G1" })),
            "localFs.resourceRoot.leaseFile" => Ok(json!({ "leaseId": "L1" })),
            "excel.getRange" if args["sheetIndex"] == 9 => Err(("failed".into(), "parse_error: sheet 9 out of range".into())),
            "excel.getRange" => Ok(json!({ "ok": true, "rows": [[{ "v": "a", "t": "s" }]] })),
            other => panic!("unexpected operation {other}"),
        }
    });
    let params = json!({ "inputPath": "/p/docs/Book.xlsx", "basePath": "/p/docs", "resourceId": "R1", "sheetIndex": 0, "startRow": 0, "endRow": 10 });
    let rows = read::excel(&ctx(), "cmd_excel_get_range", params.clone()).unwrap();
    assert_eq!(rows["rows"][0][0]["v"], "a");
    let calls = seen.borrow().clone();
    assert_eq!(calls[1], ("localFs.resourceRoot.leaseFile".to_owned(), json!({ "rootGrantId": "G1", "path": "Book.xlsx", "access": "read" })));
    assert_eq!(calls[2], ("excel.getRange".to_owned(), json!({ "leaseId": "L1", "sheetIndex": 0, "startRow": 0, "endRow": 10 })));
    let mut bad = params;
    bad["sheetIndex"] = json!(9);
    assert_eq!(read::excel(&ctx(), "cmd_excel_get_range", bad).unwrap_err().message, "parse_error: sheet 9 out of range");
}

/// A Core without `ctx.sdk.excel` answers `unsupported`; Docs then runs the
/// same read on its own `docs-excel` worker, as before.
#[test]
fn excel_reads_fall_back_to_the_docs_worker_on_an_older_core() {
    let seen = Rc::new(RefCell::new(Vec::<String>::new()));
    let log = seen.clone();
    set_realm(rp_applet_guest::Realm::Shared);
    set_op_handler(move |op, args| {
        log.borrow_mut().push(op.to_owned());
        match op {
            "localFs.openResourceRoot" => Ok(json!({ "rootGrantId": "G1" })),
            "localFs.resourceRoot.leaseFile" => Ok(json!({ "leaseId": "L1" })),
            "excel.workbookInfo" => Err(("unsupported".into(), "operation excel.workbookInfo is not available to portable methods".into())),
            "session.bindCurrent" => Ok(json!({ "bindingRef": "B1" })),
            "nativeJobs.start" => {
                assert_eq!(args["workerId"], "docs-excel");
                assert_eq!(args["payload"]["command"], "cmd_excel_workbook_info");
                Ok(json!({ "state": "succeeded", "jobId": "J1", "result": { "ok": true, "format": "xlsx", "sheets": [] } }))
            }
            other => panic!("unexpected operation {other}"),
        }
    });
    let info = read::excel(&ctx(), "cmd_excel_workbook_info", json!({ "inputPath": "/p/docs/Book.xlsx", "basePath": "/p/docs" })).unwrap();
    assert_eq!(info["format"], "xlsx");
    assert!(seen.borrow().contains(&"nativeJobs.start".to_owned()));
}

#[test]
fn large_text_is_cut_at_character_boundaries() {
    let text = "가나다".repeat(5) + "abc";
    let pieces = crate::root::text_pieces(&text, 4);
    assert!(pieces.iter().all(|piece| piece.len() <= 4 && !piece.is_empty()));
    assert_eq!(pieces.concat(), text);
    assert!(crate::root::text_pieces("", 4).is_empty());
}
