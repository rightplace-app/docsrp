import { describe, expect, it } from "vitest";
import { KIND_ICONS, SOURCE_FILE_EXTENSIONS, displayName, docsKind, docsRelativePath, isHiddenDocsEntry, sourceFileLanguage } from "./docs-nav";

describe("docs navigation rules", () => {
  it("hides sync scratch names and dot-folders, keeps conflict copies", () => {
    expect(isHiddenDocsEntry(".zerosync-stage-1a2b.csv", "file")).toBe(true);
    expect(isHiddenDocsEntry(".Docs.zerosync-mirror-state", "folder")).toBe(true);
    expect(isHiddenDocsEntry(".git", "folder")).toBe(true);
    expect(isHiddenDocsEntry("Plan (conflict).md", "file")).toBe(false);
    expect(isHiddenDocsEntry("Plan (conflict 2).md", "file")).toBe(false);
    expect(isHiddenDocsEntry("Notes", "folder")).toBe(false);
  });

  it("names the three Docs kinds without their extension and keeps others", () => {
    expect(displayName("Budget.csv", "file")).toBe("Budget");
    expect(displayName("Budget.md", "file")).toBe("Budget");
    expect(displayName("Flow.rpcanvas", "file")).toBe("Flow");
    expect(displayName("v1.2 notes.md", "file")).toBe("v1.2 notes");
    expect(displayName("Report.pdf", "file")).toBe("Report.pdf");
    expect(displayName("Archive.v2", "folder")).toBe("Archive.v2");
  });

  it("classifies kinds by extension, canvas packages even as folders", () => {
    expect(docsKind("Flow.rpcanvas", "folder")).toBe("canvas");
    expect(docsKind("Budget.CSV", "file")).toBe("sheet");
    expect(docsKind("Readme.md", "file")).toBe("markdown");
    expect(docsKind("Planning", "folder")).toBe("folder");
    expect(docsKind("Report.pdf", "file")).toBe("other");
  });

  it("keeps source extensions visible and distinguishes the icons", () => {
    expect(SOURCE_FILE_EXTENSIONS).toEqual([".css", ".js"]);
    expect(docsKind("theme.CSS", "file")).toBe("css");
    expect(docsKind("main.JS", "file")).toBe("javascript");
    expect(docsKind("folder.css", "folder")).toBe("folder");
    expect(sourceFileLanguage("/docs/theme.css.bak")).toBeUndefined();
    expect(displayName("theme.CSS", "file")).toBe("theme.CSS");
    expect(displayName("main.JS", "file")).toBe("main.JS");
    expect(KIND_ICONS.css).not.toBe(KIND_ICONS.javascript);
  });

  it("gives the Docs-root-relative path with extension", () => {
    expect(docsRelativePath("/u/p/rightplace/docs/notes/plan.md", "/u/p/rightplace/docs")).toBe("notes/plan.md");
    expect(docsRelativePath("/u/p/rightplace/docs/Budget.csv", "/u/p/rightplace/docs/")).toBe("Budget.csv");
    expect(docsRelativePath("C:\\d\\docs\\a\\Flow.rpcanvas", "C:\\d\\docs")).toBe("a/Flow.rpcanvas");
  });
});

import { renamedEntryName } from "./docs-nav";

describe("rename keeps the hidden extension (owner rule 2026-11-25)", () => {
  it.each([
    ["Plan.md", "Roadmap", "Roadmap.md"],
    ["Plan.md", "Roadmap.md", "Roadmap.md"],
    ["Plan.md", "Roadmap.MD", "Roadmap.md"],
    ["Plan.md", "report.v2", "report.v2.md"],
    ["Plan.md", "notes.csv", "notes.csv.md"],
    ["Budget.csv", "Budget 2027", "Budget 2027.csv"],
    ["Budget.csv", "Budget.csv", "Budget.csv"],
    ["Budget.csv", "q1.md", "q1.md.csv"],
    ["Flow.rpcanvas", "Launch", "Launch.rpcanvas"],
    ["Flow.rpcanvas", "Launch.rpcanvas", "Launch.rpcanvas"],
  ])("%s renamed to %s gives %s", (original, typed, expected) => {
    expect(renamedEntryName(original, typed, "file")).toBe(expected);
  });

  it("folders keep the name as typed, dots included", () => {
    expect(renamedEntryName("Drafts", "v1.2 drafts", "folder")).toBe("v1.2 drafts");
    expect(renamedEntryName("Drafts", "archive.md", "folder")).toBe("archive.md");
  });

  it("files whose extension is shown keep the old rule", () => {
    expect(renamedEntryName("scan.pdf", "contract", "file")).toBe("contract.pdf");
    expect(renamedEntryName("page.html", "index.htm", "file")).toBe("index.html");
  });

  it("refuses with the one Docs file-name rule and its wording", () => {
    expect(() => renamedEntryName("Plan.md", "a:b", "file")).toThrow('":" can\'t be used in a title.');
    expect(() => renamedEntryName("Plan.md", "a#b", "file")).toThrow('"#" can\'t be used in a title.');
    expect(() => renamedEntryName("Plan.md", "CON", "file")).toThrow('"CON" is reserved. Choose another title.');
    expect(() => renamedEntryName("Plan.md", "", "file")).toThrow("A title is required.");
    // Only notes, sheets and canvases lose [ ] # ^ and a leading dot; other files and folders keep them.
    expect(renamedEntryName("photo.png", "shot #1", "file")).toBe("shot #1.png");
    expect(renamedEntryName("Drafts", "Notes [old]", "folder")).toBe("Notes [old]");
    expect(() => renamedEntryName("Drafts", "bad:name", "folder")).toThrow('":" can\'t be used in a name.');
  });

  it("never produces an empty or invalid name", () => {
    for (const typed of ["", "   ", ".md", " .md", "a/b", "..", "name."]) {
      expect(() => renamedEntryName("Plan.md", typed, "file")).toThrow();
    }
  });
});


describe("write temporaries stay out of the tree", () => {
  it.each([".1b2c.rightplace-part-Budget.csv", ".tmpA1b2C3", ".Budget.csv.rightplace-part-x"])("%s is hidden", (name) => {
    expect(isHiddenDocsEntry(name, "file")).toBe(true);
  });
  it("ordinary files stay visible", () => {
    expect(isHiddenDocsEntry("Budget.csv", "file")).toBe(false);
    expect(isHiddenDocsEntry("tmp notes.md", "file")).toBe(false);
  });
});

describe("renamedEntryName composes a typed name (P2-B)", () => {
  it("turns a decomposed accent into its composed form", () => {
    expect(renamedEntryName("Old.md", "Cafe\u0301", "file")).toBe("Caf\u00e9.md");
    expect(renamedEntryName("Old", "Cafe\u0301", "folder")).toBe("Caf\u00e9");
  });
  it("still refuses what the rule refused", () => {
    expect(() => renamedEntryName("Old.md", "a:b", "file")).toThrow();
  });
});
