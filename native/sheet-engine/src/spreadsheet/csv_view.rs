//! Non-destructive CSV views. Only the visible row order is cached. The CSV
//! and the journal remain the owners of cell values and physical row numbers.

use std::cmp::Ordering;
use std::collections::HashMap;

use serde::Deserialize;
use serde_json::{json, Value};

use super::OpenFile;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub(super) struct ViewSpec {
    #[serde(default)]
    sorts: Vec<SortRule>,
    #[serde(default)]
    filters: Vec<FilterRule>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
struct SortRule {
    col: usize,
    dir: Direction,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Direction {
    Asc,
    Desc,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
struct FilterRule {
    col: usize,
    op: FilterOp,
    #[serde(default)]
    value: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum FilterOp {
    Eq,
    Neq,
    Contains,
    NotContains,
    Gt,
    Gte,
    Lt,
    Lte,
    IsEmpty,
    IsNotEmpty,
}

struct PreparedFilter {
    col: usize,
    op: FilterOp,
    folded: String,
    number: Option<f64>,
}

impl PreparedFilter {
    fn new(rule: &FilterRule) -> Self {
        Self {
            col: rule.col,
            op: rule.op,
            folded: rule.value.to_lowercase(),
            number: number(&rule.value),
        }
    }

    fn matches(&self, cell: &str) -> bool {
        match self.op {
            FilterOp::IsEmpty => cell.trim().is_empty(),
            FilterOp::IsNotEmpty => !cell.trim().is_empty(),
            FilterOp::Eq => cell.to_lowercase() == self.folded,
            FilterOp::Neq => cell.to_lowercase() != self.folded,
            FilterOp::Contains => cell.to_lowercase().contains(&self.folded),
            FilterOp::NotContains => !cell.to_lowercase().contains(&self.folded),
            op => number(cell)
                .zip(self.number)
                .is_some_and(|(cell, value)| match op {
                    FilterOp::Gt => cell > value,
                    FilterOp::Gte => cell >= value,
                    FilterOp::Lt => cell < value,
                    FilterOp::Lte => cell <= value,
                    _ => unreachable!(),
                }),
        }
    }
}

fn number(value: &str) -> Option<f64> {
    value
        .replace(',', "")
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite())
}

enum SortValue {
    Number(f64),
    Text(String),
    Empty,
}

impl SortValue {
    fn new(value: String) -> Self {
        if value.trim().is_empty() {
            return Self::Empty;
        }
        if let Some(number) = number(&value) {
            return Self::Number(number);
        }
        Self::Text(value.to_lowercase())
    }

    fn compare(&self, other: &Self, direction: Direction) -> Ordering {
        let order = match (self, other) {
            (Self::Empty, Self::Empty) => return Ordering::Equal,
            (Self::Empty, _) => return Ordering::Greater,
            (_, Self::Empty) => return Ordering::Less,
            (Self::Number(a), Self::Number(b)) => a.total_cmp(b),
            (Self::Text(a), Self::Text(b)) => a.cmp(b),
            // Group numbers and text explicitly so mixed values have a total
            // order. Direct text-to-number collation would be nontransitive.
            (Self::Number(_), Self::Text(_)) => Ordering::Less,
            (Self::Text(_), Self::Number(_)) => Ordering::Greater,
        };
        if direction == Direction::Desc {
            order.reverse()
        } else {
            order
        }
    }
}

pub(super) struct CachedView {
    spec: ViewSpec,
    rows: Vec<usize>,
}

impl OpenFile {
    fn ensure_view(&mut self, spec: ViewSpec) -> Result<(), String> {
        if self.view.as_ref().is_none_or(|view| view.spec != spec) {
            let rows = self.scan_view(&spec)?;
            self.view = Some(CachedView { spec, rows });
        }
        Ok(())
    }

    pub(super) fn view_order(
        &mut self,
        spec: ViewSpec,
        from: usize,
        count: usize,
    ) -> Result<Value, String> {
        const MAX_ORDER_WINDOW: usize = 200_000;
        self.ensure_view(spec)?;
        let rows = &self.view.as_ref().expect("view was built").rows;
        let start = from.min(rows.len());
        let end = from
            .saturating_add(count.min(MAX_ORDER_WINDOW))
            .min(rows.len());
        Ok(json!({
            "from": from,
            "rowCount": rows.len(),
            "revision": self.revision(),
            "rowIndices": &rows[start..end],
        }))
    }

    pub(super) fn view_window(
        &mut self,
        spec: ViewSpec,
        from: usize,
        count: usize,
    ) -> Result<Value, String> {
        self.ensure_view(spec)?;
        let cols = self.col_count().max(1);
        let order = &self.view.as_ref().expect("view was built").rows;
        let limit = self.window_limit(count, cols);
        let rows = if from < order.len() {
            order[from..from.saturating_add(limit).min(order.len())].to_vec()
        } else {
            Vec::new()
        };
        let row_count = order.len();
        let mut cache = HashMap::new();
        let mut visible = Vec::with_capacity(rows.len());
        for row in rows {
            if !cache.contains_key(&row) {
                let fields = self.file_rows(row, row + 1)?.pop().unwrap_or_default();
                cache.insert(row, fields);
            }
            visible.push(self.grid_row(&mut cache, row, cols));
        }
        Ok(json!({
            "rowCount": row_count,
            "colCount": self.col_count(),
            "from": from,
            "revision": self.revision(),
            "rows": visible,
        }))
    }

    fn scan_view(&mut self, spec: &ViewSpec) -> Result<Vec<usize>, String> {
        const SCAN_ROWS: usize = 256;
        let row_count = self.row_count();
        let filters: Vec<_> = spec.filters.iter().map(PreparedFilter::new).collect();
        let mut matches = Vec::new();
        for from in (0..row_count).step_by(SCAN_ROWS) {
            let to = from.saturating_add(SCAN_ROWS).min(row_count);
            let mut cache: HashMap<_, _> = self
                .file_rows(from, to)?
                .into_iter()
                .enumerate()
                .map(|(index, row)| (from + index, row))
                .collect();
            for row in from..to {
                if filters
                    .iter()
                    .any(|filter| !filter.matches(&self.cell_display(&mut cache, filter.col, row)))
                {
                    continue;
                }
                let keys = spec
                    .sorts
                    .iter()
                    .map(|sort| SortValue::new(self.cell_display(&mut cache, sort.col, row)))
                    .collect::<Vec<_>>();
                matches.push((row, keys));
            }
        }
        if !spec.sorts.is_empty() {
            matches.sort_unstable_by(|(left_row, left), (right_row, right)| {
                left.iter()
                    .zip(right)
                    .zip(&spec.sorts)
                    .map(|((left, right), sort)| left.compare(right, sort.dir))
                    .find(|order| *order != Ordering::Equal)
                    .unwrap_or_else(|| left_row.cmp(right_row))
            });
        }
        Ok(matches.into_iter().map(|(row, _)| row).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::super::dispatch;
    use serde_json::json;

    #[test]
    fn filters_combine_and_sorts_keep_ties_and_blank_rows_in_order() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("rules.csv");
        let data = "Banana,30\napple,10\ncherry,20\n ,\nbanana,20\n";
        std::fs::write(&path, data).unwrap();
        let order = |view| {
            dispatch(
                &path,
                "docs_csv_view_rows",
                &json!({ "view": view, "orderOnly": true }),
            )
            .unwrap()["rowIndices"]
                .clone()
        };
        assert_eq!(
            order(json!({ "filters": [
            {"col":0,"op":"contains","value":"AN"},
            {"col":1,"op":"gt","value":"25"},
        ] })),
            json!([0])
        );
        assert_eq!(
            order(json!({ "filters": [{"col":0,"op":"isEmpty"}] })),
            json!([3])
        );
        assert_eq!(
            order(json!({ "sorts": [{"col":0,"dir":"desc"},{"col":1,"dir":"asc"}] })),
            json!([2, 4, 0, 1, 3])
        );
        assert_eq!(std::fs::read_to_string(path).unwrap(), data);
    }

    #[test]
    fn filtered_windows_sort_the_whole_file_and_keep_physical_coordinates() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("view.csv");
        let mut csv = "10,keep\n30,hide\n10,keep\n".to_owned();
        csv.push_str(&"99,hide\n".repeat(259));
        csv.push_str("=1+1,keep\n,keep\ntext,keep\n");
        std::fs::write(&path, &csv).unwrap();
        let spec = json!({ "sorts":[{"col":0,"dir":"asc"}], "filters":[{"col":1,"op":"eq","value":"KEEP"}] });

        let start = dispatch(
            &path,
            "docs_csv_view_rows",
            &json!({ "view": spec, "count": 2 }),
        )
        .unwrap();
        assert_eq!(start["rowCount"], 5);
        assert_eq!(start["rows"][0]["rowIndex"], 262);
        assert_eq!(
            start["rows"][0]["cells"]["A"],
            json!({ "raw": "=1+1", "display": "2" })
        );
        assert_eq!(start["rows"][1]["rowIndex"], 0);
        let end = dispatch(
            &path,
            "docs_csv_view_rows",
            &json!({ "view": spec, "from": 2 }),
        )
        .unwrap();
        assert_eq!(end["revision"], start["revision"]);
        let order = dispatch(
            &path,
            "docs_csv_view_rows",
            &json!({ "view": spec, "orderOnly": true }),
        )
        .unwrap();
        assert_eq!(order["revision"], start["revision"]);
        assert_eq!(order["rowIndices"], json!([262, 0, 2, 264, 263]));
        let indices: Vec<_> = end["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["rowIndex"].as_u64().unwrap())
            .collect();
        assert_eq!(indices, vec![2, 264, 263]);
        assert_eq!(std::fs::read_to_string(path).unwrap(), csv);
    }

    #[test]
    fn journal_changes_invalidate_the_cached_order_and_filter_result() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("journal.csv");
        let old = "1,no\n20,yes\n";
        std::fs::write(&path, old).unwrap();
        let spec = json!({ "sorts":[{"col":0,"dir":"desc"}], "filters":[{"col":1,"op":"eq","value":"yes"}] });
        let first = dispatch(&path, "docs_csv_view_rows", &json!({ "view": spec })).unwrap();
        assert_eq!(first["rows"][0]["rowIndex"], 1);

        let new = dispatch(
            &path,
            "docs_csv_set",
            &json!({ "edits": [[0, 1, "yes"],[0, 0, "50"]], "version": "next" }),
        )
        .unwrap();
        assert_eq!(new["ok"], true);
        let result = dispatch(
            &path,
            "docs_csv_view_rows",
            &json!({ "view": spec, "journalVersion": "next" }),
        )
        .unwrap();
        assert_ne!(result["revision"], first["revision"]);
        assert_eq!(result["rowCount"], 2);
        assert_eq!(result["rows"][0]["rowIndex"], 0);
        assert_eq!(result["rows"][0]["cells"]["A"]["raw"], "50");
        assert_eq!(std::fs::read_to_string(path).unwrap(), old);
    }
}
