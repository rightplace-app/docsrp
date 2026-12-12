use super::{
    coded, layout_bytes, sha256_hex, u64_arg, CsvSheet, HistoryCursor, Journal, CHANGED_ON_DISK,
    MAX_LAYOUT_BYTES,
};
use crate::root::R;
use rp_applet_guest::MethodError;
use serde_json::{json, Value};

#[derive(Clone, Copy)]
enum Operation {
    InsertRows,
    DeleteRows,
    InsertCols,
    DeleteCols,
}
serde_unit_enum!(Operation {
    InsertRows => "insert_rows",
    DeleteRows => "delete_rows",
    InsertCols => "insert_cols",
    DeleteCols => "delete_cols",
});

#[derive(Clone)]
pub(super) struct StructuralEdit {
    op: Operation,
    at: u64,
    count: u64,
    base_sha: String,
}
serde_struct!(StructuralEdit { op: Operation => "op", at: u64 => "at", count: u64 => "count", base_sha: String => "base_sha" });

impl StructuralEdit {
    pub(super) fn base_sha(&self) -> &str {
        &self.base_sha
    }

    fn is_row_edit(&self) -> bool {
        matches!(self.op, Operation::InsertRows | Operation::DeleteRows)
    }

    fn is_insert(&self) -> bool {
        matches!(self.op, Operation::InsertRows | Operation::InsertCols)
    }

    /// The new index of an existing row or column. Deleted indices disappear.
    fn remap(&self, index: u64) -> Option<u64> {
        if index < self.at {
            Some(index)
        } else if self.is_insert() {
            index.checked_add(self.count)
        } else if index - self.at < self.count {
            None
        } else {
            Some(index - self.count)
        }
    }

    fn remap_layout(&self, layout: &mut Value) {
        let axis_keys = if self.is_row_edit() {
            "rowHeights"
        } else {
            "colWidths"
        };
        if let Some(items) = layout[axis_keys].as_object_mut() {
            *items = std::mem::take(items)
                .into_iter()
                .filter_map(|(key, value)| {
                    let Ok(index) = key.parse() else {
                        return Some((key, value));
                    };
                    self.remap(index).map(|index| (index.to_string(), value))
                })
                .collect();
        }
        if let Some(styles) = layout["cellStyles"].as_object_mut() {
            *styles = std::mem::take(styles)
                .into_iter()
                .filter_map(|(key, value)| {
                    let Some((col, row)) = key.split_once(':') else {
                        return Some((key, value));
                    };
                    let (Ok(col), Ok(row)) = (col.parse::<u64>(), row.parse::<u64>()) else {
                        return Some((key, value));
                    };
                    let key = if self.is_row_edit() {
                        format!("{col}:{}", self.remap(row)?)
                    } else {
                        format!("{}:{row}", self.remap(col)?)
                    };
                    Some((key, value))
                })
                .collect();
        }
        if !self.is_row_edit() {
            remap_entries(&mut layout["columns"], "colIndex", |col| self.remap(col));
        }
        if let Some(views) = layout["views"].as_array_mut() {
            for view in views {
                let Some(mut config) = view["configJson"]
                    .as_str()
                    .and_then(|text| serde_json::from_str::<Value>(text).ok())
                    .filter(Value::is_object)
                else {
                    continue;
                };
                if self.is_row_edit() {
                    if let Some(frozen) = config["frozenRows"]
                        .as_u64()
                        .filter(|frozen| *frozen > self.at)
                    {
                        let new_count = if self.is_insert() {
                            frozen.saturating_add(self.count)
                        } else {
                            frozen - self.count.min(frozen - self.at)
                        };
                        config["frozenRows"] = json!(new_count);
                    }
                } else {
                    for key in ["sorts", "filters"] {
                        remap_entries(&mut config[key], "col", |col| self.remap(col));
                    }
                }
                view["configJson"] = json!(config.to_string());
            }
        }
    }
}

fn remap_entries(array: &mut Value, key: &str, remap: impl Fn(u64) -> Option<u64>) {
    if let Some(items) = array.as_array_mut() {
        items.retain_mut(|entry| {
            let Some(index) = entry[key].as_u64() else {
                return true;
            };
            let Some(next) = remap(index) else {
                return false;
            };
            entry[key] = json!(next);
            true
        });
    }
}

