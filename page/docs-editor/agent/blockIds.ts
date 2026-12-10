// Stable ids for the top-level blocks of the open document, for the agent view
// contract (APP14.AgentViewBridge). In memory only: never written to the
// document or its Markdown. An id follows its block through edits: the block's
// start is mapped through every change, so an agent's reference stays valid
// while the person types elsewhere.
//
// The block list is rebuilt lazily: changes are composed as they arrive and the
// document is split again only when someone asks (an agent call, a debounced
// change report), so typing in a 16 MB note does not split it on every key.

import { MapMode, type ChangeDesc, type Text } from "@codemirror/state";
import { scanBlocks, type MarkdownBlock } from "./blocks";

export interface TrackedBlock extends MarkdownBlock {
  id: string;
}

export interface BlockIdTracker {
  /** New document (load, file switch): ids start again from b1. */
  reset(doc: Text): void;
  /** After a transaction that changed the document. */
  apply(changes: ChangeDesc, doc: Text): void;
  list(): TrackedBlock[];
  rangeOf(id: string): { from: number; to: number } | null;
  idAt(pos: number): string | null;
}

export function createBlockIdTracker(): BlockIdTracker {
  let counter = 0;
  let blocks: TrackedBlock[] = [];
  let doc: Text | null = null;
  let pending: ChangeDesc | null = null;

  function current(): TrackedBlock[] {
    if (!pending || !doc) return blocks;
    const changes = pending;
    pending = null;
    // A block keeps its id when its start survives. Text inserted right at a
    // start can be new text of the same block (typing at its beginning) or a
    // new block before it (an agent's insert): prefer the block that now starts
    // after the insertion, else the one that still starts at the old place.
    // A block whose text was replaced from its start (an agent's doc.replace, or
    // the person typing over it) keeps its id at the replacement.
    const replaced = new Map<number, number>();
    changes.iterChangedRanges((fromA, _toA, fromB, toB) => {
      if (toB > fromB && !replaced.has(fromA)) replaced.set(fromA, fromB);
    });
    const after = new Map<number, string>();
    const before = new Map<number, string>();
    for (const b of blocks) {
      const kept = replaced.get(b.from) ?? null;
      const p1 = changes.mapPos(b.from, 1, MapMode.TrackAfter) ?? kept;
      const p0 = changes.mapPos(b.from, -1, MapMode.TrackAfter) ?? kept;
      if (p1 !== null && !after.has(p1)) after.set(p1, b.id);
      if (p0 !== null && !before.has(p0)) before.set(p0, b.id);
    }
    const next = scanBlocks(doc);
    const used = new Set<string>();
    const ids: (string | undefined)[] = next.map((b) => {
      const id = after.get(b.from);
      if (id && !used.has(id)) {
        used.add(id);
        return id;
      }
      return undefined;
    });
    blocks = next.map((b, i) => {
      let id = ids[i];
      if (!id) {
        const old = before.get(b.from);
        if (old && !used.has(old)) {
          used.add(old);
          id = old;
        }
      }
      return { ...b, id: id ?? `b${++counter}` };
    });
    return blocks;
  }

  function find(pos: number): TrackedBlock | null {
    const list = current();
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const b = list[mid];
      if (pos < b.from) hi = mid - 1;
      else if (pos > b.to) lo = mid + 1;
      else return b;
    }
    return null;
  }

  return {
    reset(next) {
      counter = 0;
      doc = next;
      pending = null;
      blocks = scanBlocks(next).map((b) => ({ ...b, id: `b${++counter}` }));
    },
    apply(changes, next) {
      pending = pending ? pending.composeDesc(changes) : changes;
      doc = next;
    },
    list: current,
    rangeOf(id) {
      const b = current().find((x) => x.id === id);
      return b ? { from: b.from, to: b.to } : null;
    },
    idAt(pos) {
      return find(pos)?.id ?? null;
    },
  };
}
