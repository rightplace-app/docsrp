import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { scanBlocks } from "./blocks";

const src = (s: string, b: { from: number; to: number }) => s.slice(b.from, b.to);

describe("scanBlocks", () => {
  it("splits headings, paragraphs, lists, fences and rules", () => {
    const md = [
      "# Title",
      "First line",
      "second line",
      "",
      "- a",
      "- b",
      "",
      "```mermaid",
      "graph TD",
      "",
      "A-->B",
      "```",
      "---",
      "> quote",
      "",
      "Setext",
      "===",
      "| a | b |",
    ].join("\n");
    const blocks = scanBlocks(Text.of(md.split("\n")));
    expect(blocks.map((b) => [b.type, src(md, b)])).toEqual([
      ["heading", "# Title"],
      ["paragraph", "First line\nsecond line"],
      ["bulletList", "- a\n- b"],
      ["codeBlock", "```mermaid\ngraph TD\n\nA-->B\n```"],
      ["horizontalRule", "---"],
      ["blockquote", "> quote"],
      ["heading", "Setext\n==="],
      ["table", "| a | b |"],
    ]);
    expect(blocks[0].level).toBe(1);
    expect(blocks[3].language).toBe("mermaid");
    expect(blocks[6].level).toBe(1);
  });

  it("keeps an unclosed fence open to the end", () => {
    const md = "Intro\n\n~~~\ncode\n\nmore";
    const blocks = scanBlocks(md);
    expect(blocks.map((b) => src(md, b))).toEqual(["Intro", "~~~\ncode\n\nmore"]);
  });

  it("reads a string with CRLF line ends at the same offsets", () => {
    const md = "A\r\n\r\nB";
    expect(scanBlocks(md)).toEqual([
      { from: 0, to: 2, type: "paragraph" },
      { from: 5, to: 6, type: "paragraph" },
    ]);
  });
});
