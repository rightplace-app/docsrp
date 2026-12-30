//! `@rightplace/docs` methods in Rust (profile `portable-wasm-v1`,
//! desktop-design.md §21.13). File access follows the Node realm rule: the
//! four `browserIsolatedMethods` use the `docs-root` resource root when Core
//! runs them isolated and the `cmd_fs_*` commands when shared; the methods
//! Node always served with a command call it through `core.invoke`
//! (`shared.rs`). Search, knowledge, preview and Excel read through the root.
//! The PDF methods (`pdf/`) ran shared and call their commands the same way.

#[macro_use]
mod serde_shape;
mod csv;
mod csv_files;
mod docx;
mod engine;
mod file_name;
mod files;
mod from_data;
mod new_document;
mod pdf;
mod link_index;
mod link_resolve;
mod lock;
mod read;
mod root;
mod shared;
mod sheet;
mod stock_images;
mod tool_file;

use root::R;
use rp_applet_guest::Ctx;
use serde_json::{json, Value};
use tool_file::{read_tool_file, read_tool_picture, write_tool_file};

rp_applet_guest::methods! {
    projectSearchIndex => project_search_index,
    readToolFile => read_tool_file,
    readToolPicture => read_tool_picture,
    writeToolFile => write_tool_file,
    extractKnowledge => extract_knowledge,
    health => health,
    searchDocs => search_docs,
    linkAudit => link_audit,
    scanLinks => scan_links,
    getBacklinks => get_backlinks,
    getTags => get_tags,
    listTemplates => list_templates,
    getTemplate => get_template,
    getUnlinkedMentions => get_unlinked_mentions,
    listNotes => list_notes,
    getLinkGraph => get_link_graph,
    getNoteLinks => get_note_links,
    rebuildLinkIndex => rebuild_link_index,
    initResource => init_resource,
    listEntries => list_entries,
    readFile => read_file,
    readFileBase64 => read_file_base64,
    pasteClipboardFiles => paste_clipboard_files,
    settleImported => settle_imported,
    openTextFile => open_text_file,
    saveTextAs => save_text_as,
    saveBytesAs => save_bytes_as,
    stat => stat,
    writeFile => write_file,
    writeBinary => write_binary,
    writeNewBinary => write_new_binary,
    fetchRemoteToTemp => fetch_remote_to_temp,
    callStockImages => call_stock_images,
    writeBase64 => write_base64,
    createFile => create_file,
    createDocument => create_document,
    createFromData => create_from_data,
    recoverCsvOperation => recover_csv_operation,
    runSheetCommand => run_sheet_command,
    createFolder => create_folder,
    delete => delete_entry,
    trash => trash_entry,
    rename => rename,
    copyFiles => copy_files,
    moveFiles => move_files,
    gitIgnoredPaths => git_ignored_paths,
    copyFilesToClipboard => copy_files_to_clipboard,
    readFiles => read_files,
    resourceContentChanged => resource_content_changed,
    createSite => create_site,
    deleteSite => delete_site,
    setAcl => set_acl,
    getAcl => get_acl,
    docxExtractText => docx_extract_text,
    docxToMarkdown => docx_to_markdown,
    docxReplaceText => docx_replace_text,
    docxSetParagraphText => docx_set_paragraph_text,
    excelWorkbookInfo => excel_workbook_info,
    excelSheetMeta => excel_sheet_meta,
    excelGetRange => excel_get_range,
    previewSource => preview_source,
    renderPage => render_page,
    pageCount => page_count,
    rotatePages => rotate_pages,
    merge => merge,
    split => split,
    extractPages => extract_pages,
    reorderPages => reorder_pages,
    deletePages => delete_pages,
    addText => add_text,
    addImage => add_image,
    addWatermark => add_watermark,
    addPageNumbers => add_page_numbers,
    cropPages => crop_pages,
    imagesToPdf => images_to_pdf,
}

macro_rules! delegate {
    ($($name:ident => $target:path),* $(,)?) => {
        $(fn $name(ctx: &Ctx, params: Value) -> R { $target(ctx, params) })*
    };
}

