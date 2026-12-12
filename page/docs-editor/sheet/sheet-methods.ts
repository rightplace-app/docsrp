// The `ctx.methods` the copied Spreadsheet adapter (adapter/HostMethodAdapter.ts)
// talks to inside Docs. Spreadsheet verbs become `@rightplace/docs.runSheetCommand`
// calls on one `.csv` file, one at a time per file, served by the row-index
// window backend (design: docs/superpowers/specs/2026-11-25-docs-large-csv-mode-design.md).
// `flush` saves the edited rows, `watchStart` is the outside-change poll and
// `getRows` reads one window. Other names fall through to the real `ctx.methods`.
// Restore decisions: docs/superpowers/specs/2026-11-25-docs-restore-original-sheet-canvas.md
// sections 6 and 9.

import type { DocsDataSource } from "../adapter/types.js";
import { downloadCsvBlob, type CsvExportPacket } from "./csv-export.js";
import { pathBasename } from "../lib/path-utils.js";

type Hook = (params: Record<string, unknown>) => Promise<unknown>;

/** Spreadsheet verbs mapped to engine commands; the rest follow the
 *  Spreadsheet Applet's `cmd_sheet_<snake_case>` names. */
const RENAMED: Record<string, string> = {
  importCsvText: "cmd_sheet_import_csv",
  exportCsvText: "cmd_sheet_export_csv",
  exportCsvChunk: "cmd_sheet_export_csv_chunk",
  saveExportAs: "cmd_sheet_save_export_as",
};
const SHEET_VERBS = new Set([
  "open", "init", "getCapabilities", "listSheets", "createSheet", "renameSheet", "deleteSheet", "getGrid",
  "setCell", "setCellsBatch", "clearCells", "resizeGrid", "setColWidth", "insertRows", "deleteRows",
  "insertCols", "deleteCols", "setCellsStyleBatch", "undo", "redo", "getViews", "saveView", "deleteView",
  "importCsvText", "exportCsvText", "getColumns", "configureColumn", "addColumn", "updateColumn", "deleteColumn", "reorderColumns",
  "getRows", "getViewRows", "flush", "watchStart",
]);

export function commandFor(verb: string): string {
  return RENAMED[verb] ?? "cmd_sheet_" + verb.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
}

/** One open CSV file: its command queue, shared by every view of the file
 *  and dropped when the last one closes. */
export interface FileSession {
  queue: Promise<unknown>;
  users: number;
}
const sessions = new Map<string, FileSession>();

export function sessionFor(key: string): FileSession {
  let session = sessions.get(key);
  if (!session) {
    session = { queue: Promise.resolve(), users: 0 };
    sessions.set(key, session);
  }
  return session;
}

/** Files edited in this app run: their journal is this run's, not one left
 *  by RightPlace closing before a save (DocsSheetHost recovery dialog). */
const editedThisRun = new Set<string>();
const STRUCTURAL_VERBS = new Set(["insertRows", "deleteRows", "insertCols", "deleteCols"]);
const WRITE_VERBS = new Set([
  "setCell", "setCellsBatch", "clearCells", "resizeGrid", "importCsvText",
  "setCellsStyleBatch", "setColWidth", "saveView", "deleteView",
]);

/** Verbs that only read the file: the open, a scroll window and the reload
 *  after an outside change. Docs reports their failures itself (a missing file
 *  is its "moved or deleted" notice), so the host shows no toast for them
 *  (docs/0sync/106 F-5). */
const READ_VERBS = new Set(["getCapabilities", "listSheets", "getGrid", "getViews", "getColumns", "getRows", "getViewRows"]);

export function editedInThisRun(key: string): boolean {
  return editedThisRun.has(key);
}

/** Files whose rename Docs followed while a view of them was open: the old
 *  view's key → the file's key and path now. Its later commands (the timed
 *  save, the save on close, a late edit) go to the file where it is now. */
const followed = new Map<string, { key: string; path: string }>();
const renameWaiters = new Map<string, Set<() => void>>();

