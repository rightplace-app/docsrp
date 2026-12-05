import { describe, expect, it, vi } from "vitest";
import type { AppletAgent } from "@rightplace/applet-sdk/v2";
import { createDocsRegistration, type DocsEditorLike } from "./docsAgent";
import { createBlockIdTracker, type DocLike } from "./blockIds";

// Three paragraphs: b1 "Hello" (0..7), b2 "World wide" (7..19), b3 "End" (19..24).
const TEXTS = ["Hello", "World wide", "End"];
function makeDoc(): DocLike & { textBetween(a: number, b: number): string; content: { size: number } } {
  const sizes = TEXTS.map((t) => t.length + 2);
  return {
    forEach(fn) {
      let o = 0;
      sizes.forEach((s, i) => {
        fn({ nodeSize: s, textContent: TEXTS[i], type: { name: "paragraph" } }, o);
        o += s;
      });
    },
    textBetween: (a, b) => `text(${a},${b})`,
    content: { size: sizes.reduce((x, y) => x + y, 0) },
  };
}

function setup() {
  const doc = makeDoc();
  const calls: unknown[][] = [];
  const domAsked: number[] = [];
  const metas: Record<string, unknown> = {};
  const dispatched: Record<string, unknown>[] = [];
  const stepRanges: [number, number][] = [];
  const tr = {
    docChanged: false,
    get steps() {
      return stepRanges.map(([from, to]) => ({ getMap: () => ({ forEach: (fn: (a: number, b: number, c: number, d: number) => void) => fn(from, from, from, to) }) }));
    },
    mapping: { map: (p: number) => p, slice: () => ({ map: (p: number) => p }) },
    setMeta(k: string, v: unknown) { metas[k] = v; return tr; },
    delete(from: number, to: number) { calls.push(["delete", from, to]); tr.docChanged = true; return tr; },
    addMark(from: number, to: number, mark: unknown) { calls.push(["addMark", from, to, mark]); tr.docChanged = true; return tr; },
  };
  const editor: DocsEditorLike = {
    state: {
      doc,
      selection: { from: 9, to: 14 },
      tr: { setMeta(k: string, v: unknown) { const m = { [k]: v }; dispatched.push(m); return m as never; } } as never,
    },
    schema: { marks: { bold: { create: () => "BOLD" } } },
    commands: {
      command(fn) {
        return fn({
          tr: tr as never,
          commands: {
            insertContentAt(at: unknown, html: string) {
              calls.push(["insertContentAt", at, html]);
              tr.docChanged = true;
              const from = typeof at === "number" ? at : (at as { from: number }).from;
              stepRanges.push([from, from + 13]);
              return true;
            },
          } as never,
        });
      },
    },
    view: { dispatch: () => {}, nodeDOM: (pos: number) => { domAsked.push(pos); return null; }, coordsAtPos: () => ({ left: 0, top: 0, right: 0, bottom: 0 }) },
  };
  const tracker = createBlockIdTracker();
  tracker.reset(doc);
  const agent: AppletAgent = {
    register: () => () => {},
    emit: () => {},
    presence: { setSelection: vi.fn(), setCaret: vi.fn(), flash: vi.fn(), clear: vi.fn() },
    inAgentBatch: false,
  };
  const reg = createDocsRegistration({
    getEditor: () => editor,
    tracker,
    toHtml: (md) => md.split("\n\n").map((p) => `<p>${p.replace(/\*([^*]+)\*/g, "<em>$1</em>")}</p>`).join(""),
    getMarkdown: () => "# all",
    getFile: () => ({ path: "/docs/a.md" }),
    openFile: vi.fn(async () => {}),
    getStatus: () => ({ dirty: false, saving: false, lastSavedAt: null, errors: [] }),
    agent,
  });
  return { reg, calls, metas, dispatched, agent, domAsked };
}

async function runBatch(reg: ReturnType<typeof setup>["reg"], ops: [string, unknown][]) {
  reg.batch!.begin("t");
  const results: unknown[] = [];
  for (const [name, params] of ops) {
    try {
      results.push(await reg.actions[name].run(params, { signal: new AbortController().signal }));
    } catch (e) {
      results.push({ error: (e as { code?: string }).code });
      break;
    }
  }
  const end = await reg.batch!.end();
  return { results, end };
}

