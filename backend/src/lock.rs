//! L1 (desktop-design.md §23.3.9): the Node code serialized work with a
//! module-level queue per key; this is the same serialization through Core's
//! `lock.acquire` / `lock.release`.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

/// Run `action` while holding the lock `key`. The lock is released on every
/// path (a failed release is ignored: Core also releases at invocation end).
pub fn with_lock<T>(ctx: &Ctx, key: &str, action: impl FnOnce() -> Result<T, MethodError>) -> Result<T, MethodError> {
    let granted = ctx.op("lock.acquire", json!({ "key": key }))?;
    let lock_ref = granted.get("lockRef").cloned().unwrap_or(Value::Null);
    let outcome = action();
    let _ = ctx.op("lock.release", json!({ "lockRef": lock_ref }));
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::cell::RefCell;
    use std::rc::Rc;

    type Log = Rc<RefCell<Vec<(String, Value)>>>;

    fn ctx() -> Ctx {
        Ctx { applet_id: "@rightplace/docs".into(), resource_id: Some("r1".into()) }
    }

    fn record(fail_open: bool, marker_exists: bool) -> Log {
        let log: Log = Default::default();
        let sink = log.clone();
        set_op_handler(move |name, params| {
            sink.borrow_mut().push((name.to_owned(), params.clone()));
            match name {
                "lock.acquire" => Ok(json!({ "lockRef": "L1" })),
                "lock.release" => Ok(json!({ "released": true })),
                "localFs.openResourceRoot" if fail_open => Err(("failed".into(), "boom".into())),
                "localFs.openResourceRoot" => Ok(json!({ "rootGrantId": "g" })),
                "localFs.resourceRoot.listEntries" => Ok(json!([])),
                "localFs.resourceRoot.exists" => Ok(json!(marker_exists)),
                "resource.getConfig" => Ok(json!({})),
                "core.invoke" if fail_open => Err(("failed".into(), "Path traversal detected".into())),
                "core.invoke" => Ok(json!([])),
                _ => Err(("unsupported".into(), name.to_owned())),
            }
        });
        log
    }

    fn names(log: &Log) -> Vec<String> {
        log.borrow().iter().map(|(n, _)| n.clone()).collect()
    }

    #[test]
    fn init_resource_holds_the_resource_lock_around_every_op() {
        let log = record(false, true);
        crate::files::init_resource(&ctx(), json!({ "resourceId": "res-9" })).unwrap();
        let ops = names(&log);
        assert_eq!(ops.first().unwrap(), "lock.acquire");
        assert_eq!(ops.last().unwrap(), "lock.release");
        assert!(ops.len() > 2);
        assert_eq!(log.borrow()[0].1, json!({ "key": "resource:res-9" }));
        assert_eq!(log.borrow().last().unwrap().1, json!({ "lockRef": "L1" }));
    }

    #[test]
    fn init_resource_releases_when_the_span_fails() {
        let log = record(true, true);
        assert!(crate::files::init_resource(&ctx(), json!({ "resourceId": "res-9" })).is_err());
        assert_eq!(names(&log), ["lock.acquire", "localFs.openResourceRoot", "lock.release"]);
    }

    #[test]
    fn scans_hold_the_project_lock_around_the_scan() {
        for (verb, params) in [
            ("scanLinks", json!({ "projectId": "p1", "folderPath": "/x" })),
            ("getBacklinks", json!({ "projectId": "p1", "fileName": "a", "folderPath": "/x" })),
            ("getTags", json!({ "projectId": "p1", "folderPath": "/x" })),
            ("getUnlinkedMentions", json!({ "projectId": "p1", "folderPath": "/x", "fileName": "a" })),
        ] {
            let log = record(false, true);
            let out = match verb {
                "scanLinks" => crate::engine::scan_links(&ctx(), params),
                "getBacklinks" => crate::engine::get_backlinks(&ctx(), params),
                "getTags" => crate::engine::get_tags(&ctx(), params),
                _ => crate::engine::get_unlinked_mentions(&ctx(), params),
            };
            out.unwrap();
            assert_eq!(names(&log), ["lock.acquire", "localFs.openResourceRoot", "localFs.resourceRoot.listEntries", "lock.release"], "{verb}");
            assert_eq!(log.borrow()[0].1, json!({ "key": "project-scan:p1" }), "{verb}");
        }
    }

    #[test]
    fn scan_releases_when_the_scan_fails() {
        let log = record(true, true);
        assert!(crate::engine::scan_links(&ctx(), json!({ "projectId": "p1", "folderPath": "/x" })).is_err());
        assert_eq!(names(&log), ["lock.acquire", "localFs.openResourceRoot", "lock.release"]);
    }
}