/** The file of key `from` was renamed to `toPath` (key `to`), after its
 *  per-device keys moved (sheet.rs `follow_rename`). */
export function followSheetRename(from: string, to: string, toPath: string): void {
  if (editedThisRun.delete(from)) editedThisRun.add(to);
  for (const [key, target] of followed) {
    if (target.key === from) followed.set(key, { key: to, path: toPath });
  }
  followed.set(from, { key: to, path: toPath });
  for (const wake of renameWaiters.get(from) ?? []) wake();
  renameWaiters.delete(from);
}

/** True when the file of `key` was followed to a new path within `ms`. */
function renameFollowed(key: string, ms: number): Promise<boolean> {
  if (followed.has(key)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const waiters = renameWaiters.get(key) ?? new Set<() => void>();
    renameWaiters.set(key, waiters);
    const wake = () => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => { waiters.delete(wake); resolve(false); }, ms);
    waiters.add(wake);
  });
}

/** The file was not found: it may have been renamed a moment ago. */
function fileMissing(error: unknown): boolean {
  // The method error arrives as an Error, a string or `{ error: { code, message } }`.
  let text: string;
  if (error instanceof Error) text = error.message;
  else if (typeof error === "string") text = error;
  else {
    try { text = JSON.stringify(error) ?? String(error); } catch { text = String(error); }
  }
  return text.includes("resource root entry is unavailable") || text.includes("not_found");
}

/** How long a save or edit that found its file missing waits for Docs to
 *  follow a rename (Docs waits as long for an open document, DocsEditorPanel). */
const RENAME_WAIT_MS = 5000;

export function releaseSession(key: string): void {
  const session = sessions.get(key);
  if (session && session.users === 0) sessions.delete(key);
}

function folderOf(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : path;
}

function pathRequired(what: string): never {
  throw Object.assign(new Error(`file_path_required: ${what}`), { code: "file_path_required" });
}

export interface SheetMethodsOptions {
  adapter: DocsDataSource;
  /** Absolute path of the `.csv` file. */
  filePath: string;
  /** Docs folder root. */
  folderPath: string;
  manifestId: string;
  /** Session key for this file (one per Docs Resource and path). */
  key: string;
  title: string;
  /** The real `ctx.methods`, for every name that is not a Spreadsheet verb. */
  real: Record<string, Hook>;
  /** Called after a save or import rewrote the CSV. */
  onSaved: () => void;
  /** Called when a save stopped because the file changed outside. */
  onConflict?: () => void;
  /** Called with whether the file has formatting (its layout), from `init`. */
  onFormatting?: (on: boolean) => void;
  /** Called when a read verb failed; the caller tells the user (READ_VERBS). */
  onReadFailed?: (error: unknown) => void;
}