impl CsvSheet<'_> {
    pub(super) fn file_sha(&self) -> Result<String, MethodError> {
        let reply = self.worker(
            "docs_csv_rows",
            json!({ "count": 0, "wantSha": true }),
            None,
        )?;
        reply["sha256"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| coded("The current CSV fingerprint could not be read."))
    }

    pub(super) fn structural_chunk(&self, edit: &StructuralEdit, offset: u64) -> R {
        self.worker_raw(
            "docs_csv_structure_chunk",
            json!({ "edit": edit, "baseSha": edit.base_sha(), "offset": offset }),
        )
    }

    /// Guard against stale column/row coordinates from a different layout.
    pub(super) fn check_layout_before_structure(&self) -> Result<(), MethodError> {
        if let Some((_, raw)) = self.pending_layout()? {
            let pending: Value = serde_json::from_str(&raw)
                .map_err(|_| coded("layout_invalid: Unsaved formatting could not be read."))?;
            let rel = self.layout_rel();
            let actual = if self.root.exists(&rel)? {
                Some(sha256_hex(&self.root.read_text(&rel)?))
            } else {
                None
            };
            let expected = pending["base"]
                .as_str()
                .filter(|base| !matches!(*base, "sqlite" | "new"));
            if actual.as_deref() != expected {
                return Err(coded(
                    "layout_changed_on_disk: This sheet's formatting changed on disk.",
                ));
            }
        }
        Ok(())
    }

    pub(super) fn change_structure(&self, command: &str, args: &Value) -> R {
        let (op, at_key) = match command {
            "cmd_sheet_insert_rows" => (Operation::InsertRows, "atRow"),
            "cmd_sheet_delete_rows" => (Operation::DeleteRows, "fromRow"),
            "cmd_sheet_insert_cols" => (Operation::InsertCols, "atCol"),
            "cmd_sheet_delete_cols" => (Operation::DeleteCols, "fromCol"),
            _ => return Err(MethodError::invalid("Unknown CSV structure command")),
        };
        let at = u64_arg(args, at_key)?;
        let count = u64_arg(args, "count")?;
        if count == 0 || count > 10_000 {
            return Err(MethodError::invalid("Invalid CSV structure count"));
        }

        self.flush()?;
        let stamp = self.stamp()?;
        let edit = StructuralEdit {
            op,
            at,
            count,
            base_sha: self.file_sha()?,
        };
        // The worker validates the file-dependent range before a receipt is
        // published. The first chunk also primes its save cache.
        self.structural_chunk(&edit, 0)?;
        let layout = self.layout()?;
        if self.stamp()? != stamp {
            return Err(coded(CHANGED_ON_DISK));
        }
        let layout = layout.map(|(mut layout, source)| {
            edit.remap_layout(&mut layout);
            (layout, source)
        });
        if let Some((layout, _)) = &layout {
            if layout_bytes(layout, Some(edit.base_sha()))?.len() > MAX_LAYOUT_BYTES {
                return Err(coded(
                    "layout_too_large: This sheet has too much formatting to save.",
                ));
            }
        }
        let journal = Journal {
            base: stamp,
            structure: Some(edit),
            // Entries describe absolute coordinates in the original grid.
            // Publish an empty cursor only after the structural save commits.
            history: Some(HistoryCursor::default()),
            updated_at: super::now_ms(),
            ..Default::default()
        };
        if let Some((layout, source)) = layout {
            self.publish_layout(journal, &layout, &source)?;
        } else {
            self.kv_set(&self.key(), &journal.to_json())?;
        }
        self.flush()
    }

    pub(super) fn archive_structure(&self, journal: &Journal) -> R {
        let layout = self.pending_layout()?.map(|(_, raw)| raw);
        let receipt = json!({ "journal": journal.to_json(), "layout": layout });
        self.kv_set_big(
            &format!("csvj-kept:{}:{}", self.rel, super::now_ms()),
            &receipt.to_string(),
        )?;
        self.clear_journal(journal)?;
        Ok(Value::Null)
    }

    pub(super) fn write_structural_inline(&self, expected: &str, text: &Value) -> R {
        self.root.call(
            "writeText",
            &self.rel,
            json!({ "content": text, "overwrite": true, "expectedSha256": expected }),
        )
    }

    /// A write stream on a write lease of this file: every replace of the CSV (cell save,
    /// structural edit, import) opens it this way.
    pub(super) fn begin_structural_write(&self) -> R {
        let lease = self
            .root
            .call("leaseFile", &self.rel, json!({ "access": "write" }))?;
        Ok(self.ctx.op(
            "localFs.beginWrite",
            json!({ "leaseId": lease["leaseId"], "overwrite": true, "bindingRef": self.binding }),
        )?)
    }
}

#[cfg(test)]
mod serde_shape_tests {
    use super::*;

    /// The stored and worker-bound shape the derive wrote (`serde_shape.rs`).
    #[test]
    fn structural_edit_keeps_its_shape() {
        let edit: StructuralEdit = serde_json::from_str(r#"{"base_sha":"s","count":2,"at":3,"op":"delete_cols","x":1}"#).unwrap();
        assert_eq!(serde_json::to_string(&edit).unwrap(), r#"{"op":"delete_cols","at":3,"count":2,"base_sha":"s"}"#);
        assert!(serde_json::from_str::<StructuralEdit>(r#"{"op":"DeleteCols","at":3,"count":2,"base_sha":"s"}"#).is_err());
        assert!(serde_json::from_str::<StructuralEdit>(r#"{"op":"insert_rows","at":3,"count":2}"#).is_err());
        let seq: StructuralEdit = serde_json::from_str(r#"["insert_rows",1,2,"s"]"#).unwrap();
        assert_eq!(json!(seq), json!({ "op": "insert_rows", "at": 1, "count": 2, "base_sha": "s" }));
    }
}
