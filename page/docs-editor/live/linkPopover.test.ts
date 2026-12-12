import { describe, expect, it } from "vitest";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { linkAt, linkDestination } from "./linkPopover";

const state = (doc: string) => {
  const s = EditorState.create({ doc, extensions: markdown({ base: markdownLanguage }) });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
};

describe("linkAt", () => {
  it("finds an inline link from inside its text", () => {
    const s = state("See [the site](https://example.com) now");
    const link = linkAt(s, 7)!;
    expect(link.url).toBe("https://example.com");
    expect(s.sliceDoc(link.textFrom, link.textTo)).toBe("the site");
    expect(s.sliceDoc(link.from, link.to)).toBe("[the site](https://example.com)");
  });

  it("finds an empty address", () => {
    const s = state("[text]() end");
    const link = linkAt(s, 2)!;
    expect(link.url).toBe("");
    expect(link.urlFrom).toBe(7);
  });

  it("ignores plain text and callouts", () => {
    expect(linkAt(state("plain text"), 3)).toBeNull();
    expect(linkAt(state("> [!note] Title"), 4)).toBeNull();
  });

  it("wraps addresses with spaces", () => {
    expect(linkDestination("my file.md")).toBe("<my file.md>");
    expect(linkDestination("https://a.b/c")).toBe("https://a.b/c");
  });
});
