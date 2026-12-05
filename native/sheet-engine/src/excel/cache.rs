// Workbook LRU. Docs files can be rewritten by sync at any time, so every
// access revalidates on (mtime, size) and reopens on mismatch.
//
// Concurrency: one Mutex per entry (PDFium op-lock precedent) — two different
// workbooks parse in parallel, operations on ONE workbook serialize.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use super::presentation::{self, SheetPresentation, StylesTable};
use super::read::{self, OpenWorkbook, SheetValues};
use super::{parse_err, SheetInfo};

/// Workbooks held open at once.
const CAPACITY: usize = 3;
/// Above this many cached cells the entry is dropped after serving (trade CPU
/// for memory rather than pinning a giant workbook in RAM).
const MAX_CACHED_CELLS: u64 = 2_000_000;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Stamp {
    mtime: Option<std::time::SystemTime>,
    size: u64,
}

fn stamp_of(path: &Path) -> Result<Stamp, String> {
    let md = std::fs::metadata(path).map_err(parse_err)?;
    Ok(Stamp {
        mtime: md.modified().ok(),
        size: md.len(),
    })
}

pub struct Entry {
    /// Canonicalized path — presentation re-reads the zip by path.
    pub key: PathBuf,
    pub format: String,
    pub info: Vec<SheetInfo>,
    pub wb: OpenWorkbook,
    pub values: HashMap<usize, SheetValues>,
    pub styles: Option<StylesTable>,
    pub pres: HashMap<usize, SheetPresentation>,
}

impl Entry {
    fn open(path: &Path) -> Result<Self, String> {
        let wb = read::open(path)?;
        Ok(Self {
            key: path.to_path_buf(),
            format: wb.format.clone(),
            info: wb.info.clone(),
            wb,
            values: HashMap::new(),
            styles: None,
            pres: HashMap::new(),
        })
    }

    /// Lazily parse one sheet's values (calamine is lazy per sheet).
    pub fn sheet_values(&mut self, idx: usize) -> Result<&SheetValues, String> {
        if !self.values.contains_key(&idx) {
            let sv = read::load_sheet(&mut self.wb, idx)?;
            self.values.insert(idx, sv);
        }
        Ok(&self.values[&idx])
    }

    /// Lazily parse one sheet's presentation layer. Returns `None` for
    /// values-only formats (xls/xlsb/ods) — graceful degradation, not an error.
    pub fn sheet_presentation(&mut self, idx: usize) -> Result<Option<&SheetPresentation>, String> {
        if !presentation::is_xlsx_family(&self.format) {
            return Ok(None);
        }
        if self.styles.is_none() {
            self.styles = Some(presentation::load_styles(&self.key)?);
        }
        if !self.pres.contains_key(&idx) {
            let table = self.styles.as_ref().expect("styles loaded above");
            let p = presentation::load_sheet_presentation(&self.key, idx, table)?;
            self.pres.insert(idx, p);
        }
        Ok(self.pres.get(&idx))
    }

    fn cached_cells(&self) -> u64 {
        self.values
            .values()
            .map(|sv| sv.rows as u64 * sv.cols as u64)
            .sum()
    }
}

struct Cached {
    stamp: Stamp,
    entry: Arc<Mutex<Entry>>,
}

#[derive(Default)]
struct Inner {
    map: HashMap<PathBuf, Cached>,
    order: VecDeque<PathBuf>, // front = least recently used
}

struct WorkbookCache {
    inner: Mutex<Inner>,
}

fn cache() -> &'static WorkbookCache {
    static CACHE: OnceLock<WorkbookCache> = OnceLock::new();
    CACHE.get_or_init(|| WorkbookCache {
        inner: Mutex::new(Inner::default()),
    })
}

fn touch(inner: &mut Inner, key: &Path) {
    if let Some(pos) = inner.order.iter().position(|k| k == key) {
        inner.order.remove(pos);
    }
    inner.order.push_back(key.to_path_buf());
}

fn evict(inner: &mut Inner, key: &Path) {
    inner.map.remove(key);
    if let Some(pos) = inner.order.iter().position(|k| k == key) {
        inner.order.remove(pos);
    }
}

/// Run `f` against the (possibly freshly opened) workbook at `path`.
pub fn with_workbook<T>(
    path: &Path,
    f: impl FnOnce(&mut Entry) -> Result<T, String>,
) -> Result<T, String> {
    let key = path.canonicalize().map_err(parse_err)?;
    let stamp = stamp_of(&key)?;

    let handle = {
        let mut inner = cache().inner.lock().map_err(|e| parse_err(e))?;

        // Revalidate: a stale (mtime, size) means the file changed under us.
        let fresh = matches!(inner.map.get(&key), Some(c) if c.stamp == stamp);
        if !fresh {
            evict(&mut inner, &key);
            let entry = Arc::new(Mutex::new(Entry::open(&key)?));
            inner.map.insert(key.clone(), Cached { stamp, entry });
        }
        touch(&mut inner, &key);

        while inner.order.len() > CAPACITY {
            if let Some(oldest) = inner.order.pop_front() {
                inner.map.remove(&oldest);
            }
        }
        inner.map[&key].entry.clone()
    };

    let (result, oversized) = {
        let mut entry = handle.lock().map_err(|e| parse_err(e))?;
        let result = f(&mut entry);
        (result, entry.cached_cells() > MAX_CACHED_CELLS)
    };

    if oversized {
        log::warn!(
            "excel: workbook {} exceeds the cache cell budget; serving without caching",
            key.display()
        );
        let mut inner = cache().inner.lock().map_err(|e| parse_err(e))?;
        evict(&mut inner, &key);
    }

    result
}

/// Test support: is this path currently cached?
#[doc(hidden)]
pub fn debug_contains(path: &Path) -> bool {
    let key = match path.canonicalize() {
        Ok(k) => k,
        Err(_) => return false,
    };
    cache()
        .inner
        .lock()
        .map(|inner| inner.map.contains_key(&key))
        .unwrap_or(false)
}
