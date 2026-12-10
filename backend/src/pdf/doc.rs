//! The pdf-lib document operations the PDF methods used, over lopdf:
//! `PDFDocument.load` / `create` / `save`, `copyPages` (`PDFObjectCopier`),
//! and the page edits `drawText` / `drawLine` / `drawImage` / `setCropBox`
//! with pdf-lib's page normalisation (existing content wrapped in `q` / `Q`,
//! `Resources` with `Font` / `XObject` / `ExtGState` on the page itself).

use std::collections::{HashMap, HashSet};

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId};
use rp_applet_guest::MethodError;

use super::image::flate;

const INHERITABLE: [&[u8]; 4] = [b"Resources", b"MediaBox", b"CropBox", b"Rotate"];
const DEREF_LIMIT: usize = 32;
/// `PageSizes.A4`.
const A4: (f64, f64) = (595.28, 841.89);

pub fn load(bytes: &[u8]) -> Result<Document, MethodError> {
    Document::load_mem(bytes).map_err(|error| MethodError::new(format!("Failed to parse PDF document: {error}")))
}

/// `save()` of a loaded document: `addDefaultPage` appends a blank A4 page
/// to the root page tree when the document has none.
pub fn save_loaded(doc: &mut Document) -> Result<Vec<u8>, MethodError> {
    if doc.page_iter().next().is_none() {
        let root = doc.catalog().ok().and_then(|c| c.get(b"Pages").ok()).and_then(|p| p.as_reference().ok());
        if let Some(root) = root {
            let page = doc.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => Object::Reference(root),
                "Resources" => Dictionary::new(),
                "MediaBox" => vec![Object::Integer(0), Object::Integer(0), num(A4.0), num(A4.1)],
            });
            if let Ok(pages) = doc.get_dictionary_mut(root) {
                let mut kids = pages.get(b"Kids").and_then(|k| k.as_array()).cloned().unwrap_or_default();
                kids.push(Object::Reference(page));
                let count = pages.get(b"Count").and_then(|c| c.as_i64()).unwrap_or(0) + 1;
                pages.set("Kids", kids);
                pages.set("Count", count);
            }
        }
    }
    save(doc)
}

fn save(doc: &mut Document) -> Result<Vec<u8>, MethodError> {
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|error| MethodError::new(format!("Failed to save PDF document: {error}")))?;
    Ok(out)
}

/// `doc.getPages()`, in page-tree order.
pub fn page_ids(doc: &Document) -> Vec<ObjectId> {
    doc.page_iter().collect()
}

/// The TypeError a JavaScript member access on `pages[i]` threw for an index
/// past the end.
pub fn undefined_member(member: &str) -> MethodError {
    MethodError::new(format!("Cannot read properties of undefined (reading '{member}')"))
}

pub(super) fn deref<'a>(doc: &'a Document, mut object: &'a Object) -> Option<&'a Object> {
    for _ in 0..DEREF_LIMIT {
        match object {
            Object::Reference(id) => object = doc.objects.get(id)?,
            other => return Some(other),
        }
    }
    None
}

/// The object a reference chain ends at, when that is a dictionary.
fn dict_object(doc: &Document, mut id: ObjectId) -> Option<ObjectId> {
    for _ in 0..DEREF_LIMIT {
        match doc.objects.get(&id)? {
            Object::Reference(next) => id = *next,
            Object::Dictionary(_) => return Some(id),
            _ => return None,
        }
    }
    None
}

/// `getInheritableAttribute`: the node's own entry, else the nearest
/// `Parent`'s.
pub(super) fn inherited(doc: &Document, node: &Dictionary, key: &[u8]) -> Option<Object> {
    let mut current = node;
    for _ in 0..DEREF_LIMIT {
        if let Ok(value) = current.get(key) {
            return Some(value.clone());
        }
        current = match current.get(b"Parent").ok().and_then(|p| deref(doc, p)) {
            Some(Object::Dictionary(parent)) => parent,
            _ => return None,
        };
    }
    None
}