delegate! {
    project_search_index => read::project_search_index,
    extract_knowledge => read::extract_knowledge,
    preview_source => read::preview_source,
    scan_links => engine::scan_links,
    get_backlinks => engine::get_backlinks,
    get_tags => engine::get_tags,
    list_templates => engine::list_templates,
    get_template => engine::get_template,
    get_unlinked_mentions => engine::get_unlinked_mentions,
    list_notes => link_index::list_notes,
    get_link_graph => link_index::get_link_graph,
    get_note_links => link_index::get_note_links,
    rebuild_link_index => link_index::rebuild_link_index,
    init_resource => files::init_resource,
    list_entries => files::list_entries,
    read_file => files::read_file,
    read_file_base64 => files::read_file_base64,
    paste_clipboard_files => files::paste_clipboard_files,
    settle_imported => files::settle_imported,
    open_text_file => files::open_text_file,
    save_text_as => files::save_text_as,
    save_bytes_as => files::save_bytes_as,
    stat => files::stat,
    write_file => files::write_file,
    write_binary => files::write_binary,
    write_new_binary => files::write_new_binary,
    fetch_remote_to_temp => files::fetch_remote_to_temp,
    call_stock_images => stock_images::call_stock_images,
    write_base64 => files::write_base64,
    create_file => files::create_file,
    create_document => new_document::create,
    create_from_data => from_data::create,
    run_sheet_command => sheet::run_sheet_command,
    recover_csv_operation => csv_files::recover_on_open,
    create_folder => files::create_folder,
    delete_entry => files::delete,
    trash_entry => files::trash,
    rename => files::rename,
    copy_files => files::copy_files,
    move_files => files::move_files,
    git_ignored_paths => files::git_ignored_paths,
    copy_files_to_clipboard => files::copy_files_to_clipboard,
    read_files => files::read_clipboard_files,
    resource_content_changed => files::resource_content_changed,
    create_site => files::create_site,
    delete_site => files::delete_site,
    set_acl => files::set_acl,
    get_acl => files::get_acl,
    docx_extract_text => docx::extract_text,
    docx_to_markdown => docx::to_markdown,
    docx_replace_text => docx::replace_text,
    docx_set_paragraph_text => docx::set_paragraph_text,
    render_page => pdf::render_page,
    page_count => pdf::page_count,
    rotate_pages => pdf::rotate_pages,
    merge => pdf::merge,
    split => pdf::split,
    extract_pages => pdf::extract_pages,
    reorder_pages => pdf::reorder_pages,
    delete_pages => pdf::delete_pages,
    add_text => pdf::add_text,
    add_image => pdf::add_image,
    add_watermark => pdf::add_watermark,
    add_page_numbers => pdf::add_page_numbers,
    crop_pages => pdf::crop_pages,
    images_to_pdf => pdf::images_to_pdf,
}

fn excel_workbook_info(ctx: &Ctx, params: Value) -> R {
    read::excel(ctx, "cmd_excel_workbook_info", params)
}
fn excel_sheet_meta(ctx: &Ctx, params: Value) -> R {
    read::excel(ctx, "cmd_excel_sheet_meta", params)
}
fn excel_get_range(ctx: &Ctx, params: Value) -> R {
    read::excel(ctx, "cmd_excel_get_range", params)
}

fn health(ctx: &Ctx, _: Value) -> R {
    let applet = if ctx.applet_id.is_empty() { root::APPLET_ID.to_owned() } else { ctx.applet_id.clone() };
    Ok(json!({ "ok": true, "appletId": applet, "pid": 0, "nodeVersion": "unknown", "serverTs": rp_applet_guest::now_ms() as i64 }))
}

fn search_docs(_: &Ctx, _: Value) -> R {
    Ok(json!({ "ok": false, "error": "not_implemented", "matches": [] }))
}

fn link_audit(_: &Ctx, _: Value) -> R {
    Ok(json!({ "ok": false, "error": "not_implemented", "brokenLinks": 0, "orphanDocs": 0, "unlinkedMentions": 0 }))
}

#[cfg(test)]
mod tests;

