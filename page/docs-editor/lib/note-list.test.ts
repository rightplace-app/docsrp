import { describe, expect, it, vi } from "vitest";
import { NOTE_LIST_TTL_MS, NoteList } from "./note-list";
import type { NoteRef } from "./link-resolver";

const ref = (rel: string): NoteRef => ({ rel, name: rel.replace(/\.md$/, ""), folder: "" });

function make(lists: NoteRef[][]) {
  let at = 0;
  const source = { listNotes: vi.fn(async () => lists[Math.min(at++, lists.length - 1)]) };
  let time = 1000;
  const announce = vi.fn();
  const list = new NoteList(source, () => time, announce);
  return { list, source, announce, advance: (ms: number) => (time += ms) };
}

describe("NoteList", () => {
  it("asks the engine once within the TTL and shares a call in flight", async () => {
    const { list, source } = make([[ref("A.md")]]);
    const [a, b] = await Promise.all([list.load(), list.load()]);
    expect(a).toEqual(b);
    await list.suggest("a");
    expect(source.listNotes).toHaveBeenCalledTimes(1);
  });

  it("asks again after the TTL or when invalidated, and announces only a changed list", async () => {
    const { list, source, announce, advance } = make([[ref("A.md")], [ref("A.md")], [ref("A.md"), ref("B.md")]]);
    await list.load();
    expect(announce).toHaveBeenCalledTimes(1);
    advance(NOTE_LIST_TTL_MS + 1);
    await list.load();
    expect(source.listNotes).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenCalledTimes(1);
    list.invalidate();
    await list.load();
    expect(announce).toHaveBeenCalledTimes(2);
    expect(list.current().map((n) => n.rel)).toEqual(["A.md", "B.md"]);
    expect(list.resolve("B").kind).toBe("exact");
  });

  it("keeps the last list when a read fails", async () => {
    const source = { listNotes: vi.fn().mockResolvedValueOnce([ref("A.md")]).mockRejectedValueOnce(new Error("down")) };
    const list = new NoteList(source, () => 0, () => {});
    await list.load();
    expect((await list.load(true)).map((n) => n.rel)).toEqual(["A.md"]);
  });
});