/// `getMediaBox()` as `{ width, height }` (`upperRight - lowerLeft`).
pub fn media_size(doc: &Document, page: ObjectId) -> Result<(f64, f64), MethodError> {
    let dict = doc.get_dictionary(page).map_err(|e| MethodError::new(e.to_string()))?;
    let boxed = inherited(doc, dict, b"MediaBox").ok_or_else(|| undefined_member("asRectangle"))?;
    let values: Vec<f64> = match deref(doc, &boxed) {
        Some(Object::Array(items)) => items.iter().map(|v| deref(doc, v).and_then(number).unwrap_or(f64::NAN)).collect(),
        _ => Vec::new(),
    };
    if values.len() != 4 {
        return Err(MethodError::new(format!("Attempted to convert PDFArray with {} elements to rectangle, but must have exactly 4 elements.", values.len())));
    }
    Ok((values[2] - values[0], values[3] - values[1]))
}

fn number(object: &Object) -> Option<f64> {
    match object {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(r) => Some(f64::from(*r)),
        _ => None,
    }
}

/// A PDF number: integers stay integers.
pub fn num(value: f64) -> Object {
    if value.fract() == 0.0 && value.abs() < 9.0e15 {
        Object::Integer(value as i64)
    } else {
        Object::Real(value as f32)
    }
}

/// `PDFDocument.create()` and the pages added to it.
pub struct NewDoc {
    pub doc: Document,
    pages_id: ObjectId,
    kids: Vec<ObjectId>,
}

impl NewDoc {
    pub fn create() -> Self {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        Self { doc, pages_id, kids: Vec::new() }
    }

    /// `addPage(page)` for a page dictionary already in `doc`.
    pub fn add_page(&mut self, page: ObjectId) {
        if let Ok(dict) = self.doc.get_dictionary_mut(page) {
            dict.set("Parent", Object::Reference(self.pages_id));
        }
        self.kids.push(page);
    }

    /// `addPage([width, height])`: `PDFPage.create` + `setSize`.
    pub fn add_blank_page(&mut self, width: f64, height: f64) -> ObjectId {
        let page = self.doc.add_object(dictionary! {
            "Type" => "Page",
            "Resources" => Dictionary::new(),
            "MediaBox" => vec![Object::Integer(0), Object::Integer(0), num(width), num(height)],
        });
        self.add_page(page);
        page
    }

    /// `save()`, whose default `addDefaultPage` adds a blank A4 page to a
    /// document without pages first, and `getPageCount()` after it.
    pub fn save(mut self) -> Result<(Vec<u8>, usize), MethodError> {
        if self.kids.is_empty() {
            self.add_blank_page(A4.0, A4.1);
        }
        let kids: Vec<Object> = self.kids.iter().map(|id| Object::Reference(*id)).collect();
        let count = kids.len() as i64;
        self.doc.objects.insert(self.pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }));
        let catalog = self.doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => Object::Reference(self.pages_id) });
        self.doc.trailer.set("Root", Object::Reference(catalog));
        Ok((save(&mut self.doc)?, self.kids.len()))
    }
}

/// `PDFObjectCopier`: a deep copy from `src` into `dst`, one per
/// `copyPages` call so objects shared between the copied pages are copied
/// once. Page dictionaries (`/Type /Page`) take their inherited entries
/// with them and drop `Parent`, as `copyPDFPage` did.
struct Copier<'s> {
    src: &'s Document,
    map: HashMap<ObjectId, ObjectId>,
    pending: Vec<ObjectId>,
}

impl<'s> Copier<'s> {
    fn new(src: &'s Document) -> Self {
        Self { src, map: HashMap::new(), pending: Vec::new() }
    }

