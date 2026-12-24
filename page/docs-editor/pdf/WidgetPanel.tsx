// applets/pdf/src/components/WidgetPanel.tsx
//
// Pages widget: a virtualized 2-column grid of page thumbnails for the PDF
// open in the viewer. Reads viewer state over the bridged-atom runtime
// (PDF_VIEWER_KEY). Each visible thumbnail renders itself on mount (via the
// applet's renderPage method, routed through pdfiumSerial so it can't race the
// viewer's renders) and caches the result. Click → jump the viewer + select the
// page; Cmd/Ctrl-click toggles, Shift-click extends a range. Right-click →
// extract / delete the selection (or just the clicked page). Drag a thumbnail
// onto another → reorder. Delete/reorder mutate the open doc and emit
// PDF_DOC_CHANGED_KEY so the viewer re-fetches; extract writes a NEW file and
// emits PDF_FOLDER_CHANGED_KEY so the workspace nav reloads.

import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, FileOutput, Trash2 } from "lucide-react";
import { callMethod } from "../../host.js";
import { ContextMenu, type ContextMenuState } from "@rightplace/ui";
import { useBridgedAtom, useBridgedAtomEffect, useBridgedAtomSetter } from "@rightplace/applet-sdk/v2";
import { pdfiumSerial } from "./lib/pdfiumSerial.js";
import ConfirmDialog, { type ConfirmState } from "./ConfirmDialog.js";
import { useReadOnly } from "../lib/read-only.js";
import {
  PDF_DOC_CHANGED_KEY,
  PDF_EDITED_KEY,
  PDF_FOLDER_CHANGED_KEY,
  PDF_GOTO_KEY,
  PDF_VIEWER_KEY,
  type PdfDocChanged,
  type PdfEdited,
  type PdfFolderChanged,
  type PdfGoto,
  type PdfViewerState,
} from "./lib/pdfWidgetBridge.js";

const COLS = 2; // max columns
const ROW_H = 184; // fixed cell height (image box + label) for windowing
const OVERSCAN_ROWS = 2;
const THUMB_SCALE = 0.35;
const MAX_GRID_W = 440; // keep the grid from stretching too wide in a wide pane

function callPdf<T>(name: string, resourceId: string, params: Record<string, unknown>): Promise<T> {
  // The PDF ops were re-registered under the docs namespace when this widget
  // was folded into the docs applet.
  return callMethod<T>(`@rightplace/docs.${name}`, params);
}

async function renderThumb(v: PdfViewerState, page: number): Promise<string | null> {
  try {
    const r = await pdfiumSerial(() =>
      callPdf<{ pngBase64?: string }>("renderPage", v.resourceId, {
        inputPath: v.path,
        basePath: v.basePath,
        page: page - 1,
        scale: THUMB_SCALE,
      }),
    );
    return r?.pngBase64 ? `data:image/png;base64,${r.pngBase64}` : null;
  } catch {
    return null;
  }
}

type DropSide = "before" | "after";

