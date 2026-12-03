use super::{
    coded, empty_layout, layout_bytes, now_ms, u64_arg, CsvSheet, LayoutSource, CHANGED_ON_DISK,
    MAX_LAYOUT_BYTES,
};
use crate::root::R;
use rp_applet_guest::MethodError;
use serde_json::{json, Map, Value};
use std::collections::HashSet;

fn selected_column(layout: &Value, index: u64) -> Option<&Value> {
    layout["columns"]
        .as_array()?
        .iter()
        .find(|column| column["colIndex"].as_u64() == Some(index))
}

fn normalized_options(kind: &str, options: &Value) -> Result<Value, MethodError> {
    if !matches!(kind, "singleSelect" | "multiSelect") {
        return Ok(json!({}));
    }
    let choices = options["choices"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    let mut configured = Vec::with_capacity(choices.len());
    for choice in choices {
        let id = choice["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or_else(|| MethodError::invalid("A choice is missing its ID."))?;
        let label = choice["label"]
            .as_str()
            .map(str::trim)
            .filter(|label| !label.is_empty())
            .ok_or_else(|| MethodError::invalid("Give each choice a label."))?;
        if !ids.insert(id) || !names.insert(label) {
            return Err(MethodError::invalid("Choice labels must be unique."));
        }
        let mut next = json!({ "id": id, "label": label });
        if let Some(color) = choice["color"].as_str().filter(|color| {
            color.len() == 7
                && color.starts_with('#')
                && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
        }) {
            next["color"] = json!(color);
        }
        configured.push(next);
    }
    Ok(json!({ "choices": configured }))
}

fn configure_column(
    previous: Option<&Value>,
    index: u64,
    patch: &Map<String, Value>,
) -> Result<Value, MethodError> {
    let get = |key: &str| {
        patch
            .get(key)
            .or_else(|| previous.and_then(|column| column.get(key)))
    };
    let name = get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .ok_or_else(|| MethodError::invalid("Give the column a name."))?;
    let kind = get("type").and_then(Value::as_str).unwrap_or("text");
    if !matches!(
        kind,
        "text" | "longText" | "number" | "checkbox" | "date" | "singleSelect" | "multiSelect"
    ) {
        return Err(MethodError::invalid("Unsupported CSV column type."));
    }
    let options = normalized_options(kind, get("options").unwrap_or(&Value::Null))?;
    let now = now_ms();
    let mut column = previous.cloned().unwrap_or_else(|| {
        json!({
            "id": rp_applet_guest::uuid_v4(),
            "isPrimary": false,
            "createdAt": now,
        })
    });
    column["colIndex"] = json!(index);
    column["sortOrder"] = json!(index);
    column["name"] = json!(name);
    column["type"] = json!(kind);
    column["options"] = options;
    if previous != Some(&column) {
        column["updatedAt"] = json!(now);
    }
    Ok(column)
}

pub(super) fn columns(layout: &Value) -> Value {
    layout["columns"]
        .as_array()
        .cloned()
        .map(Value::Array)
        .unwrap_or_else(|| json!([]))
}

impl CsvSheet<'_> {
    pub(super) fn change_column_configuration(&self, args: &Value) -> R {
        let col = u64_arg(args, "col")?;
        let patch = match args.get("patch") {
            Some(Value::Null) => None,
            Some(Value::Object(patch)) => Some(patch),
            _ => return Err(MethodError::invalid("A column configuration is required.")),
        };
        self.journal_for_edit()?;
        let stamp = self.stamp()?;
        let window = self.window(0, 0)?;
        if col >= window["colCount"].as_u64().unwrap_or(0) {
            return Err(MethodError::invalid("This column is outside the sheet."));
        }
        let existing = self.layout()?;
        if existing.is_none() && patch.is_none() {
            return Ok(
                json!({ "result": { "column": null, "formatting": false }, "csvChanged": false }),
            );
        }
        let (mut layout, source) = existing.unwrap_or_else(|| (empty_layout(), LayoutSource::New));
        if !layout.is_object() {
            return Err(coded(
                "layout_invalid: The sheet's layout file could not be read.",
            ));
        }
        let previous = selected_column(&layout, col);
        let configured = patch
            .map(|patch| configure_column(previous, col, patch))
            .transpose()?;
        if configured.as_ref() == previous {
            let saved = if self.pending_layout()?.is_some() {
                let sha = self.file_sha()?;
                if self.stamp()? != stamp {
                    return Err(coded(CHANGED_ON_DISK));
                }
                self.save_layout(Some(&sha))?
            } else {
                false
            };
            return Ok(
                json!({ "result": { "column": configured, "formatting": true }, "csvChanged": saved }),
            );
        }

        let mut fields = columns(&layout).as_array().cloned().unwrap_or_default();
        fields.retain(|column| column["colIndex"].as_u64() != Some(col));
        fields.extend(configured.iter().cloned());
        fields.sort_by_key(|column| column["colIndex"].as_u64().unwrap_or(u64::MAX));
        layout["columns"] = Value::Array(fields);
        let sha = self.file_sha()?;
        if self.stamp()? != stamp {
            return Err(coded(CHANGED_ON_DISK));
        }
        if layout_bytes(&layout, Some(&sha))?.len() > MAX_LAYOUT_BYTES {
            return Err(coded(
                "layout_too_large: This sheet has too much formatting to save.",
            ));
        }
        self.set_layout(&layout, &source)?;
        let saved = self.save_layout(Some(&sha))?;
        Ok(json!({ "result": { "column": configured, "formatting": true }, "csvChanged": saved }))
    }
}
