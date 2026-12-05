use std::collections::{HashMap, HashSet};

use super::types::letter_to_col;

/// Evaluate a formula string using a generic cell resolver.
/// `resolve` returns the raw value of a cell at (col, row), or None if empty.
/// `evaluating` tracks cells currently being evaluated (circular reference detection).
/// `cache` memoizes resolved cell values.
pub fn evaluate(
    resolve: &dyn Fn(i64, i64) -> Option<String>,
    formula: &str,
    evaluating: &mut HashSet<(i64, i64)>,
    cache: &mut HashMap<(i64, i64), String>,
    self_col: i64,
    self_row: i64,
) -> String {
    let expr = formula.strip_prefix('=').unwrap_or(formula).trim();

    if evaluating.contains(&(self_col, self_row)) {
        return "#CIRC!".to_string();
    }
    evaluating.insert((self_col, self_row));

    let result = eval_expression(resolve, expr, evaluating, cache);

    evaluating.remove(&(self_col, self_row));
    result
}

fn eval_expression(
    resolve: &dyn Fn(i64, i64) -> Option<String>,
    expr: &str,
    evaluating: &mut HashSet<(i64, i64)>,
    cache: &mut HashMap<(i64, i64), String>,
) -> String {
    let expr = expr.trim();

    // Try to parse as a function call: FUNC(args)
    if let Some(paren_start) = expr.find('(') {
        if expr.ends_with(')') {
            let func_name = expr[..paren_start].trim().to_uppercase();
            let args_str = &expr[paren_start + 1..expr.len() - 1];
            return eval_function(resolve, &func_name, args_str, evaluating, cache);
        }
    }

    // Try to parse as a cell reference (e.g., A1, BC42)
    if let Some((col, row)) = parse_cell_ref(expr) {
        return resolve_cell(resolve, col, row, evaluating, cache);
    }

    // Try to parse as a number
    if expr.parse::<f64>().is_ok() {
        return expr.to_string();
    }

    // Simple arithmetic: A1+B1, A1*2, etc.
    for op in ['+', '-', '*', '/'] {
        if let Some(pos) = find_top_level_op(expr, op) {
            let left = eval_expression(resolve, &expr[..pos], evaluating, cache);
            let right = eval_expression(resolve, &expr[pos + 1..], evaluating, cache);
            let l = left.parse::<f64>().unwrap_or(0.0);
            let r = right.parse::<f64>().unwrap_or(0.0);
            let result = match op {
                '+' => l + r,
                '-' => l - r,
                '*' => l * r,
                '/' => {
                    if r != 0.0 {
                        l / r
                    } else {
                        return "#DIV/0!".to_string();
                    }
                }
                _ => 0.0,
            };
            return format_number(result);
        }
    }

    // Return as-is (string literal)
    expr.to_string()
}

fn eval_function(
    resolve: &dyn Fn(i64, i64) -> Option<String>,
    func: &str,
    args_str: &str,
    evaluating: &mut HashSet<(i64, i64)>,
    cache: &mut HashMap<(i64, i64), String>,
) -> String {
    let values = resolve_args(resolve, args_str, evaluating, cache);

    match func {
        "SUM" => {
            let sum: f64 = values.iter().filter_map(|v| v.parse::<f64>().ok()).sum();
            format_number(sum)
        }
        "AVG" | "AVERAGE" => {
            let nums: Vec<f64> = values
                .iter()
                .filter_map(|v| v.parse::<f64>().ok())
                .collect();
            if nums.is_empty() {
                return "0".to_string();
            }
            format_number(nums.iter().sum::<f64>() / nums.len() as f64)
        }
        "MIN" => {
            let min = values
                .iter()
                .filter_map(|v| v.parse::<f64>().ok())
                .fold(f64::INFINITY, f64::min);
            if min.is_infinite() {
                "0".to_string()
            } else {
                format_number(min)
            }
        }
        "MAX" => {
            let max = values
                .iter()
                .filter_map(|v| v.parse::<f64>().ok())
                .fold(f64::NEG_INFINITY, f64::max);
            if max.is_infinite() {
                "0".to_string()
            } else {
                format_number(max)
            }
        }
        "COUNT" => values
            .iter()
            .filter(|v| v.parse::<f64>().is_ok())
            .count()
            .to_string(),
        "COUNTA" => values.iter().filter(|v| !v.is_empty()).count().to_string(),
        "IF" => {
            let parts: Vec<&str> = args_str.splitn(3, ',').collect();
            if parts.len() < 3 {
                return "#ARGS!".to_string();
            }
            let cond = eval_expression(resolve, parts[0].trim(), evaluating, cache);
            let is_true = cond
                .parse::<f64>()
                .map(|n| n != 0.0)
                .unwrap_or(!cond.is_empty() && cond != "false" && cond != "FALSE");
            if is_true {
                eval_expression(resolve, parts[1].trim(), evaluating, cache)
            } else {
                eval_expression(resolve, parts[2].trim(), evaluating, cache)
            }
        }
        "CONCAT" | "CONCATENATE" => values.join(""),
        "UPPER" => values.first().map(|v| v.to_uppercase()).unwrap_or_default(),
        "LOWER" => values.first().map(|v| v.to_lowercase()).unwrap_or_default(),
        "LEN" => values
            .first()
            .map(|v| v.len().to_string())
            .unwrap_or_else(|| "0".to_string()),
        "ABS" => values
            .first()
            .and_then(|v| v.parse::<f64>().ok())
            .map(|n| format_number(n.abs()))
            .unwrap_or_else(|| "#NUM!".to_string()),
        "ROUND" => {
            let nums: Vec<f64> = values
                .iter()
                .filter_map(|v| v.parse::<f64>().ok())
                .collect();
            if nums.is_empty() {
                return "#NUM!".to_string();
            }
            let decimals = nums.get(1).copied().unwrap_or(0.0) as i32;
            let factor = 10f64.powi(decimals);
            format_number((nums[0] * factor).round() / factor)
        }
        _ => format!("#NAME? {}", func),
    }
}

