import {
  Suspense,
  useState,
  useMemo,
  useCallback,
  useRef,
  useEffect,
} from "react";
import {
  Loader2,
  ArrowLeftToLine,
  ArrowRightToLine,
  Search,
  Settings2,
  Trash2,
} from "lucide-react";
import { CopyContextIcon } from "../../CopyContextIcon.js";
import { hostDialogOpen, hostDialogSave, isAppletBrowserMode } from "../../../host.js";
import {
  useToast,
  useConfirm,
  type ContextMenuItem,
} from "@rightplace/ui";
import { SmartTable, type ColumnDef, type PasteCellStyle } from "@rightplace/smart-table";
import type { AppletCtx, AppletStateApi } from "@rightplace/applet-sdk/v2";
import {
  flushAppletUiState,
  getAppletUiPersistenceStatus,
  useAppletVisibility,
} from "@rightplace/applet-sdk/v2";
import {
  useSpreadsheet,
  type GridRow,
  type CellStyle,
  type BorderSide,
  type NumberFormat,
} from "../lib/use-spreadsheet.js";
import type { ColumnPatch, ColumnSchema } from "../adapter/index.js";
import { useAtom } from "jotai";
import { useSpreadsheetAppletState } from "../state/use-spreadsheet-applet-state.js";
import {
  frozenRowCountAtom,
  viewConfigBySheetAtom,
  defaultViewConfig,
  bulkRowCountAtom,
  borderStyleAtom,
  borderWidthAtom,
  borderColorAtom,
  scrollTopBySheetAtom,
  scrollLeftBySheetAtom,
  selectionBySheetAtom,
  type PersistedRange,
} from "../state/atoms.js";
import {
  ROW_NUM_COL,
  isDateLike,
  isNumericValue,
  letterToCol,
} from "../lib/cell-utils.js";
import { useCellStyles } from "../lib/use-cell-styles.js";
import LinkPopover from "../components/LinkPopover.js";
import SheetTabBar from "../components/SheetTabBar.js";
import SpreadsheetToolbar, { type BorderPreset } from "../components/SpreadsheetToolbar.js";
import SpreadsheetGrid, { DOCS_SHEET_ROW_HEIGHT } from "../components/SpreadsheetGrid.js";
import { getPreparedSpreadsheetUiEngine } from "../warmup.js";
import ViewsMenu from "../components/ViewsMenu.js";
import {
  buildTypedColumns,
  FieldConfigModal,
} from "../components/typedColumns.js";
import { DocToolbarButton } from "../../components/DocToolbar.js";
import { FindBar } from "../../find/find-state.js";
import { useGridFind, type FindRow } from "../../find/use-grid-find.js";
import { useCsvFileView } from "../lib/use-csv-file-view.js";
import { READ_ONLY_NOTICE, useReadOnly } from "../../lib/read-only.js";
import { buildFormatMenu } from "../lib/buildFormatMenu.js";
import { copyContext, contextRecipe, rowRuns, sheetContext, type SheetSelection } from "../../lib/copy-context.js";
import { installSelectionDrag, type SelectionDrag } from "../lib/selection-drag.js";
import { columnWidthTarget, docsFileOf, loadDeviceColWidths, saveDeviceColWidths, withColumnWidth, type ColWidths } from "../lib/device-col-widths.js";

// ── Bundle-side replacements for host hooks ──────────────────────────────
//
// Phase 3 of the spreadsheet extraction. The page used to lean on
// `useResource`, `useResourceSync`, `usePaneActions`, `useTabParams`, and
// `PaneFooterPortal` from the host's React tree. Bundles run inside their
// own React root, so those hooks can't reach across.
//
//   - resourceId: comes from `ctx.resourceId` (host injects on mount).
//   - resource configJson: not yet available via SDK. Phase 4 (open question)
//     decides between `ctx.sdk.lifecycle` and a generic `resource.*` host
//     hook. For now, parse from `null` and accept the defaults — the
//     adapter still routes by `resourceId`, and the format/auto-save
//     defaults match the historical behaviour for existing resources.
//   - resource-content sync: `useSpreadsheet` already listens for
//     `spreadsheet.changed`, so a separate `useResourceSync` is redundant.
//   - openTab: dropped. Link-to-browser tab seeding (the only call site)
//     becomes a no-op until cross-applet pane actions land in the SDK.
//   - Footer status is rendered inline because bundle roots cannot access the
//     host's pane chrome.

// ── Column label helpers ─────────────────────────────────────────────────

/** When the Spreadsheet runs in the isolated worker, its CSV methods show
 *  RightPlace's own file dialog. The shared worker answers
 *  `file_path_required`, and a browser tab cannot run file methods; both
 *  fall back to the page's dialog. */
function needsPageDialog(error: unknown): boolean {
  const source = error && typeof error === "object" ? error as { code?: unknown; message?: unknown } : {};
  const text = `${String(source.code ?? "")} ${String(source.message ?? error)}`;
  return text.includes("file_path_required") || text.includes("browser_method_not_admitted");
}

/** Run with RightPlace's dialog first; `undefined` means use the page's. */
async function withHostDialog<T>(run: () => Promise<T>): Promise<T | undefined> {
  // A browser tab has no RightPlace dialog; the page's own flow explains it.
  if (isAppletBrowserMode()) return undefined;
  try {
    return await run();
  } catch (error) {
    if (needsPageDialog(error)) return undefined;
    throw error;
  }
}

const MAX_BROWSER_CSV_BYTES = 10 * 1024 * 1024;

/** The CSV a browser tab picked, read as text within the per-call limit. */
async function readPickedCsv(blob: Blob): Promise<string> {
  if (blob.size > MAX_BROWSER_CSV_BYTES) {
    throw new Error("This CSV is larger than 10 MB. Import it from RightPlace Core.");
  }
  return blob.text();
}

