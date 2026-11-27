//! The PDF methods (`1314f3df5^:applets/docs/src/methods/pdf/*.ts`, folded
//! into docs from the standalone `@rightplace/pdf` Applet). They ran in the
//! Node shared realm (docs declares no isolated PDF methods), so every host
//! call goes through `core.invoke`.
//!
//! - `renderPage`, `pageCount` and `rotatePages` call `cmd_pdf_render_page`
//!   / `cmd_pdf_page_count` / `cmd_pdf_rotate_pages` (PDFium and lopdf in
//!   Core) with the same arguments and map the snake_case replies.
//! - The pdf-lib methods (merge, split, extract, reorder, delete, the four
//!   overlays, crop, images to PDF) are the Applet's own logic and run here
//!   over lopdf (`doc.rs`, `draw.rs`, `fonts.rs`, `image.rs`). Files are
//!   read with `cmd_fs_read_file_base64` as `_io.ts::readPdfBytes` did. The
//!   result is written with `cmd_fs_write_file_base64`, the same
//!   `assert_subpath_for_write` + parent creation + `fs::write` path as the
//!   `cmd_fs_write_binary` of `_io.ts::writeBytes`, because a JSON number
//!   array of a PDF of a few MB exceeds the runner's 12 MiB operation and
//!   128 MiB memory limits that a Node worker did not have.
//!
//! The output PDFs are not byte-identical to pdf-lib's; pages, boxes,
//! rotation, drawn operators, fonts and images are. pdf-lib's `Producer` /
//! `ModDate` Info entries are not written.

mod doc;
mod draw;
mod fonts;
mod fonts_data;
mod image;
#[cfg(test)]
mod tests;

use base64::Engine as _;
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

use crate::root::R;
use crate::shared::{invalid_returns, invoke};
use doc::{Editor, NewDoc};
use draw::TextOptions;
use fonts::StandardFont;

// ── params (Core already checked them against the signed schema) ──

fn invalid_params(field: &str, message: &str) -> MethodError {
    let path = if field.is_empty() { json!([]) } else { json!([field]) };
    let line = if field.is_empty() { format!(": {message}") } else { format!("{field}: {message}") };
    MethodError::coded("METHOD_VALIDATION_FAILED", "Validation failed for params").with_details(json!({
        "phase": "params",
        "issues": [{ "path": path, "field": field, "message": message }],
        "issueLines": [line],
        "field": field,
        "path": path,
        "message": message,
    }))
}

fn string(params: &Value, key: &str) -> Result<String, MethodError> {
    params.get(key).and_then(Value::as_str).map(str::to_owned).ok_or_else(|| invalid_params(key, "Required"))
}

fn number(params: &Value, key: &str, default: Option<f64>) -> Result<f64, MethodError> {
    match params.get(key) {
        Some(value) => value.as_f64().ok_or_else(|| invalid_params(key, "Expected number")),
        None => default.ok_or_else(|| invalid_params(key, "Required")),
    }
}

fn int(params: &Value, key: &str, default: Option<i64>) -> Result<i64, MethodError> {
    let value = number(params, key, default.map(|d| d as f64))?;
    if value.fract() != 0.0 {
        return Err(invalid_params(key, "Expected integer, received float"));
    }
    Ok(value as i64)
}

fn index(params: &Value, key: &str) -> Result<usize, MethodError> {
    let value = int(params, key, None)?;
    usize::try_from(value).map_err(|_| invalid_params(key, "Number must be greater than or equal to 0"))
}

fn flag(params: &Value, key: &str) -> bool {
    params.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn choice(params: &Value, key: &str, default: &str) -> String {
    params.get(key).and_then(Value::as_str).unwrap_or(default).to_owned()
}

/// `z.array(z.number().int().min(0))`, with `.default([])` when `default_empty`.
fn indices(params: &Value, key: &str, default_empty: bool) -> Result<Vec<usize>, MethodError> {
    let items = match params.get(key) {
        Some(Value::Array(items)) => items,
        None if default_empty => return Ok(Vec::new()),
        _ => return Err(invalid_params(key, "Required")),
    };
    items
        .iter()
        .map(|item| {
            item.as_f64()
                .filter(|v| v.fract() == 0.0 && *v >= 0.0)
                .map(|v| v as usize)
                .ok_or_else(|| invalid_params(key, "Expected a non-negative integer"))
        })
        .collect()
}

/// `[{ path }]`.
fn paths(params: &Value, key: &str) -> Result<Vec<String>, MethodError> {
    let items = params.get(key).and_then(Value::as_array).filter(|items| !items.is_empty()).ok_or_else(|| invalid_params(key, "Array must contain at least 1 element(s)"))?;
    items.iter().map(|item| item.get("path").and_then(Value::as_str).map(str::to_owned).ok_or_else(|| invalid_params(key, "Required"))).collect()
}

/// A number as `JSON.stringify` sent it to `ctx.invoke` (`2.0` is `2`), so
/// Core's integer arguments deserialize.
fn js_json(value: &Value) -> Value {
    match value {
        Value::Number(n) if n.is_f64() => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 9.0e15 => json!(f as i64),
            _ => value.clone(),
        },
        Value::Array(items) => Value::Array(items.iter().map(js_json).collect()),
        Value::Object(map) => Value::Object(map.iter().map(|(k, v)| (k.clone(), js_json(v))).collect()),
        other => other.clone(),
    }
}

