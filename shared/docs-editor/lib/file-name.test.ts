import { describe, expect, it } from "vitest";
import vectors from "./file-name-vectors.json";
import portableTable from "./portable-names.json";
import portableSource from "./portable-names.source.json";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  FileNameError,
  checkEntryName,
  freePortableName,
  isPortableName,
  numberedName,
  portableName,
  cleanPastedTitle,
  collisionKey,
  isRefusedTitleChar,
  nameKind,
  nameProblemMessage,
  pathTooLong,
  type NameKind,
} from "./file-name";

interface Vector {
  name: string;
  kind: NameKind;
  ok?: true;
  code?: string;
  char?: string;
}

describe("file-name rule: the vectors shared with the Rust engine (methods-rs/src/file_name.rs)", () => {
  for (const v of vectors.cases as Vector[]) {
    const label = JSON.stringify(v.name.length > 40 ? `${v.name.slice(0, 12)}…(${v.name.length} chars)` : v.name);
    it(`${v.kind} ${label} → ${v.ok ? "ok" : v.code}`, () => {
      const problem = checkEntryName(v.name, v.kind);
      if (v.ok) {
        expect(problem).toBeNull();
      } else {
        expect(problem?.code).toBe(v.code);
        if (v.char !== undefined) expect(problem?.char).toBe(v.char);
      }
    });
  }
});

describe("file-name helpers", () => {
  it("derives the kind from the name", () => {
    expect(nameKind("A.md", false)).toBe("markdown");
    expect(nameKind("A.CSV", false)).toBe("sheet");
    expect(nameKind("A.rpcanvas", false)).toBe("canvas");
    expect(nameKind("A.png", false)).toBe("other");
    expect(nameKind("A.md", true)).toBe("folder");
  });

  it("uses the short B wording and names the refused character", () => {
    expect(nameProblemMessage({ code: "forbidden_char", char: ":" })).toBe('":" can\'t be used in a title.');
    expect(nameProblemMessage({ code: "forbidden_char", char: "\u0007" })).toBe("That character can't be used in a title.");
    expect(nameProblemMessage({ code: "link_char", char: "#" }, "name")).toBe('"#" can\'t be used in a name.');
    expect(nameProblemMessage({ code: "reserved", char: "CON" })).toBe('"CON" is reserved. Choose another title.');
    expect(nameProblemMessage({ code: "empty" })).toBe("A title is required.");
    expect(nameProblemMessage({ code: "too_long" })).toBe("Title is too long.");
    expect(new FileNameError({ code: "leading_dot" }).message).toBe("Titles can't start with a dot.");
  });

  it("collides names after NFC and case folding", () => {
    expect(collisionKey("Café.md")).toBe(collisionKey("café.MD"));
    expect(collisionKey("Notes.md")).not.toBe(collisionKey("Note.md"));
  });

  it("removes refused characters from pasted text and says so", () => {
    expect(cleanPastedTitle("a:b#c")).toEqual({ clean: "abc", removed: true });
    expect(cleanPastedTitle("plain title")).toEqual({ clean: "plain title", removed: false });
    expect(cleanPastedTitle("two\nlines")).toEqual({ clean: "two lines", removed: false });
    expect(isRefusedTitleChar(":")).toBe(true);
    expect(isRefusedTitleChar("[")).toBe(true);
    expect(isRefusedTitleChar("é")).toBe(false);
  });

  it("limits the absolute path to 259 characters", () => {
    expect(pathTooLong("/" + "a".repeat(258))).toBe(false);
    expect(pathTooLong("/" + "a".repeat(259))).toBe(true);
  });
});

describe("portable names: the 0Sync table (portable-names.json), the same cases the Mirror runs", () => {
  for (const { in: input, out } of portableTable.component_cases as { in: string; out: string }[]) {
    const label = JSON.stringify(input.length > 30 ? `${input.slice(0, 12)}…(${input.length})` : input);
    it(`${label} → portable form`, () => {
      expect(portableName(input)).toBe(out);
      expect(portableName(out)).toBe(out);
    });
  }
  for (const { name, n, out } of portableTable.numbered_cases as { name: string; n: number; out: string }[]) {
    it(`numbered ${JSON.stringify(name.slice(0, 12))} (${n})`, () => expect(numberedName(name, n)).toBe(out));
  }

  it("matches the source table in the sibling rightplace-project checkout (drift)", () => {
    const source = fileURLToPath(new URL(`../../../../../rightplace-project/${portableSource.path}`, import.meta.url));
    if (!existsSync(source)) return;
    const copy = readFileSync(fileURLToPath(new URL("./portable-names.json", import.meta.url)), "utf8");
    expect(readFileSync(source, "utf8")).toBe(copy);
  });

  it("takes the first free lower-cased name", () => {
    expect(freePortableName("Budget: 2026?.md", ["budget_ 2026_.MD"])).toBe("Budget_ 2026_ (2).md");
    expect(freePortableName("a:b.md", ["A_B.md", "a_b (2).md"])).toBe("a_b (3).md");
    expect(freePortableName("Plan.md", [])).toBe("Plan.md");
    expect(isPortableName("notes [draft].md")).toBe(true);
  });

  it("replaces text that cannot be read as a name", () => {
    expect(portableName("a\uD800b.md")).toBe("a_b.md");
  });
});
