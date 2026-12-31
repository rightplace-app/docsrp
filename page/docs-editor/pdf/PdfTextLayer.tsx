// shared/docs-editor/pdf/PdfTextLayer.tsx
//
// Selectable text layer over a PDFium-rendered page bitmap.
//
// The bitmap is just pixels — dragging over it can't select anything. This
// overlay rebuilds the page's text as transparent, absolutely-positioned
// spans via pdf.js `TextLayer` (span positions are PERCENTAGES of the page
// box; pdf.js 6 gives each span its size, width and turn as CSS variables, which the
// styles below apply with `--total-scale-factor`), so native
// drag-to-select and copy work directly over the image. A ResizeObserver
// keeps `--scale-factor` equal to the DISPLAYED page width ÷ the page width
// in points, which keeps glyphs aligned through every zoom and fit mode
// without re-rendering the layer.
//
// Interaction contract (Figma-style): plain drag = text selection; the
// parent sets `inert` while Space-pan is held or a placement overlay is
// active, which drops this layer's pointer events so the pan / overlay drag
// wins instead.

import { useEffect, useRef } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { TextLayer } from "pdfjs-dist";
import { pageText } from "./lib/page-text.js";

// The applet ships no stylesheet — inject the minimal text-layer CSS once.
const STYLE_ID = "rp-pdf-textlayer-style";
const LAYER_CSS = `
.rp-pdf-textlayer{position:absolute;inset:0;overflow:hidden;line-height:1;-webkit-text-size-adjust:none;text-size-adjust:none;forced-color-adjust:none;transform-origin:0 0;caret-color:CanvasText;}
.rp-pdf-textlayer{--min-font-size:1;--text-scale-factor:calc(var(--total-scale-factor) * var(--min-font-size));--min-font-size-inv:calc(1 / var(--min-font-size));}
.rp-pdf-textlayer>:not(.markedContent),.rp-pdf-textlayer .markedContent span:not(.markedContent){--font-height:0;--scale-x:1;--rotate:0deg;font-size:calc(var(--text-scale-factor) * var(--font-height));transform:rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));}
.rp-pdf-textlayer span,.rp-pdf-textlayer br{color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0% 0%;}
.rp-pdf-textlayer span::selection{background:rgba(38,120,255,0.35);color:transparent;}
`;

function ensureLayerStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = LAYER_CSS;
  document.head.appendChild(style);
}

interface Props {
  /** pdf.js doc loaded for text extraction (null → no layer, bitmap only). */
  doc: PDFDocumentProxy | null;
  /** 1-based page number. */
  page: number;
  /** Drop pointer events (Space-pan held / placement overlay active). */
  inert?: boolean;
}

export default function PdfTextLayer({ doc, page, inert }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    ensureLayerStyle();
    const host = hostRef.current;
    if (!doc || !host) return;
    let cancelled = false;
    let layer: TextLayer | null = null;
    let ro: ResizeObserver | null = null;

    void (async () => {
      try {
        const p = await doc.getPage(page);
        if (cancelled) return;
        // Unscaled viewport (72-dpi points, includes the page's /Rotate —
        // matching the PDFium bitmap). Positions come out as percentages,
        // so only `--scale-factor` has to track the displayed size.
        const viewport = p.getViewport({ scale: 1 });
        const applyScale = () => {
          const w = host.clientWidth;
          if (w > 0 && viewport.width > 0) {
            const f = String(w / viewport.width);
            host.style.setProperty("--scale-factor", f);
            host.style.setProperty("--total-scale-factor", f);
          }
        };
        // Seed before render (pdf.js reads it); corrected by the observer
        // as soon as the bitmap gives the wrap its real size.
        host.style.setProperty("--scale-factor", "1");
        host.style.setProperty("--total-scale-factor", "1");
        applyScale();
        ro = new ResizeObserver(applyScale);
        ro.observe(host);

        const textContent = await pageText(p);
        if (cancelled) return;
        layer = new TextLayer({ textContentSource: textContent, container: host, viewport });
        await layer.render();
        if (cancelled) return;
        // TextLayer may size the container to the viewport's px box —
        // re-pin it to the page wrap so percent-positioned spans track the
        // displayed bitmap exactly.
        host.style.width = "100%";
        host.style.height = "100%";
      } catch {
        /* best-effort — the page stays a plain bitmap */
      }
    })();

    return () => {
      cancelled = true;
      ro?.disconnect();
      try {
        layer?.cancel();
      } catch {
        /* mid-render cancel */
      }
      host.replaceChildren();
    };
  }, [doc, page]);

  return (
    <div
      ref={hostRef}
      className="rp-pdf-textlayer comp-pdf-viewer__textlayer"
      style={{ pointerEvents: inert ? "none" : "auto", userSelect: "text" }}
    />
  );
}
