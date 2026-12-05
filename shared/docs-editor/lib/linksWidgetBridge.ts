// Bridged-atom contract between the Docs page (which note is open) and the Links panel (a widget
// panel mounted by the host). Same pattern as the PDF pages widget (pdf/lib/pdfWidgetBridge.ts):
// the SDK's event-backed bridged atoms, so plain module-shared atoms would not reach the other mount.

/** Page → panel: the Markdown note open in the editor. `rev` changes after each save so the panel reads again. */
export interface DocsOpenFile {
  /** Path under the Docs root, with `.md`. */
  rel: string;
  rev: number;
}

/** Panel → page: open this note, at a line when given. `ts` makes a repeated click fire. */
export interface DocsGoto {
  rel: string;
  line?: number;
  /** A link target that has no note yet: the page asks "Create note?" instead of opening a file. */
  create?: string;
  ts: number;
}

export const DOCS_OPEN_FILE_KEY = "docs.openFile";
export const DOCS_GOTO_KEY = "docs.goto";
