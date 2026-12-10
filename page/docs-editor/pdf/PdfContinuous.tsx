// applets/pdf/src/components/PdfContinuous.tsx
//
// Continuous-scroll page view: all pages stacked vertically inside the viewer's
// scroll container. Each page lazy-renders when scrolled near (Intersection
// Observer) via the applet's renderPage, routed through pdfiumSerial so it can't
// race other PDFium calls. Reports the top-most visible page to the parent, and
// scrolls to a page when the parent asks (prev/next/page input).

import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { pdfiumSerial } from "./lib/pdfiumSerial.js";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { resolveMethods } from "./pdfMethods.js";
import PdfTextLayer from "./PdfTextLayer.js";

const DEFAULT_ASPECT = 1.414; // A4 portrait height/width, until the real one loads
const GAP = 12;

interface Props {
  ctx: AppletCtx;
  path: string;
  basePath: string;
  scale: number;
  fitWidth: boolean;
  numPages: number;
  /** The page the parent wants scrolled into view (from prev/next/input). */
  scrollToPage: number;
  /** Nonce that changes whenever the parent re-requests a scroll (repeat clicks). */
  scrollNonce: number;
  onVisiblePage: (page: number) => void;
  scrollHost: React.RefObject<HTMLDivElement | null>;
  /** Bumped on doc edits so cached renders are dropped. */
  docRev: number;
  /** pdf.js doc for the selectable text layers (null → bitmap only). */
  textDoc: PDFDocumentProxy | null;
  /** Space-pan held — text layers go inert so the pan drag wins. */
  panActive: boolean;
}

function PageSlot({
  ctx,
  path,
  basePath,
  page,
  scale,
  fitWidth,
  aspect,
  cache,
  root,
  registerEl,
  onAspect,
  textDoc,
  panActive,
}: {
  ctx: AppletCtx;
  path: string;
  basePath: string;
  page: number;
  scale: number;
  fitWidth: boolean;
  aspect: number;
  cache: Map<number, string>;
  root: React.RefObject<HTMLDivElement | null>;
  registerEl: (page: number, el: HTMLDivElement | null) => void;
  onAspect: (a: number) => void;
  textDoc: PDFDocumentProxy | null;
  panActive: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [src, setSrc] = useState<string | null>(() => cache.get(page) ?? null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const el = ref.current;
    registerEl(page, el);
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setNear(true);
      },
      { root: root.current, rootMargin: "800px 0px" },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      registerEl(page, null);
    };
  }, [page, root, registerEl]);

  useEffect(() => {
    const cached = cache.get(page);
    if (cached) {
      setSrc(cached);
      return;
    }
    if (!near) return;
    let cancelled = false;
    void pdfiumSerial(() =>
      resolveMethods(ctx)["@rightplace/docs.renderPage"]({
        inputPath: path,
        basePath,
        page: page - 1,
        scale,
      }),
    ).then((r) => {
      const res = r as { pngBase64?: string; width?: number; height?: number };
      if (cancelled || !res?.pngBase64) return;
      cache.set(page, `data:image/png;base64,${res.pngBase64}`);
      setSrc(`data:image/png;base64,${res.pngBase64}`);
      if (res.width && res.height) onAspect(res.height / res.width);
    });
    return () => {
      cancelled = true;
    };
  }, [near, cache, ctx, path, basePath, page, scale, onAspect]);

  // Placeholder height keeps scroll roughly stable before the image loads.
  // 620px ≈ a portrait page; exact size settles once the render arrives.
  return (
    <div
      ref={ref}
      data-pdf-page={page}
      className="comp-pdf-continuous__slot w-full flex"
      // `safe center`: center the page when it fits, but fall back to
      // start-alignment when zoomed wider than the viewport. Plain
      // `justify-center` centers the overflow symmetrically, pushing the
      // page's left edge to a negative scroll offset that `scrollLeft`
      // (min 0) can never reach — which killed horizontal pan in scroll
      // mode. Mirrors single-page mode's `placeContent: safe center`.
      style={{ marginBottom: GAP, justifyContent: "safe center" }}
    >
      <div
        className="comp-pdf-continuous__frame shadow-sm grid place-items-center"
        style={{
          position: "relative", // anchors the per-page text layer
          width: fitWidth ? "100%" : "fit-content",
          minHeight: src ? undefined : Math.round(480 * aspect),
          background: src ? undefined : "#e7e4df",
        }}
      >
        {src ? (
          <img
            src={src}
            alt={`Page ${page}`}
            className="select-none"
            style={fitWidth ? { width: "100%", height: "auto" } : { maxWidth: "none", height: "auto" }}
            draggable={false}
          />
        ) : null}
        {src ? <PdfTextLayer doc={textDoc} page={page} inert={panActive} /> : null}
      </div>
    </div>
  );
}

export default function PdfContinuous({
  ctx,
  path,
  basePath,
  scale,
  fitWidth,
  numPages,
  scrollToPage,
  scrollNonce,
  onVisiblePage,
  scrollHost,
  docRev,
  textDoc,
  panActive,
}: Props) {
  const cacheRef = useRef<Map<number, string>>(new Map());
  const elsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const [aspect, setAspect] = useState(DEFAULT_ASPECT);
  const programmaticRef = useRef(false);

  // Drop cached renders when the doc, scale, or fit mode changes.
  useEffect(() => {
    cacheRef.current = new Map();
  }, [path, scale, fitWidth, docRev]);

  const registerEl = useCallback((page: number, el: HTMLDivElement | null) => {
    if (el) elsRef.current.set(page, el);
    else elsRef.current.delete(page);
  }, []);

  // Scroll a requested page into view (prev/next/page input).
  useEffect(() => {
    const el = elsRef.current.get(scrollToPage);
    const host = scrollHost.current;
    if (!el || !host) return;
    programmaticRef.current = true;
    host.scrollTo({ top: el.offsetTop - 8, behavior: "auto" });
    const t = setTimeout(() => {
      programmaticRef.current = false;
    }, 120);
    return () => clearTimeout(t);
    // Only react to explicit nav (scrollNonce); scrollToPage is read at run time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollNonce]);

  // Report the top-most visible page as the current page while the user scrolls.
  useEffect(() => {
    const host = scrollHost.current;
    if (!host) return;
    let raf = 0;
    const onScroll = () => {
      if (programmaticRef.current) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const top = host.scrollTop + 4;
        let best = 1;
        for (const [page, el] of elsRef.current) {
          if (el.offsetTop <= top) best = Math.max(best, page);
        }
        onVisiblePage(best);
      });
    };
    host.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      host.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [scrollHost, onVisiblePage]);

  return (
    <div
      className="comp-pdf-continuous flex flex-col w-full py-1"
      style={{ alignItems: "safe center" }}
    >
      {Array.from({ length: numPages }, (_, i) => i + 1).map((page) => (
        <PageSlot
          key={page}
          ctx={ctx}
          path={path}
          basePath={basePath}
          page={page}
          scale={scale}
          fitWidth={fitWidth}
          aspect={aspect}
          cache={cacheRef.current}
          root={scrollHost}
          registerEl={registerEl}
          onAspect={setAspect}
          textDoc={textDoc}
          panActive={panActive}
        />
      ))}
    </div>
  );
}
