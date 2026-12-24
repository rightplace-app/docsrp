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

/// The docx writes replace the file inside the Docs folder (the caller's absolute `path` under
/// `basePath`); the rewritten
/// document carries the edit. Byte-for-byte parity with jszip's re-zip is not
/// expected.
#[test]
fn docx_writes_replace_the_file_in_the_folder() {
    let fixture = parity_docx();
    let writes: Rc<RefCell<Vec<Value>>> = Rc::default();
    let sink = writes.clone();
    set_op_handler(crate::shared::via_commands("/p/docs", move |op, params| {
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
    }));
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
        set_op_handler(crate::shared::via_commands("/p/docs", move |_, _| Ok(json!(encoded))));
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

#[test]
fn large_text_is_cut_at_character_boundaries() {
    let text = "가나다".repeat(5) + "abc";
    let pieces = crate::root::text_pieces(&text, 4);
    assert!(pieces.iter().all(|piece| piece.len() <= 4 && !piece.is_empty()));
    assert_eq!(pieces.concat(), text);
    assert!(crate::root::text_pieces("", 4).is_empty());
}

/// A joined synced folder that is still arriving: Core's owner code reaches the page (not `failed`),
/// so Docs shows "Syncing" and opens by itself once the folder is attached.
#[test]
fn init_keeps_the_sync_join_pending_code() {
    use rp_applet_guest::testing::set_op_handler_with_details;
    set_realm(rp_applet_guest::Realm::Shared);
    set_op_handler_with_details(|op, _| match op {
        "lock.acquire" | "lock.release" => Ok(json!({ "lockRef": "L1" })),
        "localFs.openResourceRoot" => Err((
            "failed".into(),
            "synced folder is waiting for this device".into(),
            Some(json!({ "kind": "native-capability", "code": "resource_sync_join_pending" })),
        )),
        other => panic!("unexpected operation {other}"),
    });
    let error = files::init_resource(&ctx(), json!({ "resourceId": "R1" })).unwrap_err();
    assert_eq!(error.code.as_deref(), Some("resource_sync_join_pending"));
    // Any other owner failure keeps the guest's own conversion.
    set_op_handler_with_details(|op, _| match op {
        "lock.acquire" | "lock.release" => Ok(json!({ "lockRef": "L1" })),
        _ => Err(("failed".into(), "boom".into(), Some(json!({ "kind": "native-capability", "code": "internal_error" })))),
    });
    let error = files::init_resource(&ctx(), json!({ "resourceId": "R1" })).unwrap_err();
    assert_eq!(error.code.as_deref(), Some("failed"));
}

/// A Viewer's write: Core refuses it, and its code reaches the page (not `failed`).
#[test]
fn a_refused_write_keeps_the_read_only_code() {
    use rp_applet_guest::testing::set_op_handler_with_details;
    set_realm(rp_applet_guest::Realm::Shared);
    set_op_handler_with_details(|op, _| match op {
        "localFs.openResourceRoot" => Ok(json!({ "rootGrantId": "G1" })),
        "localFs.resourceRoot.writeText" => Err((
            "failed".into(),
            "resource_read_only".into(),
            Some(json!({ "kind": "native-capability", "code": "resource_read_only" })),
        )),
        other => panic!("unexpected operation {other}"),
    });
    let params = json!({ "path": "/p/docs/note.md", "basePath": "/p/docs", "content": "x" });
    let error = files::write_file(&ctx(), params).unwrap_err();
    assert_eq!(error.code.as_deref(), Some("resource_read_only"));
}

#[test]
fn list_entries_keeps_file_size_and_modification_times() {
    set_realm(rp_applet_guest::Realm::Shared);
    set_op_handler(|op, _| Ok(match op {
        "localFs.openResourceRoot" => json!({ "rootGrantId": "G1" }),
        "localFs.resourceRoot.listEntries" => json!([
            { "name": "note.md", "type": "file", "size": 12, "modifiedAt": 1700000000000u64 },
            { "name": "sub", "type": "directory", "size": 96, "modifiedAt": 1700000000001u64 },
        ]),
        other => panic!("unexpected operation {other}"),
    }));
    let listed = files::list_entries(&ctx(), json!({ "path": "/p/docs", "basePath": "/p/docs" })).unwrap();
    assert_eq!(listed, json!([
        { "id": "/p/docs/sub", "name": "sub", "type": "folder", "modifiedAt": 1700000000001u64 },
        { "id": "/p/docs/note.md", "name": "note.md", "type": "file", "size": 12, "modifiedAt": 1700000000000u64 },
    ]));
}

/// Somebody else's Docs (`welcome: false`): an empty folder gets the markers and no welcome note.
#[test]
fn init_resource_without_welcome_writes_only_the_markers() {
    set_realm(rp_applet_guest::Realm::Shared);
    let written: std::rc::Rc<std::cell::RefCell<Vec<String>>> = Default::default();
    let seen = written.clone();
    set_op_handler(move |op, args| Ok(match op {
        "localFs.openResourceRoot" => json!({ "rootGrantId": "G1" }),
        "resource.getConfig" => json!({}),
        "localFs.resourceRoot.exists" => json!(false),
        "localFs.resourceRoot.listEntries" => json!([]),
        "localFs.resourceRoot.writeText" => {
            seen.borrow_mut().push(args["path"].as_str().unwrap().to_owned());
            serde_json::Value::Null
        }
        // The per-Resource lock and the clock are answered as absent values.
        _ => serde_json::Value::Null,
    }));
    files::init_resource(&ctx(), json!({ "resourceId": "R1", "resourceName": "Notes", "welcome": false })).unwrap();
    assert_eq!(*written.borrow(), vec![".index-html-seeded", ".rightplacedoc"]);
}

/// A snapshot written back (PDF and Word undo) passes the hash Core compares.
#[test]
fn a_binary_write_passes_the_expected_hash() {
    set_realm(rp_applet_guest::Realm::Shared);
    let hashes: std::rc::Rc<std::cell::RefCell<Vec<serde_json::Value>>> = Default::default();
    let seen = hashes.clone();
    set_op_handler(move |op, args| Ok(match op {
        "localFs.openResourceRoot" => json!({ "rootGrantId": "G1" }),
        "localFs.resourceRoot.writeBinary" => {
            seen.borrow_mut().push(args["expectedSha256"].clone());
            serde_json::Value::Null
        }
        _ => serde_json::Value::Null,
    }));
    let base = json!({ "path": "/p/docs/a.docx", "basePath": "/p/docs", "base64": "AA==", "data": [0], "expectedSha256": "abc" });
    files::write_base64(&ctx(), base.clone()).unwrap();
    files::write_binary(&ctx(), base).unwrap();
    assert_eq!(*hashes.borrow(), vec![json!("abc"), json!("abc")]);
}