function colToLetter(index: number): string {
  let label = "";
  let n = index;
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

// ── URL detection for auto-linkify ────────────────────────────────────────

const URL_REGEX = /^https?:\/\/\S+$/i;
function isUrl(value: string): boolean {
  return URL_REGEX.test(value.trim());
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function formatDateDisplay(val: string, fmt: string): string {
  // Parse ISO-ish: "YYYY-MM-DD" or "YYYY-MM-DD HH:mm(:ss)?" or with T separator
  const m = val.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/,
  );
  if (!m) return val;
  const [, yyyy, mm, dd, hh, min, ss] = m;
  const hasTime = hh != null;
  const timePart = hasTime ? ` ${hh}:${min}` : "";
  const timePartSec = hasTime ? ` ${hh}:${min}:${ss ?? "00"}` : "";
  const monthIdx = parseInt(mm, 10) - 1;
  const monthShort = MONTH_NAMES[monthIdx] ?? mm;
  const dayNum = String(parseInt(dd, 10)); // strip leading zero

  switch (fmt) {
    case "YYYY-MM-DD":
      return `${yyyy}-${mm}-${dd}`;
    case "MM/DD/YYYY":
      return `${mm}/${dd}/${yyyy}`;
    case "DD/MM/YYYY":
      return `${dd}/${mm}/${yyyy}`;
    case "MMM D, YYYY":
      return `${monthShort} ${dayNum}, ${yyyy}`;
    case "YYYY-MM-DD HH:mm":
      return `${yyyy}-${mm}-${dd}${timePart}`;
    case "YYYY-MM-DD HH:mm:ss":
      return `${yyyy}-${mm}-${dd}${timePartSec}`;
    case "MM/DD/YYYY HH:mm":
      return `${mm}/${dd}/${yyyy}${timePart}`;
    case "DD/MM/YYYY HH:mm":
      return `${dd}/${mm}/${yyyy}${timePart}`;
    case "MMM D, YYYY HH:mm":
      return `${monthShort} ${dayNum}, ${yyyy}${timePart}`;
    default:
      return val;
  }
}

function formatNumberDisplay(val: string, fmt: NumberFormat): string {
  const num = Number(val);
  if (!isFinite(num)) return val;
  let result = fmt.decimals != null ? num.toFixed(fmt.decimals) : String(num);
  if (fmt.separator) {
    const parts = result.split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    result = parts.join(".");
  }
  return result;
}

// ── Page wrapper ─────────────────────────────────────────────────────────

interface SpreadsheetPageProps {
  ctx: AppletCtx;
  /** Docs: the `.csv` file shown; its view state is keyed by this path. */
  docsFilePath?: string;
}

export default function ResourceSpreadsheetPage({ ctx, docsFilePath }: SpreadsheetPageProps) {
  const resourceId = docsFilePath ? `docs:${docsFilePath}` : ctx.resourceId;

  // NOTE: useRefreshAppletDataOnToolCompleted was removed here because
  // cmd_method_invoke_devtool uses CallerType::Rust (not CallerType::Applet),
  // so callerAppletId is never set on tool:completed events from the bundle
  // frontend. This breaks the self-exclusion logic (includeSelf=false default),
  // causing every mutating UI operation (cell edit, paste, column resize, etc.)
  // to invalidate the data cache → Suspense re-throw → "Loading view…" flash.
  //
  // Cross-window and MCP refresh is already handled by the SpreadsheetModel's
  // `spreadsheet.changed` event listener (SpreadsheetModel.ts:71-77), which
  // calls refetchIfCached() and updates the model in-place without triggering
  // Suspense.

  if (!resourceId) {
    return (
      <div className="page-spreadsheet flex h-full bg-background flex-col items-center justify-center">
        <p className="page-spreadsheet__empty opacity-70">
          No applet selected
        </p>
      </div>
    );
  }

  return <SpreadsheetViewProviderShell key={resourceId} ctx={ctx} resourceId={resourceId} />;
}

// ── State Provider shell ─────────────────────────────────────────────────
// Mounts the `defineAppletState` slot keyed by resource so plain jotai
// hooks inside `SpreadsheetView` (and nested `useSpreadsheet`) resolve to
// the scoped store. Keyed by `resourceId` upstream so the slot remounts
// cleanly when switching between spreadsheets.
//
// Renders a loading placeholder until `hydrated` flips true so all
// downstream hooks see the persisted atom values on their FIRST read —
// `useSpreadsheet`'s `persistedSheetIdRef` snaps `activeSheetIdAtom`
// once at mount, and SmartTable consumes `initialScrollTop` /
// `initialActiveRange` once at mount. Mounting before hydrate would
// snap the defaults (null sheet, 0 scroll, no range).
function SpreadsheetViewProviderShell({ ctx, resourceId }: { ctx: AppletCtx; resourceId: string }) {
  const { state, hydrated, hydrationError, retryHydration } = useSpreadsheetAppletState(ctx, `spreadsheet:doc:${resourceId}`);
  return (
    <state.Provider>
      {hydrationError ? (
        <div role="alert" className="page-spreadsheet flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <p>Saved spreadsheet view state could not be restored. The grid is paused to protect your saved selection and sheet.</p>
          <button type="button" className="rounded border px-3 py-1.5" onClick={retryHydration}>Retry restore</button>
        </div>
      ) : hydrated ? (
        <Suspense
          fallback={
            <div className="page-spreadsheet flex h-full bg-background flex-col items-center justify-center gap-2">
              <Loader2 size={20} className="animate-spin opacity-70" />
              <p className="page-spreadsheet__loading opacity-70">Loading view…</p>
            </div>
          }
        >
          <SpreadsheetView ctx={ctx} resourceId={resourceId} state={state} />
        </Suspense>
      ) : (
        <div className="page-spreadsheet flex h-full bg-background flex-col items-center justify-center gap-2">
          <Loader2 size={20} className="animate-spin opacity-70" />
          <p className="page-spreadsheet__loading opacity-70">Loading view…</p>
        </div>
      )}
    </state.Provider>
  );
}

/** Rows the find reads at a time. */
const FIND_ROWS = 1000;

// ── Main view ────────────────────────────────────────────────────────────

function SpreadsheetView({ ctx, resourceId, state }: { ctx: AppletCtx; resourceId: string; state: AppletStateApi }) {
  const appletVisibility = useAppletVisibility();
  const preparedEngine = getPreparedSpreadsheetUiEngine(ctx);
  // Phase 4 open question: load resource configJson via a generic
  // `resource.get` host hook (or `ctx.sdk.lifecycle`). Until then, fall back
  // to defaults — `useSpreadsheet`'s `parseConfig(undefined)` returns
  // `{ autoSave: true, format: "spreadsheet" }`, matching the legacy default
  // for resources that don't override.
  const openTab = useCallback((_path: string, _opts?: unknown) => {
    // Cross-applet pane navigation isn't surfaced through the SDK yet.
    // Link-to-browser tab seeding (the only call site) is a no-op for now.
  }, []);
  const toast = useToast();
  // A change refused to a Viewer says the quiet sentence alone, not that something failed.
  const showToast = useCallback((shown: Parameters<typeof toast>[0]) => {
    toast(shown.message === READ_ONLY_NOTICE ? { title: READ_ONLY_NOTICE, severity: "info" } : shown);
  }, [toast]);
  const readOnly = useReadOnly();
  const confirm = useConfirm();
  // Persisted UI state — backed by `defineAppletState` atoms via the
  // SpreadsheetViewProviderShell wrapper. Plain `useAtom` resolves to
  // the scoped per-resource store.
  const [borderStyle, setBorderStyle] = useAtom(borderStyleAtom);
  const [borderWidth, setBorderWidth] = useAtom(borderWidthAtom);
  const [borderColor, setBorderColor] = useAtom(borderColorAtom);
  const [frozenRowCount, setFrozenRowCount] = useAtom(frozenRowCountAtom);
  const [viewConfigBySheet] = useAtom(viewConfigBySheetAtom);
  // Per-sheet scroll + selection persistence — restored on SmartTable
  // remount (keyed by sheet id below) and written on every change via
  // SmartTable's onScrollChange / onCellRangeChange callbacks.
  const [scrollTopBySheet, setScrollTopBySheet] = useAtom(scrollTopBySheetAtom);
  const [scrollLeftBySheet, setScrollLeftBySheet] = useAtom(scrollLeftBySheetAtom);
  const [selectionBySheet, setSelectionBySheet] = useAtom(selectionBySheetAtom);

  const {
    ensureRows,
    loadRows,
    loadViewRows,
    loadViewOrder,
    viewSourceRevision,
    type: dsType,
    capabilities,
    autoSave,
    sheets,
    activeSheetId,
    setActiveSheetId,
    gridData,
    mergedGridData,
    loading,
    loadError,
    isDirty,
    saveStatus,
    sheetFileMissing,
    save: saveEdits,
    clearPendingEdits,
    createSheet,
    renameSheet,
    deleteSheet,
    views,
    saveView,
    deleteView,
    setCell,
    setCellsBatch,
    insertRows,
    deleteRows,
    insertCols,
    deleteCols,
    undo,
    redo,
    setCellsStyleBatch,
    patchCellStyles,
    pendingStyleCount,
    revertStyles,
    importCsv,
    exportCsv,
    importCsvText,
    importFile,
    exportSheet,
    refetch,
    setColWidth,
    columns: fieldSchema,
    configureColumn,
    refreshColumns,
  } = useSpreadsheet(ctx, resourceId, undefined);

  const pendingTableChangesRef = useRef(false);
  const pendingViewOperationsRef = useRef(0);
  const pendingScrollPersistenceRef = useRef<{
    sheetId: string;
    scrollTop: number;
    scrollLeft: number;
  } | null>(null);
  const pendingSelectionPersistenceRef = useRef<{ sheetId: string; range: PersistedRange } | null>(null);
  const selectionPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushScrollPersistenceRef = useRef<() => void>(() => {});
  const flushSelectionPersistenceRef = useRef<() => void>(() => {});
  const exitStateRef = useRef({ known: false, dirty: false, pending: false });
  const runPendingViewOperation = useCallback(async <T,>(operation: () => Promise<T> | T): Promise<T> => {
    pendingViewOperationsRef.current += 1;
    ctx.viewActivity?.notifyExitStateChanged?.();
    try {
      return await operation();
    } finally {
      pendingViewOperationsRef.current = Math.max(0, pendingViewOperationsRef.current - 1);
      ctx.viewActivity?.notifyExitStateChanged?.();
    }
  }, [ctx.viewActivity]);
  const markPendingViewMutation = useCallback(() => {
    pendingTableChangesRef.current = true;
    exitStateRef.current = { ...exitStateRef.current, dirty: true, pending: true };
    ctx.viewActivity?.notifyExitStateChanged?.();
  }, [ctx.viewActivity]);
  exitStateRef.current = {
    known: !loading && !loadError,
    dirty: isDirty || pendingTableChangesRef.current,
    pending: saveStatus === "saving" || pendingStyleCount > 0 || pendingViewOperationsRef.current > 0,
  };

  useEffect(() => {
    if (autoSave && saveStatus === "saved" && pendingStyleCount === 0) {
      pendingTableChangesRef.current = false;
    }
    ctx.viewActivity?.notifyExitStateChanged?.();
  }, [autoSave, ctx.viewActivity, isDirty, saveStatus, pendingStyleCount]);

  useEffect(() => {
    return ctx.viewActivity?.registerCloseFlush?.(async ({ signal }) => {
      flushScrollPersistenceRef.current();
      flushSelectionPersistenceRef.current();
      if (pendingScrollPersistenceRef.current || pendingSelectionPersistenceRef.current) {
        throw new Error("APPLET_STATE_FLUSH_INCOMPLETE");
      }
      await state.flush();
      await flushAppletUiState(ctx);
      // A newer viewport event may have arrived while the first write waited.
      flushScrollPersistenceRef.current();
      flushSelectionPersistenceRef.current();
      const stateStatus = state.getPersistenceStatus();
      const uiStatus = getAppletUiPersistenceStatus(ctx);
      if (signal.aborted || pendingScrollPersistenceRef.current || pendingSelectionPersistenceRef.current
        || stateStatus.pending || stateStatus.writing || stateStatus.errorCode
        || uiStatus.hydrating || uiStatus.pending || uiStatus.writing || uiStatus.errorCode) {
        throw new Error("APPLET_STATE_FLUSH_INCOMPLETE");
      }
    });
  }, [ctx, state]);

  useEffect(() => {
    const activity = ctx.viewActivity;
    if (!activity) return;
    return activity.registerExitGuard(async ({ signal }) => {
      const current = exitStateRef.current;
      if (!current.known) return { safe: false, reason: "unknown" as const };
      if (current.pending || pendingViewOperationsRef.current > 0) return { safe: false, reason: "pending-write" as const };
      if (current.dirty) return { safe: false, reason: "dirty" as const };
      flushScrollPersistenceRef.current();
      flushSelectionPersistenceRef.current();
      if (pendingScrollPersistenceRef.current || pendingSelectionPersistenceRef.current) {
        return { safe: false, reason: "pending-write" as const };
      }
      try {
        await state.flush();
        await flushAppletUiState(ctx);
      } catch {
        return { safe: false, reason: "state-write" as const };
      }
      if (signal.aborted) return { safe: false, reason: "unknown" as const };
      const stateStatus = state.getPersistenceStatus();
      const uiStatus = getAppletUiPersistenceStatus(ctx);
      if (stateStatus.pending || stateStatus.writing || stateStatus.errorCode
        || uiStatus.hydrating || uiStatus.pending || uiStatus.writing || uiStatus.errorCode) {
        return { safe: false, reason: "state-write" as const };
      }
      const after = exitStateRef.current;
      if (!after.known) return { safe: false, reason: "unknown" as const };
      if (after.pending || pendingViewOperationsRef.current > 0) return { safe: false, reason: "pending-write" as const };
      flushScrollPersistenceRef.current();
      flushSelectionPersistenceRef.current();
      if (pendingScrollPersistenceRef.current || pendingSelectionPersistenceRef.current) {
        return { safe: false, reason: "pending-write" as const };
      }
      if (after.dirty) return { safe: false, reason: "dirty" as const };
      return { safe: true };
    });
  }, [ctx, state]);

  // Cross-window resource-content sync is wired inside `useSpreadsheet` via
  // `ctx.sdk.events.listen("spreadsheet.changed", ...)`. The legacy
  // `useResourceSync` was a generic resource-meta listener that mostly
  // forwarded the same refetch — drop it here.

  // A Docs CSV sheet without formatting has no layout file and its file is not touched, so a dragged
  // column width is remembered as this device's view state only (lib/device-col-widths.ts) and applied
  // when the sheet is opened again. With formatting on the widths go to the layout, as before.
  const deviceFile = docsFileOf(resourceId);
  const [deviceWidths, setDeviceWidths] = useState<ColWidths>({});
  const deviceWidthsRef = useRef<ColWidths>({});
  const formattingOnRef = useRef(capabilities.cellStyles);
  formattingOnRef.current = capabilities.cellStyles;
  useEffect(() => {
    if (!deviceFile) return;
    let live = true;
    void loadDeviceColWidths(ctx, deviceFile).then((widths) => {
      if (!live) return;
      deviceWidthsRef.current = widths;
      setDeviceWidths(widths);
    });
    return () => {
      live = false;
    };
  }, [ctx, deviceFile]);

  // Save column widths: the layout (formatting on) or this device's view state (formatting off).
  const handleColumnResize = useCallback(
    (columnId: string, width: number) => {
      const col = letterToCol(columnId);
      if (col == null) return;
      if (deviceFile && columnWidthTarget(deviceFile, formattingOnRef.current) === "device") {
        const next = withColumnWidth(deviceWidthsRef.current, col, width);
        deviceWidthsRef.current = next;
        setDeviceWidths(next);
        void saveDeviceColWidths(ctx, deviceFile, next);
        return;
      }
      // The layout file is the owner's: a Viewer's width lasts while the sheet is open.
      if (readOnly) return;
      void runPendingViewOperation(() => setColWidth(col, Math.round(width)));
    },
    [ctx, deviceFile, readOnly, runPendingViewOperation, setColWidth],
  );

  const handleSaveView = useCallback(
    (name: string, cfgJson: string, id?: string) =>
      runPendingViewOperation(() => saveView(name, cfgJson, id)),
    [runPendingViewOperation, saveView],
  );
  const handleDeleteView = useCallback(
    (viewId: string) => runPendingViewOperation(() => deleteView(viewId)),
    [deleteView, runPendingViewOperation],
  );
  const handleRevertStyles = useCallback(
    () => runPendingViewOperation(() => revertStyles()),
    [revertStyles, runPendingViewOperation],
  );
  const handleRenameSheet = useCallback(
    (sheetId: string, name: string) => runPendingViewOperation(() => renameSheet(sheetId, name)),
    [renameSheet, runPendingViewOperation],
  );

  // Use mergedGridData for display (overlays pending edits)
  const displayGrid = mergedGridData;

  const activeViewConfig = activeSheetId
    ? viewConfigBySheet[activeSheetId] ?? defaultViewConfig()
    : defaultViewConfig();
  const csvView = useCsvFileView({
    sheetId: activeSheetId,
    config: activeViewConfig,
    sourceRevision: viewSourceRevision,
    loadOrder: loadViewOrder,
    loadRows: loadViewRows,
  });
  const showViewRows = csvView.showRows;
  const viewUnavailable = csvView.loading || !!csvView.failure;
  const viewUnavailableRef = useRef(viewUnavailable);
  viewUnavailableRef.current = viewUnavailable;
  const rowOrderRef = useRef<readonly number[] | undefined>(undefined);
  rowOrderRef.current = csvView.active ? csvView.rowIndices ?? [] : undefined;
  const selectedPhysicalRows = useCallback((minRow: number, maxRow: number): readonly number[] => {
    if (viewUnavailableRef.current) return [];
    return rowOrderRef.current?.slice(minRow, maxRow + 1)
      ?? Array.from({ length: maxRow - minRow + 1 }, (_, offset) => minRow + offset);
  }, []);

  // Ref for autoSave — ensures callbacks always read the latest value
  const autoSaveRef = useRef(autoSave);
  autoSaveRef.current = autoSave;

  // ── Cell styling state ─────────────────────────────────────────────
  // selectionRange is a REF (not state) — cell selection changes don't re-render
  // the page. Only toolbar-visible derived values (activeStyle, etc.) use state,
  // and they skip updates via shallow comparison when nothing actually changed.
  const selectionRangeRef = useRef<{
    minRow: number;
    maxRow: number;
    minCol: number;
    maxCol: number;
    columnIds: string[];
  } | null>(null);

  // ── Link hover popup state ──────────────────────────────────────────
  const [linkHover, setLinkHover] = useState<{
    colIndex: number;
    rowIndex: number;
    linkUrl: string;
    rect: DOMRect;
  } | null>(null);
  const [linkEditUrl, setLinkEditUrl] = useState("");
  const [linkEditing, setLinkEditing] = useState(false);
  const linkHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (linkHoverTimerRef.current) clearTimeout(linkHoverTimerRef.current);
    };
  }, []);

  // Toolbar-visible derived values — stored as state but only updated when values
  // actually change (most cell clicks between unformatted cells = no state update = no re-render).
  const [activeStyle, setActiveStyle] = useState<CellStyle>({});
  const [activeNumberFormat, setActiveNumberFormat] = useState<NumberFormat>({});
  const [activeDateFormat, setActiveDateFormat] = useState<string | undefined>(undefined);

  // Refs mirror the active format so the (stable) context-menu builder can
  // read the latest values at menu-open time without re-creating the callback.
  const activeStyleRef = useRef(activeStyle);
  activeStyleRef.current = activeStyle;
  const activeNumberFormatRef = useRef(activeNumberFormat);
  activeNumberFormatRef.current = activeNumberFormat;
  const activeDateFormatRef = useRef(activeDateFormat);
  activeDateFormatRef.current = activeDateFormat;

  // Keep a ref to displayGrid so the callback can read it without being a dep
  const displayGridRef = useRef(displayGrid);
  displayGridRef.current = displayGrid;

  // Latest active sheet id for the selection persister — same pattern
  // as the scroll handler, avoids re-binding the callback per sheet.
  const activeSheetIdForSelectionRef = useRef<string | null>(activeSheetId ?? null);
  activeSheetIdForSelectionRef.current = activeSheetId ?? null;
  const flushSelectionPersistence = useCallback(() => {
    if (selectionPersistTimerRef.current) {
      clearTimeout(selectionPersistTimerRef.current);
      selectionPersistTimerRef.current = null;
    }
    const pending = pendingSelectionPersistenceRef.current;
    if (!pending) return;
    pendingSelectionPersistenceRef.current = null;
    setSelectionBySheet((prev) => {
      const cur = prev[pending.sheetId];
      if (cur && cur.minRow === pending.range.minRow && cur.maxRow === pending.range.maxRow
        && cur.minCol === pending.range.minCol && cur.maxCol === pending.range.maxCol) return prev;
      return { ...prev, [pending.sheetId]: pending.range };
    });
    ctx.viewActivity?.notifyExitStateChanged?.();
  }, [ctx.viewActivity, setSelectionBySheet]);
  flushSelectionPersistenceRef.current = flushSelectionPersistence;

  // Marks the selected cells for dragging onto a chat; set below, where the grid's element is.
  const markSelectionRef = useRef<() => void>(() => {});

  // Callback for SmartTable's onCellRangeChange — updates ref + derives toolbar state
  const handleCellRangeChange = useCallback(
    (range: { minRow: number; maxRow: number; minCol: number; maxCol: number; columnIds: string[] } | null) => {
      if (appletVisibility !== "visible" || ctx.viewActivity?.getSnapshot() === "hidden") return;
      selectionRangeRef.current = range;
      markSelectionRef.current();
      // Persist selection per-sheet (debounced) so reload restores it.
      // Only write real ranges — `range === null` would clobber the
      // persisted entry on mount-time fires from SmartTable that don't
      // represent a user deselect. (SmartTable now also suppresses the
      // initial null fire; this keeps us safe if that contract ever
      // regresses.)
      const sheetId = activeSheetIdForSelectionRef.current;
      if (sheetId && range) {
        pendingSelectionPersistenceRef.current = {
          sheetId,
          range: {
            minRow: range.minRow,
            maxRow: range.maxRow,
            minCol: range.minCol,
            maxCol: range.maxCol,
          },
        };
        ctx.viewActivity?.notifyExitStateChanged?.();
        if (selectionPersistTimerRef.current) clearTimeout(selectionPersistTimerRef.current);
        selectionPersistTimerRef.current = setTimeout(() => {
          flushSelectionPersistence();
        }, 200);
      }
      const grid = displayGridRef.current;
      if (!range || !grid) {
        setActiveStyle((prev) => {
          const empty: CellStyle = {};
          if (!prev.bold && !prev.italic && !prev.strikethrough && !prev.textColor && !prev.bgColor) return prev;
          return empty;
        });
        setActiveNumberFormat((prev) => {
          if (!prev.decimals && !prev.separator) return prev;
          return {};
        });
        setActiveDateFormat((prev) => prev === undefined ? prev : undefined);
        return;
      }
      const { minRow, maxRow, minCol, maxCol, columnIds } = range;
      const selectedRows = selectedPhysicalRows(minRow, maxRow);

      // Compute active style
      let hasBold = false, hasItalic = false, hasStrike = false;
      let textColor: string | undefined;
      let bgColor: string | undefined;
      let first = true;
      for (const r of selectedRows) {
        for (let c = minCol; c <= maxCol; c++) {
          const realCol = letterToCol(columnIds[c]);
          if (realCol == null) continue;
          const style = grid.cellStyles[`${realCol}:${r}`];
          if (style?.bold) hasBold = true;
          if (style?.italic) hasItalic = true;
          if (style?.strikethrough) hasStrike = true;
          if (first) {
            textColor = style?.textColor;
            bgColor = style?.bgColor;
            first = false;
          }
        }
      }
      setActiveStyle((prev) => {
        if (
          (prev.bold ?? false) === hasBold &&
          (prev.italic ?? false) === hasItalic &&
          (prev.strikethrough ?? false) === hasStrike &&
          prev.textColor === textColor &&
          prev.bgColor === bgColor
        ) return prev;
        return { bold: hasBold, italic: hasItalic, strikethrough: hasStrike, textColor, bgColor };
      });

      // Compute active number format
      let numFmt: NumberFormat = {};
      outer: for (const r of selectedRows) {
        for (let c = minCol; c <= maxCol; c++) {
          const realCol = letterToCol(columnIds[c]);
          if (realCol == null) continue;
          const fmt = grid.cellStyles[`${realCol}:${r}`]?.numberFormat;
          if (fmt) { numFmt = fmt; break outer; }
        }
      }
      setActiveNumberFormat((prev) => {
        if (prev.decimals === numFmt.decimals && prev.separator === numFmt.separator) return prev;
        return numFmt;
      });

      // Compute active date format
      let dateFmt: string | undefined;
      outer2: for (const r of selectedRows) {
        for (let c = minCol; c <= maxCol; c++) {
          const realCol = letterToCol(columnIds[c]);
          if (realCol == null) continue;
          const style = grid.cellStyles[`${realCol}:${r}`];
          if (style?.dateFormat) { dateFmt = style.dateFormat; break outer2; }
        }
      }
      setActiveDateFormat((prev) => prev === dateFmt ? prev : dateFmt);
    },
    [appletVisibility, ctx.viewActivity, flushSelectionPersistence, selectedPhysicalRows],
  );

  // Apply style to selection — optimistic local update, then background sync
  const applyStyle = useCallback(
    (patch: Partial<CellStyle>) => {
      const selectionRange = selectionRangeRef.current;
      const displayGrid = displayGridRef.current;
      if (!selectionRange || !displayGrid) {
        // Passive diagnostic (Docs design section 12): where a style click stops.
        console.warn("[spreadsheet] style not applied:", !selectionRange ? "no selection" : "no grid");
        return;
      }
      const { minRow, maxRow, minCol, maxCol, columnIds } = selectionRange;
      const selectedRows = selectedPhysicalRows(minRow, maxRow);
      const edits: { col: number; row: number; style: CellStyle }[] = [];
      const localPatch: Record<string, CellStyle> = {};
      for (const r of selectedRows) {
        for (let c = minCol; c <= maxCol; c++) {
          const realCol = letterToCol(columnIds[c]);
          if (realCol == null) continue;
          const key = `${realCol}:${r}`;
          const existing = displayGrid.cellStyles[key] ?? {};
          const newStyle = { ...existing, ...patch };
          edits.push({ col: realCol, row: r, style: newStyle });
          localPatch[key] = newStyle;
        }
      }
      if (edits.length === 0) return;
      markPendingViewMutation();
      // Optimistic: update UI immediately
      patchCellStyles(localPatch);
      // Sync to backend in background (no await, no refetch needed)
      void runPendingViewOperation(() => setCellsStyleBatch(edits));
    },
    [markPendingViewMutation, runPendingViewOperation, setCellsStyleBatch, patchCellStyles, selectedPhysicalRows],
  );

  // Clear all presentational formatting on the selection, preserving
  // hyperlinks (linkUrl) and merges (colspan) — matches Google Sheets' Ctrl+\.
  const clearFormatting = useCallback(() => {
    const selectionRange = selectionRangeRef.current;
    const displayGrid = displayGridRef.current;
    if (!selectionRange || !displayGrid) return;
    const { minRow, maxRow, minCol, maxCol, columnIds } = selectionRange;
    const selectedRows = selectedPhysicalRows(minRow, maxRow);
    const edits: { col: number; row: number; style: CellStyle }[] = [];
    const localPatch: Record<string, CellStyle> = {};
    for (const r of selectedRows) {
      for (let c = minCol; c <= maxCol; c++) {
        const realCol = letterToCol(columnIds[c]);
        if (realCol == null) continue;
        const key = `${realCol}:${r}`;
        const existing = displayGrid.cellStyles[key] ?? {};
        const kept: CellStyle = {};
        if (existing.linkUrl) kept.linkUrl = existing.linkUrl;
        if (existing.colspan) kept.colspan = existing.colspan;
        edits.push({ col: realCol, row: r, style: kept });
        localPatch[key] = kept;
      }
    }
    if (edits.length === 0) return;
    markPendingViewMutation();
    patchCellStyles(localPatch);
    void runPendingViewOperation(() => setCellsStyleBatch(edits));
  }, [markPendingViewMutation, runPendingViewOperation, setCellsStyleBatch, patchCellStyles, selectedPhysicalRows]);

  // Toggle style for Bold/Italic/Strikethrough
  const toggleStyle = useCallback(
    (key: "bold" | "italic" | "strikethrough") => {
      // If any cell in selection has it → turn off for all, otherwise turn on
      const turnOff = activeStyle[key] === true;
      applyStyle({ [key]: !turnOff });
    },
    [activeStyle, applyStyle],
  );

  // Number format handlers
  const handleDecreaseDecimals = useCallback(() => {
    const selectionRange = selectionRangeRef.current;
    const displayGrid = displayGridRef.current;
    if (!selectionRange || !displayGrid) return;
    const { minRow, maxRow, minCol, maxCol, columnIds } = selectionRange;
    const selectedRows = selectedPhysicalRows(minRow, maxRow);
    const edits: { col: number; row: number; style: CellStyle }[] = [];
    for (const r of selectedRows) {
      for (let c = minCol; c <= maxCol; c++) {
        const realCol = letterToCol(columnIds[c]);
        if (realCol == null) continue;
        const existing = displayGrid.cellStyles[`${realCol}:${r}`] ?? {};
        const fmt = existing.numberFormat ?? {};
        const cur = fmt.decimals ?? 0;
        if (cur <= 0) {
          // Remove decimals format entirely
          const newFmt = { ...fmt, decimals: undefined };
          const isEmpty = newFmt.decimals == null && !newFmt.separator;
          edits.push({
            col: realCol,
            row: r,
            style: { ...existing, numberFormat: isEmpty ? undefined : newFmt },
          });
        } else {
          edits.push({
            col: realCol,
            row: r,
            style: { ...existing, numberFormat: { ...fmt, decimals: cur - 1 } },
          });
        }
      }
    }
    if (edits.length === 0) return;
    markPendingViewMutation();
    const localPatch: Record<string, CellStyle> = {};
    for (const e of edits) localPatch[`${e.col}:${e.row}`] = e.style;
    patchCellStyles(localPatch);
    void runPendingViewOperation(() => setCellsStyleBatch(edits));
  }, [markPendingViewMutation, runPendingViewOperation, setCellsStyleBatch, patchCellStyles, selectedPhysicalRows]);

  const handleIncreaseDecimals = useCallback(() => {
    const selectionRange = selectionRangeRef.current;
    const displayGrid = displayGridRef.current;
    if (!selectionRange || !displayGrid) return;
    const { minRow, maxRow, minCol, maxCol, columnIds } = selectionRange;
    const selectedRows = selectedPhysicalRows(minRow, maxRow);
    const edits: { col: number; row: number; style: CellStyle }[] = [];
    for (const r of selectedRows) {
      for (let c = minCol; c <= maxCol; c++) {
        const realCol = letterToCol(columnIds[c]);
        if (realCol == null) continue;
        const existing = displayGrid.cellStyles[`${realCol}:${r}`] ?? {};
        const fmt = existing.numberFormat ?? {};
        const cur = fmt.decimals ?? 0;
        edits.push({
          col: realCol,
          row: r,
          style: { ...existing, numberFormat: { ...fmt, decimals: cur + 1 } },
        });
      }
    }
    if (edits.length === 0) return;
    markPendingViewMutation();
    const localPatch: Record<string, CellStyle> = {};
    for (const e of edits) localPatch[`${e.col}:${e.row}`] = e.style;
    patchCellStyles(localPatch);
    void runPendingViewOperation(() => setCellsStyleBatch(edits));
  }, [markPendingViewMutation, runPendingViewOperation, setCellsStyleBatch, patchCellStyles, selectedPhysicalRows]);

  const handleToggleSeparator = useCallback(() => {
    const selectionRange = selectionRangeRef.current;
    const displayGrid = displayGridRef.current;
    if (!selectionRange || !displayGrid) return;
    const { minRow, maxRow, minCol, maxCol, columnIds } = selectionRange;
    const selectedRows = selectedPhysicalRows(minRow, maxRow);
    const edits: { col: number; row: number; style: CellStyle }[] = [];
    // Determine toggle direction: if any cell has separator on, turn all off
    const turnOff = activeNumberFormat.separator === true;
    for (const r of selectedRows) {
      for (let c = minCol; c <= maxCol; c++) {
        const realCol = letterToCol(columnIds[c]);
        if (realCol == null) continue;
        const existing = displayGrid.cellStyles[`${realCol}:${r}`] ?? {};
        const fmt = existing.numberFormat ?? {};
        const newSep = !turnOff;
        const newFmt = { ...fmt, separator: newSep || undefined };
        const isEmpty = newFmt.decimals == null && !newFmt.separator;
        edits.push({
          col: realCol,
          row: r,
          style: { ...existing, numberFormat: isEmpty ? undefined : newFmt },
        });
      }
    }
    if (edits.length === 0) return;
    markPendingViewMutation();
    const localPatch: Record<string, CellStyle> = {};
    for (const e of edits) localPatch[`${e.col}:${e.row}`] = e.style;
    patchCellStyles(localPatch);
    void runPendingViewOperation(() => setCellsStyleBatch(edits));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reads from refs
  }, [activeNumberFormat, markPendingViewMutation, runPendingViewOperation, setCellsStyleBatch, patchCellStyles, selectedPhysicalRows]);

  // Date format handler
  const handleSetDateFormat = useCallback(
    (fmt: string | undefined) => {
      const selectionRange = selectionRangeRef.current;
      const displayGrid = displayGridRef.current;
      if (!selectionRange || !displayGrid) return;
      const { minRow, maxRow, minCol, maxCol, columnIds } = selectionRange;
      const selectedRows = selectedPhysicalRows(minRow, maxRow);
      const edits: { col: number; row: number; style: CellStyle }[] = [];
      for (const r of selectedRows) {
        for (let c = minCol; c <= maxCol; c++) {
          const realCol = letterToCol(columnIds[c]);
          if (realCol == null) continue;
          const existing = displayGrid.cellStyles[`${realCol}:${r}`] ?? {};
          edits.push({
            col: realCol,
            row: r,
            style: { ...existing, dateFormat: fmt },
          });
        }
      }
      if (edits.length === 0) return;
      markPendingViewMutation();
      const localPatch: Record<string, CellStyle> = {};
      for (const e of edits) localPatch[`${e.col}:${e.row}`] = e.style;
      patchCellStyles(localPatch);
      void runPendingViewOperation(() => setCellsStyleBatch(edits));
    },
    [markPendingViewMutation, runPendingViewOperation, setCellsStyleBatch, patchCellStyles, selectedPhysicalRows],
  );

  // O(1) row lookup map — avoids linear scan per cell in getCellStyle
  const rowIndexMap = useMemo(() => {
    if (!displayGrid) return new Map<number, GridRow>();
    const rows = new Map(displayGrid.rows.map((row) => [row.rowIndex, row]));
    for (const [index, row] of csvView.rows) rows.set(index, row);
    return rows;
  }, [displayGrid, csvView.rows]);

  // Cell-style callbacks for SmartTable — delegated to use-cell-styles hook
  const { getCellStyle, getCellBgColor, getCellBorderStyle, getCellMerge } =
    useCellStyles({ displayGrid, rowIndexMap });

  // Border state lives in module-scope atoms (declared at the top of
  // this component) — every write auto-persists via `defineAppletState`,
  // no useEffect mirror needed.

  // Apply borders to selection with adjacency sync
  // Stable callback for SmartTable's cell context menu — appends the Format
  // submenu. Kept stable (reads active format from refs) so the memoized grid
  // isn't re-rendered on every selection change.
  // Docs CSV sheets: "Turn on formatting" when formatting is off (DocsSheetHost
  // supplies it through the ctx); the toolbar and the cell menu show it.
  const docsTurnOnFormatting = (ctx as AppletCtx & { __docsTurnOnFormatting?: { label: string; hint: string; onClick: () => void } })
    .__docsTurnOnFormatting;
  const turnOnFormattingMenu = useMemo(
    () => docsTurnOnFormatting
      ? () => [{ label: docsTurnOnFormatting.label, onAction: docsTurnOnFormatting.onClick }]
      : undefined,
    [docsTurnOnFormatting],
  );
  const formatContextMenu = useCallback(
    () =>
      buildFormatMenu({
        activeStyle: activeStyleRef.current,
        activeNumberFormat: activeNumberFormatRef.current,
        activeDateFormat: activeDateFormatRef.current,
        onApplyStyle: applyStyle,
        onSetDateFormat: handleSetDateFormat,
        onClearFormatting: clearFormatting,
      }),
    [applyStyle, handleSetDateFormat, clearFormatting],
  );

  const applyBorders = useCallback(
    (preset: BorderPreset) => {
      const selectionRange = selectionRangeRef.current;
      const displayGrid = displayGridRef.current;
      if (!selectionRange || !displayGrid) return;
      const { minRow, maxRow, minCol, maxCol, columnIds } = selectionRange;
      const selectedRows = selectedPhysicalRows(minRow, maxRow);

      const border: BorderSide = {
        style: borderStyle,
        width: borderWidth,
        color: borderColor,
      };
      const clear: BorderSide | undefined = undefined;

      // Map to accumulate edits by cell key
      const editMap = new Map<
        string,
        { col: number; row: number; style: CellStyle }
      >();

      const getOrCreate = (col: number, row: number) => {
        const k = `${col}:${row}`;
        if (!editMap.has(k)) {
          const existing = displayGrid.cellStyles[k] ?? {};
          editMap.set(k, { col, row, style: { ...existing } });
        }
        return editMap.get(k)!;
      };

      for (const r of selectedRows) {
        for (let c = minCol; c <= maxCol; c++) {
          const realCol = letterToCol(columnIds[c]);
          if (realCol == null) continue;

          const isTop = r === selectedRows[0];
          const isBottom = r === selectedRows.at(-1);
          const isLeft = c === minCol;
          const isRight = c === maxCol;

          const entry = getOrCreate(realCol, r);

          if (preset === "none") {
            entry.style.borderTop = clear;
            entry.style.borderRight = clear;
            entry.style.borderBottom = clear;
            entry.style.borderLeft = clear;
            // Clear neighbor sides
            if (r > 0) getOrCreate(realCol, r - 1).style.borderBottom = clear;
            if (r < displayGrid.rowCount - 1)
              getOrCreate(realCol, r + 1).style.borderTop = clear;
            if (realCol > 0)
              getOrCreate(realCol - 1, r).style.borderRight = clear;
            if (realCol < displayGrid.colCount - 1)
              getOrCreate(realCol + 1, r).style.borderLeft = clear;
          } else if (preset === "all") {
            entry.style.borderTop = border;
            entry.style.borderRight = border;
            entry.style.borderBottom = border;
            entry.style.borderLeft = border;
            // Sync neighbors
            if (r > 0) getOrCreate(realCol, r - 1).style.borderBottom = border;
            if (r < displayGrid.rowCount - 1)
              getOrCreate(realCol, r + 1).style.borderTop = border;
            if (realCol > 0)
              getOrCreate(realCol - 1, r).style.borderRight = border;
            if (realCol < displayGrid.colCount - 1)
              getOrCreate(realCol + 1, r).style.borderLeft = border;
          } else if (preset === "outer") {
            if (isTop) {
              entry.style.borderTop = border;
              if (r > 0)
                getOrCreate(realCol, r - 1).style.borderBottom = border;
            }
            if (isBottom) {
              entry.style.borderBottom = border;
              if (r < displayGrid.rowCount - 1)
                getOrCreate(realCol, r + 1).style.borderTop = border;
            }
            if (isLeft) {
              entry.style.borderLeft = border;
              if (realCol > 0)
                getOrCreate(realCol - 1, r).style.borderRight = border;
            }
            if (isRight) {
              entry.style.borderRight = border;
              if (realCol < displayGrid.colCount - 1)
                getOrCreate(realCol + 1, r).style.borderLeft = border;
            }
          } else if (preset === "inner") {
            if (!isTop) {
              entry.style.borderTop = border;
            }
            if (!isBottom) {
              entry.style.borderBottom = border;
            }
            if (!isLeft) {
              entry.style.borderLeft = border;
            }
            if (!isRight) {
              entry.style.borderRight = border;
            }
          } else if (preset === "top") {
            entry.style.borderTop = border;
            if (r > 0) getOrCreate(realCol, r - 1).style.borderBottom = border;
          } else if (preset === "bottom") {
            entry.style.borderBottom = border;
            if (r < displayGrid.rowCount - 1)
              getOrCreate(realCol, r + 1).style.borderTop = border;
          } else if (preset === "left") {
            entry.style.borderLeft = border;
            if (realCol > 0)
              getOrCreate(realCol - 1, r).style.borderRight = border;
          } else if (preset === "right") {
            entry.style.borderRight = border;
            if (realCol < displayGrid.colCount - 1)
              getOrCreate(realCol + 1, r).style.borderLeft = border;
          }
        }
      }

      const edits = Array.from(editMap.values());
      if (edits.length === 0) return;
      markPendingViewMutation();
      // Optimistic: update UI immediately
      const localPatch: Record<string, CellStyle> = {};
      for (const edit of edits) {
        localPatch[`${edit.col}:${edit.row}`] = edit.style;
      }
      patchCellStyles(localPatch);
      // Sync to backend in background
      void runPendingViewOperation(() => setCellsStyleBatch(edits));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads from refs
    [borderStyle, borderWidth, borderColor, markPendingViewMutation, runPendingViewOperation, setCellsStyleBatch, patchCellStyles, selectedPhysicalRows],
  );

  const handleLinkMouseEnter = useCallback(
    (colIndex: number, rowIndex: number, linkUrl: string, el: HTMLElement) => {
      if (linkHoverTimerRef.current) {
        clearTimeout(linkHoverTimerRef.current);
        linkHoverTimerRef.current = null;
      }
      const rect = el.getBoundingClientRect();
      setLinkHover({ colIndex, rowIndex, linkUrl, rect });
      setLinkEditing(false);
    },
    [],
  );

  const handleLinkMouseLeave = useCallback(() => {
    linkHoverTimerRef.current = setTimeout(() => {
      setLinkHover(null);
      setLinkEditing(false);
    }, 200);
  }, []);

  const saveColumnConfiguration = useCallback(
    (col: number, patch: ColumnPatch | null) => runPendingViewOperation(() => configureColumn(col, patch)),
    [runPendingViewOperation, configureColumn],
  );
  const reportColumnError = useCallback((error: unknown) => {
    showToast({ title: "Could not save the column configuration", message: String(error), severity: "error" });
  }, [showToast]);

  // ── Build columns from grid data ───────────────────────────────────
  const columns = useMemo((): ColumnDef<GridRow>[] => {
    if (!displayGrid) return [];

    const cols: ColumnDef<GridRow>[] = [
      {
        id: ROW_NUM_COL,
        header: "",
        width: 50,
        minWidth: 40,
        maxWidth: 70,
        isRowIndex: true,
        resizable: false,
        sortable: false,
        filterable: false,
        editable: false,
        align: "center" as const,
        accessorFn: (row: GridRow) => row.rowIndex + 1,
        cell: ({ value }: { value: unknown }) => (
          <span className="spreadsheet-grid__row-num opacity-70 select-none">
            {String(value)}
          </span>
        ),
      },
    ];

    const typedColumns = new Map(buildTypedColumns(fieldSchema ?? [], {
      ...(readOnly ? {} : {
        onRenameField: (col, name) => void saveColumnConfiguration(col, { name }).catch(reportColumnError),
      }),
    }).map((column) => [column.id, column]));

    for (let c = 0; c < displayGrid.colCount; c++) {
      const letter = colToLetter(c);
      const colIndex = c;
      // The layout's width (formatting on); without formatting this device's remembered width.
      const colWidth = displayGrid.colWidths[c] ?? (capabilities.cellStyles ? undefined : deviceWidths[c]);
      const typed = typedColumns.get(letter);
      cols.push({
        id: letter,
        header: letter,
        minWidth: 40,
        sortable: false,
        filterable: false,
        resizable: true,
        editable: true,
        editType: "text",
        accessorFn: (row: GridRow) => {
          const cell = row.cells[letter];
          return cell?.display ?? cell?.raw ?? "";
        },
        editAccessorFn: (row: GridRow) => {
          const cell = row.cells[letter];
          return cell?.raw ?? cell?.display ?? "";
        },
        cell: ({ value, row }: { value: unknown; row: GridRow }) => {
          const rawVal = String(value ?? "");
          const cellStyle =
            displayGrid.cellStyles[`${colIndex}:${row.rowIndex}`];
          // Date format takes precedence on date-like values
          if (cellStyle?.dateFormat && isDateLike(rawVal)) {
            return <>{formatDateDisplay(rawVal, cellStyle.dateFormat)}</>;
          }
          const fmt = cellStyle?.numberFormat;
          if (
            fmt &&
            (fmt.decimals != null || fmt.separator) &&
            isNumericValue(rawVal)
          ) {
            return <>{formatNumberDisplay(rawVal, fmt)}</>;
          }
          if (cellStyle?.linkUrl) {
            return (
              <span
                className="spreadsheet-cell__link underline text-primary cursor-pointer"
                onMouseEnter={(e) =>
                  handleLinkMouseEnter(colIndex, row.rowIndex, cellStyle.linkUrl!, e.currentTarget)
                }
                onMouseLeave={handleLinkMouseLeave}
              >
                {rawVal}
              </span>
            );
          }
          return <>{rawVal}</>;
        },
        ...typed,
        width: colWidth ?? 100,
      });
    }

    return cols;
  }, [displayGrid, fieldSchema, readOnly, saveColumnConfiguration, reportColumnError, capabilities.cellStyles, deviceWidths, handleLinkMouseEnter, handleLinkMouseLeave]);

  const changeGridStructure = useCallback(async (
    operation: "insertRows" | "deleteRows" | "insertCols" | "deleteCols",
    at: number,
    count: number,
  ) => {
    const actions = { insertRows, deleteRows, insertCols, deleteCols };
    const isRow = operation === "insertRows" || operation === "deleteRows";
    const unit = isRow ? "row" : "column";
    const deleting = operation === "deleteRows" || operation === "deleteCols";
    try {
      await runPendingViewOperation(async () => {
        if (deleting && !(await confirm({
          title: `Delete this ${unit}?`,
          description: `This permanently removes the ${unit}'s cells and formatting.`,
          confirmLabel: "Delete",
          variant: "danger",
        }))) return;
        await actions[operation](at, count);
        if (!isRow && fieldSchema?.length) await refreshColumns();
        if (!isRow && deviceFile && !capabilities.cellStyles) {
          const next: ColWidths = {};
          for (const [key, width] of Object.entries(deviceWidthsRef.current)) {
            const col = Number(key);
            if (deleting && col >= at && col < at + count) continue;
            next[col < at ? col : col + (deleting ? -count : count)] = width;
          }
          deviceWidthsRef.current = next;
          setDeviceWidths(next);
          await saveDeviceColWidths(ctx, deviceFile, next);
        }
        await refetch();
      });
    } catch (error) {
      showToast({ title: `Could not change ${isRow ? "rows" : "columns"}`, message: String(error), severity: "error" });
    }
  }, [insertRows, deleteRows, insertCols, deleteCols, runPendingViewOperation, confirm, deviceFile,
    capabilities.cellStyles, ctx, fieldSchema, refetch, refreshColumns, showToast]);

  // ── The selection as a context for an agent ("Copy context", and dragging it onto a chat) ──
  const contextPlace = useMemo(
    () => (deviceFile && ctx.resourceId && ctx.resourceFolderPath
      ? { resourceId: ctx.resourceId, projectId: ctx.projectId, folderPath: ctx.resourceFolderPath }
      : null),
    [deviceFile, ctx.resourceId, ctx.projectId, ctx.resourceFolderPath],
  );

  /** The selected cells in the file's own rows and columns; null when none are. */
  const selectedCells = useCallback((): SheetSelection | null => {
    const range = selectionRangeRef.current;
    const grid = displayGridRef.current;
    if (!range || !grid || viewUnavailableRef.current) return null;
    const { minRow, maxRow, minCol, maxCol, columnIds } = range;
    const letters = columnIds.slice(minCol, maxCol + 1).map(letterToCol).filter((col): col is number => col !== null);
    if (letters.length === 0) return null;
    const rows = rowOrderRef.current
      ? rowRuns(selectedPhysicalRows(minRow, maxRow))
      : [{ from: minRow, to: maxRow }];
    if (rows.length === 0) return null;
    return {
      rows,
      cols: { from: Math.min(...letters), to: Math.max(...letters) },
      allCols: minCol === 0 && maxCol === columnIds.length - 1,
      allRows: !rowOrderRef.current && minRow === 0 && maxRow >= grid.rowCount - 1,
    };
  }, [selectedPhysicalRows]);

  const copyRpidItems = useCallback((selection: SheetSelection | null): ContextMenuItem[] => {
    if (!contextPlace || !deviceFile || !selection) return [];
    return [{
      label: "Copy context",
      icon: CopyContextIcon,
      onAction: () => {
        void copyContext(ctx.sdk, sheetContext(contextPlace, deviceFile, selection)).then(
          (rpid) => showToast({ title: rpid ? `Copied ${rpid}` : "Copied without an rpid", severity: "success" }),
          (error: unknown) => showToast({ title: "Could not copy the rpid", message: String(error), severity: "error" }),
        );
      },
    }];
  }, [contextPlace, deviceFile, ctx.sdk, showToast]);

  const cellRpidItems = useCallback((rowKey: string | null, columnId: string): ContextMenuItem[] => {
    const row = Number(rowKey);
    if (rowKey === null || !Number.isSafeInteger(row) || row < 0) return [];
    const col = letterToCol(columnId);
    const selected = selectedCells();
    const inSelection = selected !== null && selected.rows.some(({ from, to }) => row >= from && row <= to)
      && (col === null ? selected.allCols === true : col >= selected.cols.from && col <= selected.cols.to);
    if (inSelection) return copyRpidItems(selected);
    // A click outside the selection means what was clicked: that cell, or the row of that number.
    const lastCol = Math.max(0, (displayGridRef.current?.colCount ?? 1) - 1);
    return copyRpidItems({
      rows: [{ from: row, to: row }],
      cols: col === null ? { from: 0, to: lastCol } : { from: col, to: col },
      allCols: col === null,
    });
  }, [copyRpidItems, selectedCells]);

  const cellContextMenu = useCallback((selection: { rowKey: string | null; columnId: string }): ContextMenuItem[] => {
    if (readOnly) return cellRpidItems(selection.rowKey, selection.columnId);
    const formattingItems = capabilities.cellStyles ? formatContextMenu() : turnOnFormattingMenu?.() ?? [];
    if (selection.rowKey === null) return formattingItems;
    const row = Number(selection.rowKey);
    if (!Number.isSafeInteger(row) || row < 0) return formattingItems;
    return [
      ...cellRpidItems(selection.rowKey, selection.columnId),
      { label: "Insert row above", onAction: () => void changeGridStructure("insertRows", row, 1) },
      { label: "Insert row below", onAction: () => void changeGridStructure("insertRows", row + 1, 1) },
      { label: "Delete row", icon: Trash2, danger: true, onAction: () => void changeGridStructure("deleteRows", row, 1) },
      ...formattingItems,
    ];
  }, [readOnly, capabilities.cellStyles, cellRpidItems, changeGridStructure, formatContextMenu, turnOnFormattingMenu]);

  const [editingField, setEditingField] = useState<ColumnSchema | null>(null);

  const headerContextMenuExtra = useCallback((columnId: string): ContextMenuItem[] => {
    const col = letterToCol(columnId);
    if (col === null || col < 0) return [];
    const field = fieldSchema?.find((entry) => entry.colIndex === col);
    const selected = selectedCells();
    const lastRow = Math.max(0, (displayGridRef.current?.rowCount ?? 1) - 1);
    const rpid = copyRpidItems(selected?.allRows && col >= selected.cols.from && col <= selected.cols.to
      ? selected
      : { rows: [{ from: 0, to: lastRow }], cols: { from: col, to: col }, allRows: true });
    if (readOnly) return rpid;
    const items: ContextMenuItem[] = [
      ...rpid,
      { label: "Edit column", icon: Settings2, onAction: () => setEditingField(field ?? {
        id: "", colIndex: col, name: columnId, type: "text",
        options: {}, sortOrder: col, isPrimary: false, createdAt: 0, updatedAt: 0,
      }) },
      { label: "Insert column left", icon: ArrowLeftToLine, onAction: () => void changeGridStructure("insertCols", col, 1) },
      { label: "Insert column right", icon: ArrowRightToLine, onAction: () => void changeGridStructure("insertCols", col + 1, 1) },
      { label: "Delete column", icon: Trash2, danger: true, onAction: () => void changeGridStructure("deleteCols", col, 1) },
    ];
    if (field) {
      items.push({
        label: "Reset column configuration",
        onAction: () => void saveColumnConfiguration(col, null).catch(reportColumnError),
      });
    }
    return items;
  }, [readOnly, fieldSchema, changeGridStructure, saveColumnConfiguration, reportColumnError, selectedCells, copyRpidItems]);

  const tableRows = useMemo(() => {
    if (!displayGrid) return [];
    const indices = csvView.rowIndices;
    if (csvView.active && !indices) return [];
    const rowCount = indices?.length ?? displayGrid.rowCount;
    return Array.from({ length: rowCount }, (_, position) => {
      const rowIndex = indices?.[position] ?? position;
      return rowIndexMap.get(rowIndex) ?? { rowIndex, cells: {} };
    });
  }, [displayGrid, csvView.active, csvView.rowIndices, rowIndexMap]);

  // View's frozenRows wins when set; otherwise the standalone toolbar default.
  const effectiveFrozenRowCount =
    activeViewConfig.frozenRows > 0 ? activeViewConfig.frozenRows : frozenRowCount;

  // ── Cell edit handler ──────────────────────────────────────────────
  const handleCellEdit = useCallback(
    (rowKey: string, colId: string, value: unknown) => {
      if (colId === ROW_NUM_COL || viewUnavailableRef.current) return;
      const colIndex = letterToCol(colId);
      if (colIndex == null) return;
      const rowIndex = parseInt(rowKey, 10);
      if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) return;
      const strVal = String(value ?? "");
      markPendingViewMutation();
      void runPendingViewOperation(async () => {
        await setCell(colIndex, rowIndex, strVal);
        // Auto-linkify: detect URL and set/remove linkUrl
        const key = `${colIndex}:${rowIndex}`;
        const existing = displayGridRef.current?.cellStyles[key] ?? {};
        if (isUrl(strVal)) {
          await setCellsStyleBatch([{ col: colIndex, row: rowIndex, style: { ...existing, linkUrl: strVal.trim() } }]);
        } else if (existing.linkUrl) {
          const { linkUrl: _, ...rest } = existing;
          await setCellsStyleBatch([{ col: colIndex, row: rowIndex, style: rest }]);
        }
        if (autoSaveRef.current) refetch();
      });
    },
    [markPendingViewMutation, runPendingViewOperation, setCell, setCellsStyleBatch, refetch],
  );

  // ── Batch paste handler ────────────────────────────────────────────
  const handlePasteCells = useCallback(
    (cells: { rowKey: string; columnId: string; value: string; style?: PasteCellStyle }[]) => {
      if (viewUnavailableRef.current) return;
      const edits: { col: number; row: number; value: string }[] = [];
      const styleEdits: { col: number; row: number; style: CellStyle }[] = [];
      for (const cell of cells) {
        if (cell.columnId === ROW_NUM_COL) continue;
        const colIndex = letterToCol(cell.columnId);
        if (colIndex == null) continue;
        const rowIndex = parseInt(cell.rowKey, 10);
        if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) continue;
        edits.push({ col: colIndex, row: rowIndex, value: cell.value });
        if (cell.style) {
          const s: CellStyle = {};
          if (cell.style.bold) s.bold = true;
          if (cell.style.italic) s.italic = true;
          if (cell.style.strikethrough) s.strikethrough = true;
          if (cell.style.textColor) s.textColor = cell.style.textColor;
          if (cell.style.bgColor) s.bgColor = cell.style.bgColor;
          if (cell.style.borderTop) s.borderTop = cell.style.borderTop;
          if (cell.style.borderRight) s.borderRight = cell.style.borderRight;
          if (cell.style.borderBottom) s.borderBottom = cell.style.borderBottom;
          if (cell.style.borderLeft) s.borderLeft = cell.style.borderLeft;
          if (cell.style.textAlign) s.textAlign = cell.style.textAlign;
          if (cell.style.linkUrl) s.linkUrl = cell.style.linkUrl;
          if (cell.style.colspan) s.colspan = cell.style.colspan;
          // Auto-linkify: if no linkUrl from HTML paste, detect URL in value
          if (!s.linkUrl && isUrl(cell.value)) {
            s.linkUrl = cell.value.trim();
          }
          if (Object.keys(s).length > 0) {
            styleEdits.push({ col: colIndex, row: rowIndex, style: s });
          }
        } else if (isUrl(cell.value)) {
          // No style from paste but value is a URL — auto-linkify
          styleEdits.push({ col: colIndex, row: rowIndex, style: { linkUrl: cell.value.trim() } });
        }
      }
      if (edits.length === 0) return;
      markPendingViewMutation();
      const promises: Promise<void>[] = [];
      promises.push(setCellsBatch(edits));
      if (styleEdits.length > 0) {
        promises.push(setCellsStyleBatch(styleEdits));
      }
      void runPendingViewOperation(() => Promise.all(promises)).then(() => {
        if (autoSaveRef.current) refetch();
      });
    },
    [markPendingViewMutation, runPendingViewOperation, setCellsBatch, setCellsStyleBatch, refetch],
  );

  // When SmartTable reports 0 changes after having >0 (i.e. Revert clicked), clear pending edits
  const prevChangeCountRef = useRef(0);
  const handleChanges = useCallback(
    (changes: { rowKey: string; columnId: string; oldValue: unknown; newValue: unknown; timestamp: number }[]) => {
      const hadChanges = prevChangeCountRef.current > 0;
      prevChangeCountRef.current = changes.length;
      pendingTableChangesRef.current = changes.length > 0;
      exitStateRef.current = {
        known: !loading && !loadError,
        dirty: isDirty || changes.length > 0,
        pending: saveStatus === "saving" || pendingStyleCount > 0 || pendingViewOperationsRef.current > 0,
      };
      ctx.viewActivity?.notifyExitStateChanged?.();
      if (changes.length === 0 && hadChanges && !autoSaveRef.current) {
        clearPendingEdits();
      }
    },
    [clearPendingEdits, ctx.viewActivity, isDirty, loading, loadError, saveStatus, pendingStyleCount],
  );

  // ── Save handler ──────────────────────────────────────────────────
  const [resetChangesKey, setResetChangesKey] = useState(0);
  const handleSave = useCallback(async () => {
    try {
      await runPendingViewOperation(() => saveEdits());
      setResetChangesKey((k) => k + 1);
      pendingTableChangesRef.current = false;
      ctx.viewActivity?.notifyExitStateChanged?.();
    } catch (err) {
      showToast({
        title: "Save failed",
        message: String(err),
        severity: "error",
      });
    }
  }, [ctx.viewActivity, runPendingViewOperation, saveEdits, showToast]);

  // ── Toolbar handlers ───────────────────────────────────────────────
  const handleAddRow = useCallback(async () => {
    if (gridData) await changeGridStructure("insertRows", gridData.rowCount, 1);
  }, [gridData, changeGridStructure]);

  // Bulk add rows at bottom (visible when scrolled to bottom). Count is
  // persisted via the applet-state slot — users who set 500 once
  // shouldn't have to retype it every reload.
  const [bulkRowCount, setBulkRowCount] = useAtom(bulkRowCountAtom);
  const [scrolledToBottom, setScrolledToBottom] = useState(false);
  const scrollContainerRef = useRef<HTMLElement | null>(null);

  const handleBulkAddRows = useCallback(async () => {
    if (gridData && bulkRowCount > 0) {
      await changeGridStructure("insertRows", gridData.rowCount, bulkRowCount);
    }
  }, [gridData, bulkRowCount, changeGridStructure]);

  // Detect scroll-to-bottom using SmartTable's onScrollChange.
  // Reset scrolledToBottom when grid data changes (e.g. after adding rows).
  useEffect(() => {
    setScrolledToBottom(false);
  }, [displayGrid]);

  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const selectionDragRef = useRef<SelectionDrag | null>(null);
  const attachGrid = useCallback((el: HTMLDivElement | null) => {
    gridContainerRef.current = el;
    selectionDragRef.current?.dispose();
    selectionDragRef.current = el ? installSelectionDrag(el) : null;
    if (el) markSelectionRef.current();
  }, []);
  markSelectionRef.current = () => {
    const range = selectionRangeRef.current;
    const single = range && range.minRow === range.maxRow && range.minCol === range.maxCol;
    const selection = range && !single && ctx.sdk.contextIds ? selectedCells() : null;
    selectionDragRef.current?.mark(
      selection && contextPlace && deviceFile ? range : null,
      selection && contextPlace && deviceFile ? contextRecipe(sheetContext(contextPlace, deviceFile, selection)) : "",
    );
  };
  // Sorting, filtering and inserted rows put other rows under the same positions.
  useEffect(() => { markSelectionRef.current(); }, [displayGrid, csvView.active, csvView.rowIndices, viewUnavailable, contextPlace]);
  const lastScrollTopRef = useRef<number>(0);
  // Latest active sheet id captured in a ref so the scroll handler can
  // attribute writes to the right sheet without re-binding on every
  // sheet switch (the SmartTable key change already remounts the
  // component cleanly).
  const activeSheetIdForScrollRef = useRef<string | null>(activeSheetId ?? null);
  activeSheetIdForScrollRef.current = activeSheetId ?? null;
  // Debounce per-sheet writes — onScrollChange fires every frame during
  // wheel-scroll; we only want the final position.
  const scrollPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushScrollPersistence = useCallback(() => {
    if (scrollPersistTimerRef.current) {
      clearTimeout(scrollPersistTimerRef.current);
      scrollPersistTimerRef.current = null;
    }
    const pending = pendingScrollPersistenceRef.current;
    if (!pending) return;
    pendingScrollPersistenceRef.current = null;
    setScrollTopBySheet((prev) => prev[pending.sheetId] === pending.scrollTop
      ? prev
      : { ...prev, [pending.sheetId]: pending.scrollTop });
    setScrollLeftBySheet((prev) => prev[pending.sheetId] === pending.scrollLeft
      ? prev
      : { ...prev, [pending.sheetId]: pending.scrollLeft });
    ctx.viewActivity?.notifyExitStateChanged?.();
  }, [ctx.viewActivity, setScrollLeftBySheet, setScrollTopBySheet]);
  flushScrollPersistenceRef.current = flushScrollPersistence;
  const handleGridScrollChange = useCallback((scrollTop: number, scrollLeft: number) => {
    const firstRow = Math.floor(scrollTop / DOCS_SHEET_ROW_HEIGHT);
    if (csvView.active) showViewRows(firstRow);
    else ensureRows(firstRow, firstRow + 100);
    if (appletVisibility !== "visible" || ctx.viewActivity?.getSnapshot() === "hidden") return;
    // Recompute "scrolled to bottom" only when vertical scroll changes
    // (ignore horizontal-only scrolls).
    if (scrollTop !== lastScrollTopRef.current) {
      lastScrollTopRef.current = scrollTop;
      if (!scrollContainerRef.current && gridContainerRef.current) {
        const el =
          gridContainerRef.current.querySelector<HTMLElement>("[tabindex='0']");
        if (el) scrollContainerRef.current = el;
      }
      const el = scrollContainerRef.current;
      if (el) {
        const threshold = 4;
        const atBottom = el.scrollHeight - scrollTop - el.clientHeight <= threshold;
        setScrolledToBottom(atBottom);
      }
    }

    // Persist both axes per-sheet (debounced) so reload restores scroll.
    const sheetId = activeSheetIdForScrollRef.current;
    if (!sheetId) return;
    pendingScrollPersistenceRef.current = { sheetId, scrollTop, scrollLeft };
    ctx.viewActivity?.notifyExitStateChanged?.();
    if (scrollPersistTimerRef.current) clearTimeout(scrollPersistTimerRef.current);
    scrollPersistTimerRef.current = setTimeout(() => {
      flushScrollPersistence();
    }, 200);
  }, [appletVisibility, csvView.active, ctx.viewActivity, ensureRows, flushScrollPersistence, showViewRows]);

  // Docs CSV sheets: a restored scroll position needs its rows too.
  useEffect(() => {
    if (!activeSheetId) return;
    const top = Math.floor((scrollTopBySheet[activeSheetId] ?? 0) / DOCS_SHEET_ROW_HEIGHT);
    if (csvView.active) showViewRows(top);
    else ensureRows(top, top + 100);
    // Current scroll is persisted separately. Scroll events request subsequent rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSheetId, csvView.active, ensureRows, showViewRows]);

  const handleAddCol = useCallback(async () => {
    if (gridData) await changeGridStructure("insertCols", gridData.colCount, 1);
  }, [gridData, changeGridStructure]);

  const handleUndo = useCallback(async () => {
    try {
      await runPendingViewOperation(async () => {
        await undo();
        await refetch();
      });
    } catch (err) {
      showToast({
        title: "Undo failed",
        message: String(err),
        severity: "error",
      });
    }
  }, [undo, refetch, runPendingViewOperation, showToast]);

  const handleRedo = useCallback(async () => {
    try {
      await runPendingViewOperation(async () => {
        await redo();
        await refetch();
      });
    } catch (err) {
      showToast({
        title: "Redo failed",
        message: String(err),
        severity: "error",
      });
    }
  }, [redo, refetch, runPendingViewOperation, showToast]);

  const handleImportCsv = useCallback(async () => {
    try {
      let imported = false;
      await runPendingViewOperation(async () => {
        const viaHost = await withHostDialog(() => importCsv(null, true));
        if (viaHost === null) return; // the user cancelled the dialog
        if (viaHost !== undefined) {
          await refetch();
          imported = true;
          return;
        }
        const sel = await hostDialogOpen({
          filters: [{ name: "CSV Files", extensions: ["csv", "tsv", "txt"] }],
          multiple: false,
        });
        // Trusted tier returns `path`; web shell returns `blob` (no filesystem
        // path the engine can read). The host engine requires a real path —
        // when running in web shell, surface a friendly error rather than
        // silently no-op.
        const filePath = typeof sel.path === "string" ? sel.path : null;
        if (!filePath) {
          // A browser tab has the file's contents, not a path.
          if (sel.blob && !Array.isArray(sel.blob)) {
            await importCsvText(await readPickedCsv(sel.blob), true);
            await refetch();
            imported = true;
          }
          return;
        }
        await importCsv(filePath, true);
        await refetch();
        imported = true;
      });
      if (imported) showToast({ title: "Import complete", message: "CSV data imported successfully", severity: "success" });
    } catch (err) {
      showToast({
        title: "Import failed",
        message: String(err),
        severity: "error",
      });
    }
  }, [importCsv, importCsvText, refetch, runPendingViewOperation, showToast]);

  const handleExportCsv = useCallback(async () => {
    try {
      await runPendingViewOperation(async () => {
        const sheetName = sheets.find((s) => s.id === activeSheetId)?.name ?? "sheet";
        const viaHost = await withHostDialog(() =>
          dsType === "csv" && exportSheet ? exportSheet(null) : exportCsv(null),
        );
        if (viaHost === null) return; // the user cancelled the dialog
        if (viaHost !== undefined) {
          showToast({
            title: "Export complete",
            message: viaHost.savedTo ? `Saved to ${viaHost.savedTo}` : "CSV saved",
            severity: "success",
          });
          return;
        }
        const sel = await hostDialogSave({
          defaultPath: `${sheetName}.csv`,
          filters: [{ name: "CSV Files", extensions: ["csv"] }],
        });
        // Core returns the chosen path; a browser tab returns no path and
        // downloads the export below instead.
        const filePath = typeof sel.path === "string" ? sel.path : null;
        if (!filePath) {
          if (isAppletBrowserMode()) {
            // The frame writes through the backend's own Save dialog, streaming the export
            // packet by packet (the whole text in one `saveTextAs` call exceeded its payload
            // limit for a large CSV and failed silently). `null`: the user cancelled.
            const saved = dsType === "csv" && exportSheet ? await exportSheet(null) : await exportCsv(null);
            if (!saved) return;
            showToast({ title: "Export complete", message: saved.savedTo ? `Saved to ${saved.savedTo}` : "CSV saved", severity: "success" });
          }
          return;
        }
        if (dsType === "csv" && exportSheet) await exportSheet(filePath);
        else await exportCsv(filePath);
        showToast({ title: "Export complete", message: `Saved to ${filePath}`, severity: "success" });
      });
    } catch (err) {
      showToast({
        title: "Export failed",
        message: String(err),
        severity: "error",
      });
    }
  }, [exportCsv, exportSheet, dsType, sheets, activeSheetId, runPendingViewOperation, showToast]);

  // ── CSV-only: import file as new sheet ─────────────────────────────
  const handleImportCsvFile = useCallback(async () => {
    if (!importFile) return;
    try {
      let importedName: string | null = null;
      await runPendingViewOperation(async () => {
        const viaHost = await withHostDialog(() => importFile(null, "Imported"));
        if (viaHost === null) return; // the user cancelled the dialog
        if (viaHost !== undefined) {
          importedName = viaHost.name;
          return;
        }
        const sel = await hostDialogOpen({
          filters: [{ name: "CSV Files", extensions: ["csv"] }],
          multiple: false,
        });
        const filePath = typeof sel.path === "string" ? sel.path : null;
        if (!filePath) {
          // A browser tab has the file's contents, not a path.
          if (sel.blob && !Array.isArray(sel.blob)) {
            const csvText = await readPickedCsv(sel.blob);
            const name = (sel.filename ?? "Imported").replace(/\.csv$/i, "") || "Imported";
            const sheet = await createSheet(name);
            await importCsvText(csvText, false, sheet.id);
            await refetch();
            importedName = name;
          }
          return;
        }
        const name = filePath.split("/").pop()?.replace(/\.csv$/i, "") ?? "Imported";
        await importFile(filePath, name);
        importedName = name;
      });
      if (importedName) showToast({ title: "Import complete", message: `"${importedName}" added as a new sheet`, severity: "success" });
    } catch (err) {
      showToast({
        title: "Import failed",
        message: String(err),
        severity: "error",
      });
    }
  }, [createSheet, importCsvText, importFile, refetch, runPendingViewOperation, showToast]);

  // ── Sheet tab handlers ─────────────────────────────────────────────
  const handleAddSheet = useCallback(async () => {
    try {
      const name = `Sheet ${sheets.length + 1}`;
      await runPendingViewOperation(() => createSheet(name));
    } catch (err) {
      showToast({
        title: "Failed to create sheet",
        message: String(err),
        severity: "error",
      });
    }
  }, [sheets, createSheet, runPendingViewOperation, showToast]);

  const handleDeleteSheet = useCallback(
    async (sheetId: string, sheetName: string) => {
      if (sheets.length <= 1) {
        showToast({
          title: "Cannot delete",
          message: "At least one sheet must remain",
          severity: "error",
        });
        return;
      }
      try {
        await runPendingViewOperation(async () => {
          const ok = await confirm({
            title: `Delete "${sheetName}"?`,
            description: "This will permanently delete the sheet and all its data.",
            confirmLabel: "Delete",
            variant: "danger",
          });
          if (ok) await deleteSheet(sheetId);
        });
      } catch (err) {
        showToast({
          title: "Delete failed",
          message: String(err),
          severity: "error",
        });
      }
    },
    [sheets, deleteSheet, confirm, runPendingViewOperation, showToast],
  );

  // ── Keyboard shortcuts (Cmd+Z, Cmd+Shift+Z, Cmd+S, Cmd+B, Cmd+I) ──
  const handleUndoRef = useRef(handleUndo);
  handleUndoRef.current = handleUndo;
  const handleRedoRef = useRef(handleRedo);
  handleRedoRef.current = handleRedo;
  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;
  const toggleStyleRef = useRef(toggleStyle);
  toggleStyleRef.current = toggleStyle;
  // Docs CSV sheets without formatting: no style shortcuts (capabilities).
  const cellStylesRef = useRef(capabilities.cellStyles);
  cellStylesRef.current = capabilities.cellStyles;

  useEffect(() => {
    // Save, undo and the style shortcuts all change the file.
    if (sheetFileMissing || readOnly) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;

      if (e.key === "s") {
        e.preventDefault();
        handleSaveRef.current();
        return;
      }

      if ((e.target as Element).closest?.(".comp-find-bar")) return;

      if (e.key === "b" && cellStylesRef.current) {
        e.preventDefault();
        toggleStyleRef.current("bold");
        return;
      }
      if (e.key === "i" && cellStylesRef.current) {
        e.preventDefault();
        toggleStyleRef.current("italic");
        return;
      }

      const target = e.target as HTMLElement;
      const isInput =
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable;
      if (isInput) return;

      if (e.key === "z" && !e.shiftKey) {
        e.preventDefault();
        handleUndoRef.current();
      } else if ((e.key === "z" && e.shiftKey) || e.key === "Z") {
        e.preventDefault();
        handleRedoRef.current();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [sheetFileMissing, readOnly]);

  // ── Link hover handlers ─────────────────────────────────────────────
  const handleLinkPopupEnter = useCallback(() => {
    if (linkHoverTimerRef.current) {
      clearTimeout(linkHoverTimerRef.current);
      linkHoverTimerRef.current = null;
    }
  }, []);

  const handleLinkPopupLeave = useCallback(() => {
    linkHoverTimerRef.current = setTimeout(() => {
      setLinkHover(null);
      setLinkEditing(false);
    }, 200);
  }, []);

  const dismissLinkPopup = useCallback(() => {
    setLinkHover(null);
    setLinkEditing(false);
  }, []);

  const handleLinkOpen = useCallback(() => {
    if (!linkHover) return;
    // Cross-applet pane navigation isn't surfaced through the SDK yet, so
    // the legacy "open in app browser tab" path is unavailable. Fall back
    // to the user's default browser via the SDK's openExternal helper.
    const url = linkHover.linkUrl;
    const opener = ctx.sdk?.openExternal;
    if (opener) {
      void opener(url).catch(() => {});
    } else if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
    dismissLinkPopup();
  }, [linkHover, ctx, dismissLinkPopup]);

  const handleLinkCopy = useCallback(() => {
    if (linkHover) {
      navigator.clipboard.writeText(linkHover.linkUrl);
      showToast({ title: "Copied", message: "Link copied to clipboard", severity: "success" });
      dismissLinkPopup();
    }
  }, [linkHover, showToast, dismissLinkPopup]);

  const handleLinkEditStart = useCallback(() => {
    if (linkHover) {
      setLinkEditUrl(linkHover.linkUrl);
      setLinkEditing(true);
    }
  }, [linkHover]);

  const handleLinkEditSubmit = useCallback(async () => {
    if (!linkHover || !displayGrid) return;
    const key = `${linkHover.colIndex}:${linkHover.rowIndex}`;
    const existing = displayGrid.cellStyles[key] ?? {};
    const newUrl = linkEditUrl.trim();
    if (!newUrl) return;
    try {
      await runPendingViewOperation(async () => {
        await setCellsStyleBatch([
          { col: linkHover.colIndex, row: linkHover.rowIndex, style: { ...existing, linkUrl: newUrl } },
        ]);
        await refetch();
      });
    } catch (err) {
      showToast({ title: "Failed to update link", message: String(err), severity: "error" });
    }
    dismissLinkPopup();
  }, [linkHover, linkEditUrl, displayGrid, setCellsStyleBatch, refetch, showToast, dismissLinkPopup, runPendingViewOperation]);

  const handleLinkRemove = useCallback(async () => {
    if (!linkHover || !displayGrid) return;
    const key = `${linkHover.colIndex}:${linkHover.rowIndex}`;
    const existing = displayGrid.cellStyles[key] ?? {};
    const { linkUrl: _, ...rest } = existing;
    try {
      await runPendingViewOperation(async () => {
        await setCellsStyleBatch([
          { col: linkHover.colIndex, row: linkHover.rowIndex, style: rest },
        ]);
        await refetch();
      });
    } catch (err) {
      showToast({ title: "Failed to remove link", message: String(err), severity: "error" });
    }
    dismissLinkPopup();
  }, [linkHover, displayGrid, setCellsStyleBatch, refetch, showToast, dismissLinkPopup, runPendingViewOperation]);

  // ── Memoized grid element ──────────────────────────────────────────
  // Prevents SmartTable from re-rendering when only selectionRange changes
  // (toolbar active-style updates). None of these deps include selectionRange.
  // `key={activeSheetId}` forces a clean remount on sheet switch; the
  // `initialScrollTop` / `initialActiveRange` props are snapshotted from
  // the persisted atoms ONCE per sheet via refs (read inside the snap
  // useMemo below) so subsequent scrolls / selection changes — which
  // also write to those atoms — don't blow the memo away every tick.
  const scrollTopBySheetRef = useRef(scrollTopBySheet);
  scrollTopBySheetRef.current = scrollTopBySheet;
  const scrollLeftBySheetRef = useRef(scrollLeftBySheet);
  scrollLeftBySheetRef.current = scrollLeftBySheet;
  const selectionBySheetRef = useRef(selectionBySheet);
  selectionBySheetRef.current = selectionBySheet;
  const initialPropsForSheet = useMemo(() => {
    if (!activeSheetId) {
      // eslint-disable-next-line no-console
      console.log("[smart-table-debug:spreadsheet] initialPropsForSheet: no activeSheetId");
      return { scrollTop: 0, scrollLeft: 0, range: null as PersistedRange | null };
    }
    const out = {
      scrollTop: scrollTopBySheetRef.current[activeSheetId] ?? 0,
      scrollLeft: scrollLeftBySheetRef.current[activeSheetId] ?? 0,
      range: selectionBySheetRef.current[activeSheetId] ?? null,
    };
    // eslint-disable-next-line no-console
    console.log("[smart-table-debug:spreadsheet] initialPropsForSheet snap", {
      activeSheetId,
      scrollTopBySheet: scrollTopBySheetRef.current,
      selectionBySheet: selectionBySheetRef.current,
      out,
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSheetId]);

  // ── Find ───────────────────────────────────────────────────────────
  // Over every row of the file (or of the view), read a part at a time; the rows on screen are taken as they are
  // shown, with edits that are not saved yet.
  const editorRef = useRef<HTMLDivElement | null>(null);
  const viewOrder = csvView.active ? csvView.rowIndices : undefined;
  const readRowsForFind = async function* (): AsyncGenerator<FindRow[]> {
    const shown = rowIndexMap;
    const findRow = (row: GridRow, position: number): FindRow => ({
      key: String(row.rowIndex), position,
      cells: Object.entries((shown.get(row.rowIndex) ?? row).cells)
        .map(([column, cell]) => ({ column, name: `${column}${row.rowIndex + 1}`, text: cell.display || cell.raw }))
        .filter((cell) => cell.text !== "")
        .sort((a, b) => a.column.length - b.column.length || (a.column < b.column ? -1 : 1)),
    });
    for (let from = 0; ;) {
      const page = viewOrder ? await loadViewRows(from, FIND_ROWS, { sorts: activeViewConfig.sorts, filters: activeViewConfig.filters }) : await loadRows(from, FIND_ROWS);
      if (page.rows.length === 0) return;
      yield page.rows.map((row, index) => findRow(row, viewOrder ? from + index : row.rowIndex));
      from = viewOrder ? from + page.rows.length : page.rows[page.rows.length - 1].rowIndex + 1;
      if (from >= page.rowCount) return;
    }
  };
  // Rows that only came into view are no other rows; edits that are not saved yet are.
  const unsaved = displayGrid === gridData ? null : displayGrid;
  const findContent = useMemo(() => ({}), [activeSheetId, viewSourceRevision, gridData?.rowCount, gridData?.colCount, viewOrder, unsaved]);
  const { find, bar: findBar } = useGridFind({
    root: editorRef,
    enabled: !loading && !!displayGrid && !sheetFileMissing && !viewUnavailable,
    rowHeight: DOCS_SHEET_ROW_HEIGHT,
    read: readRowsForFind,
    onGo: (position) => {
      if (viewOrder) showViewRows(position);
      else ensureRows(Math.max(0, position - 50), position + 50);
    },
    content: findContent,
  });

  // ── Error state ────────────────────────────────────────────────────
  if (loadError) {
    return (
      <div className="page-spreadsheet page-spreadsheet--error flex h-full bg-background flex-col items-center justify-center gap-3 px-6">
        <p className="page-spreadsheet__error-title font-medium">Failed to load spreadsheet</p>
        <p className="page-spreadsheet__error-message max-w-md text-center opacity-70 break-words">
          {loadError}
        </p>
      </div>
    );
  }

  // ── Loading / empty placeholder ──────────────────────────────────
  // While the dataSource init is in flight (or before any sheet has
  // populated), render a bare SmartTable shell with `loading={true}` so
  // the user sees the spreadsheet chrome immediately + SmartTable's
  // built-in row-level loading indicator. The full page (toolbar, sheet
  // tabs, formula bar, etc) only renders once `displayGrid` is set —
  // its 23+ callsites assume non-null grid.
  if (loading || !displayGrid) {
    return (
      <div className="page-spreadsheet page-spreadsheet--loading flex h-full bg-background flex-col">
        <div className="flex-1 min-h-0">
          <SmartTable<GridRow>
            data={[]}
            columns={[]}
            rowKey="rowIndex"
            loading={loading}
            emptyMessage="No sheet data available"
            spreadsheetMode
            fitParent
            showToolbar={false}
            showFooter={false}
            borderless={false}
            rowHeight={DOCS_SHEET_ROW_HEIGHT}
            className="docs-spreadsheet-grid__table"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="page-spreadsheet flex h-full flex-col select-none bg-background" data-applet-visibility={appletVisibility}>
      {sheetFileMissing && (
        <p role="status" className="page-spreadsheet__file-missing shrink-0 border-b border-border px-3 py-2">
          This CSV file was moved or deleted.{!readOnly && " Editing will resume if the file returns."}
        </p>
      )}
      {csvView.failure && (
        <p role="alert" className="shrink-0 border-b border-border px-3 py-2">
          {csvView.failure} <button type="button" className="underline" onClick={csvView.retry}>Retry</button>
        </p>
      )}
      <div ref={editorRef} className="page-spreadsheet__editor flex min-h-0 flex-1 flex-col" inert={sheetFileMissing}>
        {/* Toolbar */}
        <SpreadsheetToolbar
          dsType={dsType}
          turnOnFormatting={docsTurnOnFormatting}
          viewsSlot={
            <>
            <DocToolbarButton active={find.open} onClick={() => (find.open ? find.close() : find.show())} title="Find (⌘F)">
              <Search size={14} />
            </DocToolbarButton>
            <ViewsMenu
              sheetId={activeSheetId}
              views={views}
              colCount={displayGrid?.colCount ?? 0}
              canSave={capabilities.views}
              turnOnFormatting={docsTurnOnFormatting?.onClick}
              saveView={handleSaveView}
              deleteView={handleDeleteView}
            />
            </>
          }
          activeStyle={activeStyle}
          activeNumberFormat={activeNumberFormat}
          activeDateFormat={activeDateFormat}
          isDirty={isDirty}
          autoSave={autoSave}
          pendingStyleCount={pendingStyleCount}
          capabilities={capabilities}
          onAddRow={handleAddRow}
          onAddCol={handleAddCol}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onSave={handleSave}
          onImportCsv={handleImportCsv}
          onExportCsv={handleExportCsv}
          onRevertStyles={() => void handleRevertStyles()}
          onToggleStyle={toggleStyle}
          onApplyStyle={applyStyle}
          onApplyBorders={applyBorders}
          onDecreaseDecimals={handleDecreaseDecimals}
          onIncreaseDecimals={handleIncreaseDecimals}
          onToggleSeparator={handleToggleSeparator}
          onSetDateFormat={handleSetDateFormat}
        />

        {editingField && !readOnly && (
          <FieldConfigModal
            field={editingField}
            onSave={(patch) => saveColumnConfiguration(editingField.colIndex, patch)}
            onClose={() => setEditingField(null)}
          />
        )}

        {find.open && FindBar && <FindBar {...findBar} placeholder="Find in sheet" />}

        {/* Grid — memoized inside SpreadsheetGrid so toolbar/popover renders
             don't cascade into the SmartTable subtree */}
        <div ref={attachGrid} className="spreadsheet-grid flex-1 min-h-0">
          {csvView.loading && !csvView.rowIndices && (
            <p role="status" className="px-3 py-2 text-sm">Applying CSV view…</p>
          )}
          {(!csvView.active || csvView.rowIndices) && (
            <SpreadsheetGrid
              preparedEngine={preparedEngine}
              activeSheetId={activeSheetId}
              data={tableRows}
              columns={columns}
              loading={loading || (csvView.loading && !csvView.rowIndices)}
              editable={!viewUnavailable && !readOnly}
              physicalView={!csvView.active && !readOnly}
              autoSave={autoSave}
              resetChangesKey={resetChangesKey}
              initialProps={initialPropsForSheet}
              frozenRowCount={effectiveFrozenRowCount}
              setFrozenRowCount={setFrozenRowCount}
              contextMenuExtra={cellContextMenu}
              onCellEdit={handleCellEdit}
              onPasteCells={handlePasteCells}
              onChanges={handleChanges}
              onColumnResize={handleColumnResize}
              onCellRangeChange={handleCellRangeChange}
              onScrollChange={handleGridScrollChange}
              getCellStyle={getCellStyle}
              getCellBgColor={getCellBgColor}
              getCellBorderStyle={getCellBorderStyle}
              getCellMerge={getCellMerge}
              headerContextMenuExtra={headerContextMenuExtra}
            />
          )}
        </div>

        {/* Link hover popup */}
        <LinkPopover
          linkHover={linkHover}
          linkEditUrl={linkEditUrl}
          linkEditing={linkEditing}
          onPopoverMouseEnter={handleLinkPopupEnter}
          onPopoverMouseLeave={handleLinkPopupLeave}
          onEditUrlChange={setLinkEditUrl}
          onEditSubmit={handleLinkEditSubmit}
          onEditCancel={() => setLinkEditing(false)}
          onOpen={handleLinkOpen}
          onCopy={handleLinkCopy}
          onEditStart={readOnly ? undefined : handleLinkEditStart}
          onRemove={readOnly ? undefined : handleLinkRemove}
        />

        {/* Add rows bar — only when scrolled to bottom */}
        {scrolledToBottom && !readOnly && (
          <div className="spreadsheet-add-rows flex items-center shrink-0 border-t border-border px-3 gap-2" style={{ height: 'var(--toolbar-height)' }}>
            <button
              className="spreadsheet-add-rows__btn text-primary hover:underline"
              onClick={handleBulkAddRows}
            >
              Add
            </button>
            <input
              type="number"
              min={1}
              max={10000}
              value={bulkRowCount}
              onChange={(e) =>
                setBulkRowCount(Math.max(1, parseInt(e.target.value) || 1))
              }
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleBulkAddRows();
                }
              }}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              className="spreadsheet-add-rows__input w-16 h-5 px-1.5 text-center border border-border rounded bg-transparent outline-none focus:border-primary [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
            <span className="spreadsheet-add-rows__label text-muted-foreground">
              rows at the bottom
            </span>
          </div>
        )}

        {capabilities.multiSheet && (
          <SheetTabBar
            sheets={sheets}
            activeSheetId={activeSheetId}
            dsType={dsType}
            onSelectSheet={setActiveSheetId}
            onRenameSheet={handleRenameSheet}
            onDeleteSheet={handleDeleteSheet}
            onAddSheet={handleAddSheet}
            onImportCsvFile={handleImportCsvFile}
          />
        )}
      </div>
    </div>
  );
}
