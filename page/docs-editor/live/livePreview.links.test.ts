// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { livePreview } from "./livePreview";

function makeView(doc: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), livePreview()] }),
    parent: host,
  });
  return { view, destroy: () => { view.destroy(); host.remove(); } };
}

describe("live preview links", () => {
  it("keeps a bare [text] as ordinary editable text", () => {
    const { view, destroy } = makeView("before [설계] after");
    try {
      expect(view.contentDOM.textContent).toContain("[설계]");
      expect(view.contentDOM.querySelector(".cm-rp-link")).toBeNull();
      expect(view.contentDOM.querySelector(".cm-rp-nolink")).toBeTruthy();
    } finally {
      destroy();
    }
  });

  it("still renders an inline [text](url) link created by the UI", () => {
    const { view, destroy } = makeView("go [the site](https://example.com) now");
    try {
      const link = view.contentDOM.querySelector<HTMLElement>(".cm-rp-link");
      expect(link?.textContent).toBe("the site");
      expect(link?.dataset.href).toBe("https://example.com");
      expect(view.contentDOM.textContent).not.toContain("https://example.com");
    } finally {
      destroy();
    }
  });
});
