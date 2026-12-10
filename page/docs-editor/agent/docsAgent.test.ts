import { describe, expect, it, vi } from "vitest";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import type { AppletAgent } from "@rightplace/applet-sdk/v2";
import { agentEdit, createDocsRegistration, type DocsViewLike } from "./docsAgent";
import { createBlockIdTracker } from "./blockIds";

const DOC = "# Title\n\nHello world\n\nEnd";

function setup(doc = DOC, readOnly = false) {
  const tracker = createBlockIdTracker();
  const annotated: boolean[] = [];
  const view: DocsViewLike & { undo(): void } = {
    state: EditorState.create({ doc, extensions: [history(), EditorState.readOnly.of(readOnly)] }),
    dispatch(spec: TransactionSpec) {
      const tr = view.state.update(spec);
      annotated.push(!!tr.annotation(agentEdit));
      view.state = tr.state;
      if (tr.docChanged) tracker.apply(tr.changes, tr.state.doc);
    },
    undo() {
      undo({ state: view.state, dispatch: (tr) => { view.state = tr.state; tracker.apply(tr.changes, tr.state.doc); } });
    },
  };
  tracker.reset(view.state.doc);
  const presence = { setSelection: vi.fn(), flash: vi.fn(), setCaret: vi.fn(), clear: vi.fn() };
  const agent = { presence } as unknown as AppletAgent;
  const reg = createDocsRegistration({
    getView: () => view,
    tracker,
    getMarkdown: () => view.state.doc.toString(),
    getFile: () => ({ path: "/n.md" }),
    openFile: async () => {},
    getStatus: () => ({ dirty: false, saving: false, lastSavedAt: null, errors: [] }),
    agent,
  });
  const run = (name: string, params: unknown) => reg.actions[name].run(params as never, {} as never);
  const batch = (fn: () => void) => {
    reg.batch!.begin("t");
    fn();
    return reg.batch!.end() as { undoSteps: number };
  };
  const text = () => view.state.doc.toString();
  return { view, tracker, presence, reg, run, batch, text, annotated };
}

describe("Docs agent actions on the live editor", () => {
  it("reads blocks as Markdown source", () => {
    const { run } = setup();
    expect(run("doc.read", {})).toEqual({
      result: {
        blocks: [
          { blockId: "b1", type: "heading", text: "# Title", level: 1 },
          { blockId: "b2", type: "paragraph", text: "Hello world" },
          { blockId: "b3", type: "paragraph", text: "End" },
        ],
      },
    });
    expect(run("doc.read", { all: true })).toEqual({ result: { markdown: DOC } });
  });

  it("one batch of insert, replace-in-range and format is one undo step", () => {
    const { run, batch, text, view, presence, annotated } = setup();
    const out = batch(() => {
      run("doc.insert", { at: { blockId: "b1", side: "after" }, markdown: "## Added\n\nNew text.\n" });
      run("doc.replace", { range: { blockId: "b2", from: 6, to: 11 }, markdown: "there" });
      run("doc.format", { range: { blockId: "b2", from: 0, to: 5 }, marks: ["bold"] });
    });
    expect(out.undoSteps).toBe(1);
    expect(text()).toBe("# Title\n\n## Added\n\nNew text.\n\n**Hello** there\n\nEnd");
    expect(annotated).toEqual([true]);
    const flashed = presence.flash.mock.calls[0][0][0].ids as string[];
    expect(flashed).toEqual(["b4", "b5", "b2"]);
    view.undo();
    expect(text()).toBe(DOC);
  });

  it("replaces and deletes whole blocks with their blank lines", () => {
    const { run, batch, text } = setup();
    batch(() => run("doc.replace", { blockId: "b2", markdown: "Swapped" }));
    expect(text()).toBe("# Title\n\nSwapped\n\nEnd");
    batch(() => run("doc.delete", { blockIds: ["b2"] }));
    expect(text()).toBe("# Title\n\nEnd");
    batch(() => run("doc.delete", { blockIds: ["b3"] }));
    expect(text()).toBe("# Title");
  });

  it("inserts at the start and the end", () => {
    const { run, batch, text } = setup("Only\n");
    batch(() => {
      run("doc.insert", { at: "start", markdown: "First" });
      run("doc.insert", { at: "end", markdown: "Last" });
    });
    expect(text()).toBe("First\n\nOnly\n\nLast");
  });

  it("keeps an agent's block ids while the person types elsewhere", () => {
    const { run, batch, text, view } = setup();
    view.dispatch({ changes: { from: 0, insert: "Intro\n\n" } });
    batch(() => run("doc.replace", { range: { blockId: "b3", from: 0, to: 3 }, markdown: "Fin" }));
    expect(text()).toBe("Intro\n\n# Title\n\nHello world\n\nFin");
  });

  it("refuses bad ranges, unknown blocks, used blocks and read-only documents", () => {
    const { run, batch } = setup();
    expect(() => run("doc.format", { range: { blockId: "b2", from: 0, to: 99 }, marks: ["bold"] })).toThrow(/outside block b2/);
    expect(() => run("doc.delete", { blockIds: ["b9"] })).toThrow(/No block b9/);
    batch(() => {
      run("doc.delete", { blockIds: ["b2"] });
      expect(() => run("doc.replace", { blockId: "b2", markdown: "x" })).toThrow(/removed earlier/);
    });
    expect(() => run("doc.format", { range: { blockId: "b3", from: 0, to: 1 }, marks: ["shout"] })).toThrow(/Unknown mark/);
    const ro = setup(DOC, true);
    expect(() => ro.run("doc.insert", { at: "end", markdown: "x" })).toThrow(/read-only/);
  });

  it("describes the selection inside its block and the outline", () => {
    const { reg, view, run, presence } = setup();
    view.dispatch({ selection: { anchor: 15, head: 20 } });
    const d = reg.describe() as { selection: unknown; summary: { outline: unknown; blocks: number } };
    expect(d.selection).toEqual({ blockId: "b2", from: 6, to: 11, text: "world" });
    expect(d.summary.outline).toEqual([{ blockId: "b1", level: 1, text: "Title" }]);
    expect(d.summary.blocks).toBe(3);
    run("doc.select", { range: { blockId: "b2", from: 0, to: 5 } });
    expect(presence.setSelection).toHaveBeenCalledWith({ blockId: "b2", from: 9, to: 14 });
  });
});