function Thumb({
  viewer,
  page,
  active,
  selected,
  dropSide,
  cache,
  style,
  onClick,
  onContextMenu,
  onDragStartPage,
  onDragOverPage,
  onDropPage,
  onDragEndPage,
}: {
  viewer: PdfViewerState;
  page: number;
  active: boolean;
  selected: boolean;
  dropSide: DropSide | null;
  cache: Map<string, string>;
  style: React.CSSProperties;
  onClick: (e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDragStartPage: () => void;
  onDragOverPage: (side: DropSide) => void;
  onDropPage: (side: DropSide) => void;
  onDragEndPage: () => void;
}) {
  const key = `${viewer.path}:${page}`;
  const readOnly = useReadOnly();
  const [src, setSrc] = useState<string | null>(() => cache.get(key) ?? null);

  // Which side of THIS card the drop cursor is on (left half → insert before).
  const sideOf = (e: React.DragEvent): DropSide => {
    const rect = e.currentTarget.getBoundingClientRect();
    return e.clientX - rect.left < rect.width / 2 ? "before" : "after";
  };

  useEffect(() => {
    const cached = cache.get(key);
    if (cached) {
      setSrc(cached);
      return;
    }
    let cancelled = false;
    void renderThumb(viewer, page).then((url) => {
      if (cancelled || !url) return;
      cache.set(key, url);
      setSrc(url);
    });
    return () => {
      cancelled = true;
    };
  }, [key, viewer, page, cache]);

  return (
    <button
      data-rp-id={key}
      data-rp-type="pdf.page"
      data-rp-label={`Page ${page}`}
      data-rp-source={viewer.resourceId}
      draggable={!readOnly}
      className={`comp-pdf-pages-widget__thumb flex flex-col items-center gap-1 ${
        active ? "comp-pdf-pages-widget__thumb--active" : ""
      } ${selected ? "comp-pdf-pages-widget__thumb--selected" : ""}`}
      style={style}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        onDragStartPage();
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        onDragOverPage(sideOf(e));
      }}
      onDrop={(e) => {
        e.preventDefault();
        onDropPage(sideOf(e));
      }}
      onDragEnd={onDragEndPage}
      title={readOnly
        ? `Page ${page} — click to view`
        : `Page ${page} — click to view, ⌘/⇧-click to select, drag to reorder, right-click for actions`}
    >
      {/* Insertion indicator: a bar on the edge where the dragged page will land. */}
      {dropSide && (
        <div
          className="comp-pdf-pages-widget__drop-line"
          style={{
            position: "absolute",
            top: 6,
            bottom: 24,
            width: 3,
            borderRadius: 2,
            background: "var(--primary, #6366f1)",
            pointerEvents: "none",
            ...(dropSide === "before" ? { left: 1 } : { right: 1 }),
          }}
        />
      )}
      <div
        className={`comp-pdf-pages-widget__frame flex-1 min-h-0 w-full grid place-items-center overflow-hidden rounded border ${
          selected
            ? "border-primary ring-1 ring-inset ring-primary/70"
            : active
              ? "border-primary"
              : "border-border/40"
        }`}
        style={{ background: "#f0eeea" }}
      >
        {src ? (
          <img
            src={src}
            alt={`Page ${page}`}
            className="select-none"
            style={{ maxWidth: "100%", maxHeight: "100%", height: "auto" }}
            draggable={false}
          />
        ) : (
          <span className="opacity-40">…</span>
        )}
      </div>
      <span className={active ? "comp-pdf-pages-widget__num text-primary" : "comp-pdf-pages-widget__num opacity-70"}>
        {page}
      </span>
    </button>
  );
}