    fn copy(&mut self, dst: &mut Document, object: &Object) -> Object {
        match object {
            Object::Reference(id) => Object::Reference(self.copy_ref(dst, *id)),
            Object::Array(items) => Object::Array(items.iter().map(|item| self.copy(dst, item)).collect()),
            Object::Dictionary(dict) if dict.has_type(b"Page") => Object::Dictionary(self.copy_page(dst, dict)),
            Object::Dictionary(dict) => Object::Dictionary(self.copy_dict(dst, dict)),
            Object::Stream(stream) => {
                let mut copied = stream.clone();
                copied.dict = self.copy_dict(dst, &stream.dict);
                Object::Stream(copied)
            }
            other => other.clone(),
        }
    }

    fn copy_dict(&mut self, dst: &mut Document, dict: &Dictionary) -> Dictionary {
        let mut out = Dictionary::new();
        for (key, value) in dict.iter() {
            out.set(key.clone(), self.copy(dst, value));
        }
        out
    }

    fn copy_page(&mut self, dst: &mut Document, page: &Dictionary) -> Dictionary {
        let mut cloned = page.clone();
        for key in INHERITABLE {
            if !cloned.has(key) {
                if let Some(value) = inherited(self.src, page, key) {
                    cloned.set(key.to_vec(), value);
                }
            }
        }
        cloned.remove(b"Parent");
        self.copy_dict(dst, &cloned)
    }

    /// `copyPDFIndirectObject`: a new object number now, the object itself
    /// once `drain` reaches it (a missing source object stays a dangling
    /// reference, as in pdf-lib).
    fn copy_ref(&mut self, dst: &mut Document, id: ObjectId) -> ObjectId {
        if let Some(mapped) = self.map.get(&id) {
            return *mapped;
        }
        let fresh = dst.new_object_id();
        self.map.insert(id, fresh);
        self.pending.push(id);
        fresh
    }

    fn drain(&mut self, dst: &mut Document) {
        while let Some(id) = self.pending.pop() {
            let fresh = self.map[&id];
            if let Some(object) = self.src.objects.get(&id) {
                let copied = self.copy(dst, object);
                dst.objects.insert(fresh, copied);
            }
        }
    }
}

/// `out.copyPages(src, indices)` followed by `out.addPage` of each copy.
pub fn copy_pages_into(src: &Document, src_pages: &[ObjectId], indices: &[usize], out: &mut NewDoc) -> Result<(), MethodError> {
    let mut copier = Copier::new(src);
    let mut copied = Vec::with_capacity(indices.len());
    for index in indices {
        let page_id = src_pages.get(*index).ok_or_else(|| undefined_member("node"))?;
        let dict = src.get_dictionary(*page_id).map_err(|e| MethodError::new(e.to_string()))?;
        let page = copier.copy_page(&mut out.doc, dict);
        copied.push(out.doc.add_object(page));
    }
    copier.drain(&mut out.doc);
    for page in copied {
        out.add_page(page);
    }
    Ok(())
}

/// The page edits of one document: pdf-lib's per-page content stream (one
/// per page, appended to `Contents`), its resource keys and normalisation.
#[derive(Default)]
pub struct Editor {
    normalized: HashSet<ObjectId>,
    /// The object holding each normalised page's `Resources` (`None`: inline
    /// on the page).
    holders: HashMap<ObjectId, Option<ObjectId>>,
    push_pop: Option<(ObjectId, ObjectId)>,
    content: Vec<(ObjectId, String)>,
    next_key: u32,
}

impl Editor {
    fn push_pop(&mut self, doc: &mut Document) -> Result<(ObjectId, ObjectId), MethodError> {
        if let Some(pair) = self.push_pop {
            return Ok(pair);
        }
        let push = doc.add_object(flate(Dictionary::new(), b"q\n".to_vec())?);
        let pop = doc.add_object(flate(Dictionary::new(), b"Q\n".to_vec())?);
        self.push_pop = Some((push, pop));
        Ok((push, pop))
    }

