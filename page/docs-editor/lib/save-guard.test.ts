import { describe, expect, it } from "vitest";
import { afterEdit, afterSave, loadedGuard, textToSave } from "./save-guard";

// A note the editor cannot round-trip: the visual editor's normalized text differs from the file.
const RAW = "---\ntitle: Plan\n---\n\nBody.\n";
const NORMALIZED = "---\n\n## title: Plan\n\nBody.";

describe("save guard", () => {
  it("never writes a note the user did not edit, even when normalizing changes its text", () => {
    const guard = loadedGuard(RAW, NORMALIZED);
    expect(textToSave(guard)).toBeNull();
    // An editor update that leaves the normalized text unchanged is not an edit.
    const same = afterEdit(guard, NORMALIZED, "editor", NORMALIZED);
    expect(same.dirty).toBe(false);
    expect(textToSave(same.guard)).toBeNull();
  });

  it("writes the visual editor text after a real visual edit", () => {
    const edited = afterEdit(loadedGuard(RAW, NORMALIZED), "---\n\n## title: Plan\n\nBody edited.", "editor", null);
    expect(edited.dirty).toBe(true);
    // The file ended with a newline, so the written text does too (the editor itself writes none).
    expect(textToSave(edited.guard)).toBe("---\n\n## title: Plan\n\nBody edited.\n");
  });

  it("after a save the saved text becomes the baseline and nothing is pending", () => {
    const edited = afterEdit(loadedGuard(RAW, NORMALIZED), "---\n\n## title: Plan\n\nBody edited.", "editor", null);
    const text = textToSave(edited.guard)!;
    const saved = afterSave(edited.guard, text, "---\n\n## title: Plan\n\nBody edited.");
    expect(saved.dirty).toBe(false);
    expect(textToSave(saved.guard)).toBeNull();
    // Reverting to the first normalized text is a new edit relative to what was saved.
    const reverted = afterEdit(saved.guard, NORMALIZED, "editor", null);
    expect(reverted.dirty).toBe(true);
  });

  it("keeps a newer edit pending when the user typed while a save was in flight", () => {
    const first = afterEdit(loadedGuard("a\n", "a"), "ab", "editor", null);
    const second = afterEdit(first.guard, "abc", "editor", null);
    const saved = afterSave(second.guard, "ab\n", "abc");
    expect(saved.dirty).toBe(true);
    expect(textToSave(saved.guard)).toBe("abc\n");
  });

  it("drops the pending text when the user reverts to the loaded state before saving", () => {
    const guard = loadedGuard(RAW, NORMALIZED);
    const edited = afterEdit(guard, "something else", "editor", null);
    const reverted = afterEdit(edited.guard, NORMALIZED, "editor", null);
    expect(reverted.dirty).toBe(false);
    expect(textToSave(reverted.guard)).toBeNull();
  });

  it("writes source-panel text verbatim, and a source save does not leave the note dirty", () => {
    const sourceEdit = "---\ntitle: Plan\n---\n\nBody changed in source.\n";
    const edited = afterEdit(loadedGuard(RAW, NORMALIZED), sourceEdit, "source", "---\n\n## title: Plan\n\nBody changed in source.");
    expect(edited.dirty).toBe(true);
    expect(textToSave(edited.guard)).toBe(sourceEdit);
    // The visual editor re-rendered from the source and normalizes differently: that is not an edit.
    const saved = afterSave(edited.guard, sourceEdit, "---\n\n## title: Plan\n\nBody changed in source.");
    expect(saved.dirty).toBe(false);
    expect(textToSave(saved.guard)).toBeNull();
  });

  it("treats a source edit back to the saved text as not dirty", () => {
    const edited = afterEdit(loadedGuard(RAW, NORMALIZED), "x", "source", NORMALIZED);
    const back = afterEdit(edited.guard, RAW, "source", NORMALIZED);
    expect(back.dirty).toBe(false);
    expect(textToSave(back.guard)).toBeNull();
  });

  it("falls back to the saved text when no normalized baseline could be captured", () => {
    const guard = loadedGuard("a\n", null);
    expect(afterEdit(guard, "a\n", "editor", null).dirty).toBe(false);
    expect(afterEdit(guard, "b\n", "editor", null).dirty).toBe(true);
  });

  it("writes the frontmatter prefix in front of an edited body, byte for byte", () => {
    const raw = "---\r\ntitle: a\r\n---\r\n\r\nBody\n";
    const prefix = "---\r\ntitle: a\r\n---\r\n\r\n";
    const guard = loadedGuard(raw, "Body");
    // Unedited: the editor reports the same body, nothing to write.
    expect(afterEdit(guard, "Body", "editor", null, prefix).dirty).toBe(false);
    const edited = afterEdit(guard, "Body changed", "editor", null, prefix);
    expect(edited.dirty).toBe(true);
    expect(textToSave(edited.guard)).toBe(prefix + "Body changed\n");
    // The written text is the new baseline for the next comparison.
    const saved = afterSave(edited.guard, prefix + "Body changed\n", "Body changed");
    expect(saved.dirty).toBe(false);
    expect(textToSave(saved.guard)).toBeNull();
  });
});

describe("live editor text (origin text)", () => {
  it("writes the file text verbatim, CRLF and trailing blank lines included", () => {
    const file = "# Title\r\n\r\nBody\r\n\r\n\r\n";
    const guard = loadedGuard(file, file);
    const same = afterEdit(guard, file, "text", null);
    expect(same.dirty).toBe(false);
    expect(textToSave(same.guard)).toBeNull();
    const edited = afterEdit(guard, file + "more", "text", null);
    expect(edited.dirty).toBe(true);
    expect(textToSave(edited.guard)).toBe(file + "more");
    const saved = afterSave(edited.guard, file + "more", null);
    expect(saved.dirty).toBe(false);
  });
});
