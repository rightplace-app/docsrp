// applets/pdf/src/components/PdfStampOverlay.tsx
//
// The live, draggable stamp rendered over the current page during placement.
// Absolutely positioned inside the page wrapper (which is sized to the rendered
// page), so all geometry is in fractions of that box — zoom/fit independent.
// Drag the stamp to move; drag the corner handle (images) to resize. The viewer
// converts the final fractions to PDF points on Apply.

import { useCallback, useRef } from "react";
import type { Placement, PdfFontFamily } from "./lib/placement.js";

// CSS family that visually matches the pdf-lib StandardFont the stamp commits to.
function fontFamilyCss(f: PdfFontFamily): string {
  if (f === "times") return "'Times New Roman', Times, serif";
  if (f === "courier") return "'Courier New', Courier, monospace";
  return "Helvetica, Arial, sans-serif";
}

interface Props {
  placement: Placement;
  /** Screen pixels per PDF point — sizes text so it matches the committed size. */
  pxPerPt: number;
  onChange: (patch: Partial<Placement>) => void;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export default function PdfStampOverlay({ placement, pxPerPt, onChange }: Props) {
  // The overlay root fills the page box (absolute inset-0), so its rect is the
  // reference for converting pointer deltas → page-box fractions.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    mode: "move" | "resize";
    startX: number;
    startY: number;
    boxW: number;
    boxH: number;
    xF: number;
    yF: number;
    wF: number;
  } | null>(null);

  const onMoveDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      dragRef.current = {
        mode: "move",
        startX: e.clientX,
        startY: e.clientY,
        boxW: rect.width,
        boxH: rect.height,
        xF: placement.xF,
        yF: placement.yF,
        wF: placement.kind === "image" ? placement.wF : 0,
      };
    },
    [placement],
  );

  const onResizeDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (placement.kind !== "image") return;
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      dragRef.current = {
        mode: "resize",
        startX: e.clientX,
        startY: e.clientY,
        boxW: rect.width,
        boxH: rect.height,
        xF: placement.xF,
        yF: placement.yF,
        wF: placement.wF,
      };
    },
    [placement],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dxF = (e.clientX - d.startX) / d.boxW;
      const dyF = (e.clientY - d.startY) / d.boxH;
      if (d.mode === "move") {
        onChange({ xF: clamp01(d.xF + dxF), yF: clamp01(d.yF + dyF) });
      } else {
        // Resize from the left edge: new width fraction follows the cursor.
        onChange({ wF: Math.min(1 - d.xF, Math.max(0.03, d.wF + dxF)) });
      }
    },
    [onChange],
  );

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    dragRef.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
  }, []);

  const common: React.CSSProperties = {
    position: "absolute",
    left: `${placement.xF * 100}%`,
    top: `${placement.yF * 100}%`,
    cursor: "move",
    touchAction: "none",
  };

  return (
    <div ref={rootRef} className="comp-pdf-stamp-overlay absolute inset-0" style={{ pointerEvents: "none" }}>
      {placement.kind === "image" ? (
        <div
          className="comp-pdf-stamp-overlay__stamp"
          style={{
            ...common,
            width: `${placement.wF * 100}%`,
            pointerEvents: "auto",
            outline: "2px solid var(--primary, #6366f1)",
            outlineOffset: 1,
          }}
          onPointerDown={onMoveDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          <img
            src={placement.url}
            alt="stamp"
            draggable={false}
            style={{ display: "block", width: "100%", height: "auto", userSelect: "none" }}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (
                placement.kind === "image" &&
                (placement.naturalW !== img.naturalWidth || placement.naturalH !== img.naturalHeight)
              ) {
                onChange({ naturalW: img.naturalWidth, naturalH: img.naturalHeight } as Partial<Placement>);
              }
            }}
          />
          <div
            className="comp-pdf-stamp-overlay__handle"
            style={{
              position: "absolute",
              right: -5,
              bottom: -5,
              width: 12,
              height: 12,
              borderRadius: 2,
              background: "var(--primary, #6366f1)",
              cursor: "nwse-resize",
              pointerEvents: "auto",
            }}
            onPointerDown={onResizeDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          />
        </div>
      ) : (
        <div
          className="comp-pdf-stamp-overlay__stamp"
          style={{
            ...common,
            pointerEvents: "auto",
            color: placement.color,
            fontSize: `${placement.sizePt * pxPerPt}px`,
            fontFamily: fontFamilyCss(placement.font),
            fontWeight: placement.bold ? 700 : 400,
            fontStyle: placement.italic ? "italic" : "normal",
            textDecoration: placement.underline ? "underline" : "none",
            lineHeight: 1,
            whiteSpace: "pre",
            outline: "2px solid var(--primary, #6366f1)",
            outlineOffset: 2,
            padding: 1,
          }}
          onPointerDown={onMoveDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          {placement.text || "Text"}
        </div>
      )}
    </div>
  );
}
