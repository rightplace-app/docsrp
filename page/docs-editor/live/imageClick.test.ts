// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { livePreview, livePreviewHost, selectedImageField } from "./livePreview";
import { deleteImageMarkdown, moveImageMarkdown } from "./LiveMarkdownEditor";

function makeView(doc: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage }),
        livePreviewHost.of({ current: { resolveImageSrc: (src) => `resolved:${src}` } }),
        livePreview(),
      ],
    }),
    parent: host,
  });
  return { view, destroy: () => { view.destroy(); host.remove(); } };
}

function selectImage(view: EditorView) {
  const wrap = view.contentDOM.querySelector<HTMLElement>(".cm-rp-image")!;
  wrap.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  return view.state.field(selectedImageField, false)!;
}

describe("live preview image interaction", () => {
  it("renders the image without its Markdown path and selects it with a border on click", () => {
    const src = "media/Screenshot%202026-12-15%20at%2010.29.15%E2%80%AFAM.png";
    const doc = `![](${src})`;
    const { view, destroy } = makeView(doc);
    try {
      const wrap = view.contentDOM.querySelector<HTMLElement>(".cm-rp-image")!;
      expect(wrap).toBeTruthy();
      expect(wrap.dataset.rpImageSrc).toBe(src);
      expect(wrap.querySelector("img")?.getAttribute("src")).toBe(`resolved:${src}`);
      expect(view.contentDOM.textContent).not.toContain("![](");
      wrap.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      expect(view.state.field(selectedImageField, false)).toEqual({ src, from: 0, to: doc.length, alt: "" });
      expect(view.contentDOM.querySelector(".cm-rp-image--selected")).toBeTruthy();
    } finally {
      destroy();
    }
  });

  it("moves and deletes the selected image in the Markdown", () => {
    const { view, destroy } = makeView("before\n![](media/a.png)\nafter");
    try {
      const image = selectImage(view);
      expect(moveImageMarkdown(view, image, view.state.doc.length)).toBe(true);
      expect(view.state.sliceDoc()).toBe("before\nafter\n![](media/a.png)");

      const moved = selectImage(view);
      expect(deleteImageMarkdown(view, moved)).toBe(true);
      expect(view.state.sliceDoc()).toBe("before\nafter");
      expect(view.state.field(selectedImageField, false)).toBeNull();
    } finally {
      destroy();
    }
  });
});
