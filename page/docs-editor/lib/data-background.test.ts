import { describe, expect, it } from "vitest";
import { dataBackgroundColor, parseDataBackground } from "./data-background";

describe("data background", () => {
  it("defaults to light/dark mode: white in light, black in dark", () => {
    expect(parseDataBackground(null)).toBe("mode");
    expect(parseDataBackground("junk")).toBe("mode");
    expect(dataBackgroundColor("mode", true)).toBe("#ffffff");
    expect(dataBackgroundColor("mode", false)).toBe("#000000");
  });
  it("theme keeps the theme background", () => {
    expect(parseDataBackground("theme")).toBe("theme");
    expect(dataBackgroundColor("theme", true)).toBeNull();
  });
});
