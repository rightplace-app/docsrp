// shared/docs-editor/docx/DocxViewer.tsx
//
// docx-preview render surface. Read-only: renders the document with its
// headers, footers and footnotes. (In-place paragraph editing was removed from
// the UI; the docxSetParagraphText sidecar method still exists for agents.)

import { useEffect, useRef } from "react";
import { renderAsync } from "docx-preview";

interface Props {
  bytes: Uint8Array;
  zoom: number;
  onRenderError: (message: string) => void;
  onOpenLink?: (url: string) => void;
}

export default function DocxViewer({ bytes, zoom, onRenderError, onOpenLink }: Props) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const styleRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const body = bodyRef.current;
    const style = styleRef.current;
    if (!body || !style) return;

    let cancelled = false;
    body.innerHTML = "";
    style.innerHTML = "";

    // docx-preview mutates the Uint8Array's buffer; hand it a copy so an undo
    // that re-renders the same snapshot isn't reading a detached buffer.
    renderAsync(bytes.slice().buffer, body, style, {
      className: "docx",
      inWrapper: true,
      breakPages: true,
      useBase64URL: true,
      // An embedded HTML part would be drawn as a frame with whatever the file holds.
      renderAltChunks: false,
    }).catch((e: unknown) => {
      if (!cancelled) onRenderError(e instanceof Error ? e.message : String(e));
    });

    return () => {
      cancelled = true;
    };
  }, [bytes, onRenderError]);

  // A link never takes the frame anywhere. A bookmark of the document scrolls to it.
  const onLink = (event: React.MouseEvent) => {
    const href = (event.target as Element).closest?.("a[href]")?.getAttribute("href");
    if (href == null) return;
    event.preventDefault();
    if (event.button !== 0) return;
    if (!href.startsWith("#")) {
      onOpenLink?.(href);
      return;
    }
    const name = href.slice(1);
    Array.from(bodyRef.current?.querySelectorAll("[id]") ?? []).find((element) => element.id === name)?.scrollIntoView();
  };

  return (
    <div className="comp-docs-docx-panel__viewer flex-1 overflow-auto" onClick={onLink} onAuxClick={onLink}>
      <div ref={styleRef} />
      <div ref={bodyRef} style={{ zoom }} />
    </div>
  );
}