/// The listed keys that are present, in order (`undefined` values were
/// dropped by `JSON.stringify`).
fn args(params: &Value, keys: &[&str]) -> Value {
    let mut out = serde_json::Map::new();
    for key in keys {
        if let Some(value) = params.get(*key) {
            out.insert((*key).to_owned(), js_json(value));
        }
    }
    Value::Object(out)
}

fn is_int(value: &Value) -> bool {
    value.as_f64().is_some_and(|v| v.fract() == 0.0)
}

// ── _io.ts ──

fn read_bytes(ctx: &Ctx, path: &str, base_path: &str) -> Result<Vec<u8>, MethodError> {
    let reply = invoke(ctx, "cmd_fs_read_file_base64", json!({ "path": path, "basePath": base_path }))?;
    let text = reply.as_str().ok_or_else(|| MethodError::new("cmd_fs_read_file_base64 returned no base64 text"))?;
    base64::engine::general_purpose::STANDARD.decode(text.as_bytes()).map_err(|e| MethodError::new(format!("invalid base64 from cmd_fs_read_file_base64: {e}")))
}

/// Takes the bytes so they are freed before the request is built (the
/// runner's memory budget holds the document, its base64 and the request).
fn write_bytes(ctx: &Ctx, path: &str, base_path: &str, bytes: Vec<u8>) -> Result<(), MethodError> {
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    drop(bytes);
    invoke(ctx, "cmd_fs_write_file_base64", json!({ "path": path, "basePath": base_path, "base64": encoded }))?;
    Ok(())
}

fn load_doc(ctx: &Ctx, path: &str, base_path: &str) -> Result<lopdf::Document, MethodError> {
    doc::load(&read_bytes(ctx, path, base_path)?)
}

fn page_result(output_path: &str, pages: usize) -> R {
    Ok(json!({ "ok": true, "outputPath": output_path, "pages": pages }))
}

/// When a method read its returned page count: `pages.length` before
/// `save()` or `doc.getPageCount()` after it (which counts the page
/// `addDefaultPage` adds to an empty document).
#[derive(Clone, Copy, PartialEq)]
enum Count {
    BeforeSave,
    AfterSave,
}

/// Save an edited document to `outputPath` and return its page count.
fn save_edited(ctx: &Ctx, params: &Value, mut pdf: lopdf::Document, editor: Editor, count: Count) -> R {
    let output_path = string(params, "outputPath")?;
    let base_path = string(params, "basePath")?;
    editor.finish(&mut pdf)?;
    let before = doc::page_ids(&pdf).len();
    let bytes = doc::save_loaded(&mut pdf)?;
    let pages = if count == Count::BeforeSave { before } else { doc::page_ids(&pdf).len() };
    drop(pdf);
    write_bytes(ctx, &output_path, &base_path, bytes)?;
    page_result(&output_path, pages)
}

// ── render.ts ──

pub fn render_page(ctx: &Ctx, params: Value) -> R {
    let r = invoke(ctx, "cmd_pdf_render_page", args(&params, &["inputPath", "basePath", "page", "scale"]))?;
    // `RenderPageResult` crosses as snake_case `png_base64`.
    let (png, width, height) = (&r["png_base64"], &r["width"], &r["height"]);
    if !png.is_string() || !is_int(width) || !is_int(height) {
        return Err(invalid_returns());
    }
    Ok(json!({ "ok": true, "pngBase64": png, "width": width, "height": height }))
}

pub fn page_count(ctx: &Ctx, params: Value) -> R {
    let r = invoke(ctx, "cmd_pdf_page_count", args(&params, &["inputPath", "basePath"]))?;
    if !is_int(&r["pages"]) {
        return Err(invalid_returns());
    }
    Ok(json!({ "ok": true, "pages": r["pages"] }))
}

