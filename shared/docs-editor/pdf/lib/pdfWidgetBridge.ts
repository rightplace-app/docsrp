// applets/pdf/src/lib/pdfWidgetBridge.ts
//
// Bridged-atom contract shared between the viewer (page mount) and the pages
// widget (widget mount). Both mounts talk through the SDK's event-backed
// bridged-atom runtime (auto-provided by defineApplet), so plain module-shared
// jotai atoms won't do — these keys + shapes keep the two sides in sync.

/** Viewer → widget: which PDF is open and where the reader is. */
export interface PdfViewerState {
  path: string;
  basePath: string;
  resourceId: string;
  numPages: number;
  page: number; // 1-based current page
}

/** Widget → viewer: jump the viewer to a page. `ts` makes repeat clicks fire. */
export interface PdfGoto {
  page: number; // 1-based
  ts: number;
}

/** Widget → viewer: the widget edited the open doc (delete/reorder page) — the
 *  viewer must re-fetch its page count + re-render + re-publish. */
export interface PdfDocChanged {
  ts: number;
}

/** Widget → panel: the widget created a NEW file in the folder (extract pages)
 *  that the open doc doesn't reflect — the workspace nav must reload so the new
 *  file appears. Distinct from PdfDocChanged (which only re-renders the open
 *  doc after an in-place edit). */
export interface PdfFolderChanged {
  ts: number;
}

/** Any surface → panel: an in-place mutation of the open doc just succeeded
 *  (delete/reorder from the widget, etc.). The panel owns the undo history and
 *  appends a snapshot of the (already-mutated) file, labelled `label`. */
export interface PdfEdited {
  label: string;
  ts: number;
}

export const PDF_VIEWER_KEY = "pdf.viewer";
export const PDF_GOTO_KEY = "pdf.goto";
export const PDF_DOC_CHANGED_KEY = "pdf.docChanged";
export const PDF_FOLDER_CHANGED_KEY = "pdf.folderChanged";
export const PDF_EDITED_KEY = "pdf.edited";