describe("createDocsRegistration", () => {
  it("applies a batch of insert and replace in one command, marked agent, closing history before and after", async () => {
    const { reg, calls, metas, dispatched } = setup();
    const { end } = await runBatch(reg, [
      ["doc.insert", { at: { blockId: "b1", side: "after" }, markdown: "New" }],
      ["doc.replace", { blockId: "b3", markdown: "Last" }],
    ]);
    expect(calls).toEqual([
      ["insertContentAt", 7, "<p>New</p>"],
      ["insertContentAt", { from: 19, to: 24 }, "<p>Last</p>"],
    ]);
    expect(metas.rpAgent).toBe(true);
    expect(metas["closeHistory$"]).toBe(true);
    expect(dispatched).toEqual([{ "closeHistory$": true }]);
    expect(end.undoSteps).toBe(1);
  });

  it("fails an unknown block id with not_found and still applies earlier ops", async () => {
    const { reg, calls } = setup();
    const { results } = await runBatch(reg, [
      ["doc.insert", { at: { blockId: "b2", side: "before" }, markdown: "X" }],
      ["doc.delete", { blockIds: ["b9"] }],
    ]);
    expect(results[1]).toEqual({ error: "not_found" });
    expect(calls).toEqual([["insertContentAt", 7, "<p>X</p>"]]);
  });

  it("refuses a block already deleted earlier in the same batch", async () => {
    const { reg, calls } = setup();
    const { results } = await runBatch(reg, [
      ["doc.delete", { blockIds: ["b2"] }],
      ["doc.replace", { blockId: "b2", markdown: "Y" }],
    ]);
    expect(results[1]).toEqual({ error: "not_found" });
    expect(calls).toEqual([["delete", 7, 19]]);
  });

  it("formats a text range inside a block with schema marks", async () => {
    const { reg, calls } = setup();
    await runBatch(reg, [["doc.format", { range: { blockId: "b2", from: 0, to: 5 }, marks: ["bold"] }]]);
    expect(calls).toEqual([["addMark", 8, 13, "BOLD"]]);
  });

  it("an empty batch changes nothing and reports zero undo steps", async () => {
    const { reg, dispatched } = setup();
    const { end } = await runBatch(reg, []);
    expect(end.undoSteps).toBe(0);
    expect(dispatched).toEqual([]);
  });

  it("describes the person's selection as block offsets and the outline", () => {
    const { reg } = setup();
    const d = reg.describe();
    expect(d.selection).toEqual({ blockId: "b2", from: 1, to: 6, text: "text(9,14)" });
    expect((d.summary as { file: string }).file).toBe("/docs/a.md");
    expect((d.summary as { blocks: number }).blocks).toBe(3);
  });

  it("doc.read returns block texts with ids", async () => {
    const { reg } = setup();
    const out = await reg.actions["doc.read"].run({ blockIds: ["b1", "b3"] }, { signal: new AbortController().signal });
    expect((out as { result: unknown }).result).toEqual({
      blocks: [
        { blockId: "b1", type: "paragraph", text: "Hello" },
        { blockId: "b3", type: "paragraph", text: "End" },
      ],
    });
  });

  it("replaces a text range with one paragraph of Markdown inline, without splitting the block", async () => {
    const { reg, calls } = setup();
    await runBatch(reg, [["doc.replace", { range: { blockId: "b2", from: 0, to: 5 }, markdown: "Hello *there*" }]]);
    expect(calls).toEqual([["insertContentAt", { from: 8, to: 13 }, "Hello <em>there</em>"]]);
  });

  it("keeps block Markdown as blocks when a range replace spans several paragraphs", async () => {
    const { reg, calls } = setup();
    await runBatch(reg, [["doc.replace", { range: { blockId: "b2", from: 0, to: 5 }, markdown: "One\n\nTwo" }]]);
    expect(calls).toEqual([["insertContentAt", { from: 8, to: 13 }, "<p>One</p><p>Two</p>"]]);
  });

  it("highlights the blocks the batch changed, including newly inserted ones", async () => {
    const { reg, agent, domAsked } = setup();
    // Insert after b1 at 7; the stand-in step covers 7..20, which the tracker maps to b2 (7..19) and b3 (19..24).
    await runBatch(reg, [["doc.insert", { at: { blockId: "b1", side: "after" }, markdown: "New" }]]);
    // Semantic targets (block ids) and the agent's caret, not viewport rects (APP16).
    expect(domAsked).toEqual([]);
    expect(agent.presence.flash).toHaveBeenCalledTimes(1);
    const [targets] = (agent.presence.flash as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(targets).toHaveLength(1);
    expect(targets[0].kind).toBe("doc.range");
    // b3 (19..24) is only touched at its opening boundary (19..20): not highlighted.
    expect(targets[0].ids).toEqual(["b2"]);
    expect(agent.presence.setCaret).toHaveBeenCalledWith({ from: 20, to: 20 });
  });

  it("does not highlight the block an insert follows (actual flow: 'insert after' touched its end)", async () => {
    const { reg, agent } = setup();
    // Insert after b2 at 19; the stand-in step covers 19..32. b2 (7..19) ends where it starts.
    await runBatch(reg, [["doc.insert", { at: { blockId: "b2", side: "after" }, markdown: "New" }]]);
    const [targets] = (agent.presence.flash as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(targets[0].ids).toEqual(["b3"]);
  });

  it("runs a changing batch on a host whose presence has no setCaret", async () => {
    const { reg, agent } = setup();
    delete (agent.presence as { setCaret?: unknown }).setCaret;
    await expect(runBatch(reg, [["doc.insert", { at: { blockId: "b1", side: "after" }, markdown: "New" }]])).resolves.not.toThrow();
    expect(agent.presence.flash).toHaveBeenCalledTimes(1);
  });
});