// ── organize.ts ──

pub fn rotate_pages(ctx: &Ctx, mut params: Value) -> R {
    let degrees = number(&params, "degrees", None)?;
    if degrees % 90.0 != 0.0 {
        return Err(invalid_params("degrees", "degrees must be a multiple of 90"));
    }
    if params.get("pages").is_none() {
        params["pages"] = json!([]);
    }
    let r = invoke(ctx, "cmd_pdf_rotate_pages", args(&params, &["inputPath", "outputPath", "basePath", "pages", "degrees"]))?;
    // `PdfPageOpResult` crosses as snake_case `output_path`.
    if !r["output_path"].is_string() || !is_int(&r["pages"]) {
        return Err(invalid_returns());
    }
    Ok(json!({ "ok": true, "outputPath": r["output_path"], "pages": r["pages"] }))
}

pub fn merge(ctx: &Ctx, params: Value) -> R {
    let inputs = paths(&params, "inputs")?;
    let output_path = string(&params, "outputPath")?;
    let base_path = string(&params, "basePath")?;
    let mut out = NewDoc::create();
    for input in inputs {
        let src = load_doc(ctx, &input, &base_path)?;
        let pages = doc::page_ids(&src);
        let all: Vec<usize> = (0..pages.len()).collect();
        doc::copy_pages_into(&src, &pages, &all, &mut out)?;
    }
    let (bytes, pages) = out.save()?;
    write_bytes(ctx, &output_path, &base_path, bytes)?;
    page_result(&output_path, pages)
}

/// Load `inputPath`, copy `pick(pageCount)` into a new document, save it to
/// `outputPath`.
fn copy_to_new(ctx: &Ctx, params: &Value, pick: impl FnOnce(usize) -> Vec<usize>) -> R {
    let input_path = string(params, "inputPath")?;
    let output_path = string(params, "outputPath")?;
    let base_path = string(params, "basePath")?;
    let src = load_doc(ctx, &input_path, &base_path)?;
    let pages = doc::page_ids(&src);
    let mut out = NewDoc::create();
    doc::copy_pages_into(&src, &pages, &pick(pages.len()), &mut out)?;
    let (bytes, pages) = out.save()?;
    write_bytes(ctx, &output_path, &base_path, bytes)?;
    page_result(&output_path, pages)
}

pub fn delete_pages(ctx: &Ctx, params: Value) -> R {
    let drop = indices(&params, "pages", false)?;
    copy_to_new(ctx, &params, |count| (0..count).filter(|i| !drop.contains(i)).collect())
}

pub fn extract_pages(ctx: &Ctx, params: Value) -> R {
    let keep = indices(&params, "pages", false)?;
    copy_to_new(ctx, &params, |_| keep)
}

pub fn reorder_pages(ctx: &Ctx, params: Value) -> R {
    let order = indices(&params, "order", false)?;
    copy_to_new(ctx, &params, |_| order)
}

pub fn split(ctx: &Ctx, params: Value) -> R {
    let input_path = string(&params, "inputPath")?;
    let base_path = string(&params, "basePath")?;
    let pattern = string(&params, "outputPattern")?;
    let ranges: Vec<(usize, usize)> = params
        .get("ranges")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid_params("ranges", "Required"))?
        .iter()
        .map(|range| {
            let pair = indices(&json!({ "r": range }), "r", false).map_err(|_| invalid_params("ranges", "Expected a non-negative integer"))?;
            match pair.as_slice() {
                [start, end] => Ok((*start, *end)),
                _ => Err(invalid_params("ranges", "Array must contain exactly 2 element(s)")),
            }
        })
        .collect::<Result<_, _>>()?;
    let src = load_doc(ctx, &input_path, &base_path)?;
    let pages = doc::page_ids(&src);
    let mut outputs = Vec::with_capacity(ranges.len());
    for (i, (start, end)) in ranges.into_iter().enumerate() {
        let mut out = NewDoc::create();
        let idx: Vec<usize> = (start..end).collect();
        doc::copy_pages_into(&src, &pages, &idx, &mut out)?;
        let out_path = pattern.replacen("{i}", &i.to_string(), 1);
        write_bytes(ctx, &out_path, &base_path, out.save()?.0)?;
        outputs.push(out_path);
    }
    Ok(json!({ "ok": true, "outputs": outputs }))
}

// ── edit.ts ──