fn resolve_args(
    resolve: &dyn Fn(i64, i64) -> Option<String>,
    args_str: &str,
    evaluating: &mut HashSet<(i64, i64)>,
    cache: &mut HashMap<(i64, i64), String>,
) -> Vec<String> {
    let mut values = Vec::new();
    for arg in args_str.split(',') {
        let arg = arg.trim();
        if let Some((start, end)) = parse_range(arg) {
            for col in start.0..=end.0 {
                for row in start.1..=end.1 {
                    let v = resolve_cell(resolve, col, row, evaluating, cache);
                    if !v.is_empty() {
                        values.push(v);
                    }
                }
            }
        } else {
            values.push(eval_expression(resolve, arg, evaluating, cache));
        }
    }
    values
}

fn resolve_cell(
    resolve: &dyn Fn(i64, i64) -> Option<String>,
    col: i64,
    row: i64,
    evaluating: &mut HashSet<(i64, i64)>,
    cache: &mut HashMap<(i64, i64), String>,
) -> String {
    if let Some(cached) = cache.get(&(col, row)) {
        return cached.clone();
    }
    let value = resolve(col, row).unwrap_or_default();

    let result = if value.starts_with('=') {
        evaluate(resolve, &value, evaluating, cache, col, row)
    } else {
        value
    };

    cache.insert((col, row), result.clone());
    result
}

/// Parse "A1" -> Some((0, 0)), "BC42" -> Some((54, 41))
fn parse_cell_ref(s: &str) -> Option<(i64, i64)> {
    let s = s.trim();
    let col_end = s.chars().take_while(|c| c.is_ascii_uppercase()).count();
    if col_end == 0 || col_end == s.len() {
        return None;
    }
    let col_str = &s[..col_end];
    let row_str = &s[col_end..];
    let col = letter_to_col(col_str)?;
    let row: i64 = row_str.parse().ok()?;
    if row < 1 {
        return None;
    }
    Some((col, row - 1)) // Convert 1-based to 0-based
}

/// Parse "A1:B5" -> Some(((0, 0), (1, 4)))
fn parse_range(s: &str) -> Option<((i64, i64), (i64, i64))> {
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() != 2 {
        return None;
    }
    let start = parse_cell_ref(parts[0])?;
    let end = parse_cell_ref(parts[1])?;
    Some((start, end))
}

/// Find a top-level operator (not inside parentheses), searching right-to-left.
fn find_top_level_op(expr: &str, op: char) -> Option<usize> {
    let mut depth = 0i32;
    let bytes = expr.as_bytes();
    for i in (0..bytes.len()).rev() {
        match bytes[i] {
            b')' => depth += 1,
            b'(' => depth -= 1,
            b if depth == 0 && b == op as u8 && i > 0 => return Some(i),
            _ => {}
        }
    }
    None
}

fn format_number(n: f64) -> String {
    if n == n.trunc() && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        format!("{}", n)
    }
}
