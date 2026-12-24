// applets/pdf/src/components/PdfViewer.tsx
//
// PDF viewer. Primary path: PDFium (Rust cmd_pdf_render_page → base64 PNG).
// Fallback: pdf.js canvas (used automatically if the Rust command is absent —
// e.g. before a rightplace-core rebuild — or fails on an edge-case file).
// `scale` drives the PDFium render resolution AND the display size: the page is
// shown at its natural rendered pixels, so zooming past fit overflows the
// scroll area and is panned by dragging WITH Space held (Figma-style). A plain
// drag selects text via the PdfTextLayer overlay. Ctrl/Cmd + wheel (and
// trackpad pinch) zoom; a page-number input jumps pages.

import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { pdfjsLib } from "./lib/pdfjs.js";
import { pdfiumSerial } from "./lib/pdfiumSerial.js";
import PdfContinuous from "./PdfContinuous.js";
import PdfTextLayer from "./PdfTextLayer.js";
import {
  PDF_DOC_CHANGED_KEY,
  PDF_GOTO_KEY,
  PDF_VIEWER_KEY,
  type PdfDocChanged,
  type PdfGoto,
  type PdfViewerState,
} from "./lib/pdfWidgetBridge.js";
import {
  ChevronLeft,
  ChevronRight,
  FileType2,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Undo2,
  Redo2,
  Bold,
  Italic,
  Underline,
} from "lucide-react";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@rightplace/ui";
import { FitHeightIcon, FitWidthIcon, ScrollIcon } from "./icons.js";
import PdfUtilitiesMenu from "./PdfUtilitiesMenu.js";
import PdfStampOverlay from "./PdfStampOverlay.js";
import PdfCropOverlay from "./PdfCropOverlay.js";
import {
  DocToolbar,
  DocToolbarButton,
  DocToolbarSeparator,
  DocToolbarSpacer,
  DocToolbarTitle,
} from "../components/DocToolbar.js";
import DocFindPopup from "../components/DocFindPopup.js";
import type { Placement, PdfPlacePayload } from "./lib/placement.js";

type FitMode = "none" | "width" | "height";
import { useBridgedAtomEffect, useBridgedAtomSetter } from "@rightplace/applet-sdk/v2";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { resolveMethods } from "./pdfMethods.js";

