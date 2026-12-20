//! `callStockImages { method, params }`: the page's stock image picker reaches the
//! Stock Images Applet through this method, because a framed page may call only its
//! own methods. It forwards one of `STOCK_IMAGES_METHODS` with `params` unchanged
//! (`methods.invoke`) and returns the result unchanged, as People's `callSource` does.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

use crate::root::R;

const STOCK_IMAGES_APPLET: &str = "@wiredwp.com/stock-images";
const STOCK_IMAGES_METHODS: [&str; 4] = ["search", "featured", "download", "fetchToTemp"];

pub fn call_stock_images(ctx: &Ctx, request: Value) -> R {
    let method = request.get("method").and_then(Value::as_str).ok_or_else(|| MethodError::invalid("method is required"))?;
    if !STOCK_IMAGES_METHODS.contains(&method) {
        return Err(MethodError::invalid(format!("{method} is not a Stock Images method Docs uses")));
    }
    let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
    Ok(ctx.op("methods.invoke", json!({ "name": format!("{STOCK_IMAGES_APPLET}.{method}"), "params": params }))?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::cell::RefCell;
    use std::rc::Rc;

    fn ctx() -> Ctx {
        Ctx { applet_id: crate::root::APPLET_ID.to_owned(), resource_id: Some("R1".to_owned()) }
    }

    #[test]
    fn forwards_a_listed_method_unchanged() {
        let calls = Rc::new(RefCell::new(Vec::<(String, Value)>::new()));
        let log = calls.clone();
        set_op_handler(move |op, args| {
            log.borrow_mut().push((op.to_owned(), args.clone()));
            Ok(json!({ "results": [] }))
        });
        let out = call_stock_images(&ctx(), json!({ "method": "search", "params": { "provider": "unsplash", "q": "sea" } })).unwrap();
        assert_eq!(out, json!({ "results": [] }));
        assert_eq!(
            calls.borrow()[0],
            ("methods.invoke".to_owned(), json!({ "name": "@wiredwp.com/stock-images.search", "params": { "provider": "unsplash", "q": "sea" } }))
        );
    }

    #[test]
    fn refuses_an_unlisted_method() {
        let calls = Rc::new(RefCell::new(0));
        let count = calls.clone();
        set_op_handler(move |_, _| {
            *count.borrow_mut() += 1;
            Ok(Value::Null)
        });
        assert!(call_stock_images(&ctx(), json!({ "method": "health", "params": {} })).is_err());
        assert!(call_stock_images(&ctx(), json!({})).is_err());
        assert_eq!(*calls.borrow(), 0);
    }
}