pub fn add_page_numbers(ctx: &Ctx, params: Value) -> R {
    let input_path = string(&params, "inputPath")?;
    let base_path = string(&params, "basePath")?;
    let format = params.get("format").and_then(Value::as_str).unwrap_or("{n}").to_owned();
    let start_at = int(&params, "startAt", Some(1))?;
    let margin = number(&params, "marginPts", Some(28.0))?;
    let position = choice(&params, "position", "bottom-center");
    let mut pdf = load_doc(ctx, &input_path, &base_path)?;
    let font = StandardFont::Helvetica;
    let font_id = doc::embed_standard_font(&mut pdf, font.base_font());
    let mut editor = Editor::default();
    let color = draw::rgb(0.2, 0.2, 0.2)?;
    for (i, page) in doc::page_ids(&pdf).into_iter().enumerate() {
        let text = format.replacen("{n}", &(i as i64 + start_at).to_string(), 1);
        let (w, _) = doc::media_size(&pdf, page)?;
        let tw = font.width_of_text_at_size(&text, 11.0)?;
        let x = if position == "bottom-right" { w - tw - margin } else { (w - tw) / 2.0 };
        let key = editor.font_key(&mut pdf, page, font_id, font.base_font())?;
        let ops = draw::text(&text, &TextOptions { font, font_key: &key, size: 11.0, color, x, y: margin, rotate_degrees: 0.0, graphics_state: None })?;
        editor.push(&mut pdf, page, &ops)?;
    }
    save_edited(ctx, &params, pdf, editor, Count::BeforeSave)
}

pub fn add_watermark(ctx: &Ctx, params: Value) -> R {
    let input_path = string(&params, "inputPath")?;
    let base_path = string(&params, "basePath")?;
    let text = string(&params, "text")?;
    let opacity = number(&params, "opacity", Some(0.2))?;
    let size = number(&params, "size", Some(48.0))?;
    let color = choice(&params, "color", "#888888");
    let mut pdf = load_doc(ctx, &input_path, &base_path)?;
    let font = StandardFont::HelveticaBold;
    let font_id = doc::embed_standard_font(&mut pdf, font.base_font());
    let (r, g, b) = draw::hex_to_rgb(&color);
    let mut editor = Editor::default();
    for page in doc::page_ids(&pdf) {
        let (width, height) = doc::media_size(&pdf, page)?;
        let tw = font.width_of_text_at_size(&text, size)?;
        let color = draw::rgb(r, g, b)?;
        let key = editor.font_key(&mut pdf, page, font_id, font.base_font())?;
        let state = editor.fill_opacity_key(&mut pdf, page, opacity)?;
        let ops = draw::text(
            &text,
            &TextOptions { font, font_key: &key, size: draw_size(size), color, x: width / 2.0 - tw / 2.0, y: height / 2.0, rotate_degrees: 45.0, graphics_state: Some(&state) },
        )?;
        editor.push(&mut pdf, page, &ops)?;
    }
    save_edited(ctx, &params, pdf, editor, Count::AfterSave)
}

/// `drawText`'s `options.size || this.fontSize` (24).
fn draw_size(size: f64) -> f64 {
    if size == 0.0 || size.is_nan() { 24.0 } else { size }
}

pub fn crop_pages(ctx: &Ctx, params: Value) -> R {
    let input_path = string(&params, "inputPath")?;
    let base_path = string(&params, "basePath")?;
    let targets = indices(&params, "pages", true)?;
    let (x, y, width, height) = (number(&params, "x", None)?, number(&params, "y", None)?, number(&params, "width", None)?, number(&params, "height", None)?);
    let mut pdf = load_doc(ctx, &input_path, &base_path)?;
    let pages = doc::page_ids(&pdf);
    let targets = if targets.is_empty() { (0..pages.len()).collect() } else { targets };
    for i in targets {
        let page = *pages.get(i).ok_or_else(|| doc::undefined_member("setCropBox"))?;
        doc::set_crop_box(&mut pdf, page, x, y, width, height)?;
    }
    save_edited(ctx, &params, pdf, Editor::default(), Count::BeforeSave)
}

