// @vitest-environment jsdom
// Several computers with the same note open: real CodeMirror editors, real live files, a simulated
// channel and a disk for each. What the page does around it is played by `Computer`.

import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../lib/guarded-write.js", async (real) => ({
  ...(await real<typeof import("../lib/guarded-write.js")>()),
  sha256Hex: async (text: string) => createHash("sha256").update(text).digest("hex"),
}));

import { undo } from "@codemirror/commands";
import { Channel, Computer } from "./note-simulation.js";
import { VALUE_BYTES } from "./live-value.js";
import { SHARED_NOTE_BYTES } from "./shared-note.js";

// jsdom lays nothing out; CodeMirror asks for the size of a letter.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

it("alone, the page saves as ever", async () => {
  const anna = new Computer(new Channel(), "d1", "one\n");
  await wait(1_000);
  anna.type(0, "x");
  await wait(20_000);
  expect(anna.notes.managed(anna.path)).toBe(false);
  expect(anna.writes).toEqual([]);
});

it("both type, both see it at once, and one of them writes the file", async () => {
  const channel = new Channel();
  const disk = "---\ntitle: Plan\n---\n\nfirst line\nlast line\n";
  const [anna, ben] = [new Computer(channel, "d1", disk), new Computer(channel, "d2", disk)];
  await wait(1_000);
  for (const letter of "Anna ") { anna.type(anna.body.indexOf("first"), letter); await wait(90); }
  const at = ben.body.indexOf("last");
  [..."Ben "].forEach((letter, i) => ben.type(at + i, letter));
  await wait(400);
  expect(anna.body).toBe("Anna first line\nBen last line\n");
  expect(ben.body).toBe(anna.body);
  await wait(10_000);
  const writers = [anna, ben].filter(({ writes }) => writes.length);
  expect(writers).toHaveLength(1);
  expect(writers[0].disk).toBe(`---\ntitle: Plan\n---\n\n${anna.body}`);
  expect(channel.largest).toBeLessThanOrEqual(VALUE_BYTES);
});

it("undo takes back one's own words only", async () => {
  const channel = new Channel();
  const [anna, ben] = [new Computer(channel, "d1", "middle\n"), new Computer(channel, "d2", "middle\n")];
  await wait(1_000);
  anna.type(0, "ANNA ");
  await wait(400);
  ben.type(ben.body.length - 1, " BEN");
  await wait(400);
  expect(anna.body).toBe("ANNA middle BEN\n");
  undo(anna.view);
  await wait(400);
  expect([anna.body, ben.body]).toEqual(["middle BEN\n", "middle BEN\n"]);
});

it("the caret stays at its word while others write above it", async () => {
  const channel = new Channel();
  const [anna, ben] = [new Computer(channel, "d1", "one\ntwo\n"), new Computer(channel, "d2", "one\ntwo\n")];
  await wait(1_000);
  anna.view.dispatch({ selection: { anchor: 5 } });
  ben.type(0, "new line\n");
  await wait(400);
  expect(anna.view.state.sliceDoc(0, anna.view.state.selection.main.head)).toBe("new line\none\nt");
});

it("what a program writes into the file on one computer comes to both", async () => {
  const channel = new Channel();
  const [anna, ben] = [new Computer(channel, "d1", "a\nb\n"), new Computer(channel, "d2", "a\nb\n")];
  await wait(1_000);
  anna.type(0, "typed ");
  await wait(200);
  ben.disk = "a\nb\nfrom an agent\n";
  ben.changedOnDisk(true);
  await wait(1_000);
  expect([anna.body, ben.body]).toEqual(Array(2).fill("typed a\nb\nfrom an agent\n"));
});