    /// `PDFPageLeaf.normalize()` with `autoNormalizeCTM`.
    fn normalize(&mut self, doc: &mut Document, page: ObjectId) -> Result<(), MethodError> {
        if self.normalized.contains(&page) {
            return Ok(());
        }
        let dict = doc.get_dictionary(page).map_err(|e| MethodError::new(e.to_string()))?.clone();
        let contents = match dict.get(b"Contents").ok() {
            Some(Object::Reference(id)) => match doc.objects.get(id) {
                Some(Object::Stream(_)) => Some(vec![Object::Reference(*id)]),
                Some(Object::Array(items)) => Some(items.clone()),
                _ => None,
            },
            Some(Object::Array(items)) => Some(items.clone()),
            _ => None,
        };
        let contents = match contents {
            Some(mut items) => {
                let (push, pop) = self.push_pop(doc)?;
                items.insert(0, Object::Reference(push));
                items.push(Object::Reference(pop));
                Some(items)
            }
            None => None,
        };
        let target = doc.get_dictionary_mut(page).map_err(|e| MethodError::new(e.to_string()))?;
        if let Some(items) = contents {
            target.set("Contents", Object::Array(items));
        }
        // `Resources`: the inherited dictionary itself, not a copy. pdf-lib
        // put the very instance on the page, so a font or image added here
        // also lands in every page sharing it; an ancestor's inline
        // dictionary becomes an object both point to.
        let mut node = page;
        let mut found = None;
        for _ in 0..DEREF_LIMIT {
            let current = doc.get_dictionary(node).map_err(|e| MethodError::new(e.to_string()))?;
            if let Ok(value) = current.get(b"Resources") {
                found = Some((node, value.clone()));
                break;
            }
            match current.get(b"Parent") {
                Ok(Object::Reference(parent)) => node = *parent,
                _ => break,
            }
        }
        let holder = match found {
            Some((_, Object::Reference(id))) => dict_object(doc, id),
            Some((owner, Object::Dictionary(_))) if owner == page => None,
            Some((owner, Object::Dictionary(dict))) => {
                let shared = doc.add_object(dict);
                if let Ok(owner) = doc.get_dictionary_mut(owner) {
                    owner.set("Resources", Object::Reference(shared));
                }
                Some(shared)
            }
            _ => None,
        };
        let target = doc.get_dictionary_mut(page).map_err(|e| MethodError::new(e.to_string()))?;
        match holder {
            Some(id) => target.set("Resources", Object::Reference(id)),
            None if !matches!(target.get(b"Resources"), Ok(Object::Dictionary(_))) => target.set("Resources", Dictionary::new()),
            None => {}
        }
        self.holders.insert(page, holder);
        for key in [&b"Font"[..], b"XObject", b"ExtGState"] {
            let present = match self.resources(doc, page)?.get(key) {
                Ok(Object::Dictionary(_)) => true,
                Ok(Object::Reference(id)) => dict_object(doc, *id).is_some(),
                _ => false,
            };
            if !present {
                self.resources_mut(doc, page)?.set(key.to_vec(), Dictionary::new());
            }
        }
        self.normalized.insert(page);
        Ok(())
    }

