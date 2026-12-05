// applets/pdf/src/components/PdfCropOverlay.tsx
//
// The live crop rectangle drawn over the current page. Drag the interior to
// move; drag a corner handle to resize (independent width/height). Geometry is
// in fractions of the page box (zoom/fit independent); the viewer converts it
// to a PDF crop box (points, bottom-left origin) on Apply. The overlay root
// fills the page box, so its rect is the reference for pointer → fraction.

import { useCallback, useRef } from "react";
import type { CropPlacement } from "./lib/placement.js";

type Corner = "nw" | "ne" | "sw" | "se";
const MIN = 0.05; // minimum crop size (fraction) so the box can't collapse
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

interface Props {
  crop: CropPlacement;
  onChange: (patch: Partial<CropPlacement>) => void;
}

export default function PdfCropOverlay({ crop, onChange }: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    mode: "move" | Corner;
    startX: number;
    startY: number;
    boxW: number;
    boxH: number;
    xF: number;
    yF: number;
    wF: number;
    hF: number;
  } | null>(null);

  const begin = useCallback(
    (mode: "move" | Corner) => (e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      dragRef.current = {
        mode,
        startX: e.clientX,
        startY: e.clientY,
        boxW: rect.width,
        boxH: rect.height,
        xF: crop.xF,
        yF: crop.yF,
        wF: crop.wF,
        hF: crop.hF,
      };
    },
    [crop],
  );

  const onMove = useCallback(
    (e: React.PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dxF = (e.clientX - d.startX) / d.boxW;
      const dyF = (e.clientY - d.startY) / d.boxH;
      if (d.mode === "move") {
        const xF = clamp01(Math.min(Math.max(0, d.xF + dxF), 1 - d.wF));
        const yF = clamp01(Math.min(Math.max(0, d.yF + dyF), 1 - d.hF));
        onChange({ xF, yF });
        return;
      }
      const right = d.xF + d.wF;
      const bottom = d.yF + d.hF;
      let { xF, yF, wF, hF } = d;
      if (d.mode === "nw" || d.mode === "sw") {
        xF = Math.max(0, Math.min(d.xF + dxF, right - MIN));
        wF = right - xF;
      }
      if (d.mode === "ne" || d.mode === "se") {
        const r = Math.min(1, Math.max(d.xF + MIN, right + dxF));
        wF = r - d.xF;
        xF = d.xF;
      }
      if (d.mode === "nw" || d.mode === "ne") {
        yF = Math.max(0, Math.min(d.yF + dyF, bottom - MIN));
        hF = bottom - yF;
      }
      if (d.mode === "sw" || d.mode === "se") {
        const b = Math.min(1, Math.max(d.yF + MIN, bottom + dyF));
        hF = b - d.yF;
        yF = d.yF;
      }
      onChange({ xF, yF, wF, hF });
    },
    [onChange],
  );

  const end = useCallback((e: React.PointerEvent) => {
    dragRef.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
  }, []);

  const handle = (pos: React.CSSProperties, corner: Corner, cursor: string) => (
    <div
      style={{
        position: "absolute",
        width: 12,
        height: 12,
        borderRadius: 2,
        background: "var(--primary, #6366f1)",
        pointerEvents: "auto",
        cursor,
        ...pos,
      }}
      onPointerDown={begin(corner)}
      onPointerMove={onMove}
      onPointerUp={end}
    />
  );

  return (
    <div ref={rootRef} className="comp-pdf-crop-overlay absolute inset-0" style={{ pointerEvents: "none" }}>
      <div
        className="comp-pdf-crop-overlay__rect"
        style={{
          position: "absolute",
          left: `${crop.xF * 100}%`,
          top: `${crop.yF * 100}%`,
          width: `${crop.wF * 100}%`,
          height: `${crop.hF * 100}%`,
          outline: "2px solid var(--primary, #6366f1)",
          outlineOffset: -1,
          background: "rgba(99, 102, 241, 0.08)",
          cursor: "move",
          pointerEvents: "auto",
          touchAction: "none",
        }}
        onPointerDown={begin("move")}
        onPointerMove={onMove}
        onPointerUp={end}
      >
        {handle({ left: -6, top: -6 }, "nw", "nwse-resize")}
        {handle({ right: -6, top: -6 }, "ne", "nesw-resize")}
        {handle({ left: -6, bottom: -6 }, "sw", "nesw-resize")}
        {handle({ right: -6, bottom: -6 }, "se", "nwse-resize")}
      </div>
    </div>
  );
}
