import { describe, expect, it } from "vitest";
import { editorBackgroundColor, parseEditorBackground } from "./editor-background";

describe("editor background", () => {
  it("defaults to light/dark mode: white in light, black in dark", () => {
    expect(parseEditorBackground(null)).toBe("mode");
    expect(parseEditorBackground("junk")).toBe("mode");
    expect(editorBackgroundColor("mode", true)).toBe("#ffffff");
    expect(editorBackgroundColor("mode", false)).toBe("#000000");
  });
  it("theme keeps the theme background", () => {
    expect(parseEditorBackground("theme")).toBe("theme");
    expect(editorBackgroundColor("theme", true)).toBeNull();
  });
});