    fn resources<'d>(&self, doc: &'d Document, page: ObjectId) -> Result<&'d Dictionary, MethodError> {
        let id = self.holders.get(&page).copied().flatten();
        let dict = match id {
            Some(id) => doc.get_dictionary(id),
            None => doc.get_dictionary(page).and_then(|d| d.get(b"Resources")).and_then(Object::as_dict),
        };
        dict.map_err(|e| MethodError::new(e.to_string()))
    }

    fn resources_mut<'d>(&self, doc: &'d mut Document, page: ObjectId) -> Result<&'d mut Dictionary, MethodError> {
        let id = self.holders.get(&page).copied().flatten();
        let dict = match id {
            Some(id) => doc.get_dictionary_mut(id),
            None => doc.get_dictionary_mut(page).and_then(|d| d.get_mut(b"Resources")).and_then(Object::as_dict_mut),
        };
        dict.map_err(|e| MethodError::new(e.to_string()))
    }

    /// `newFontDictionary` / `newXObject` / `newExtGState`: a key `<tag>-<n>`
    /// unused in that resource dictionary (the shared one when it is a
    /// reference).
    fn add_resource(&mut self, doc: &mut Document, page: ObjectId, category: &[u8], tag: &str, value: Object) -> Result<String, MethodError> {
        self.normalize(doc, page)?;
        let shared = match self.resources(doc, page)?.get(category) {
            Ok(Object::Reference(id)) => dict_object(doc, *id),
            _ => None,
        };
        let sub = match shared {
            Some(id) => doc.get_dictionary_mut(id).map_err(|e| MethodError::new(e.to_string()))?,
            None => self.resources_mut(doc, page)?.get_mut(category).and_then(Object::as_dict_mut).map_err(|e| MethodError::new(e.to_string()))?,
        };
        let key = loop {
            self.next_key += 1;
            let key = format!("{tag}-{}", self.next_key);
            if !sub.has(key.as_bytes()) {
                break key;
            }
        };
        sub.set(key.clone(), value);
        Ok(key)
    }

    pub fn font_key(&mut self, doc: &mut Document, page: ObjectId, font: ObjectId, tag: &str) -> Result<String, MethodError> {
        self.add_resource(doc, page, b"Font", tag, Object::Reference(font))
    }

    pub fn image_key(&mut self, doc: &mut Document, page: ObjectId, image: ObjectId) -> Result<String, MethodError> {
        self.add_resource(doc, page, b"XObject", "Image", Object::Reference(image))
    }

    /// `maybeEmbedGraphicsState({ opacity })`: an inline `ExtGState` with `ca`.
    pub fn fill_opacity_key(&mut self, doc: &mut Document, page: ObjectId, opacity: f64) -> Result<String, MethodError> {
        let state = dictionary! { "Type" => "ExtGState", "ca" => num(opacity) };
        self.add_resource(doc, page, b"ExtGState", "GS", Object::Dictionary(state))
    }

    /// Append operators to the page's content stream.
    pub fn push(&mut self, doc: &mut Document, page: ObjectId, operators: &[String]) -> Result<(), MethodError> {
        self.normalize(doc, page)?;
        let text: String = operators.iter().map(|op| format!("{op}\n")).collect();
        match self.content.iter_mut().find(|(id, _)| *id == page) {
            Some((_, existing)) => existing.push_str(&text),
            None => self.content.push((page, text)),
        }
        Ok(())
    }

    /// Register each page's content stream and append it to `Contents`.
    pub fn finish(self, doc: &mut Document) -> Result<(), MethodError> {
        for (page, text) in self.content {
            let stream = doc.add_object(flate(Dictionary::new(), text.into_bytes())?);
            let dict = doc.get_dictionary_mut(page).map_err(|e| MethodError::new(e.to_string()))?;
            match dict.get_mut(b"Contents") {
                Ok(Object::Array(items)) => items.push(Object::Reference(stream)),
                _ => dict.set("Contents", Object::Array(vec![Object::Reference(stream)])),
            }
        }
        Ok(())
    }
}

/// The standard-font dictionary `embedFont` registered.
pub fn embed_standard_font(doc: &mut Document, base_font: &str) -> ObjectId {
    doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => Object::Name(base_font.as_bytes().to_vec()),
        "Encoding" => "WinAnsiEncoding",
    })
}

/// `page.setCropBox(x, y, width, height)`: `[x y x+width y+height]`.
pub fn set_crop_box(doc: &mut Document, page: ObjectId, x: f64, y: f64, width: f64, height: f64) -> Result<(), MethodError> {
    let dict = doc.get_dictionary_mut(page).map_err(|e| MethodError::new(e.to_string()))?;
    dict.set("CropBox", vec![num(x), num(y), num(x + width), num(y + height)]);
    Ok(())
}