export function createSheetMethods(options: SheetMethodsOptions): Record<string, Hook> {
  const { adapter, filePath, folderPath, key, title, real, onSaved, onConflict, onFormatting, onReadFailed } = options;

  const run = (verb: string, params: Record<string, unknown>) => {
    if (WRITE_VERBS.has(verb)) editedThisRun.add(followed.get(key)?.key ?? key);
    return enqueue(async () => {
      const reply = await invokeFollowing(verb, params);
      if ((verb === "undo" || verb === "redo") && reply.result === true) editedThisRun.add(key);
      if (reply.csvChanged) onSaved();
      const formatting = (reply.result as { formatting?: unknown } | null)?.formatting;
      if (typeof formatting === "boolean" && ["init", "getCapabilities", "configureColumn"].includes(verb)) {
        onFormatting?.(formatting);
      }
      return reply.result;
    }).catch((error: unknown) => {
      const message = String((error as { message?: unknown })?.message ?? error);
      if (STRUCTURAL_VERBS.has(verb) || message.includes("csv_changed_on_disk")
        || (verb === "configureColumn" && message.includes("layout_changed_on_disk"))) onConflict?.();
      if (READ_VERBS.has(verb)) onReadFailed?.(error);
      throw error;
    });
  };

  function invoke(verb: string, params: Record<string, unknown>, options?: { errorPresentation: "caller" }) {
    const { resourceId: _resourceId, ...args } = params;
    return adapter.runSheetCommand({
      path: followed.get(key)?.path ?? filePath,
      basePath: folderPath,
      command: commandFor(verb),
      args,
      title,
      // A failed `init` is shown by DocsSheetHost's own error screen; a failed
      // read by `onReadFailed`.
    }, options ?? (verb === "init" || READ_VERBS.has(verb) ? { errorPresentation: "caller" } : undefined));
  }

  /** A save or edit that finds the file missing because it was just renamed
   *  runs again at the new path once Docs follows the rename. The timed save
   *  reports nothing on its first try; it is safe to repeat, so any other
   *  failure runs it again and that failure is shown as before. */
  async function invokeFollowing(verb: string, params: Record<string, unknown>) {
    if (verb !== "flush" && !WRITE_VERBS.has(verb)) return invoke(verb, params);
    const quiet = verb === "flush";
    try {
      return await invoke(verb, params, quiet ? { errorPresentation: "caller" } : undefined);
    } catch (error) {
      if (fileMissing(error) && await renameFollowed(key, RENAME_WAIT_MS)) return invoke(verb, params);
      // The file is gone and no rename followed: Docs' "moved or deleted"
      // notice tells the user, so the second try shows no host toast either (F-5).
      if (quiet) return invoke(verb, params, fileMissing(error) ? { errorPresentation: "caller" } : undefined);
      throw error;
    }
  }

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const session = sessionFor(key);
    const next = session.queue.then(operation);
    session.queue = next.catch(() => undefined);
    return next;
  }

  const readExport = (sheetId: unknown) => async (offset: number, revision?: string) => {
    const reply = await invoke("exportCsvChunk", { sheetId, offset, revision });
    return reply.result as CsvExportPacket;
  };

  /** Verbs answered here, not by the engine. */
  const local: Record<string, Hook> = {
    getConfig: async () => ({ mode: "free-form", format: "csv", autoSave: true }),
    bootstrap: async () => null,
    watchStop: async () => null,
    // The page calls these first without a path (RightPlace's own dialog),
    // then with the path its dialog returned (SpreadsheetPage handleImportCsv
    // / handleExportCsv). The worker cannot open a path, so the file is read
    // or written here and the engine takes or gives the text.
    importCsv: async (params) => {
      const path = typeof params.filePath === "string" ? params.filePath : "";
      if (!path) pathRequired("choose the CSV file first");
      const file = await adapter.readFile({ path, basePath: folderOf(path) });
      return run("importCsvText", { sheetId: params.sheetId, csvText: file.content, hasHeader: params.hasHeader === true });
    },
    exportCsv: async (params) => {
      // One backend call shows the system Save dialog and writes the export there, packet by
      // packet: the whole text never crosses a method boundary (a large CSV exceeded the
      // payload limit of `saveTextAs`, the page's former browser-mode path). Without a path
      // (the page asks first with none) the dialog suggests this file's name; `null` when the
      // user cancels.
      const path = typeof params.filePath === "string" ? params.filePath : "";
      return enqueue(async () => {
        const reply = await invoke("saveExportAs", { sheetId: params.sheetId, defaultFileName: pathBasename(path || filePath) });
        const saved = reply.result as { path?: string } | null;
        return saved?.path ? { savedTo: saved.path } : null;
      });
    },
    exportCsvBlob: (params) => enqueue(() => downloadCsvBlob(readExport(params.sheetId))),
  };

  return new Proxy(real, {
    get(target, prop) {
      if (typeof prop !== "string") return Reflect.get(target, prop);
      if (prop in local) return local[prop];
      if (SHEET_VERBS.has(prop)) return (params: Record<string, unknown>) => run(prop, params ?? {});
      return Reflect.get(target, prop);
    },
  });
}