pub fn add_text(ctx: &Ctx, params: Value) -> R {
    let input_path = string(&params, "inputPath")?;
    let base_path = string(&params, "basePath")?;
    let page_index = index(&params, "page")?;
    let (x, y) = (number(&params, "x", None)?, number(&params, "y", None)?);
    let text = string(&params, "text")?;
    let size = number(&params, "size", Some(14.0))?;
    let color = choice(&params, "color", "#000000");
    let family = choice(&params, "font", "helvetica");
    let mut pdf = load_doc(ctx, &input_path, &base_path)?;
    let font = fonts::pick(&family, flag(&params, "bold"), flag(&params, "italic"));
    let font_id = doc::embed_standard_font(&mut pdf, font.base_font());
    let (r, g, b) = draw::hex_to_rgb(&color);
    let page = *doc::page_ids(&pdf).get(page_index).ok_or_else(|| doc::undefined_member("drawText"))?;
    let color = draw::rgb(r, g, b)?;
    let mut editor = Editor::default();
    let key = editor.font_key(&mut pdf, page, font_id, font.base_font())?;
    let ops = draw::text(&text, &TextOptions { font, font_key: &key, size: draw_size(size), color, x, y, rotate_degrees: 0.0, graphics_state: None })?;
    editor.push(&mut pdf, page, &ops)?;
    if flag(&params, "underline") {
        let w = font.width_of_text_at_size(&text, size)?;
        let uy = y - size * 0.12;
        editor.push(&mut pdf, page, &draw::line((x, uy), (x + w, uy), (size * 0.06).max(0.5), color))?;
    }
    save_edited(ctx, &params, pdf, editor, Count::AfterSave)
}

fn embed_image(pdf: &mut lopdf::Document, path: &str, bytes: Vec<u8>) -> Result<image::Embedded, MethodError> {
    if path.to_lowercase().ends_with(".png") {
        image::embed_png(pdf, &bytes)
    } else {
        image::embed_jpg(pdf, bytes)
    }
}

/// `addImage`: the image is drawn at its natural size (one point per pixel)
/// times `scale` (default 1). The TypeScript passed `scale` to pdf-lib's
/// `drawImage`, which has no such option, so placed images came out at their
/// natural size; fixed 2026-11-20 to honour the caller's `scale`.
pub fn add_image(ctx: &Ctx, params: Value) -> R {
    let input_path = string(&params, "inputPath")?;
    let base_path = string(&params, "basePath")?;
    let image_path = string(&params, "imagePath")?;
    let page_index = index(&params, "page")?;
    let (x, y) = (number(&params, "x", None)?, number(&params, "y", None)?);
    let scale = number(&params, "scale", Some(1.0))?;
    let mut pdf = load_doc(ctx, &input_path, &base_path)?;
    let bytes = read_bytes(ctx, &image_path, &base_path)?;
    let img = embed_image(&mut pdf, &image_path, bytes)?;
    let page = *doc::page_ids(&pdf).get(page_index).ok_or_else(|| doc::undefined_member("drawImage"))?;
    let mut editor = Editor::default();
    let key = editor.image_key(&mut pdf, page, img.id)?;
    editor.push(&mut pdf, page, &draw::image(&key, x, y, f64::from(img.width) * scale, f64::from(img.height) * scale))?;
    save_edited(ctx, &params, pdf, editor, Count::AfterSave)
}

// ── convert.ts ──

pub fn images_to_pdf(ctx: &Ctx, params: Value) -> R {
    let images = paths(&params, "images")?;
    let output_path = string(&params, "outputPath")?;
    let base_path = string(&params, "basePath")?;
    let mut out = NewDoc::create();
    let mut editor = Editor::default();
    for path in images {
        let bytes = read_bytes(ctx, &path, &base_path)?;
        let img = embed_image(&mut out.doc, &path, bytes)?;
        let (w, h) = (f64::from(img.width), f64::from(img.height));
        let page = out.add_blank_page(w, h);
        let key = editor.image_key(&mut out.doc, page, img.id)?;
        editor.push(&mut out.doc, page, &draw::image(&key, 0.0, 0.0, w, h))?;
    }
    editor.finish(&mut out.doc)?;
    let (bytes, pages) = out.save()?;
    write_bytes(ctx, &output_path, &base_path, bytes)?;
    page_result(&output_path, pages)
}

/// lopdf's `getrandom` 0.4 dependency (PDF encryption salts) has no source of
/// its own on `wasm32-unknown-unknown`; `.cargo/config.toml` selects this
/// custom backend, fed by the runner's `random_fill` import.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
unsafe extern "Rust" fn __getrandom_v03_custom(dest: *mut u8, len: usize) -> Result<(), getrandom::Error> {
    // SAFETY: getrandom passes a writable buffer of `len` bytes.
    rp_applet_guest::random_fill(unsafe { std::slice::from_raw_parts_mut(dest, len) });
    Ok(())
}
