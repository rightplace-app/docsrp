import { describe, expect, it } from "vitest";
import { matchLayout } from "./layout";
import { afterEdit, afterSave, loadedGuard, textToSave } from "./save-guard";

// The visual editor writes LF line endings, no BOM and no final newline. A visual save writes the note
// back in the layout the file already had, so an edit does not rewrite every line ending.
describe("matchLayout", () => {
  it("keeps LF and a single final newline", () => {
    expect(matchLayout("one\n\ntwo", "old one\n\nold two\n")).toBe("one\n\ntwo\n");
  });
  it("keeps a note without a final newline without one", () => {
    expect(matchLayout("one\n\ntwo", "old one\n\nold two")).toBe("one\n\ntwo");
  });
  it("keeps several final newlines exactly", () => {
    expect(matchLayout("one", "old\n\n")).toBe("one\n\n");
  });
  it("writes CRLF line endings, including the final one, when the file used CRLF", () => {
    expect(matchLayout("one\n\ntwo", "old\r\n\r\nold two\r\n")).toBe("one\r\n\r\ntwo\r\n");
  });
  it("follows the majority line ending of a mixed file, LF on a tie", () => {
    expect(matchLayout("a\nb\nc", "x\r\ny\r\nz\n")).toBe("a\r\nb\r\nc\n");
    expect(matchLayout("a\nb", "x\r\ny\nz")).toBe("a\nb");
  });
  it("keeps a BOM and does not duplicate one", () => {
    expect(matchLayout("one", "\uFEFFold\n")).toBe("\uFEFFone\n");
    expect(matchLayout("\uFEFFone", "\uFEFFold\n")).toBe("\uFEFFone\n");
  });
  it("does not add anything to a file that had none", () => {
    expect(matchLayout("one", "old")).toBe("one");
  });
  it("leaves empty text with the file's final newline and does not throw on empty references", () => {
    expect(matchLayout("", "")).toBe("");
    expect(matchLayout("", "old\n")).toBe("\n");
  });
});

describe("the save guard writes the layout of the file", () => {
  it("writes a CRLF note with CRLF after a visual edit, frontmatter kept as it was", () => {
    const prefix = "---\r\ntitle: a\r\n---\r\n\r\n";
    const raw = `${prefix}Body one.\r\n\r\nBody two.\r\n`;
    const guard = loadedGuard(raw, "Body one.\n\nBody two.");
    const edited = afterEdit(guard, "Body one.\n\nBody two. EDITED", "editor", null, prefix);
    expect(edited.dirty).toBe(true);
    expect(textToSave(edited.guard)).toBe(`${prefix}Body one.\r\n\r\nBody two. EDITED\r\n`);
  });
  it("keeps a missing final newline missing and a present one present", () => {
    const without = afterEdit(loadedGuard("a\n\nb", "a\n\nb"), "a\n\nb!", "editor", null);
    expect(textToSave(without.guard)).toBe("a\n\nb!");
    const withNl = afterEdit(loadedGuard("a\n\nb\n", "a\n\nb"), "a\n\nb!", "editor", null);
    expect(textToSave(withNl.guard)).toBe("a\n\nb!\n");
  });
  it("keeps a BOM when the note had one and no frontmatter", () => {
    const edited = afterEdit(loadedGuard("\uFEFFa\n", "a"), "a!", "editor", null);
    expect(textToSave(edited.guard)).toBe("\uFEFFa!\n");
  });
  it("is unchanged for an unedited note: nothing is written", () => {
    const guard = loadedGuard("a\r\n\r\nb\r\n", "a\n\nb");
    expect(textToSave(guard)).toBeNull();
    expect(afterEdit(guard, "a\n\nb", "editor", null).dirty).toBe(false);
  });
  it("writes Source panel text exactly as typed, whatever its line endings", () => {
    const edited = afterEdit(loadedGuard("a\r\nb\r\n", "a\n\nb"), "a\nb \r\nc", "source", "x");
    expect(textToSave(edited.guard)).toBe("a\nb \r\nc");
  });
  it("uses what was written as the layout reference for the next edit", () => {
    const first = afterEdit(loadedGuard("a\r\nb\r\n", "a\nb"), "a\nb1", "editor", null);
    const text = textToSave(first.guard)!;
    const saved = afterSave(first.guard, text, "a\nb1");
    const second = afterEdit(saved.guard, "a\nb12", "editor", null);
    expect(textToSave(second.guard)).toBe("a\r\nb12\r\n");
  });
});
