// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { livePreview, livePreviewHost } from "./livePreview";

function makeView(doc: string, onImageClick?: (image: { src: string; from: number; to: number; alt: string }) => void) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage }),
        livePreviewHost.of({ current: { onImageClick, resolveImageSrc: (src) => `resolved:${src}` } }),
        livePreview(),
      ],
    }),
    parent: host,
  });
  return { view, destroy: () => { view.destroy(); host.remove(); } };
}

describe("live preview image interaction", () => {
  it("renders the image without exposing its Markdown path and opens it on click", () => {
    const onImageClick = vi.fn();
    const src = "media/Screenshot%202026-12-15%20at%2010.29.15%E2%80%AFAM.png";
    const doc = `![](${src})`;
    const { view, destroy } = makeView(doc, onImageClick);
    try {
      const wrap = view.contentDOM.querySelector<HTMLElement>(".cm-rp-image")!;
      expect(wrap).toBeTruthy();
      expect(wrap.dataset.rpImageSrc).toBe(src);
      expect(wrap.querySelector("img")?.getAttribute("src")).toBe(`resolved:${src}`);
      expect(view.contentDOM.textContent).not.toContain("![](");
      wrap.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      expect(onImageClick).toHaveBeenCalledWith({ src, from: 0, to: doc.length, alt: "" });
    } finally {
      destroy();
    }
  });
});
