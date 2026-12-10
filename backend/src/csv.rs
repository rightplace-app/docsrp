//! CSV layout companions store the formatting that cell data cannot represent.

pub fn json_companion(path: &str) -> String { format!("{path}.layout.json") }
