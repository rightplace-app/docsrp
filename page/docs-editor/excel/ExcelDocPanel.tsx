// ExcelDocPanel — read-only spreadsheet viewer mounted INSIDE the docs editor
// when an Excel workbook (.xlsx/.xlsm/.xlsb/.xls/.ods) is opened. Reuses the
// shared `@rightplace/smart-table` grid (the same engine CsvDocPanel uses) over
// data pulled from the Rust parser via the docs excel* methods
// (cmd_excel_* → calamine + presentation reader).
//
// Chrome mirrors the other doc panels: the shared DocToolbar up top (title +
// counts + a Search toggle that opens the shared DocFindPopup, whose query
// drives SmartTable's row filter), and a bottom sheet-tab strip styled like
// SmartTable's view bar.
//
// Values-first: cell values, dates, and basic cell styling (bold / colors /
// alignment) from the presentation reader. Rows are eager-loaded (up to a cap)
// so the search box covers the whole sheet, not just what's scrolled into view.
//
// Graceful degradation: the cmd_excel_* commands ship in the desktop binary. On
// a build that predates them the probe rejects; the panel shows a calm "needs
// the updated app" state rather than an error toast (methods route through the
// silent resolver).
//
// Mounted keyed by path in DocsEditorPanel, so it remounts fresh per workbook.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { SmartTable, type ColumnDef } from "@rightplace/smart-table";
import { FileSpreadsheet, Search } from "lucide-react";
import { DocToolbar, DocToolbarButton, DocToolbarSpacer, DocToolbarTitle } from "../components/DocToolbar.js";
import DocFindPopup from "../components/DocFindPopup.js";
import { pathBasename } from "../lib/path-utils.js";
import {
  cellDisplay,
  columnLetter,
  resolveExcelMethods,
  type ExcelCell,
  type ExcelResolvedStyle,
  type ExcelSheetInfo,
  type ExcelSheetMeta,
  type ExcelWorkbookInfo,
  type ExcelRange,
} from "./excelMethods.js";

interface Props {
  ctx: AppletCtx;
  /** Absolute path of the open workbook. */
  path: string;
  /** Docs folder root (basePath for all fs ops). */
  basePath: string;
  /** Bumped by DocsEditorPanel when ⌘F fires — opens the find popup. */
  findNonce?: number;
}

const ROW_KEY = "__k";
/** Rows requested per IPC call; the Rust side additionally clamps to 50k cells. */
const WINDOW = 500;
/** Cap on rows eager-loaded for preview + search. SmartTable virtualizes, so
 *  the limit is about IPC volume on pathological sheets, not render cost. */
const MAX_PREVIEW_ROWS = 10_000;

type Row = Record<string, string | number>;

type LoadState =
  | { phase: "loading" }
  | { phase: "unsupported"; message: string }
  | { phase: "locked" }
  | { phase: "error"; message: string }
  | { phase: "needs-update" }
  | { phase: "ready" };

/** A rejection whose message signals the running binary lacks cmd_excel_*. */
function looksLikeMissingCommand(msg: string): boolean {
  const m = msg.toLowerCase();
  return (
    m.includes("not found") ||
    m.includes("unknown command") ||
    m.includes("not registered") ||
    m.includes("no such") ||
    m.includes("unsupported command")
  );
}

function classifyError(err: unknown): LoadState {
  // Method rejections arrive as `{ code, message }` objects, not Errors.
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === "object" && err !== null && typeof (err as { message?: unknown }).message === "string"
        ? (err as { message: string }).message
        : String(err);
  if (msg.startsWith("password_protected:")) return { phase: "locked" };
  if (msg.startsWith("unsupported_format:"))
    return { phase: "unsupported", message: "This file type can't be previewed." };
  if (looksLikeMissingCommand(msg)) return { phase: "needs-update" };
  const clean = msg.replace(/^parse_error:\s*/, "");
  return { phase: "error", message: clean || "Could not read this workbook." };
}

