import { describe, expect, it } from "vitest";
import fixtures from "./protected-note.fixtures.json";
import { canonicalForCompare, findMarkdownWarning, firstChangedSourceLine, hasFrontmatter, isProtectedNote, warningBlockIndex } from "./protected-note";

// Each case: the file text, what the real editor reported for it after load, and whether the
// note must open protected. Real-loss classes protect; benign normalization alone must not.
describe("protected note detection (real editor outputs)", () => {
  for (const sample of fixtures.cases) {
    it(`${sample.protected ? "protects" : "keeps editable"}: ${sample.name}`, () => {
      expect(isProtectedNote(sample.raw, sample.normalized)).toBe(sample.protected);
    });
  }
});

describe("protected note detection (rules)", () => {
  it("does not treat currency as math", () => {
    expect(isProtectedNote("Price is $5 and $10 today.\n", "Price is $5 and $10 today.")).toBe(false);
  });

  it("names frontmatter explicitly, with CRLF and with a BOM", () => {
    expect(hasFrontmatter("---\ntitle: a\n---\nBody")).toBe(true);
    expect(hasFrontmatter("---\r\ntitle: a\r\n---\r\nBody")).toBe(true);
    expect(hasFrontmatter("\uFEFF---\ntitle: a\n---\n")).toBe(true);
    expect(hasFrontmatter("---\n---\nBody")).toBe(true);
    expect(hasFrontmatter("Text\n\n---\n\nMore")).toBe(false);
    expect(hasFrontmatter("--- not frontmatter\nBody")).toBe(false);
  });

  it("keeps code content exact, so a blank line added inside a fence is a difference", () => {
    expect(canonicalForCompare("```js\nconst x = 1;\n```")).not.toBe(canonicalForCompare("```js\nconst x = 1;\n\n```"));
    expect(canonicalForCompare("~~~js\nconst x = 1;\n~~~")).toBe(canonicalForCompare("```js\nconst x = 1;\n```"));
  });

  it("ignores line endings, trailing spaces and blank lines outside code", () => {
    expect(canonicalForCompare("a  \r\n\r\n\r\nb\r\n")).toBe(canonicalForCompare("a\nb"));
  });

  it("treats a changed list item, a lost checkbox or lost table alignment as a real difference", () => {
    expect(canonicalForCompare("- [x] done")).not.toBe(canonicalForCompare("- done"));
    expect(canonicalForCompare("| a |\n|:--|\n| 1 |")).not.toBe(canonicalForCompare("| a |\n| --- |\n| 1 |"));
  });

  it("does not turn snake_case words into emphasis", () => {
    expect(canonicalForCompare("a snake_case_name here")).toBe("a snake_case_name here");
  });
});

it("locates the first source difference after skipped lines and a setext heading", () => {
  const raw = "Title\r\n=====\r\n\r\nBody.\r\n\r\n<!-- keep me -->\r\n";
  expect(firstChangedSourceLine(raw, "# Title\n\nBody.")).toBe(6);
  expect(firstChangedSourceLine(raw, raw)).toBeNull();
});


describe("locating warnings in the formatted note", () => {
  it("points at changed visible text after YAML and unaffected blocks", () => {
    const before = "# Heading\r\n\r\nA paragraph.\r\n\r\n";
    const footnote = "A footnote[^note].";
    const normalized = "# Heading\n\nA paragraph.\n\nA footnote\\[^note\\].";
    const raw = "\uFEFF---\r\ntitle: Note\r\n---\r\n\r\n" + before + footnote;
    const warning = findMarkdownWarning(raw, normalized)!;
    expect(warning).toMatchObject({ sourceLine: 9, renderedRow: 2, sourceOnly: false });
    expect(warningBlockIndex(["# Heading", "A paragraph.", "A footnote\\[^note\\]."], warning)).toBe(2);
  });

  it("marks an omitted line before the unchanged block that follows it", () => {
    const raw = "Before\n\n<!-- source only -->\n\nAfter\n";
    const warning = findMarkdownWarning(raw, "Before\n\nAfter")!;
    expect(warning).toMatchObject({ sourceLine: 3, renderedRow: 1, sourceOnly: true });
    expect(warningBlockIndex(["Before", "After"], warning)).toBe(1);
    expect(warningBlockIndex(["Unrelated", "After"], warning)).toBeNull();
  });

  it("uses the end of the formatted note when the final block is omitted", () => {
    const warning = findMarkdownWarning("Before\n\n<!-- source only -->", "Before")!;
    expect(warning).toMatchObject({ sourceLine: 3, renderedRow: 1, sourceOnly: true });
    expect(warningBlockIndex(["Before"], warning)).toBe(1);
  });

  it("does not warn for frontmatter or benign formatting that Docs already preserves", () => {
    expect(findMarkdownWarning("---\ntitle: Safe\n---\n\nA _word_.\n", "A *word*.")).toBeNull();
  });
});

describe("literal Markdown in prose", () => {
  it("keeps the break and accepts equivalent spaces and literal tildes", () => {
    const raw = "\\\n&#x20;  \\- Known gaps: (\\~337k lines) at \\~/Dev/core";
    const saved = "\\\n\\- Known gaps: (\\~337k lines) at \\~/Dev/core";
    expect(findMarkdownWarning(raw, saved)).toBeNull();
    expect(findMarkdownWarning("A&#x20;B at ~/Dev/core", "A B at \\~/Dev/core")).toBeNull();
    expect(findMarkdownWarning(raw, saved.slice(2))?.sourceLine).toBe(1);
    expect(findMarkdownWarning(raw + "\n\n<!-- keep -->", saved)?.sourceLine).toBe(4);
  });

  it("still flags changed strike, list structure, destinations, math and code", () => {
    for (const [raw, saved] of [
      ["~gone~", "\\~gone\\~"],
      ["&#x20;  \\- text", "- text"],
      ["[x](a&#x20;b)", "[x](a b)"],
      ["$a&#32;b$", "$a b$"],
      ["\x60a&#32;b\x60", "\x60a b\x60"],
      ["~~~\nA&#32;B\n~~~", "~~~\nA B\n~~~"],
    ]) expect(findMarkdownWarning(raw, saved)).not.toBeNull();
  });
});
