import { describe, expect, it } from "vitest";
import { documentName } from "./NewDocumentDialog";

describe("new file names", () => {
  it("adds the hidden extension of the chosen kind", () => {
    expect(documentName("Budget 2027", "CSV")).toBe("Budget 2027.csv");
    expect(documentName("Notes", "Markdown")).toBe("Notes.md");
    expect(documentName("Flow", "Canvas")).toBe("Flow.rpcanvas");
    expect(documentName("Plan.md", "Markdown")).toBe("Plan.md");
  });

  it("refuses invalid names", () => {
    expect(() => documentName("  ", "Markdown")).toThrow();
    expect(() => documentName("a/b", "CSV")).toThrow();
    expect(() => documentName(".hidden", "Canvas")).toThrow();
  });

  it("uses the one Docs file-name rule and names the refused character", () => {
    expect(() => documentName("a:b", "Markdown")).toThrow('":" can\'t be used in a title.');
    expect(() => documentName("Plan #1", "Markdown")).toThrow('"#" can\'t be used in a title.');
    expect(() => documentName("con", "CSV")).toThrow('"CON" is reserved. Choose another title.');
    expect(() => documentName("Notes.", "Markdown")).toThrow("Titles can't end with a dot or a space.");
    expect(() => documentName("   ", "Markdown")).toThrow("A title is required.");
  });
});
