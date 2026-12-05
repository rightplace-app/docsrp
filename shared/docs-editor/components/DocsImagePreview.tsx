import "./DocsImagePreview.css";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ImageIcon, Maximize, ZoomIn, ZoomOut } from "lucide-react";
import { pathBasename } from "../lib/path-utils.js";
import { previewFileUrls } from "../lib/preview-images.js";
import { DocToolbar, DocToolbarButton, DocToolbarSpacer, DocToolbarTitle } from "./DocToolbar.js";
import { fitScale, limitPan, zoomAt, type ImageView } from "../lib/image-view.js";

export default function DocsImagePreview({ path }: { path: string }) {
  const [url] = useState(() => previewFileUrls()(path));
  const [failed, setFailed] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [image, setImage] = useState({ width: 0, height: 0 });
  const [manual, setManual] = useState<ImageView | null>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const ready = !!(image.width && image.height && frame.width && frame.height);
  const fit = fitScale(frame, image);
  const initial = { scale: fit, x: 0, y: 0 };
  const view = limitPan(manual ?? initial, frame, image);
  const movable = image.width * view.scale > frame.width || image.height * view.scale > frame.height;

  useLayoutEffect(() => {
    const el = stage.current!;
    const resize = () => setFrame({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    return () => observer.disconnect();
  }, []);

  const zoom = useCallback((factor: number, x = 0, y = 0) => {
    if (!ready) return;
    setManual(previous => zoomAt(previous ?? { scale: fit, x: 0, y: 0 }, factor, x, y, frame, image));
  }, [frame, image, fit, ready]);

  // React delegates wheel passively. Suppress scrolling only over the image surface.
  useLayoutEffect(() => {
    const el = stage.current!;
    function wheel(event: WheelEvent) {
      if (!ready || !event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = el.getBoundingClientRect();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const delta = Math.max(-240, Math.min(240, event.deltaY * units));
      zoom(Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0025)),
        event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [ready, zoom]);

  const pan = (dx: number, dy: number) => setManual(previous => {
    const current = limitPan(previous ?? initial, frame, image);
    return limitPan({ ...current, x: current.x + dx, y: current.y + dy }, frame, image);
  });
  const release = (id: number) => {
    if (drag.current?.id !== id) return;
    drag.current = null;
    setDragging(false);
  };
  const actual = () => setManual({ scale: 1, x: 0, y: 0 });
  const name = pathBasename(path);
  return (
    <div className="comp-docs-image-preview flex flex-col h-full min-h-0 min-w-0">
      <DocToolbar>
        <DocToolbarTitle name={name} fullPath={path} icon={<ImageIcon size={15} />} />
        <DocToolbarSpacer />
        <DocToolbarButton title="Zoom out" disabled={!ready || view.scale <= Math.min(0.05, fit)} onClick={() => zoom(0.8)}>
          <ZoomOut size={15} />
        </DocToolbarButton>
        <button type="button" title="Actual size (100%)" disabled={!ready} onClick={actual}
          className="comp-docs-image-preview__scale h-7 rounded px-1 tabular-nums hover:bg-foreground/[0.06]">
          {ready ? Math.round(view.scale * 100) + "%" : "…"}
        </button>
        <DocToolbarButton title="Zoom in" disabled={!ready || view.scale >= 16} onClick={() => zoom(1.25)}>
          <ZoomIn size={15} />
        </DocToolbarButton>
        <DocToolbarButton title="Fit to window" active={!manual} disabled={!ready} onClick={() => setManual(null)}>
          <Maximize size={15} />
        </DocToolbarButton>
      </DocToolbar>
      <div ref={stage} tabIndex={0} role="region" aria-label="Image viewer"
        title="Scroll to zoom, drag to pan, double-click for actual size or fit"
        className="comp-docs-image-preview__stage relative flex-1 min-h-0 overflow-hidden select-none"
        style={{ touchAction: "none", cursor: dragging ? "grabbing" : movable ? "grab" : "zoom-in" }}
        onDoubleClick={() => { if (ready) manual ? setManual(null) : actual(); }}
        onPointerDown={e => {
          if (!ready || !movable || e.button !== 0 || drag.current) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
          setDragging(true);
        }}
        onPointerMove={e => {
          const from = drag.current;
          if (!from || from.id !== e.pointerId) return;
          pan(e.clientX - from.x, e.clientY - from.y);
          from.x = e.clientX;
          from.y = e.clientY;
        }}
        onPointerUp={e => release(e.pointerId)}
        onPointerCancel={e => release(e.pointerId)}
        onLostPointerCapture={e => release(e.pointerId)}
        onKeyDown={e => {
          if (!ready || e.metaKey || e.ctrlKey || e.altKey) return;
          switch (e.key) {
            case "+": case "=": zoom(1.25); break;
            case "-": zoom(0.8); break;
            case "0": setManual(null); break;
            case "1": actual(); break;
            case "ArrowLeft": pan(48, 0); break;
            case "ArrowRight": pan(-48, 0); break;
            case "ArrowUp": pan(0, 48); break;
            case "ArrowDown": pan(0, -48); break;
            default: return;
          }
          e.preventDefault();
          e.stopPropagation();
        }}>
        {failed ? <p role="status">Could not display {name}.</p> : (
          <img alt={name} src={url} draggable={false} onError={() => setFailed(true)}
            onLoad={e => setImage({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
            style={{ position: "absolute", pointerEvents: "none", left: "50%", top: "50%",
              maxWidth: "none", maxHeight: "none", visibility: ready ? "visible" : "hidden",
              width: image.width, height: image.height,
              transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})` }} />
        )}
      </div>
    </div>
  );
}
