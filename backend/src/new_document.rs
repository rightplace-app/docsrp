//! Creation is rooted in the selected Docs resource. Publish the scene package
//! as one directory and use create-only writes for new files.
use crate::lock::with_lock;
use crate::root::{relative, Root, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

pub fn create(ctx: &Ctx, mut input: Value) -> R {
    crate::file_name::compose_last_component(&mut input, "path");
    let path = relative(&input, "path")?;
    let name = path.rsplit('/').next().unwrap_or_default();
    let kind = input["kind"].as_str().unwrap_or_default();
    let extension = match kind {
        "Markdown" => ".md",
        "CSV" => ".csv",
        "Canvas" => ".rpcanvas",
        _ => return Err(MethodError::new("Unknown Docs file type")),
    };
    if name.starts_with('.') || !name.ends_with(extension) || name.len() <= extension.len() {
        return Err(MethodError::new("File name does not match its type"));
    }
    crate::file_name::check_path(name, false)?;
    let root = Root::open(ctx)?;
    let resource = ctx.resource_id.as_deref().ok_or_else(|| MethodError::new("Missing Docs resource"))?;
    with_lock(ctx, &format!("docs-files:{resource}"), || {
        if root.exists(&path)? { return Err(MethodError::new("A file with this name already exists.")); }
        if kind == "Canvas" {
            let staging = format!("{path}.{}.creating", rp_applet_guest::uuid_v4());
            let scene = json!({"version": 2, "pages": [{
                "id": rp_applet_guest::uuid_v4(), "name": "Page 1", "order": 0, "elements": [], "appState": {}
            }], "fileMetas": []});
            root.call("mkdir", &format!("{staging}/assets"), json!({}))?;
            let result = root.write_text(&format!("{staging}/canvas.json"), &scene.to_string(), false)
                .and_then(|_| root.call("rename", &staging, json!({"to": path})));
            if result.is_err() { let _ = root.call("delete", &staging, json!({})); }
            result?;
        } else if kind == "CSV" {
            crate::csv_files::recover(ctx, &root)?;
            crate::csv_files::check_no_layout(&root, &path)?;
            if let Some(layout) = input.get("layout").and_then(Value::as_str) {
                if !crate::csv::is_layout(layout) { return Err(MethodError::invalid("Invalid layout database")); }
                crate::csv_files::create(ctx, &root, &path, layout)?;
            } else {
                root.write_text(&path, "", false)?;
            }
        } else {
            root.write_text(&path, "", false)?;
        }
        Ok(Value::Null)
    })
}