export default function ExcelDocPanel({ ctx, path, basePath, findNonce }: Props) {
  const methods = useMemo(() => resolveExcelMethods(ctx), [ctx]);
  const fileName = useMemo(() => pathBasename(path), [path]);

  // Find popup: the query drives SmartTable's row filter (controlled
  // `searchValue`) — no match navigation, filtering IS the result.
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  const openFind = useCallback(() => {
    setSearchOpen(true);
    setFindFocusNonce((n) => n + 1);
  }, []);
  const closeFind = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
  }, []);
  const lastFindNonce = useRef(findNonce);
  useEffect(() => {
    if (findNonce !== undefined && findNonce !== lastFindNonce.current) {
      lastFindNonce.current = findNonce;
      openFind();
    }
  }, [findNonce, openFind]);

  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const [sheets, setSheets] = useState<ExcelSheetInfo[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);
  const [meta, setMeta] = useState<ExcelSheetMeta | null>(null);
  const [rows, setRows] = useState<ExcelCell[][]>([]);
  const [truncated, setTruncated] = useState(false);

  // Guards stale async writes when the sheet/file changes mid-flight.
  const reqRef = useRef(0);

  // ── Per-file view-state persistence (active sheet + scroll) ──────────
  // Keyed by path in the resource-scoped ctx.sdk.viewState, exactly like the
  // CSV/PDF panels, so reopening the workbook restores the sheet + position.
  const viewKey = `excel:view:${path}`;
  const viewRef = useRef<{ activeSheet?: number; scrollTop?: number; scrollLeft?: number }>({});
  const scrollPosRef = useRef<{ top: number; left: number }>({ top: 0, left: 0 });
  const viewSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Restored scroll is applied only to the FIRST grid mount — switching sheets
  // remounts SmartTable (phase→loading→ready) and should start at the top.
  const initialScrollAppliedRef = useRef(false);

  const invoke = useCallback(
    async <T,>(name: string, params: Record<string, unknown>): Promise<T> =>
      (await methods[name](params)) as T,
    [methods],
  );

  const saveView = useCallback(() => {
    const vs = ctx.sdk?.viewState;
    if (!vs) return;
    if (viewSaveTimerRef.current) clearTimeout(viewSaveTimerRef.current);
    viewSaveTimerRef.current = setTimeout(() => {
      void vs
        .set(viewKey, {
          activeSheet,
          scrollTop: scrollPosRef.current.top,
          scrollLeft: scrollPosRef.current.left,
        })
        .catch(() => {});
    }, 400);
  }, [ctx, viewKey, activeSheet]);

  // Flush a pending view-state write on unmount (tab close / file switch).
  useEffect(() => {
    return () => {
      if (viewSaveTimerRef.current) clearTimeout(viewSaveTimerRef.current);
    };
  }, []);

  // ── Load the workbook (once per path) ────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setState({ phase: "loading" });
    setSheets([]);
    setActiveSheet(0);
    initialScrollAppliedRef.current = false;
    (async () => {
      try {
        // Restore saved view state BEFORE picking the active sheet so we open
        // the sheet the user left on (and seed the initial scroll offset).
        const vs = ctx.sdk?.viewState;
        if (vs) {
          try {
            viewRef.current = (await vs.get<typeof viewRef.current>(viewKey)) ?? {};
          } catch {
            viewRef.current = {};
          }
        }
        if (cancelled) return;
        scrollPosRef.current = {
          top: viewRef.current.scrollTop ?? 0,
          left: viewRef.current.scrollLeft ?? 0,
        };

        const info = await invoke<ExcelWorkbookInfo>("@rightplace/docs.excelWorkbookInfo", {
          inputPath: path,
          basePath,
        });
        if (cancelled) return;
        const visible = info.sheets.filter((s) => !s.hidden);
        const list = visible.length ? visible : info.sheets;
        setSheets(list);
        const savedSheet = viewRef.current.activeSheet;
        if (typeof savedSheet === "number" && savedSheet >= 0 && savedSheet < list.length) {
          setActiveSheet(savedSheet);
        }
      } catch (err) {
        if (!cancelled) setState(classifyError(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [invoke, ctx, viewKey, path, basePath]);

  // Persist the active sheet whenever it changes (once loaded).
  useEffect(() => {
    if (state.phase === "ready") saveView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSheet]);

  // Mark the initial-scroll window closed after the first ready render so
  // subsequent sheet switches don't re-apply the (now-stale) restored scroll.
  useEffect(() => {
    if (state.phase === "ready") initialScrollAppliedRef.current = true;
  }, [state.phase]);

  // ── Load the active sheet: meta, then eager-load its rows up to the cap ─
  useEffect(() => {
    if (!sheets.length) return;
    const sheetIndex = sheets[activeSheet]?.index ?? 0;
    const req = ++reqRef.current;
    setState({ phase: "loading" });
    setMeta(null);
    setRows([]);
    setTruncated(false);
    (async () => {
      try {
        const m = await invoke<ExcelSheetMeta>("@rightplace/docs.excelSheetMeta", {
          inputPath: path,
          basePath,
          sheetIndex,
        });
        if (reqRef.current !== req) return;

        const target = Math.min(m.rows, MAX_PREVIEW_ROWS);
        const acc: ExcelCell[][] = [];
        let start = 0;
        // Loop because the Rust side clamps each reply to 50k cells, so a wide
        // sheet returns fewer than WINDOW rows per call.
        while (start < target) {
          const chunk = await invoke<ExcelRange>("@rightplace/docs.excelGetRange", {
            inputPath: path,
            basePath,
            sheetIndex,
            startRow: start,
            endRow: Math.min(start + WINDOW, target),
          });
          if (reqRef.current !== req) return;
          if (!chunk.rows.length) break;
          acc.push(...chunk.rows);
          start += chunk.rows.length;
          // Paint the first chunk immediately, then keep appending so the sheet
          // feels instant while the rest streams in behind the search index.
          if (acc.length === chunk.rows.length) {
            setMeta(m);
            setRows([...acc]);
            setState({ phase: "ready" });
          } else {
            setRows([...acc]);
          }
        }
        if (reqRef.current !== req) return;
        if (!acc.length) {
          // Empty sheet — still show the (empty) grid, not a spinner.
          setMeta(m);
          setRows([]);
          setState({ phase: "ready" });
        }
        setTruncated(m.rows > MAX_PREVIEW_ROWS);
      } catch (err) {
        if (reqRef.current === req) setState(classifyError(err));
      }
    })();
  }, [invoke, path, basePath, sheets, activeSheet]);

  // ── Per-cell style lookup (id → resolved style) ──────────────────────
  const styleById = useMemo(() => {
    const map = new Map<number, ExcelResolvedStyle>();
    for (const s of meta?.styles ?? []) map.set(s.id, s);
    return map;
  }, [meta]);

  const colWidth = useMemo(() => {
    const map = new Map<number, number>();
    for (const w of meta?.colWidths ?? []) map.set(w.c, w.width);
    return map;
  }, [meta]);

  // ── SmartTable columns + rows ────────────────────────────────────────
  const cols = meta?.cols ?? 0;

  const columns = useMemo<ColumnDef<Row>[]>(() => {
    const out: ColumnDef<Row>[] = [];
    for (let i = 0; i < cols; i++) {
      const id = `c${i}`;
      const styleAt = (rowIndex: number): ExcelResolvedStyle | undefined => {
        const cell = rows[rowIndex]?.[i];
        return cell?.s !== undefined ? styleById.get(cell.s) : undefined;
      };
      out.push({
        id,
        header: columnLetter(i),
        accessorKey: id,
        width: colWidth.get(i),
        cell: ({ value, rowIndex }) => {
          const st = styleAt(rowIndex);
          const text = String(value ?? "");
          if (!st) return <>{text}</>;
          const css: React.CSSProperties = {};
          if (st.bold) css.fontWeight = 600;
          if (st.italic) css.fontStyle = "italic";
          if (st.strikethrough) css.textDecoration = "line-through";
          if (st.textColor) css.color = st.textColor;
          if (st.bgColor) css.backgroundColor = st.bgColor;
          if (st.textAlign) css.textAlign = st.textAlign;
          if (st.linkUrl) {
            return (
              <a href={st.linkUrl} target="_blank" rel="noreferrer" style={css} className="text-primary underline">
                {text}
              </a>
            );
          }
          return <span style={css}>{text}</span>;
        },
      });
    }
    return out;
  }, [cols, rows, styleById, colWidth]);

  const data = useMemo<Row[]>(() => {
    return rows.map((cells, rowIndex) => {
      const obj: Row = { [ROW_KEY]: rowIndex };
      for (let i = 0; i < cols; i++) obj[`c${i}`] = cellDisplay(cells[i]);
      return obj;
    });
  }, [rows, cols]);

  // ── Sheet tabs — styled to match SmartTable's bottom "view" bar ───────
  const sheetTabs = sheets.length > 0 && (
    <div className="comp-excel-viewer__sheet-tabs flex shrink-0 items-center gap-0.5 overflow-x-auto border-t border-border/50 bg-muted px-2 py-1 text-muted-foreground">
      {sheets.map((s, i) => (
        <button
          key={s.index}
          type="button"
          onClick={() => setActiveSheet(i)}
          className={
            "comp-excel-viewer__tab shrink-0 whitespace-nowrap rounded-sm px-2.5 py-0.5 text-[12px]" +
            (i === activeSheet
              ? " comp-excel-viewer__tab--active bg-background text-foreground shadow-sm"
              : " text-muted-foreground hover:text-foreground")
          }
        >
          {s.name}
        </button>
      ))}
    </div>
  );

  const message = (title: string, body?: string) => (
    <div className="comp-excel-viewer__state flex flex-1 flex-col items-center justify-center gap-1 p-6 text-center">
      <p className="font-medium opacity-90">{title}</p>
      {body && <p className="opacity-70 break-all">{body}</p>}
    </div>
  );

  return (
    <div className="comp-excel-doc-panel relative flex h-full w-full min-w-0 flex-col bg-background">
      <DocToolbar className="comp-excel-viewer__header">
        <DocToolbarTitle
          icon={<FileSpreadsheet className="comp-excel-viewer__header-icon h-4 w-4 shrink-0 text-green-600" />}
          name={fileName}
          fullPath={path}
        />
        {meta && (
          <span className="comp-excel-viewer__count shrink-0 opacity-70">
            {meta.rows} {meta.rows === 1 ? "row" : "rows"} × {meta.cols} {meta.cols === 1 ? "col" : "cols"}
          </span>
        )}

        <DocToolbarSpacer />

        {truncated && (
          <span className="comp-excel-viewer__truncated shrink-0 whitespace-nowrap opacity-70">
            Showing first {MAX_PREVIEW_ROWS.toLocaleString()} rows
          </span>
        )}

        <DocToolbarButton active={searchOpen} onClick={() => (searchOpen ? closeFind() : openFind())} title="Search (⌘F)">
          <Search size={14} />
        </DocToolbarButton>
      </DocToolbar>
      {searchOpen && (
        <DocFindPopup
          query={searchQuery}
          onQueryChange={setSearchQuery}
          onClose={closeFind}
          focusNonce={findFocusNonce}
          placeholder="Filter rows"
          className="absolute right-3 top-[calc(var(--toolbar-height)+8px)] z-20"
        />
      )}
      <div className="comp-excel-viewer__body flex min-h-0 flex-1 flex-col">
        {state.phase === "loading" && message("Loading workbook…")}
        {state.phase === "locked" &&
          message("This workbook is password-protected", "Remove the password in Excel to preview it here.")}
        {state.phase === "unsupported" && message("Can't preview this file", state.message)}
        {state.phase === "needs-update" &&
          message(
            "Excel preview needs the latest app",
            "Update RightPlace to open .xlsx files inline. The file is still safe to open, rename, or move here.",
          )}
        {state.phase === "error" && message("Couldn't read this workbook", state.message)}
        {state.phase === "ready" && (
          <div className="comp-excel-viewer__grid min-h-0 flex-1">
            <SmartTable<Row>
              data={data}
              columns={columns}
              rowKey={ROW_KEY}
              virtualized
              fitParent
              resizable
              reorderable={false}
              searchValue={searchQuery}
              showToolbar={false}
              showFooter={false}
              rowHeight={28}
              trackChanges={false}
              initialScrollTop={initialScrollAppliedRef.current ? 0 : scrollPosRef.current.top}
              initialScrollLeft={initialScrollAppliedRef.current ? 0 : scrollPosRef.current.left}
              onScrollChange={(top, left) => {
                scrollPosRef.current = { top, left };
                saveView();
              }}
              emptyMessage="Empty sheet"
            />
          </div>
        )}
      </div>
      {sheetTabs}
    </div>
  );
}
