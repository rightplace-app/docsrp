import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { htmlToMarkdown, normalizeHtml, type MarkdownEditorRef } from "@rightplace/markdown-editor";
import { warningBlockIndex, type MarkdownNoteWarning } from "../lib/protected-note.js";

type Editor = NonNullable<MarkdownEditorRef["editor"]>;

interface Props {
  editor: Editor;
  warning: MarkdownNoteWarning;
  unresolveImageSrc: (src: string) => string;
  onShowSource: () => void;
}

interface Placement {
  scroller: HTMLElement;
  left: number;
  top: number;
  width: number;
  height: number;
}

function findAnchor(editor: Editor, warning: MarkdownNoteWarning, unresolveImageSrc: Props["unresolveImageSrc"]) {
  const root = editor.view.dom;
  const template = root.ownerDocument.createElement("template");
  template.innerHTML = editor.getHTML();
  const blocks = Array.from(template.content.children);
  if (blocks.length !== editor.state.doc.childCount) return null;
  function* blockMarkdown() {
    for (const block of blocks) {
      block.querySelectorAll("img[src]").forEach((image) => {
        image.setAttribute("src", unresolveImageSrc(image.getAttribute("src") ?? ""));
      });
      yield htmlToMarkdown(normalizeHtml(block.outerHTML));
    }
  }
  const index = warningBlockIndex(blockMarkdown(), warning);
  if (index === null) return null;

  let anchor: HTMLElement | null = null;
  editor.state.doc.forEach((_node, offset, childIndex) => {
    if (childIndex !== Math.min(index, blocks.length - 1)) return;
    const element = editor.view.nodeDOM(offset);
    if (element instanceof HTMLElement) anchor = element;
  });
  return { anchor: anchor ?? root, after: index === blocks.length };
}

/** Draw beside the editor DOM so a warning can never become document content. */
export default function MarkdownWarningMarker({ editor, warning, unresolveImageSrc, onShowSource }: Props) {
  const [placement, setPlacement] = useState<Placement | null>(null);

  useLayoutEffect(() => {
    if (editor.isDestroyed) return;
    const root = editor.view.dom;
    const scroller = root.closest<HTMLElement>(".markdown-editor-content");
    const target = findAnchor(editor, warning, unresolveImageSrc);
    if (!scroller || !target) {
      setPlacement(null);
      return;
    }

    const measure = () => {
      const viewport = scroller.getBoundingClientRect();
      const rect = target.anchor.getBoundingClientRect();
      if (!target.anchor.isConnected || rect.width === 0 || rect.height === 0) {
        setPlacement(null);
        return;
      }
      const boundary = target.after ? rect.bottom : rect.top;
      const next = {
        scroller,
        left: rect.left - viewport.left + scroller.scrollLeft,
        top: boundary - viewport.top + scroller.scrollTop,
        width: rect.width,
        height: warning.sourceOnly || target.after ? 0 : rect.height,
      };
      setPlacement((current) => current?.scroller === scroller && current.left === next.left
        && current.top === next.top && current.width === next.width && current.height === next.height
        ? current : next);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(target.anchor);
    observer.observe(scroller);
    editor.on("update", measure);
    return () => {
      observer.disconnect();
      editor.off("update", measure);
    };
  }, [editor, warning, unresolveImageSrc]);

  const label = `Review source line ${warning.sourceLine}`;
  if (!placement) {
    return <button type="button" className="comp-docs-markdown-warning__fallback" onClick={onShowSource}>{label}</button>;
  }

  return createPortal(
    <div className="comp-docs-markdown-warning" data-source-line={warning.sourceLine}
      data-source-only={placement.height === 0 || undefined}
      style={{ left: placement.left, top: placement.top, width: placement.width, height: placement.height }}>
      <button type="button" className="comp-docs-markdown-warning__review" aria-label={label}
        title="Some Markdown formatting may be lost when editing. Review the source."
        onClick={onShowSource}>{label}</button>
    </div>,
    placement.scroller,
  );
}
