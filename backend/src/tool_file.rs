//! One file of a Local Folder, opened with Docs as a tool ("Open with > Docs"). The Local Folder
//! Applet reads and writes it: it holds the person's grant for that folder and refuses a path outside
//! it. The manifest asks the caller of these methods for the folder's permission (`local_folder:*`), so
//! Docs' own permission opens nothing here, and they reach only the kinds of file the tool needs.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

use crate::root::R;

const HOLDER: &str = "@rightplace/local-folder";
const TEXTS: &[&str] = &["md", "markdown", "html", "htm"];
/// Read only: the styles and scripts an HTML file names.
const READS: &[&str] = &["md", "markdown", "html", "htm", "css", "js", "mjs", "cjs"];
const PICTURES: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"];

fn extension(path: &str) -> String {
    let name = path.rsplit(['/', '\\']).next().unwrap_or_default();
    name.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).unwrap_or_default()
}

/// The page names the folder's Resource `hostUuid`: the `resourceId` of its call is the view it runs in.
fn call(ctx: &Ctx, params: &Value, kinds: &[&str], method: &str, more: &[&str]) -> R {
    let text = |key: &str| params[key].as_str().filter(|v| !v.is_empty()).ok_or_else(|| MethodError::invalid(format!("{key} is required")));
    let (folder_id, folder, path) = (text("hostUuid")?, text("folder")?, text("path")?);
    if !kinds.contains(&extension(path).as_str()) {
        return Err(MethodError::invalid("Docs does not open this kind of file"));
    }
    // A folder open in a Local Folder tool tab is no Resource: Core answers for it, and only while that tab has it.
    let in_tool_tab = folder_id.starts_with(&format!("tool:{HOLDER}:"));
    let rows = if in_tool_tab { Value::Null } else { ctx.op("resources.listByType", json!({ "resourceType": "folder" }))? };
    if !in_tool_tab && !rows.as_array().is_some_and(|list| list.iter().any(|row| row["id"] == folder_id)) {
        return Err(MethodError::new("The Local Folder of this file is not available to this account"));
    }
    let mut asked = json!({ "resourceId": folder_id, "basePath": folder, "path": path });
    for key in more {
        if params[*key].is_string() {
            asked[*key] = params[*key].clone();
        }
    }
    Ok(ctx.op("methods.invoke", json!({ "name": format!("{HOLDER}.{method}"), "params": asked }))?)
}

pub fn read_tool_file(ctx: &Ctx, params: Value) -> R {
    call(ctx, &params, READS, "readFile", &[])
}

pub fn read_tool_picture(ctx: &Ctx, params: Value) -> R {
    call(ctx, &params, PICTURES, "readFileBase64", &[])
}

pub fn write_tool_file(ctx: &Ctx, params: Value) -> R {
    if !params["content"].is_string() {
        return Err(MethodError::invalid("content is required"));
    }
    call(ctx, &params, TEXTS, "writeFile", &["content", "expectedSha256"])?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;

    fn ctx() -> Ctx {
        Ctx { applet_id: crate::root::APPLET_ID.to_owned(), resource_id: None }
    }

    #[test]
    fn reaches_only_the_files_the_tool_opens() {
        set_op_handler(|op, args| {
            Ok(match op {
                "resources.listByType" => json!([{ "id": "F1" }]),
                _ => args.clone(),
            })
        });
        let file = |path: &str| json!({ "hostUuid": "F1", "folder": "/w", "path": path, "content": "x" });
        assert_eq!(read_tool_file(&ctx(), file("/w/a.MD")).unwrap()["name"], "@rightplace/local-folder.readFile");
        assert!(read_tool_file(&ctx(), file("/w/key.pem")).is_err());
        assert!(write_tool_file(&ctx(), file("/w/a.md/run.sh")).is_err());
        assert!(read_tool_file(&ctx(), file("/w/a.css")).is_ok());
        assert!(write_tool_file(&ctx(), file("/w/a.css")).is_err());
        assert!(read_tool_picture(&ctx(), file("/w/a.md")).is_err());
        let mut other = file("/w/a.md");
        let mut tab = file("/w/a.md");
        tab["hostUuid"] = json!("tool:@rightplace/local-folder:t1");
        assert_eq!(read_tool_file(&ctx(), tab.clone()).unwrap()["params"]["resourceId"], "tool:@rightplace/local-folder:t1");
        tab["hostUuid"] = json!("tool:@acme/other:t1");
        assert!(read_tool_file(&ctx(), tab).is_err());
        other["hostUuid"] = json!("F2");
        assert!(write_tool_file(&ctx(), other).is_err());
    }
}