interface Props {
  ctx: AppletCtx;
  path: string;
  basePath: string;
  /** Reload the workspace folder (rendered as the toolbar Refresh button). */
  onRefresh?: () => void;
  /** Rotate the whole document by a signed delta (cumulative — owned by the
   *  panel, which SETS the absolute /Rotate and snapshots it for undo). */
  onRotate?: (delta: number) => void;
  /** Run a document-level utility (header "PDF Utilities" dropdown). */
  onUtility?: (verb: string, params: Record<string, unknown>) => Promise<void>;
  /** Undo/redo the open doc (panel-owned snapshot history). */
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  /** Unsaved-changes banner (write-through + revert model). */
  dirty?: boolean;
  onSave?: () => void;
  onDiscard?: () => void;
  /** Current cumulative rotation (panel-owned). Placement is disabled unless 0,
   *  because pdf-lib stamps in unrotated page space. */
  rotation?: number;
  /** Bumped by the parent after an in-place edit (rotate) to force a re-fetch. */
  reloadToken?: number;
  /** Bumped by DocsEditorPanel when ⌘F fires — opens the find popup. */
  findNonce?: number;
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 5;
const clampScale = (s: number) =>
  Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(s * 100) / 100));

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export default function PdfViewer({
  ctx,
  path,
  basePath,
  onRefresh,
  onRotate,
  onUtility,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  dirty,
  onSave,
  onDiscard,
  rotation,
  reloadToken,
  findNonce,
}: Props) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Silent: every call here is a best-effort read/render probe fired from an
  // effect (pageCount / readFileBase64 / renderPage), each with its own local
  // fallback. When the open file is deleted out from under a mid-flight probe
  // the reject is expected — the silent path keeps it from popping a global
  // error toast (which a local try/catch can't stop). See pdfMethods.ts.
  const m = resolveMethods(ctx, { silent: true });

  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1.5);
  // Defaults: continuous scroll + fit-to-width (the natural reading setup).
  // Both are overridden per-file by restored viewState below when present,
  // so a file the user switched to single-page / manual-zoom reopens that way.
  const [fitMode, setFitMode] = useState<FitMode>("width");
  // Content-box size of the scroll area, used to size the page in fit modes.
  const [containerSize, setContainerSize] = useState({ w: 0, h: 0 });
  const [continuous, setContinuous] = useState(true);
  const [pageInput, setPageInput] = useState("1");
  // Bumped only on explicit navigation (prev/next/input/widget) so continuous
  // mode scrolls to the page — NOT when the page changes from scrolling.
  const [navNonce, setNavNonce] = useState(0);
  // Bumped when the pages widget edits the open doc (delete/reorder) so the
  // pageCount + render effects re-run. Declared up here because those effects
  // reference it in their dependency arrays (TDZ if declared lower).
  const [docRev, setDocRev] = useState(0);
  // Figma-style: pan only while Space is held; otherwise the cursor is a plain
  // pointer ("select mode"). `spaceHeld` drives the cursor; the ref is read in
  // the (stable) pan mousedown handler.
  const [spaceHeld, setSpaceHeld] = useState(false);
  const spaceHeldRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [usePdfjs, setUsePdfjs] = useState(false);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  // Current page size in PDF points (for placement → PDF-coordinate mapping).
  const [pagePts, setPagePts] = useState<{ w: number; h: number } | null>(null);
  // Live stamp-placement editor (image / text). Null when not placing.
  const [placement, setPlacement] = useState<Placement | null>(null);
  const pageWrapRef = useRef<HTMLDivElement | null>(null);
  const canPlace = (rotation ?? 0) === 0 && !!onUtility;

  // Keep the page-number box in sync with programmatic page changes.
  useEffect(() => {
    setPageInput(String(pageNum));
  }, [pageNum]);

  const goToPage = useCallback(
    (p: number) => {
      setPageNum(() => Math.min(Math.max(1, p), Math.max(1, numPages)));
      setNavNonce((n) => n + 1); // explicit nav → continuous mode scrolls to it
    },
    [numPages],
  );

  const commitPageInput = useCallback(() => {
    const n = parseInt(pageInput, 10);
    if (Number.isFinite(n)) goToPage(n);
    else setPageInput(String(pageNum));
  }, [pageInput, pageNum, goToPage]);

  // Resolve page count (PDFium if available, else pdf.js load).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!usePdfjs) {
          const pc = (await pdfiumSerial(() =>
            m["@rightplace/docs.pageCount"]({ inputPath: path, basePath }),
          )) as { pages: number };
          if (cancelled) return;
          setNumPages(pc.pages);
        }
      } catch {
        // PDFium command unavailable (pre-rebuild) — fall back to pdf.js.
        if (!cancelled) setUsePdfjs(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [m, path, basePath, usePdfjs, reloadToken, docRev]);

  // pdf.js fallback: load the document for page count + canvas rendering.
  useEffect(() => {
    if (!usePdfjs) {
      if (pdfDoc) {
        void pdfDoc.loadingTask.destroy();
        setPdfDoc(null);
      }
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const b64 = (await m["@rightplace/docs.readFileBase64"]({ path, basePath })) as string;
        const doc = await pdfjsLib.getDocument({ data: b64ToBytes(b64) }).promise;
        if (cancelled) {
          void doc.loadingTask.destroy();
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setPageNum(1);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [m, path, basePath, usePdfjs]);

  // PDFium primary: render current page → <img> at natural size. Debounced so
  // rapid scale changes (ctrl+wheel / holding zoom) collapse into one render,
  // and routed through pdfiumSerial so it never overlaps another PDFium call.
  // Skipped in continuous mode (PdfContinuous renders each page itself).
  useEffect(() => {
    if (usePdfjs || continuous) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void (async () => {
        try {
          const r = (await pdfiumSerial(() =>
            m["@rightplace/docs.renderPage"]({
              inputPath: path,
              basePath,
              page: pageNum - 1,
              scale,
            }),
          )) as { pngBase64: string; width: number; height: number };
          if (cancelled) return;
          if (imgRef.current) imgRef.current.src = `data:image/png;base64,${r.pngBase64}`;
          // Page size in PDF points = rendered pixels / scale (PDFium renders at
          // scale× the 72-dpi natural size). Used to map placement → PDF coords.
          if (r.width && r.height) setPagePts({ w: r.width / scale, h: r.height / scale });
          setError(null);
        } catch (e) {
          // If PDFium render fails, fall back to pdf.js once.
          if (!cancelled && !usePdfjs) setUsePdfjs(true);
          setError(e instanceof Error ? e.message : String(e));
        }
      })();
    }, 60);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [m, path, basePath, pageNum, scale, usePdfjs, reloadToken, docRev, continuous]);

  // pdf.js document loaded ONLY for the selectable text layer — PDFium keeps
  // rendering the visible bitmaps. Best-effort: if the bytes can't load, the
  // pages simply stay non-selectable images. In the pdf.js render fallback the
  // fallback's own `pdfDoc` is reused instead (no second load).
  const [textDoc, setTextDoc] = useState<PDFDocumentProxy | null>(null);
  useEffect(() => {
    if (usePdfjs) {
      setTextDoc(null);
      return;
    }
    let cancelled = false;
    let doc: PDFDocumentProxy | null = null;
    void (async () => {
      try {
        const b64 = (await m["@rightplace/docs.readFileBase64"]({ path, basePath })) as string;
        if (cancelled) return;
        doc = await pdfjsLib.getDocument({ data: b64ToBytes(b64) }).promise;
        if (cancelled) {
          void doc.loadingTask.destroy();
          doc = null;
          return;
        }
        setTextDoc(doc);
      } catch {
        /* no text layer for this doc */
      }
    })();
    return () => {
      cancelled = true;
      // pdf.js 6 has no `doc.destroy()`: calling it threw here and took the whole Docs page down.
      if (doc) void doc.loadingTask.destroy();
      setTextDoc(null);
    };
  }, [m, path, basePath, usePdfjs, reloadToken, docRev]);
  const selectableDoc = usePdfjs ? pdfDoc : textDoc;

  // pdf.js fallback: render current page → <canvas>.
  useEffect(() => {
    if (!usePdfjs || !pdfDoc) return;
    let cancelled = false;
    let task: { promise: Promise<void>; cancel: () => void } | null = null;
    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) return;
        const unit = page.getViewport({ scale: 1 });
        setPagePts({ w: unit.width, h: unit.height });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const viewport = page.getViewport({ scale });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx2d = canvas.getContext("2d");
        if (!ctx2d) return;
        task = page.render({ canvasContext: ctx2d, viewport });
        await task.promise;
      } catch {
        /* cancelled */
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdfDoc, pageNum, scale, usePdfjs]);

  // Ctrl/Cmd + wheel = zoom. Attached natively (non-passive) so preventDefault
  // actually blocks CEF page-zoom; trackpad pinch also arrives as a ctrlKey
  // wheel event, so this doubles as pinch-to-zoom.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setFitMode("none"); // zooming takes over from fit modes
      setScale((s) => clampScale(s + (e.deltaY < 0 ? 0.1 : -0.1)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Track the scroll area's content-box size (for fit-width / fit-height).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
      const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      setContainerSize({ w: el.clientWidth - padX, h: el.clientHeight - padY });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Measure the rendered page box (px) so placed text scales to its point size.
  const [pageBoxW, setPageBoxW] = useState(0);
  useEffect(() => {
    const el = pageWrapRef.current;
    if (!el) {
      setPageBoxW(0);
      return;
    }
    setPageBoxW(el.clientWidth);
    const ro = new ResizeObserver(() => setPageBoxW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [continuous, usePdfjs, placement]);

  // Zoom buttons exit fit mode and start manual zoom from there.
  const zoomBy = useCallback((delta: number) => {
    setFitMode("none");
    setScale((s) => clampScale(s + delta));
  }, []);
  const toggleFit = useCallback((mode: Exclude<FitMode, "none">) => {
    setFitMode((m) => (m === mode ? "none" : mode));
  }, []);

  // ── Stamp placement ─────────────────────────────────────────────────────
  // Begin placing an image/text stamp. Placement always runs in single-page
  // mode, so exit continuous scroll if it was on.
  const startPlacement = useCallback((payload: PdfPlacePayload) => {
    setContinuous(false);
    if (payload.kind === "image") {
      const mime = payload.imageName.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
      const url = URL.createObjectURL(new Blob([new Uint8Array(payload.imageBytes)], { type: mime }));
      setPlacement({
        kind: "image",
        imageBytes: payload.imageBytes,
        imageName: payload.imageName,
        url,
        naturalW: 1,
        naturalH: 1,
        xF: 0.35,
        yF: 0.35,
        wF: 0.3,
      });
    } else if (payload.kind === "text") {
      setPlacement({
        kind: "text",
        text: payload.text,
        color: "#000000",
        sizePt: 18,
        font: "helvetica",
        bold: false,
        italic: false,
        underline: false,
        xF: 0.35,
        yF: 0.35,
      });
    } else {
      setPlacement({ kind: "crop", xF: 0.1, yF: 0.1, wF: 0.8, hF: 0.8 });
    }
  }, []);

  const patchPlacement = useCallback((patch: Partial<Placement>) => {
    setPlacement((p) => (p ? ({ ...p, ...patch } as Placement) : p));
  }, []);

  const cancelPlacement = useCallback(() => {
    setPlacement((p) => {
      if (p?.kind === "image") URL.revokeObjectURL(p.url);
      return null;
    });
  }, []);

  // Commit the stamp: convert page-box fractions → PDF points (origin bottom-
  // left) and dispatch the existing addImage/addText utility (which snapshots
  // for undo + flips the dirty banner).
  const applyPlacement = useCallback(() => {
    if (!placement || !pagePts || !onUtility) return;
    const { w: ptW, h: ptH } = pagePts;
    if (placement.kind === "image") {
      const scaleImg = (placement.wF * ptW) / (placement.naturalW || 1);
      const heightPt = (placement.naturalH || 1) * scaleImg;
      const x = placement.xF * ptW;
      const y = ptH - placement.yF * ptH - heightPt;
      void onUtility("__addImage", {
        inputPath: path,
        page: pageNum - 1,
        x,
        y,
        scale: scaleImg,
        imageName: placement.imageName,
        imageBytes: placement.imageBytes,
      });
      URL.revokeObjectURL(placement.url);
    } else if (placement.kind === "text") {
      const x = placement.xF * ptW;
      const y = ptH - placement.yF * ptH - placement.sizePt;
      void onUtility("addText", {
        inputPath: path,
        outputPath: path,
        page: pageNum - 1,
        x,
        y,
        text: placement.text,
        size: placement.sizePt,
        color: placement.color,
        font: placement.font,
        bold: placement.bold,
        italic: placement.italic,
        underline: placement.underline,
      });
    } else {
      // Crop box → PDF points (bottom-left origin). pages:[] crops every page.
      const x = placement.xF * ptW;
      const width = placement.wF * ptW;
      const height = placement.hF * ptH;
      const y = ptH * (1 - placement.yF - placement.hF);
      void onUtility("cropPages", {
        inputPath: path,
        outputPath: path,
        pages: [],
        x,
        y,
        width,
        height,
      });
    }
    setPlacement(null);
  }, [placement, pagePts, onUtility, path, pageNum]);

  // Drop any in-progress placement when the page or document changes, or can no longer be edited.
  const editable = !!onUtility;
  useEffect(() => {
    cancelPlacement();
  }, [path, pageNum, editable, cancelPlacement]);

  // Hold Space to enter pan mode (Figma-style). Ignore when typing / on a
  // control so Space still activates buttons and types spaces.
  useEffect(() => {
    const interactive = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "BUTTON" ||
        t.tagName === "SELECT" ||
        t.isContentEditable);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !interactive(e.target)) {
        e.preventDefault(); // stop the page from scrolling on Space
        if (!spaceHeldRef.current) {
          spaceHeldRef.current = true;
          setSpaceHeld(true);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        spaceHeldRef.current = false;
        setSpaceHeld(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  // Drag-to-pan the zoomed page — only while Space is held (no-op otherwise).
  const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const onPanDown = useCallback((e: React.MouseEvent) => {
    const el = scrollRef.current;
    if (!el || e.button !== 0 || !spaceHeldRef.current) return;
    e.preventDefault();
    panRef.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
  }, []);
  const onPanMove = useCallback((e: React.MouseEvent) => {
    const el = scrollRef.current;
    const p = panRef.current;
    if (!el || !p) return;
    el.scrollLeft = p.left - (e.clientX - p.x);
    el.scrollTop = p.top - (e.clientY - p.y);
  }, []);
  const endPan = useCallback(() => {
    panRef.current = null;
  }, []);

  // ── Find in document ─────────────────────────────────────────────────────
  // Case-insensitive text search over the pdf.js text (the same doc that
  // powers the selectable text layer). Match offsets are computed against
  // each page's items joined with NO separator — exactly the string the
  // text-layer spans spell out in DOM order — so a match maps 1:1 onto span
  // text nodes and is "highlighted" by selecting it (the native selection
  // over the transparent spans is the highlight).
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  const [findMatches, setFindMatches] = useState<{ page: number; start: number; end: number }[]>([]);
  const [findIdx, setFindIdx] = useState(0);
  const pageTextsRef = useRef<string[] | null>(null);
  const findRunRef = useRef(0);
  const highlightTimerRef = useRef<number | null>(null);
  const continuousRef = useRef(continuous);
  continuousRef.current = continuous;

  // Selectable doc changes (reload/edit) → drop the text cache.
  useEffect(() => {
    pageTextsRef.current = null;
  }, [selectableDoc]);

  const openFind = useCallback(() => {
    setFindOpen(true);
    setFindFocusNonce((n) => n + 1);
  }, []);
  const lastFindNonce = useRef(findNonce);
  useEffect(() => {
    if (findNonce !== undefined && findNonce !== lastFindNonce.current) {
      lastFindNonce.current = findNonce;
      openFind();
    }
  }, [findNonce, openFind]);

  const ensurePageTexts = useCallback(async (): Promise<string[] | null> => {
    if (pageTextsRef.current) return pageTextsRef.current;
    const doc = selectableDoc;
    if (!doc) return null;
    try {
      const texts: string[] = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const tc = await page.getTextContent();
        texts.push((tc.items as Array<{ str?: string }>).map((i) => i.str ?? "").join(""));
      }
      pageTextsRef.current = texts;
      return texts;
    } catch {
      return null;
    }
  }, [selectableDoc]);

  /** Select the match's text in its page's text layer (retrying until the
   *  layer has rendered) and scroll it into view. */
  const highlightMatch = useCallback((m: { page: number; start: number; end: number }) => {
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    let attempts = 0;
    const tryOnce = () => {
      attempts += 1;
      const host = scrollRef.current;
      const layer = host?.querySelector<HTMLElement>(
        continuousRef.current ? `[data-pdf-page="${m.page}"] .rp-pdf-textlayer` : ".rp-pdf-textlayer",
      );
      const spans = layer ? Array.from(layer.querySelectorAll("span")) : [];
      if (spans.length === 0) {
        if (attempts < 40) highlightTimerRef.current = window.setTimeout(tryOnce, 50);
        return;
      }
      let acc = 0;
      let startNode: Text | null = null;
      let startOff = 0;
      let endNode: Text | null = null;
      let endOff = 0;
      for (const sp of spans) {
        const tn = sp.firstChild;
        if (!tn || tn.nodeType !== Node.TEXT_NODE) continue;
        const len = tn.textContent?.length ?? 0;
        if (!startNode && m.start < acc + len) {
          startNode = tn as Text;
          startOff = m.start - acc;
        }
        if (startNode && m.end <= acc + len) {
          endNode = tn as Text;
          endOff = m.end - acc;
          break;
        }
        acc += len;
      }
      if (!startNode || !endNode) return; // layer text ≠ search text — bail quietly
      try {
        const range = document.createRange();
        range.setStart(startNode, startOff);
        range.setEnd(endNode, endOff);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        startNode.parentElement?.scrollIntoView({ block: "center", behavior: "auto" });
      } catch {
        /* offsets raced a re-render — next step re-highlights */
      }
    };
    tryOnce();
  }, []);

  const runFind = useCallback(
    async (q: string) => {
      setFindQuery(q);
      const run = ++findRunRef.current;
      if (!q) {
        setFindMatches([]);
        setFindIdx(0);
        window.getSelection()?.removeAllRanges();
        return;
      }
      const texts = await ensurePageTexts();
      if (findRunRef.current !== run) return; // superseded by newer input
      if (!texts) {
        setFindMatches([]);
        setFindIdx(0);
        return;
      }
      const needle = q.toLowerCase();
      const out: { page: number; start: number; end: number }[] = [];
      for (let p = 0; p < texts.length && out.length < 5000; p++) {
        const hay = texts[p].toLowerCase();
        let i = hay.indexOf(needle);
        while (i !== -1 && out.length < 5000) {
          out.push({ page: p + 1, start: i, end: i + q.length });
          i = hay.indexOf(needle, i + 1);
        }
      }
      setFindMatches(out);
      setFindIdx(0);
      if (out.length) {
        goToPage(out[0].page);
        highlightMatch(out[0]);
      }
    },
    [ensurePageTexts, goToPage, highlightMatch],
  );

  const stepFind = useCallback(
    (dir: 1 | -1) => {
      if (findMatches.length === 0) return;
      const next = (findIdx + dir + findMatches.length) % findMatches.length;
      setFindIdx(next);
      const m = findMatches[next];
      goToPage(m.page);
      highlightMatch(m);
    },
    [findMatches, findIdx, goToPage, highlightMatch],
  );

  const closeFind = useCallback(() => {
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    setFindOpen(false);
    setFindQuery("");
    setFindMatches([]);
    setFindIdx(0);
    window.getSelection()?.removeAllRanges();
  }, []);

  // ── Bridge to the pages widget ──────────────────────────────────────────
  // Publish which PDF is open + the current page so the widget can render its
  // thumbnails and highlight; listen for the widget's page jumps.
  const publishViewer = useBridgedAtomSetter<PdfViewerState | null>(PDF_VIEWER_KEY);
  const resourceId = (ctx as unknown as { resourceId?: string }).resourceId ?? "";
  useEffect(() => {
    if (numPages <= 0) return;
    publishViewer({ path, basePath, resourceId, numPages, page: pageNum });
  }, [publishViewer, path, basePath, resourceId, numPages, pageNum]);
  // Clear the widget when this viewer unmounts (no PDF open).
  useEffect(() => {
    return () => publishViewer(null);
  }, [publishViewer]);

  useBridgedAtomEffect<PdfGoto | null>(PDF_GOTO_KEY, (msg) => {
    if (msg && typeof msg.page === "number") goToPage(msg.page);
  });

  // The widget edited the open doc (deleted/reordered a page) → re-fetch.
  useBridgedAtomEffect<PdfDocChanged | null>(PDF_DOC_CHANGED_KEY, (msg) => {
    if (msg) setDocRev((r) => r + 1);
  });
  // When the viewer edits the doc (rotate bumps reloadToken), tell the widget
  // to drop its cached thumbnails and re-render.
  const publishDocChanged = useBridgedAtomSetter<PdfDocChanged>(PDF_DOC_CHANGED_KEY);
  const prevReloadRef = useRef(reloadToken);
  useEffect(() => {
    if (prevReloadRef.current !== reloadToken) {
      prevReloadRef.current = reloadToken;
      publishDocChanged({ ts: Date.now() });
    }
  }, [reloadToken, publishDocChanged]);
  // Keep the current page in range if pages were removed.
  useEffect(() => {
    if (numPages > 0 && pageNum > numPages) setPageNum(numPages);
  }, [numPages, pageNum]);

  // ── Per-file view persistence (page / scale / fitWidth / scroll) ────────
  // Keyed by file path in the resource-scoped ctx.sdk.viewState. Restore on
  // open, debounced-save on change + scroll, so reopening restores position.
  const viewKey = `pdf:view:${path}`;
  const restoredRef = useRef(false);
  const pendingScrollRef = useRef<{ left: number; top: number } | null>(null);
  // Bumped once the async viewState restore lands so the continuous-mode
  // scroll-apply effect below can run (single-page uses `onImgLoad`, but
  // continuous mode has no single <img> to hang the restore on).
  const [restoreNonce, setRestoreNonce] = useState(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    restoredRef.current = false;
    const vs = ctx.sdk?.viewState;
    if (!vs) {
      restoredRef.current = true;
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const saved = await vs.get<{
          page?: number;
          scale?: number;
          fitMode?: FitMode;
          continuous?: boolean;
          scrollLeft?: number;
          scrollTop?: number;
        }>(viewKey);
        if (!cancelled && saved) {
          if (typeof saved.page === "number") setPageNum(saved.page);
          if (typeof saved.scale === "number") setScale(clampScale(saved.scale));
          if (saved.fitMode === "width" || saved.fitMode === "height" || saved.fitMode === "none")
            setFitMode(saved.fitMode);
          if (typeof saved.continuous === "boolean") setContinuous(saved.continuous);
          if (typeof saved.scrollLeft === "number" || typeof saved.scrollTop === "number") {
            pendingScrollRef.current = { left: saved.scrollLeft ?? 0, top: saved.scrollTop ?? 0 };
          }
        }
      } catch {
        /* ignore */
      }
      if (!cancelled) {
        restoredRef.current = true;
        setRestoreNonce((n) => n + 1); // let the continuous-scroll effect run
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ctx, viewKey]);

  // Continuous mode has no single <img onLoad> to consume the restored
  // scroll offset, and setting the restored page doesn't auto-scroll to it.
  // Apply the pending scroll to the shared scroll container once PdfContinuous
  // has laid out — retrying across a few frames while lazily-rendered pages
  // settle the scrollHeight. Single-page mode keeps using `onImgLoad`.
  useEffect(() => {
    if (!continuous) return;
    const p = pendingScrollRef.current;
    if (!p) return;
    let tries = 0;
    let raf = 0;
    const apply = () => {
      const el = scrollRef.current;
      if (!el) return;
      el.scrollTop = p.top;
      el.scrollLeft = p.left;
      tries += 1;
      const landed = Math.abs(el.scrollTop - p.top) <= 2 && Math.abs(el.scrollLeft - p.left) <= 2;
      if (landed || tries >= 40) {
        pendingScrollRef.current = null;
      } else {
        raf = requestAnimationFrame(apply);
      }
    };
    raf = requestAnimationFrame(apply);
    return () => cancelAnimationFrame(raf);
  }, [continuous, restoreNonce]);

  const saveView = useCallback(() => {
    if (!restoredRef.current) return;
    const vs = ctx.sdk?.viewState;
    if (!vs) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      const el = scrollRef.current;
      void vs
        .set(viewKey, {
          page: pageNum,
          scale,
          fitMode,
          continuous,
          scrollLeft: el?.scrollLeft ?? 0,
          scrollTop: el?.scrollTop ?? 0,
        })
        .catch(() => {});
    }, 400);
  }, [ctx, viewKey, pageNum, scale, fitMode, continuous]);

  // Save whenever page / scale / fitWidth change (scroll saves via onScroll).
  useEffect(() => {
    saveView();
  }, [saveView]);

  // On each page image load: apply any restored scroll offset AND derive the
  // page size in PDF points from the image's natural pixels ÷ scale. Deriving
  // it here (rather than trusting the render method's width/height) guarantees
  // the placement overlay + its coordinate math always have a page size.
  const onImgLoad = useCallback(() => {
    const el = scrollRef.current;
    const p = pendingScrollRef.current;
    if (el && p) {
      el.scrollLeft = p.left;
      el.scrollTop = p.top;
      pendingScrollRef.current = null;
    }
    const img = imgRef.current;
    if (img && img.naturalWidth > 0 && scale > 0) {
      setPagePts({ w: img.naturalWidth / scale, h: img.naturalHeight / scale });
    }
  }, [scale]);

  const pageSizeStyle: React.CSSProperties =
    fitMode === "width"
      ? { width: containerSize.w > 0 ? containerSize.w : "100%", height: "auto", maxWidth: "none" }
      : fitMode === "height"
        ? { height: containerSize.h > 0 ? containerSize.h : "100%", width: "auto", maxWidth: "none" }
        : { maxWidth: "none", height: "auto" };

  if (error && !usePdfjs) {
    return <div className="comp-pdf-viewer__error p-4 text-destructive">{error}</div>;
  }

  const fileName = path.split(/[\\/]/).pop() || path;

  return (
    <div className="comp-pdf-viewer relative flex flex-col h-full w-full">
      {findOpen && (
        <DocFindPopup
          className="absolute right-2 top-[calc(var(--toolbar-height)+4px)] z-20"
          query={findQuery}
          onQueryChange={(q) => void runFind(q)}
          matches={{ current: findMatches.length ? findIdx + 1 : 0, total: findMatches.length }}
          onNext={() => stepFind(1)}
          onPrev={() => stepFind(-1)}
          focusNonce={findFocusNonce}
          onClose={closeFind}
          placeholder="Find in document"
        />
      )}
      <DocToolbar className="comp-pdf-viewer__toolbar">
        <DocToolbarTitle
          icon={<FileType2 className="comp-pdf-viewer__header-icon h-4 w-4 shrink-0 text-red-500" />}
          name={fileName}
          fullPath={path}
        />

        <DocToolbarSeparator />

        {onUndo && (
          <>
            <DocToolbarButton disabled={!canUndo} onClick={onUndo} title="Undo (⌘Z)">
              <Undo2 size={14} />
            </DocToolbarButton>
            <DocToolbarButton disabled={!canRedo} onClick={onRedo} title="Redo (⌘⇧Z)">
              <Redo2 size={14} />
            </DocToolbarButton>
            <DocToolbarSeparator />
          </>
        )}
        <DocToolbarButton disabled={pageNum <= 1} onClick={() => goToPage(pageNum - 1)} title="Previous page">
          <ChevronLeft size={14} />
        </DocToolbarButton>
        <div className="comp-pdf-viewer__pagination flex items-center gap-1 shrink-0">
          <input
            className="comp-pdf-viewer__page-input w-10 text-center rounded border border-border/50 bg-background px-1"
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            onBlur={commitPageInput}
            inputMode="numeric"
            aria-label="Page number"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          <span className="opacity-70">/ {numPages}</span>
        </div>
        <DocToolbarButton disabled={pageNum >= numPages} onClick={() => goToPage(pageNum + 1)} title="Next page">
          <ChevronRight size={14} />
        </DocToolbarButton>
        <DocToolbarButton
          active={continuous}
          onClick={() => setContinuous((v) => !v)}
          title={continuous ? "Enable scrolling (on)" : "Enable scrolling"}
        >
          <ScrollIcon className="size-3.5" />
        </DocToolbarButton>
        <DocToolbarButton
          active={findOpen}
          onClick={() => (findOpen ? closeFind() : openFind())}
          title="Find in document (⌘F)"
        >
          <Search size={14} />
        </DocToolbarButton>

        <DocToolbarSpacer />

        {onUtility && (
          <PdfUtilitiesMenu
            file={path}
            run={onUtility}
            onRotate={onRotate}
            onPlace={startPlacement}
            canPlace={canPlace}
          />
        )}
        <DocToolbarButton
          active={fitMode === "width"}
          onClick={() => toggleFit("width")}
          title={fitMode === "width" ? "Fit to width (on)" : "Fit to width"}
        >
          <FitWidthIcon className="size-3.5" />
        </DocToolbarButton>
        <DocToolbarButton
          active={fitMode === "height"}
          onClick={() => toggleFit("height")}
          title={fitMode === "height" ? "Fit to height (on)" : "Fit to height"}
        >
          <FitHeightIcon className="size-3.5" />
        </DocToolbarButton>
        <DocToolbarButton onClick={() => zoomBy(-0.25)} title="Zoom out">
          <Minus size={14} />
        </DocToolbarButton>
        <span className="comp-pdf-viewer__zoom opacity-70 w-12 text-center shrink-0">
          {fitMode !== "none" ? "Fit" : `${Math.round(scale * 100)}%`}
        </span>
        <DocToolbarButton onClick={() => zoomBy(0.25)} title="Zoom in">
          <Plus size={14} />
        </DocToolbarButton>
        {onRefresh && (
          <DocToolbarButton onClick={onRefresh} title="Refresh">
            <RefreshCw size={14} />
          </DocToolbarButton>
        )}
      </DocToolbar>
      {dirty && (
        <div className="comp-pdf-viewer__dirty-banner flex items-center gap-3 px-3 py-1.5 shrink-0 border-b border-primary/20 bg-primary/10">
          <span className="comp-pdf-viewer__dirty-banner-text flex-1">Unsaved changes</span>
          <button
            className="comp-pdf-viewer__discard inline-flex items-center h-6 px-2.5 rounded-md border border-border/50 hover:bg-foreground/[0.06]"
            onClick={onDiscard}
          >
            Discard
          </button>
          <button
            className="comp-pdf-viewer__save inline-flex items-center h-6 px-2.5 rounded-md bg-primary text-primary-foreground hover:opacity-90"
            onClick={onSave}
          >
            Save
          </button>
        </div>
      )}
      {placement && (
        <div className="comp-pdf-viewer__place-bar flex items-center gap-3 px-3 py-1.5 shrink-0 border-b border-primary/20 bg-primary/10">
          {placement.kind !== "text" && (
            <span className="comp-pdf-viewer__place-bar-text opacity-90">
              {placement.kind === "crop"
                ? `Cropping page ${pageNum} — drag the box, then Apply`
                : `Placing image on page ${pageNum} — drag to position`}
            </span>
          )}
          {placement.kind === "image" ? (
            <label className="flex items-center gap-1.5">
              <span className="opacity-70">Size</span>
              <input
                type="range"
                min={5}
                max={100}
                value={Math.round(placement.wF * 100)}
                onChange={(e) => patchPlacement({ wF: Number(e.target.value) / 100 })}
              />
            </label>
          ) : placement.kind === "text" ? (
            <>
              <input
                className="comp-pdf-viewer__place-text w-40 rounded border border-border/50 bg-background px-1.5"
                value={placement.text}
                onChange={(e) => patchPlacement({ text: e.target.value })}
                placeholder="Text"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
              />
              <Select
                value={placement.font}
                onValueChange={(v) => patchPlacement({ font: v as "helvetica" | "times" | "courier" })}
              >
                <SelectTrigger className="comp-pdf-viewer__place-font h-6 w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="helvetica">Helvetica</SelectItem>
                  <SelectItem value="times">Times</SelectItem>
                  <SelectItem value="courier">Courier</SelectItem>
                </SelectContent>
              </Select>
              <div className="flex items-center gap-0.5">
                <button
                  className={`comp-pdf-viewer__place-bold inline-flex items-center justify-center h-6 w-6 rounded border ${
                    placement.bold
                      ? "border-primary/50 bg-primary/10 text-primary"
                      : "border-border/50 opacity-70 hover:opacity-90"
                  }`}
                  onClick={() => patchPlacement({ bold: !placement.bold })}
                  title="Bold"
                  aria-pressed={placement.bold}
                >
                  <Bold className="size-3.5" />
                </button>
                <button
                  className={`comp-pdf-viewer__place-italic inline-flex items-center justify-center h-6 w-6 rounded border ${
                    placement.italic
                      ? "border-primary/50 bg-primary/10 text-primary"
                      : "border-border/50 opacity-70 hover:opacity-90"
                  }`}
                  onClick={() => patchPlacement({ italic: !placement.italic })}
                  title="Italic"
                  aria-pressed={placement.italic}
                >
                  <Italic className="size-3.5" />
                </button>
                <button
                  className={`comp-pdf-viewer__place-underline inline-flex items-center justify-center h-6 w-6 rounded border ${
                    placement.underline
                      ? "border-primary/50 bg-primary/10 text-primary"
                      : "border-border/50 opacity-70 hover:opacity-90"
                  }`}
                  onClick={() => patchPlacement({ underline: !placement.underline })}
                  title="Underline"
                  aria-pressed={placement.underline}
                >
                  <Underline className="size-3.5" />
                </button>
              </div>
              <input
                type="color"
                className="comp-pdf-viewer__place-color h-6 w-8 rounded border border-border/50 bg-background p-0"
                value={placement.color}
                onChange={(e) => patchPlacement({ color: e.target.value })}
                title="Text colour"
              />
              <label className="flex items-center gap-1.5">
                <span className="opacity-70">Size</span>
                <input
                  type="number"
                  min={6}
                  max={200}
                  className="comp-pdf-viewer__place-size w-14 rounded border border-border/50 bg-background px-1"
                  value={placement.sizePt}
                  onChange={(e) => patchPlacement({ sizePt: Number(e.target.value) || 12 })}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                />
              </label>
            </>
          ) : null}
          <span className="flex-1" />
          <button
            className="comp-pdf-viewer__place-cancel inline-flex items-center h-6 px-2.5 rounded-md border border-border/50 hover:bg-foreground/[0.06]"
            onClick={cancelPlacement}
          >
            Cancel
          </button>
          <button
            className="comp-pdf-viewer__place-apply inline-flex items-center h-6 px-2.5 rounded-md bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50"
            onClick={applyPlacement}
            disabled={placement.kind === "text" && !placement.text.trim()}
          >
            Apply
          </button>
        </div>
      )}
      <div
        ref={scrollRef}
        className={`comp-pdf-viewer__page relative flex-1 min-h-0 overflow-auto ${
          continuous ? "p-4" : "grid p-4"
        } ${spaceHeld ? "cursor-grab active:cursor-grabbing" : "cursor-default"}`}
        style={
          continuous
            ? { background: "#f0eeea" }
            : { background: "#f0eeea", placeContent: "safe center", placeItems: "safe center" }
        }
        onMouseDown={onPanDown}
        onMouseMove={onPanMove}
        onMouseUp={endPan}
        onMouseLeave={endPan}
        onScroll={saveView}
      >
        {continuous ? (
          <PdfContinuous
            ctx={ctx}
            path={path}
            basePath={basePath}
            scale={scale}
            fitWidth={fitMode === "width"}
            numPages={numPages}
            scrollToPage={pageNum}
            scrollNonce={navNonce}
            onVisiblePage={setPageNum}
            scrollHost={scrollRef}
            docRev={docRev}
            textDoc={selectableDoc}
            panActive={spaceHeld}
          />
        ) : (
          // Wrapper shrink-wraps the page so the placement overlay can position
          // over it in page-box fractions. Inline styles (not utility classes)
          // because the applet ships no CSS and must defeat the host's Preflight
          // `img/canvas { max-width:100% }` reset for the natural-size case.
          <div ref={pageWrapRef} style={{ position: "relative", display: "inline-block", lineHeight: 0 }}>
            {usePdfjs ? (
              <canvas ref={canvasRef} className="shadow-sm select-none" style={pageSizeStyle} />
            ) : (
              <img
                ref={imgRef}
                alt={`page ${pageNum}`}
                className="shadow-sm select-none"
                style={pageSizeStyle}
                draggable={false}
                onLoad={onImgLoad}
              />
            )}
            {/* Selectable text over the bitmap. Sits under the placement
                overlays (later siblings paint above) and goes inert while
                panning or placing so those drags win. */}
            <PdfTextLayer doc={selectableDoc} page={pageNum} inert={spaceHeld || !!placement} />
            {placement && placement.kind === "crop" && (
              <PdfCropOverlay crop={placement} onChange={patchPlacement} />
            )}
            {placement && placement.kind !== "crop" && (
              <PdfStampOverlay
                placement={placement}
                pxPerPt={pagePts && pageBoxW > 0 ? pageBoxW / pagePts.w : 1}
                onChange={patchPlacement}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
