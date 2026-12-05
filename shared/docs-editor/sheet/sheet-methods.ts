// The `ctx.methods` the copied Spreadsheet adapter (adapter/HostMethodAdapter.ts)
// talks to inside Docs. Spreadsheet verbs become `@rightplace/docs.runSheetCommand`
// calls on one `.csv` file, one at a time per file, served by the row-index
// window backend (design: docs/superpowers/specs/2026-11-25-docs-large-csv-mode-design.md).
// `flush` saves the edited rows, `watchStart` is the outside-change poll and
// `getRows` reads one window. Other names fall through to the real `ctx.methods`.
// Restore decisions: docs/superpowers/specs/2026-11-25-docs-restore-original-sheet-canvas.md
// sections 6 and 9.

import type { DocsDataSource } from "../adapter/types.js";
import { downloadCsvBlob, saveCsvExport, type CsvExportPacket } from "./csv-export.js";

type Hook = (params: Record<string, unknown>) => Promise<unknown>;

/** Spreadsheet verbs mapped to engine commands; the rest follow the
 *  Spreadsheet Applet's `cmd_sheet_<snake_case>` names. */
const RENAMED: Record<string, string> = {
  importCsvText: "cmd_sheet_import_csv",
  exportCsvText: "cmd_sheet_export_csv",
  exportCsvChunk: "cmd_sheet_export_csv_chunk",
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

export function editedInThisRun(key: string): boolean {
  return editedThisRun.has(key);
}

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
}

export function createSheetMethods(options: SheetMethodsOptions): Record<string, Hook> {
  const { adapter, filePath, folderPath, manifestId, key, title, real, onSaved, onConflict, onFormatting } = options;

  const run = (verb: string, params: Record<string, unknown>) => {
    if (WRITE_VERBS.has(verb)) editedThisRun.add(key);
    return enqueue(async () => {
      const reply = await invoke(verb, params);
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
      throw error;
    });
  };

  function invoke(verb: string, params: Record<string, unknown>) {
    const { resourceId: _resourceId, ...args } = params;
    return adapter.runSheetCommand({
      path: filePath,
      basePath: folderPath,
      command: commandFor(verb),
      args,
      title,
      // A failed `init` is shown by DocsSheetHost's own error screen.
    }, verb === "init" ? { errorPresentation: "caller" } : undefined);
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
      const path = typeof params.filePath === "string" ? params.filePath : "";
      if (!path) pathRequired("choose where to save");
      return enqueue(() => saveCsvExport(manifestId, path, readExport(params.sheetId)));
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
