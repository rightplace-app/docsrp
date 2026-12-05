// Stable ids for the top-level blocks of the open document, for the agent view
// contract (APP14.AgentViewBridge). In memory only: never written to the
// document or its Markdown. Ids follow each block through edits by mapping
// the block's start position through every transaction's mapping, so an
// agent's reference stays valid while the person types elsewhere.

export interface BlockNodeLike {
  nodeSize: number;
  textContent: string;
  type: { name: string };
  attrs?: Record<string, unknown>;
}

export interface DocLike {
  forEach(fn: (node: BlockNodeLike, offset: number) => void): void;
}

export interface MappingLike {
  mapResult(pos: number): { pos: number; deleted: boolean };
}

export interface TrackedBlock {
  id: string;
  from: number;
  to: number;
  node: BlockNodeLike;
}

export interface BlockIdTracker {
  /** New document (load, file switch): ids start again from b1. */
  reset(doc: DocLike): void;
  /** After a transaction that changed the document. */
  apply(mapping: MappingLike, doc: DocLike): void;
  list(): TrackedBlock[];
  rangeOf(id: string): { from: number; to: number } | null;
  idAt(pos: number): string | null;
}

export function createBlockIdTracker(): BlockIdTracker {
  let counter = 0;
  let blocks: TrackedBlock[] = [];

  function collect(doc: DocLike, idFor: (offset: number) => string) {
    const next: TrackedBlock[] = [];
    doc.forEach((node, offset) => {
      next.push({ id: idFor(offset), from: offset, to: offset + node.nodeSize, node });
    });
    blocks = next;
  }

  return {
    reset(doc) {
      counter = 0;
      collect(doc, () => `b${++counter}`);
    },
    apply(mapping, doc) {
      const byStart = new Map<number, string>();
      for (const b of blocks) {
        const r = mapping.mapResult(b.from);
        if (!r.deleted && !byStart.has(r.pos)) byStart.set(r.pos, b.id);
      }
      collect(doc, (offset) => byStart.get(offset) ?? `b${++counter}`);
    },
    list() {
      return blocks;
    },
    rangeOf(id) {
      const b = blocks.find((x) => x.id === id);
      return b ? { from: b.from, to: b.to } : null;
    },
    idAt(pos) {
      const b = blocks.find((x) => pos >= x.from && pos < x.to);
      return b ? b.id : null;
    },
  };
}