it("a change of the frontmatter from outside reaches the other's file, not the text", async () => {
  const channel = new Channel();
  const disk = "---\ntags: a\n---\nbody\n";
  const [anna, ben] = [new Computer(channel, "d1", disk), new Computer(channel, "d2", disk)];
  await wait(1_000);
  ben.disk = "---\ntags: a, b\n---\nbody\n";
  ben.changedOnDisk(true);
  await wait(1_000);
  anna.type(4, "!");
  await wait(1_000);
  expect(anna.text).toBe("---\ntags: a, b\n---\nbody!\n");
  expect(ben.text).toBe(anna.text);
});

it("who leaves writes only what nobody else has", async () => {
  const channel = new Channel();
  const both = [new Computer(channel, "d1", "note\n"), new Computer(channel, "d2", "note\n")];
  await wait(1_000);
  both[0].type(0, "seen ");
  await wait(2_500);
  const [saver, leaver] = both[0].writes.length ? both : [both[1], both[0]];
  expect([saver.disk, leaver.disk]).toEqual(["seen note\n", "note\n"]);
  leaver.type(0, "also ");
  await wait(1_500);
  leaver.hide();
  await wait(3_000);
  expect(leaver.writes).toEqual([]);
  expect(leaver.held).toEqual([leaver.path]);
  expect(saver.disk).toBe("also seen note\n");
});

it("who leaves with letters that nobody got writes them", async () => {
  const channel = new Channel();
  const both = [new Computer(channel, "d1", "note\n"), new Computer(channel, "d2", "note\n")];
  await wait(1_000);
  for (const one of both) one.type(0, "x");
  for (const one of both) one.hide();
  await wait(500);
  expect(both.map(({ disk, held }) => [disk.length > 5, held.length])).toEqual([[true, 0], [true, 0]]);
});

it("back from a hidden tab, the note is read again and joined", async () => {
  const channel = new Channel();
  const [anna, ben] = [new Computer(channel, "d1", "note\n"), new Computer(channel, "d2", "note\n")];
  await wait(1_000);
  ben.type(0, "b ");
  await wait(2_500);
  ben.hide();
  anna.type(0, "a ");
  await wait(3_000);
  ben.show();
  await wait(3_000);
  expect(ben.body).toBe("a b note\n");
  ben.type(0, "again ");
  await wait(500);
  expect(anna.body).toBe("again a b note\n");
});

it("another note in the same editor gets nothing of the last one", async () => {
  const channel = new Channel();
  const [anna, ben] = [new Computer(channel, "d1", "note\n"), new Computer(channel, "d2", "note\n")];
  await wait(1_000);
  ben.disk = "other\n";
  ben.path = "/docs/other.md";
  ben.load();
  anna.type(0, "x");
  await wait(500);
  expect(ben.body).toBe("other\n");
  ben.type(0, "y");
  await wait(500);
  expect(anna.body).toBe("xnote\n");
});

it("a Viewer sees the text and writes nothing", async () => {
  const channel = new Channel();
  const [anna, viewer] = [new Computer(channel, "d1", "note\n"), new Computer(channel, "d2", "note\n", false)];
  await wait(1_000);
  anna.type(0, "x");
  await wait(10_000);
  expect(viewer.body).toBe("xnote\n");
  expect([anna.writes, viewer.writes]).toEqual([["xnote\n"], []]);
});

it("Windows line ends and long notes stay as they were, and one computer takes part once", async () => {
  const channel = new Channel();
  for (const disk of ["a\r\nb\r\n", "x".repeat(SHARED_NOTE_BYTES + 1)]) {
    const [one, two] = [new Computer(channel, "d1", disk), new Computer(channel, "d2", disk)];
    await wait(1_000);
    expect([one, two].map(({ notes, path }) => notes.managed(path))).toEqual([false, false]);
    one.hide();
    two.hide();
    await wait(1_000);
  }
  const [anna, first, second] = [new Computer(channel, "d1", "n\n"), new Computer(channel, "d2", "n\n"), new Computer(channel, "d2", "n\n")];
  await wait(3_000);
  expect(anna.notes.managed(anna.path)).toBe(true);
  expect([first, second].filter(({ notes, path }) => notes.managed(path))).toHaveLength(1);
});
