import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { createBlockIdTracker } from "./blockIds";

function setup(md: string) {
  let state = EditorState.create({ doc: md });
  const tracker = createBlockIdTracker();
  tracker.reset(state.doc);
  const edit = (spec: { from: number; to?: number; insert?: string }) => {
    const tr = state.update({ changes: spec });
    state = tr.state;
    tracker.apply(tr.changes, state.doc);
  };
  const ids = () => tracker.list().map((b) => `${b.id}:${state.doc.sliceString(b.from, b.to)}`);
  return { tracker, edit, ids };
}

describe("createBlockIdTracker", () => {
  it("numbers blocks from b1 and finds them by position", () => {
    const { tracker, ids } = setup("# A\n\nPara\n\nEnd");
    expect(ids()).toEqual(["b1:# A", "b2:Para", "b3:End"]);
    expect(tracker.rangeOf("b2")).toEqual({ from: 5, to: 9 });
    expect(tracker.idAt(9)).toBe("b2");
    expect(tracker.idAt(10)).toBeNull();
  });

  it("keeps ids through typing, including at a block's start", () => {
    const { edit, ids } = setup("# A\n\nPara\n\nEnd");
    edit({ from: 5, insert: "New " });
    edit({ from: 0, insert: "X" });
    expect(ids()).toEqual(["b1:X# A", "b2:New Para", "b3:End"]);
  });

  it("gives an inserted block a new id and keeps the one after it", () => {
    const { edit, ids } = setup("# A\n\nPara\n\nEnd");
    edit({ from: 5, insert: "Inserted\n\n" });
    expect(ids()).toEqual(["b1:# A", "b4:Inserted", "b2:Para", "b3:End"]);
  });

  it("drops the id of a deleted block", () => {
    const { edit, ids } = setup("# A\n\nPara\n\nEnd");
    edit({ from: 5, to: 11 });
    expect(ids()).toEqual(["b1:# A", "b3:End"]);
  });

  it("a new document starts again from b1", () => {
    const { tracker, ids } = setup("One\n\nTwo");
    tracker.reset(EditorState.create({ doc: "Other" }).doc);
    expect(tracker.list().map((b) => b.id)).toEqual(["b1"]);
    expect(ids()).toHaveLength(1);
  });
});
