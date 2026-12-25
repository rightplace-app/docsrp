// Mounts the original Spreadsheet page (copied from the Spreadsheet Applet,
// applets/spreadsheet/src) for one `.csv` file inside Docs. Restore decision
// D5 b′: docs/superpowers/specs/2026-11-25-docs-restore-original-sheet-canvas.md
// section 9.
//
// This file is the only new wiring. The copied HostMethodAdapter calls
// `ctx.methods.<verb>(params)` exactly as in the Spreadsheet Applet; here
// those Spreadsheet verbs become `@rightplace/docs.runSheetCommand` calls on
// the CSV file, one at a time per file, served by the row-index window
// backend (docs/superpowers/specs/2026-11-25-docs-large-csv-mode-design.md):
// the grid loads by window (`getRows`), edits are journaled per device and
// saved by the adapter's flush. Styles, views, undo and extra sheets are off
// in this step (capabilities). The page reads its model through
// `useAppletData`, so this host supplies the data binding the Spreadsheet
// Applet's `dataCache` supplied.

import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppletCtxProvider, type AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, Modal, useToast } from "@rightplace/ui";

import type { DocsDataSource } from "../adapter/types.js";
import { docsRelativePath } from "../lib/docs-nav.js";
import { isDocsFileUnavailable } from "../lib/docs-file-unavailable.js";
import { useReadOnly } from "../lib/read-only.js";
import { LiveSheetFile, useLiveFile } from "../live/use-live-file.js";
import { createDataSource, type GridWindow, type ViewRowOrder, type ViewRowWindow } from "./adapter/index.js";
import { SpreadsheetModel } from "./lib/SpreadsheetModel.js";
import ResourceSpreadsheetPage from "./pages/SpreadsheetPage.js";
import { createSheetMethods, editedInThisRun, followSheetRename, releaseSession, sessionFor } from "./sheet-methods.js";
import { SHEET_STRINGS } from "./sheet-strings.js";

type Hook = (params: Record<string, unknown>) => Promise<unknown>;
type CacheState =
  | { kind: "loading"; promise: Promise<SpreadsheetModel> }
  | { kind: "ready"; value: SpreadsheetModel }
  | { kind: "error"; error: unknown };

interface Props {
  ctx: AppletCtx;
  adapter: DocsDataSource;
  /** Absolute path of the `.csv` file. */
  filePath: string;
  /** Docs folder root. */
  folderPath: string;
  /** Called after a save or import rewrote the CSV. */
  onSaved: () => void;
  /** The path this file had before a rename Docs followed: its unsaved edits,
   *  history and formatting move to `filePath` before the sheet loads. */
  renamedFrom?: string;
  /** The file is gone (moved or deleted): Docs shows its notice (handleUnavailableFile). */
  onUnavailable?: (path: string) => void;
}

/** A read the sheet makes after it opened failed for another reason: one
 *  message at a time per view (the same copy as the other Docs panels). */
const READ_FAILED_TOAST_MS = 3000;

class SheetErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    const message = String((this.state.error as { message?: unknown })?.message ?? this.state.error);
    const outside = message.includes("outside_project");
    return (
      <div className="comp-docs-sheet-error flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="comp-docs-sheet-error__text">
          {outside ? "This Docs folder is outside its project." : "This sheet could not be opened."}
        </p>
        <details className="comp-docs-sheet-error__details opacity-70">
          <summary>Details</summary>
          <p>{outside ? "Move the folder into the project folder to edit sheets." : message}</p>
        </details>
      </div>
    );
  }
}

/** A loaded file: its model, kept across closes like the Spreadsheet Applet's
 *  `dataCache` (mode "resource"), so reopening shows it at once. */
interface CachedSheet {
  state: CacheState;
  listeners: Set<() => void>;
  disposed: boolean;
  generation: number;
  mounts: number;
  /** The current view's save callback (the methods outlive one view). */
  saved: { current: () => void };
  /** The current view's recovery re-check (a save stopped on a conflict). */
  statusChanged: { current: () => void };
  /** The current view's answer to a failed read (docs/0sync/106 F-5). */
  readFailed: { current: (error: unknown) => void };
  ctx: AppletCtx;
  /** Settles when the keys of a followed rename have moved (sheet.rs `follow_rename`). */
  ready: Promise<void>;
}
const MAX_CACHED_SHEETS = 4;
const sheetCache = new Map<string, CachedSheet>();