export default function WidgetPanel() {
  const [viewer] = useBridgedAtom<PdfViewerState | null>(PDF_VIEWER_KEY, null);
  const readOnly = useReadOnly();
  const goto = useBridgedAtomSetter<PdfGoto>(PDF_GOTO_KEY);
  const publishDocChanged = useBridgedAtomSetter<PdfDocChanged>(PDF_DOC_CHANGED_KEY);
  const publishFolderChanged = useBridgedAtomSetter<PdfFolderChanged>(PDF_FOLDER_CHANGED_KEY);
  const publishEdited = useBridgedAtomSetter<PdfEdited>(PDF_EDITED_KEY);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(0);
  const [localRev, setLocalRev] = useState(0); // bump to re-render thumbs after an edit
  const cacheRef = useRef<Map<string, string>>(new Map());
  const dragPageRef = useRef<number | null>(null);
  // Live drop indicator during a reorder drag: which card + which side.
  const [dropInd, setDropInd] = useState<{ page: number; side: DropSide } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  // Multi-selection (1-based page numbers) for batch extract / delete. `anchor`
  // is the last plain/⌘-clicked page, used as the origin for ⇧-click ranges.
  const [sel, setSel] = useState<Set<number>>(new Set());
  const anchorRef = useRef<number | null>(null);

  const path = viewer?.path ?? null;
  const numPages = viewer?.numPages ?? 0;

  // The open doc was edited elsewhere (rotate in the viewer, delete/reorder) —
  // drop cached thumbnails and re-render them.
  useBridgedAtomEffect<PdfDocChanged | null>(PDF_DOC_CHANGED_KEY, (m) => {
    if (m) {
      cacheRef.current = new Map();
      setLocalRev((r) => r + 1);
    }
  });

  // Drop cached thumbnails + reset scroll + clear selection when the PDF changes.
  useEffect(() => {
    cacheRef.current = new Map();
    setScrollTop(0);
    setSel(new Set());
    setDropInd(null);
    anchorRef.current = null;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [path]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewportH(el.clientHeight);
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [path]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el) setScrollTop(el.scrollTop);
  }, []);

  // Run a page-editing op, then invalidate thumbnails, refresh the viewer, and
  // signal the panel to record an undo snapshot (labelled `label`).
  const docOp = useCallback(
    async (fn: () => Promise<unknown>, label: string) => {
      try {
        await fn();
      } catch (e) {
        console.error("[pdf-widget] page op failed:", e);
        return;
      }
      cacheRef.current = new Map();
      setLocalRev((r) => r + 1);
      publishDocChanged({ ts: Date.now() });
      publishEdited({ label, ts: Date.now() });
    },
    [publishDocChanged, publishEdited],
  );

  // Modifier-aware selection. Plain click also jumps the viewer (single-select);
  // ⌘/Ctrl toggles a page; ⇧ extends a contiguous range from the anchor.
  const handleThumbClick = useCallback(
    (page: number, e: React.MouseEvent) => {
      if (e.shiftKey && anchorRef.current != null) {
        const a = anchorRef.current;
        const lo = Math.min(a, page);
        const hi = Math.max(a, page);
        const next = new Set<number>();
        for (let p = lo; p <= hi; p++) next.add(p);
        setSel(next);
        return;
      }
      if (e.metaKey || e.ctrlKey) {
        setSel((prev) => {
          const next = new Set(prev);
          if (next.has(page)) next.delete(page);
          else next.add(page);
          return next;
        });
        anchorRef.current = page;
        return;
      }
      setSel(new Set([page]));
      anchorRef.current = page;
      goto({ page, ts: Date.now() });
    },
    [goto],
  );

  // Delete the given 1-based pages from the open doc (in place → viewer refresh).
  const deletePages = useCallback(
    (pages: number[]) => {
      if (!viewer || !pages.length) return;
      const n = pages.length;
      setConfirm({
        title: n > 1 ? "Delete pages" : "Delete page",
        message:
          n > 1
            ? `Delete ${n} pages? This permanently removes them from the PDF.`
            : `Delete page ${pages[0]}? This permanently removes it from the PDF.`,
        confirmLabel: "Delete",
        onConfirm: () =>
          docOp(
            () =>
              callPdf("deletePages", viewer.resourceId, {
                inputPath: viewer.path,
                outputPath: viewer.path,
                basePath: viewer.basePath,
                pages: pages.map((p) => p - 1),
              }),
            n > 1 ? "Delete pages" : "Delete page",
          ).then(() => {
            setSel(new Set());
            anchorRef.current = null;
          }),
      });
    },
    [viewer, docOp],
  );

  // Extract the given 1-based pages into a NEW sibling PDF (open doc unchanged →
  // nav reload via PDF_FOLDER_CHANGED_KEY, not a viewer/thumbnail refresh).
  const extractPages = useCallback(
    async (pages: number[]) => {
      if (!viewer || !pages.length) return;
      const src = viewer.path;
      const slash = Math.max(src.lastIndexOf("/"), src.lastIndexOf("\\"));
      const dir = slash >= 0 ? src.slice(0, slash) : "";
      const stem = (slash >= 0 ? src.slice(slash + 1) : src).replace(/\.pdf$/i, "");
      const tag = pages.length === 1 ? `p${pages[0]}` : "pages";
      const outName = `${stem}-${tag}.pdf`;
      const outputPath = dir ? `${dir}/${outName}` : outName;
      try {
        await callPdf("extractPages", viewer.resourceId, {
          inputPath: src,
          outputPath,
          basePath: viewer.basePath,
          pages: pages.map((p) => p - 1),
        });
      } catch (e) {
        console.error("[pdf-widget] extract failed:", e);
        return;
      }
      setSel(new Set());
      anchorRef.current = null;
      publishFolderChanged({ ts: Date.now() });
    },
    [viewer, publishFolderChanged],
  );

  // Move `fromPage` to the slot indicated by the drop: before/after `targetPage`.
  const reorder = useCallback(
    (fromPage: number, targetPage: number, side: DropSide) => {
      if (!viewer) return;
      const from = fromPage - 1;
      // 0-based insertion slot in the ORIGINAL order.
      let insert = side === "before" ? targetPage - 1 : targetPage;
      const order = Array.from({ length: viewer.numPages }, (_, i) => i);
      const [moved] = order.splice(from, 1);
      if (from < insert) insert -= 1; // removal shifted later slots left by one
      insert = Math.max(0, Math.min(order.length, insert));
      order.splice(insert, 0, moved);
      if (order.every((v, i) => v === i)) return; // no-op (dropped in place)
      void docOp(
        () =>
          callPdf("reorderPages", viewer.resourceId, {
            inputPath: viewer.path,
            outputPath: viewer.path,
            basePath: viewer.basePath,
            order,
          }),
        "Reorder pages",
      );
    },
    [viewer, docOp],
  );

  const openThumbMenu = useCallback(
    (page: number, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (readOnly) return; // every action of this menu writes a file
      // Act on the multi-selection if the right-clicked page is part of it;
      // otherwise reduce the selection to just this page.
      let targets: number[];
      if (sel.has(page) && sel.size > 0) {
        targets = Array.from(sel).sort((a, b) => a - b);
      } else {
        targets = [page];
        setSel(new Set([page]));
        anchorRef.current = page;
      }
      const n = targets.length;
      setCtxMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          {
            label: n > 1 ? `Extract ${n} pages` : "Extract page",
            icon: FileOutput,
            onAction: () => void extractPages(targets),
          },
          { label: "", separator: true, onAction: () => {} },
          {
            label: n > 1 ? `Delete ${n} pages` : "Delete page",
            icon: Trash2,
            danger: true,
            onAction: () => deletePages(targets),
          },
        ],
      });
    },
    [readOnly, sel, extractPages, deletePages],
  );

  if (!viewer || numPages <= 0) {
    return (
      <div className="comp-pdf-pages-widget comp-pdf-pages-widget--empty h-full flex flex-col items-center justify-center px-4 text-center">
        <FileText size={28} className="opacity-40 mb-2" />
        <p className="opacity-70">Open a PDF to see its pages</p>
      </div>
    );
  }

  const rows = Math.ceil(numPages / COLS);
  const vh = viewportH || ROW_H * 4;
  const startRow = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN_ROWS);
  const endRow = Math.min(rows, Math.ceil((scrollTop + vh) / ROW_H) + OVERSCAN_ROWS);

  const cells: number[] = [];
  for (let r = startRow; r < endRow; r++) {
    for (let c = 0; c < COLS; c++) {
      const page = r * COLS + c + 1;
      if (page <= numPages) cells.push(page);
    }
  }

  const current = viewer.page;

  return (
    <div ref={scrollRef} onScroll={onScroll} className="comp-pdf-pages-widget h-full overflow-auto px-2 py-2">
      <div
        style={{ position: "relative", height: rows * ROW_H, maxWidth: MAX_GRID_W, margin: "0 auto" }}
      >
        {cells.map((page) => {
          const idx = page - 1;
          const row = Math.floor(idx / COLS);
          const col = idx % COLS;
          return (
            <Thumb
              key={`${page}:${localRev}`}
              viewer={viewer}
              page={page}
              active={page === current}
              selected={sel.has(page)}
              dropSide={
                dropInd && dropInd.page === page && dragPageRef.current !== page ? dropInd.side : null
              }
              cache={cacheRef.current}
              style={{
                position: "absolute",
                top: row * ROW_H,
                left: `${(col * 100) / COLS}%`,
                width: `${100 / COLS}%`,
                height: ROW_H,
                padding: 4,
              }}
              onClick={(e) => handleThumbClick(page, e)}
              onContextMenu={(e) => openThumbMenu(page, e)}
              onDragStartPage={() => {
                dragPageRef.current = page;
              }}
              onDragOverPage={(side) => {
                if (dragPageRef.current != null && dragPageRef.current !== page) {
                  setDropInd((cur) => (cur && cur.page === page && cur.side === side ? cur : { page, side }));
                }
              }}
              onDropPage={(side) => {
                const from = dragPageRef.current;
                dragPageRef.current = null;
                setDropInd(null);
                if (from != null) reorder(from, page, side);
              }}
              onDragEndPage={() => {
                dragPageRef.current = null;
                setDropInd(null);
              }}
            />
          );
        })}
      </div>
      <ContextMenu state={readOnly ? null : ctxMenu} onClose={() => setCtxMenu(null)} />
      <ConfirmDialog state={readOnly ? null : confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}
