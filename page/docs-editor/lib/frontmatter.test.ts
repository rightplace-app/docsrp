import { describe, expect, it } from "vitest";
import { splitFrontmatter } from "./frontmatter";

const SAMPLES = [
  "---\ntitle: a\n---\n\nBody\n",
  "---\n---\nBody",
  "---\n# comment\ndesc: |\n  line1\n  line2\n---\nBody",
  "---\r\nt: a\r\n---\r\n\r\nBody",
  "\uFEFF---\nt: a\n---\nBody",
  "---\nt: a\n---",
  "---\nt: a\n---\n",
  "---\nt: a\n...\nBody",
  "---\n---\n  \n\nBody",
  "---\nt: a\n---\n---\nBody",
  "Text\n---\nx\n---\n",
  "--- x\nBody",
  "---\nunclosed\nBody",
  "----\nx\n----\nBody",
  "---\n\nSome text\n\n---\n\nMore",
  "",
  "plain",
];

describe("splitFrontmatter", () => {
  it("always splits without losing a byte", () => {
    for (const text of SAMPLES) {
      const { prefix, body } = splitFrontmatter(text);
      expect(prefix + body).toBe(text);
    }
  });

  it("keeps the block, its line ending and the blank lines after it in the prefix", () => {
    expect(splitFrontmatter("---\ntitle: a\n---\n\nBody\n")).toEqual({ prefix: "---\ntitle: a\n---\n\n", body: "Body\n" });
    expect(splitFrontmatter("---\r\nt: a\r\n---\r\n\r\nBody")).toEqual({ prefix: "---\r\nt: a\r\n---\r\n\r\n", body: "Body" });
    expect(splitFrontmatter("---\n---\n  \n\nBody")).toEqual({ prefix: "---\n---\n  \n\n", body: "Body" });
  });

  it("accepts an empty block, comments and multi-line strings, and the three-dot closer", () => {
    expect(splitFrontmatter("---\n---\nBody")).toEqual({ prefix: "---\n---\n", body: "Body" });
    const multi = "---\n# comment\ndesc: |\n  line1\n  line2\n---\nBody";
    expect(splitFrontmatter(multi).body).toBe("Body");
    expect(splitFrontmatter("---\nt: a\n...\nBody").body).toBe("Body");
  });

  it("handles a BOM and a note that is only frontmatter", () => {
    expect(splitFrontmatter("\uFEFF# Heading")).toEqual({ prefix: "\uFEFF", body: "# Heading" });
    expect(splitFrontmatter("\uFEFF---\nt: a\n---\nBody")).toEqual({ prefix: "\uFEFF---\nt: a\n---\n", body: "Body" });
    expect(splitFrontmatter("---\nt: a\n---")).toEqual({ prefix: "---\nt: a\n---", body: "" });
    expect(splitFrontmatter("---\nt: a\n---\n")).toEqual({ prefix: "---\nt: a\n---\n", body: "" });
  });

  it("leaves a horizontal rule right after the block in the body", () => {
    expect(splitFrontmatter("---\nt: a\n---\n---\nBody")).toEqual({ prefix: "---\nt: a\n---\n", body: "---\nBody" });
  });

  it("does not treat other text as frontmatter", () => {
    for (const text of ["Text\n---\nx\n---\n", "--- x\nBody", "---\nunclosed\nBody", "----\nx\n----\nBody", "---\n\nSome text\n\n---\n\nMore", "", "plain"]) {
      expect(splitFrontmatter(text)).toEqual({ prefix: "", body: text });
    }
  });
});