function dropCached(key: string, cached: CachedSheet) {
  sheetCache.delete(key);
  cached.disposed = true;
  if (cached.state.kind === "ready") void cached.state.value.dispose();
  const session = sessionFor(key);
  session.users--;
  releaseSession(key);
}

/** Least recently used first; only files no view shows are dropped. */
function evictSheets() {
  for (const [key, cached] of sheetCache) {
    if (sheetCache.size <= MAX_CACHED_SHEETS) return;
    if (cached.mounts === 0) dropCached(key, cached);
  }
}

export default function DocsSheetHost({ ctx, adapter, filePath, folderPath, onSaved, renamedFrom, onUnavailable }: Props) {
  const showToast = useToast();
  const key = JSON.stringify([ctx.resourceId, filePath]);
  const title = filePath.split(/[\\/]/).pop()?.replace(/\.csv$/i, "") ?? "Sheet 1";
  const [generation, setGeneration] = useState(0);

  const cached = useMemo(() => {
    const hit = sheetCache.get(key);
    if (hit && hit.generation === generation && hit.state.kind !== "error") {
      sheetCache.delete(key);
      sheetCache.set(key, hit); // most recently used
      // Show the kept model now, then read the file again (it may have changed).
      if (hit.state.kind === "ready") {
        const model = hit.state.value;
        for (const sheet of model.sheets) void model.refetchIfCached(sheet.id);
      }
      return hit;
    }
    if (hit) dropCached(key, hit);
    // A followed rename: the keys of the old path move first, so the sheet
    // loads with its unsaved edits. A failed move leaves them at the old path.
    let ready = Promise.resolve();
    if (renamedFrom && renamedFrom !== filePath) {
      const fromKey = JSON.stringify([ctx.resourceId, renamedFrom]);
      const old = sheetCache.get(fromKey);
      if (old && old.mounts === 0) dropCached(fromKey, old);
      ready = adapter
        .runSheetCommand({ path: filePath, basePath: folderPath, command: "docs_csv_follow_rename", args: { from: renamedFrom } })
        .then(() => followSheetRename(fromKey, key, filePath))
        .catch((error: unknown) => console.error("[docs-sheet] unsaved edits did not follow the rename:", error));
    }
    const saved = { current: () => {} };
    const statusChanged = { current: () => {} };
    const readFailed = { current: (_error: unknown) => {} };
    const methods = createSheetMethods({
      adapter,
      filePath,
      folderPath,
      manifestId: "@rightplace/docs",
      key,
      title,
      real: ctx.methods as unknown as Record<string, Hook>,
      onSaved: () => saved.current(),
      onConflict: () => statusChanged.current(),
      onFormatting: (on) => Object.assign(ds.capabilities, { cellStyles: on, views: on }),
      onReadFailed: (error) => readFailed.current(error),
    });
    const sheetCtx = { ...ctx, methods: methods as unknown as AppletCtx["methods"] } as AppletCtx;
    const ds = createDataSource(sheetCtx, ctx.resourceId ?? "", { type: "csv" });
    // A Docs CSV file holds one sheet. Formatting follows the file's layout:
    // init reports it or "Turn on formatting" creates it.
    Object.assign(ds.capabilities, { multiSheet: false, cellStyles: false, views: false });
    // The grid loads by window.
    ds.getRows = async (sheetId: string, from: number, count: number) =>
      (await (methods.getRows as Hook)({ sheetId, from, count })) as GridWindow;
    ds.getViewRows = async (sheetId, from, count, view) =>
      (await (methods.getViewRows as Hook)({ sheetId, from, count, view })) as ViewRowWindow;
    ds.getViewOrder = async (sheetId, from, count, view) =>
      (await (methods.getViewRows as Hook)({ sheetId, from, count, view, orderOnly: true })) as ViewRowOrder;
    const promise = ready.then(() => SpreadsheetModel.load({
      ds, resourceId: ctx.resourceId ?? "", events: ctx.sdk.events,
      relativePath: docsRelativePath(filePath, folderPath),
      onDiskChange: () => statusChanged.current(),
      updateCapabilities: () => methods.getCapabilities({}),
    }));
    const entry: CachedSheet = {
      state: { kind: "loading", promise },
      listeners: new Set(),
      disposed: false,
      generation,
      mounts: 0,
      saved,
      statusChanged,
      readFailed,
      ctx: sheetCtx,
      ready,
    };
    sessionFor(key).users++; // the cache keeps the file's store image too
    promise.then(
      (value) => {
        if (entry.disposed) return void value.dispose();
        entry.state = { kind: "ready", value };
        for (const listener of entry.listeners) listener();
      },
      (error) => {
        entry.state = { kind: "error", error };
        for (const listener of entry.listeners) listener();
      },
    );
    sheetCache.set(key, entry);
    return entry;
    // generation: a reload after `invalidate`. The model outlives `ctx`
    // identity changes of the same Resource, as the original cache did.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, generation]);

  cached.saved.current = onSaved;
  const lastReadToast = useRef(0);
  cached.readFailed.current = (error: unknown) => {
    if (isDocsFileUnavailable(error)) {
      onUnavailable?.(filePath);
      return;
    }
    console.error("[docs-sheet] read failed:", error);
    const now = Date.now();
    if (now - lastReadToast.current < READ_FAILED_TOAST_MS) return;
    lastReadToast.current = now;
    showToast({ title: "Could not read this file.", severity: "error" });
  };

  useEffect(() => {
    cached.mounts++;
    return () => {
      cached.mounts--;
      evictSheets();
    };
  }, [cached]);

  // "Turn on formatting" (toolbar and cell menu, SpreadsheetPage): creates the
  // file's layout, then the model reloads with the formatting tools.
  const turnOnFormatting = useMemo(
    () => ({
      label: SHEET_STRINGS.formatting.turnOn,
      hint: SHEET_STRINGS.formatting.hint,
      onClick: () => {
        void adapter
          .runSheetCommand({ path: filePath, basePath: folderPath, command: "docs_csv_turn_on_formatting" })
          .then(() => setGeneration((n) => n + 1))
          .catch((error: unknown) => console.error("[docs-sheet] turn on formatting failed:", error));
      },
    }),
    [adapter, filePath, folderPath],
  );

  const providerCtx = useMemo(
    () =>
      ({
        ...cached.ctx,
        __docsTurnOnFormatting: turnOnFormatting,
        __appletDataBinding: {
          getSnapshot: () => cached.state,
          subscribe: (listener: () => void) => {
            cached.listeners.add(listener);
            return () => cached.listeners.delete(listener);
          },
          invalidate: () => setGeneration((n) => n + 1),
          release: () => undefined,
        },
      }) as AppletCtx,
    [cached, turnOnFormatting],
  );

  const live = useLiveFile(ctx, docsRelativePath(filePath, folderPath));

  return (
    <SheetErrorBoundary key={key}>
      <SheetRecovery adapter={adapter} filePath={filePath} folderPath={folderPath} changed={cached.statusChanged} sessionKey={key} ready={cached.ready}
        onResolved={() => setGeneration((n) => n + 1)} />
      <AppletCtxProvider ctx={providerCtx}>
        <LiveSheetFile.Provider value={live}>
          <ResourceSpreadsheetPage ctx={providerCtx} docsFilePath={filePath} />
        </LiveSheetFile.Provider>
      </AppletCtxProvider>
    </SheetErrorBoundary>
  );
}

/** `docs_csv_status` of the method (sheet.rs `status`). */
interface SheetStatus {
  /** A journal from an earlier session that still matches the file. */
  unsaved?: { cells: number; since: number; structure?: boolean };
  /** A journal held because the file changed outside. */
  pending?: { cells: number; since: number; structure?: boolean };
  corrupt?: boolean;
  /** File name of a conflict copy of the layout next to the sheet. */
  layoutConflict?: string;
}

type Decision = "restore" | "discard" | "apply" | "keep_aside" | "dismiss_corrupt" | "use_layout_copy" | "keep_layout";

/** The recovery dialogs of design section 5, copy from `sheet-strings.ts`;
 *  layout as the app's confirm dialogs (two flex-1 size="lg" buttons). */
function SheetRecovery({ adapter, filePath, folderPath, changed, sessionKey, ready, onResolved }: {
  adapter: DocsDataSource;
  sessionKey: string;
  /** The status is read after a followed rename moved the file's keys. */
  ready: Promise<void>;
  filePath: string;
  folderPath: string;
  /** Set to a re-check; the methods call it when a save stopped on a conflict. */
  changed: { current: () => void };
  onResolved: () => void;
}) {
  const readOnly = useReadOnly();
  const [status, setStatus] = useState<SheetStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const check = () => {
      void ready
        // A background check: its failure (the file gone) is no message of its own.
        .then(() => adapter.runSheetCommand({ path: filePath, basePath: folderPath, command: "docs_csv_status" }, { errorPresentation: "caller" }))
        .then((reply) => { if (live) setStatus(reply.result as SheetStatus); })
        .catch(() => undefined);
    };
    changed.current = check;
    check();
    return () => { live = false; changed.current = () => {}; };
    // Read again when the role changes: it decides what can be done about unsaved edits.
  }, [adapter, filePath, folderPath, changed, ready, readOnly]);

  const decide = async (decision: Decision) => {
    setBusy(true);
    try {
      await adapter.runSheetCommand({ path: filePath, basePath: folderPath, command: "docs_csv_recover", args: { decision } });
      setStatus(null);
      onResolved();
    } finally {
      setBusy(false);
    }
  };

  // Every other decision writes the file or its layout.
  if (readOnly) {
    if (!status?.unsaved?.cells) return null;
    const copy = SHEET_STRINGS.viewOnly;
    return (
      <div className="comp-docs-view-only-edits flex items-center gap-3 border-b border-border px-3 py-2" role="status">
        <span className="comp-docs-view-only-edits__text flex-1">{copy.body}</span>
        <Button size="sm" variant="outline" className="comp-docs-view-only-edits__discard" disabled={busy} onClick={() => void decide("discard")}>
          {copy.discard}
        </Button>
      </div>
    );
  }

  // Unsaved edits this view made itself are not a recovery.
  const recovered = !!status?.unsaved && (status.unsaved.structure || !editedInThisRun(sessionKey));
  const kind = status?.pending ? "conflict" : recovered ? "recovered" : status?.corrupt ? "corrupt" : null;
  if (!kind && status?.layoutConflict) {
    // A conflict copy of the formatting (sync kept both): the sheet shows the
    // current formatting; the user picks (황이사's copy).
    const copy = SHEET_STRINGS.layoutConflict;
    return (
      <div className="comp-docs-layout-conflict flex flex-col gap-2 border-b border-border px-5 py-3" role="status">
        <p className="comp-docs-layout-conflict__text">{copy.body}</p>
        <details className="comp-docs-layout-conflict__details opacity-70">
          <summary>{copy.details}</summary>
          <p className="comp-docs-layout-conflict__file">{status.layoutConflict}</p>
        </details>
        <div className="comp-docs-layout-conflict__actions flex gap-2">
          <Button size="lg" variant="outline" className="comp-docs-layout-conflict__keep flex-1" disabled={busy} onClick={() => void decide("keep_layout")}>
            {copy.keepCurrent}
          </Button>
          <Button size="lg" className="comp-docs-layout-conflict__use flex-1" disabled={busy} onClick={() => void decide("use_layout_copy")}>
            {copy.useThat}
          </Button>
        </div>
      </div>
    );
  }
  if (!kind) return null;
  const strings = SHEET_STRINGS[kind];
  const buttons: { label: string; decision: Decision; primary: boolean }[] =
    kind === "conflict"
      ? status?.pending?.structure
        ? [{ label: SHEET_STRINGS.conflict.keepEditing, decision: "keep_aside", primary: true }]
        : [
            { label: SHEET_STRINGS.conflict.keepEditing, decision: "keep_aside", primary: false },
            { label: SHEET_STRINGS.conflict.reloadAndRestore, decision: "apply", primary: true },
          ]
      : kind === "recovered"
        ? [
            { label: SHEET_STRINGS.recovered.discard, decision: "discard", primary: false },
            { label: SHEET_STRINGS.recovered.restore, decision: "restore", primary: true },
          ]
        : [{ label: SHEET_STRINGS.corrupt.ok, decision: "dismiss_corrupt", primary: true }];
  return (
    <Modal open onClose={() => undefined} aria-label={strings.title} className="comp-docs-recovery" maxWidth={420}>
      <Modal.Header>
        <div className="comp-docs-recovery__header flex items-center gap-2.5">
          <h2 className="font-semibold tracking-tight">{strings.title}</h2>
        </div>
      </Modal.Header>
      <div className="comp-docs-recovery__body px-5 py-5">
        <p className="comp-docs-recovery__text">
          {status?.pending?.structure ? SHEET_STRINGS.conflict.structureBody : strings.body}
        </p>
      </div>
      <div className="comp-docs-recovery__footer flex gap-2 px-5 py-4">
        {buttons.map((button) => (
          <Button key={button.decision} size="lg" className={`comp-docs-recovery__button comp-docs-recovery__button--${button.decision} flex-1`}
            variant={button.primary ? "default" : "outline"} disabled={busy} onClick={() => void decide(button.decision)}>
            {button.label}
          </Button>
        ))}
      </div>
    </Modal>
  );
}
