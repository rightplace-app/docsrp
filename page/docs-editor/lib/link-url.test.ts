// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { escapeLinkText, insertUrlLink, normalizeLinkUrl } from "./link-url";

function makeView(doc: string, anchor: number, head = anchor) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [markdown({ base: markdownLanguage })],
    }),
    parent: host,
  });
  return { view, destroy: () => { view.destroy(); host.remove(); } };
}

describe("URL links", () => {
  it("normalizes addresses for the URL dialog", () => {
    expect(normalizeLinkUrl("example.com/a")).toBe("https://example.com/a");
    expect(normalizeLinkUrl("example")).toBe("https://example");
    expect(normalizeLinkUrl("localhost:3000")).toBe("https://localhost:3000");
    expect(normalizeLinkUrl("https://example.com/a b")).toBe("https://example.com/a b");
    expect(normalizeLinkUrl("mailto:hi@example.com")).toBe("mailto:hi@example.com");
    expect(normalizeLinkUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeLinkUrl("not a url")).toBeNull();
    expect(normalizeLinkUrl("  ")).toBeNull();
  });

  it("escapes brackets and line breaks in link text", () => {
    expect(escapeLinkText("  [설계]\n문서  ")).toBe("\\[설계\\] 문서");
  });

  it("replaces the selected text with an inline Markdown link", () => {
    const doc = "see docs here";
    const { view, destroy } = makeView(doc, 4, 8);
    try {
      expect(insertUrlLink(view, 4, 8, "example.com/docs")).toBe(true);
      expect(view.state.sliceDoc()).toBe("see [docs](https://example.com/docs) here");
    } finally {
      destroy();
    }
  });

  it("updates the address of an existing inline link instead of nesting brackets", () => {
    const doc = "see [docs](https://old.example) here";
    const { view, destroy } = makeView(doc, 5, 9);
    try {
      expect(insertUrlLink(view, 5, 9, "https://new.example")).toBe(true);
      expect(view.state.sliceDoc()).toBe("see [docs](https://new.example) here");
    } finally {
      destroy();
    }
  });
});
