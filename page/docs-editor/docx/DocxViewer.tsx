// shared/docs-editor/docx/DocxViewer.tsx
//
// docx-preview render surface. Read-only: renders the document with its
// headers, footers and footnotes. (In-place paragraph editing was removed from
// the UI; the docxSetParagraphText sidecar method still exists for agents.)

import { useEffect, useRef, type Ref } from "react";
import { renderAsync } from "docx-preview";

interface Props {
  bytes: Uint8Array;
  zoom: number;
  /** What scrolls the pages, for the find. */
  pagesRef?: Ref<HTMLDivElement>;
  onRenderError: (message: string) => void;
  onOpenLink?: (url: string) => void;
}

export default function DocxViewer({ bytes, zoom, pagesRef, onRenderError, onOpenLink }: Props) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const styleRef = useRef<HTMLDivElement | null>(null);
  // Drawn once for its bytes: another handler from the panel is no other document, and drawing again goes back to the top.
  const onRenderErrorRef = useRef(onRenderError);
  onRenderErrorRef.current = onRenderError;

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
      if (!cancelled) onRenderErrorRef.current(e instanceof Error ? e.message : String(e));
    });

    return () => {
      cancelled = true;
    };
  }, [bytes]);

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
    <div ref={pagesRef} className="comp-docs-docx-panel__viewer flex-1 overflow-auto" onClick={onLink} onAuxClick={onLink}>
      <div ref={styleRef} />
      <div ref={bodyRef} style={{ zoom }} />
    </div>
  );
}
