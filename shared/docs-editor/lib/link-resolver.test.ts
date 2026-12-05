import { describe, expect, it } from "vitest";
import vectors from "./link-resolve-vectors.json";
import { rankLinkTargets, resolveLink, type NoteRef } from "./link-resolver";

const note = (rel: string): NoteRef => {
  const name = rel.split("/").pop()!.replace(/\.md$/i, "");
  return { rel, name, folder: rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "" };
};
const notes = ["Home.md", "Plan.md", "Notes/Idea.md", "Notes/Plan.md", "Archive/2025/Plan.md", "Archive/Old/Idea.md", "Roadmap.md", "Notes/Roadmap draft.md"].map(note);

describe("resolveLink", () => {
  it("an exact path wins, with or without .md, in any case", () => {
    expect(resolveLink("Notes/Plan", notes)).toEqual({ kind: "exact", note: notes[3] });
    expect(resolveLink("notes/plan.md", notes)).toEqual({ kind: "exact", note: notes[3] });
    expect(resolveLink("Archive\\2025\\Plan", notes)).toEqual({ kind: "exact", note: notes[4] });
  });

  it("a unique name resolves anywhere in the folder", () => {
    // A root note's path IS its name; a note in a folder is found by its name alone.
    expect(resolveLink("home", notes)).toEqual({ kind: "exact", note: notes[0] });
    expect(resolveLink("Roadmap draft", notes)).toEqual({ kind: "unique", note: notes[7] });
  });

  it("the name shared by several notes goes to the shortest path; a tie is ambiguous", () => {
    expect(resolveLink("Plan", notes)).toEqual({ kind: "exact", note: notes[1] });
    expect(resolveLink("Idea", notes)).toEqual({ kind: "shortest", note: notes[2] });
    const tied = ["A/Same.md", "B/Same.md"].map(note);
    expect(resolveLink("Same", tied)).toEqual({ kind: "ambiguous", candidates: tied });
  });

  it("a partial path matches by suffix; nothing matches nothing", () => {
    expect(resolveLink("2025/Plan", notes)).toEqual({ kind: "unique", note: notes[4] });
    expect(resolveLink("Old/Idea", notes)).toEqual({ kind: "unique", note: notes[5] });
    expect(resolveLink("Missing", notes)).toEqual({ kind: "none" });
    expect(resolveLink("  ", notes)).toEqual({ kind: "none" });
  });

  it("matches across Unicode normalization forms", () => {
    const decomposed = "cafe\u0301";
    expect(resolveLink(decomposed, [note("Caf\u00e9.md")]).kind).toBe("exact");
    expect(resolveLink(decomposed, [note("Notes/Caf\u00e9.md")]).kind).toBe("unique");
  });
});

describe("rankLinkTargets", () => {
  it("ranks exact, prefix, word, substring, then fuzzy matches", () => {
    const list = ["Zeta Plan.md", "Plan.md", "Planning.md", "Explain.md", "P l a n.md"].map(note);
    expect(rankLinkTargets("plan", list).map((i) => i.label).slice(0, 4)).toEqual(["Plan", "Planning", "Zeta Plan", "Explain"]);
    expect(rankLinkTargets("rdm", [note("Readme.md"), note("Other.md")]).map((i) => i.label)[0]).toBe("Readme");
  });

  it("writes a shared name with its path so the link is unambiguous", () => {
    const items = rankLinkTargets("plan", notes);
    expect(items.filter((i) => i.label === "Plan").map((i) => i.target)).toEqual(["Plan", "Notes/Plan", "Archive/2025/Plan"]);
    expect(rankLinkTargets("roadmap", notes).find((i) => i.label === "Roadmap")?.target).toBe("Roadmap");
  });

  it("offers Create note last, only for a new valid title", () => {
    const items = rankLinkTargets("Brand new", notes);
    expect(items.at(-1)).toMatchObject({ create: true, target: "Brand new", label: 'Create note "Brand new"' });
    expect(rankLinkTargets("Plan", notes).some((i) => i.create)).toBe(false);
    expect(rankLinkTargets("a:b", notes).some((i) => i.create)).toBe(false);
    expect(rankLinkTargets("CON", notes).some((i) => i.create)).toBe(false);
    expect(rankLinkTargets("", notes).some((i) => i.create)).toBe(false);
  });

  it("an empty query lists notes, capped", () => {
    expect(rankLinkTargets("", notes, 3)).toHaveLength(3);
  });
});

describe("resolveLink on the vectors shared with the Rust engine (methods-rs/src/link_resolve.rs)", () => {
  interface Case { notes: string[]; target: string; kind: string; rels: string[] }
  for (const c of vectors.cases as Case[]) {
    it(`${JSON.stringify(c.target)} in ${c.notes.length} notes → ${c.kind}`, () => {
      const result = resolveLink(c.target, c.notes.map(note));
      expect(result.kind).toBe(c.kind);
      const rels = result.kind === "none" ? [] : result.kind === "ambiguous" ? result.candidates.map((n) => n.rel) : [result.note.rel];
      expect(rels).toEqual(c.rels);
    });
  }
});
