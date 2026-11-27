//! Which note a wiki link points at (Obsidian design Step 2/3): an exact path, a unique name, then
//! the shortest path; notes tied for the shortest path are ambiguous. The engine side of
//! `shared/docs-editor/lib/link-resolver.ts`: both run the same vectors
//! (`shared/docs-editor/lib/link-resolve-vectors.json`). Matching ignores case and Unicode
//! normalization form (macOS file names are often NFD while typed text is NFC).

use std::collections::HashMap;
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, PartialEq, Eq)]
pub enum Resolution {
    Exact(usize),
    Unique(usize),
    Shortest(usize),
    Ambiguous(Vec<usize>),
    None,
}

impl Resolution {
    /// The note a link opens: the one found, or the first of a tie.
    pub fn first(&self) -> Option<usize> {
        match self {
            Resolution::Exact(i) | Resolution::Unique(i) | Resolution::Shortest(i) => Some(*i),
            Resolution::Ambiguous(candidates) => candidates.first().copied(),
            Resolution::None => None,
        }
    }
}

fn collision_key(text: &str) -> String {
    text.nfc().collect::<String>().to_lowercase()
}

/// A note's path without `.md` and with `/` separators.
fn stem_path(rel: &str) -> String {
    let path = rel.replace('\\', "/");
    let lower = path.to_lowercase();
    if lower.ends_with(".md") { path[..path.len() - 3].to_owned() } else { path }
}

fn file_name(rel: &str) -> String {
    let stem = stem_path(rel);
    stem.rsplit('/').next().unwrap_or(&stem).to_owned()
}

/// The notes of a folder, indexed once so many links resolve quickly (a folder can hold thousands
/// of notes and tens of thousands of links).
pub struct Resolver<'a> {
    notes: &'a [&'a str],
    stems: Vec<String>,
    by_stem: HashMap<String, Vec<usize>>,
    by_name: HashMap<String, Vec<usize>>,
}

impl<'a> Resolver<'a> {
    /// `notes` are root-relative paths with `.md`; answers hold indexes into `notes`.
    pub fn new(notes: &'a [&'a str]) -> Self {
        let stems: Vec<String> = notes.iter().map(|rel| collision_key(&stem_path(rel))).collect();
        let mut by_stem: HashMap<String, Vec<usize>> = HashMap::new();
        let mut by_name: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, rel) in notes.iter().enumerate() {
            by_stem.entry(stems[i].clone()).or_default().push(i);
            by_name.entry(collision_key(&file_name(rel))).or_default().push(i);
        }
        Self { notes, stems, by_stem, by_name }
    }

    pub fn resolve(&self, target: &str) -> Resolution {
        let cleaned = target.trim().replace('\\', "/");
        let cleaned = if cleaned.to_lowercase().ends_with(".md") { cleaned[..cleaned.len() - 3].to_owned() } else { cleaned };
        let wanted = collision_key(cleaned.trim_start_matches('/'));
        if wanted.is_empty() {
            return Resolution::None;
        }
        let exact = self.by_stem.get(&wanted).cloned().unwrap_or_default();
        if exact.len() == 1 {
            return Resolution::Exact(exact[0]);
        }
        let matches: Vec<usize> = if !exact.is_empty() {
            exact
        } else if wanted.contains('/') {
            let suffix = format!("/{wanted}");
            (0..self.notes.len()).filter(|&i| self.stems[i].ends_with(&suffix)).collect()
        } else {
            self.by_name.get(&wanted).cloned().unwrap_or_default()
        };
        match matches.len() {
            0 => Resolution::None,
            1 => Resolution::Unique(matches[0]),
            _ => {
                let depth = |i: usize| stem_path(self.notes[i]).split('/').count();
                let best = matches.iter().map(|&i| depth(i)).min().unwrap_or(0);
                let closest: Vec<usize> = matches.into_iter().filter(|&i| depth(i) == best).collect();
                if closest.len() == 1 { Resolution::Shortest(closest[0]) } else { Resolution::Ambiguous(closest) }
            }
        }
    }
}

/// One-off resolution (tests and single links).
#[cfg(test)]
pub fn resolve(target: &str, notes: &[&str]) -> Resolution {
    Resolver::new(notes).resolve(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// The same vectors the TypeScript resolver runs (lib/link-resolver.test.ts).
    #[test]
    fn the_shared_vectors_hold() {
        let vectors: Value = serde_json::from_str(include_str!("../../../../shared/docs-editor/lib/link-resolve-vectors.json")).unwrap();
        let cases = vectors["cases"].as_array().unwrap();
        assert!(cases.len() >= 12);
        for case in cases {
            let notes: Vec<&str> = case["notes"].as_array().unwrap().iter().map(|n| n.as_str().unwrap()).collect();
            let target = case["target"].as_str().unwrap();
            let got = resolve(target, &notes);
            let rels = |indexes: &[usize]| -> Vec<String> { indexes.iter().map(|&i| notes[i].to_owned()).collect() };
            let (kind, found): (&str, Vec<String>) = match &got {
                Resolution::Exact(i) => ("exact", rels(&[*i])),
                Resolution::Unique(i) => ("unique", rels(&[*i])),
                Resolution::Shortest(i) => ("shortest", rels(&[*i])),
                Resolution::Ambiguous(c) => ("ambiguous", rels(c)),
                Resolution::None => ("none", vec![]),
            };
            let expected: Vec<String> = case["rels"].as_array().unwrap().iter().map(|r| r.as_str().unwrap().to_owned()).collect();
            assert_eq!((kind, found), (case["kind"].as_str().unwrap(), expected), "target {target:?} in {notes:?}");
        }
    }
}
