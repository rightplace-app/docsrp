// Docs view actions for the agent view contract (APP14.AgentViewBridge), on the
// live Markdown editor (CodeMirror 6).
//
// The editor holds Markdown source, so a block's `text` and every text offset
// an agent passes are offsets in that block's Markdown source. One act() batch
// is one editor transaction, so one undo step for the person; ops are validated
// when they run and applied together at the end of the batch, each later op's
// positions mapped through the earlier ones.
// Spec: docs/superpowers/specs/2026-11-21-agent-view-contract-design.md §6.5, §6.7

import { isolateHistory } from "@codemirror/commands";
import { Annotation, ChangeSet, Transaction, type EditorState, type Text, type TransactionSpec } from "@codemirror/state";
import type {
  AgentActionDef,
  AgentRegistration,
  AgentStatus,
  AppletAgent,
} from "@rightplace/applet-sdk/v2";
import type { BlockIdTracker } from "./blockIds";

/** Marks a transaction made by an agent batch. */
export const agentEdit = Annotation.define<boolean>();

const READ_CAP = 20_000;
const TEXT_CAP = 200;

/** What the actions need of the editor view (an EditorView in the page). */
export interface DocsViewLike {
  state: EditorState;
  dispatch(spec: TransactionSpec): void;
}

export interface DocsRegistrationDeps {
  getView(): DocsViewLike | null;
  tracker: BlockIdTracker;
  getMarkdown(): string;
  getFile(): { path: string | null };
  openFile(path: string): Promise<void>;
  getStatus(): AgentStatus;
  agent: AppletAgent;
}

type Pos = { from: number; to: number };

/** A queued op returns its change against `doc`, the document after the earlier ops. */
type Queued = (doc: Text, resolve: (id: string) => Pos | null) => { from: number; to?: number; insert?: string }[];

const MARKS: Record<string, [string, string]> = {
  bold: ["**", "**"],
  italic: ["*", "*"],
  underline: ["<u>", "</u>"],
  strike: ["~~", "~~"],
  code: ["`", "`"],
  highlight: ["==", "=="],
};

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** Markdown as a block body: no leading or trailing blank lines. */
function blockText(markdown: string): string {
  return markdown.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, "");
}

/** Markdown placed inside a line: one line, no trailing newline. */
function inlineText(markdown: string): string {
  return markdown.replace(/(?:\r?\n)+$/, "");
}

export function createDocsRegistration(deps: DocsRegistrationDeps): AgentRegistration {
  let queue: Queued[] = [];
  let consumed = new Set<string>();

  function view(): DocsViewLike {
    const v = deps.getView();
    if (!v) throw fail("not_ready", "The document editor is not ready");
    return v;
  }

  function writable(): DocsViewLike {
    const v = view();
    if (v.state.readOnly) throw fail("read_only", "The open document is read-only");
    return v;
  }

  function block(id: string): Pos {
    if (consumed.has(id)) throw fail("not_found", `Block ${id} was removed earlier in this batch`);
    const range = deps.tracker.rangeOf(id);
    if (!range) throw fail("not_found", `No block ${id} in the open document`);
    return range;
  }

  /** Text offsets inside a block's Markdown source. */
  function textRange(r: { blockId: string; from: number; to: number }): void {
    const b = block(r.blockId);
    const size = b.to - b.from;
    if (!(r.from >= 0 && r.to >= r.from && r.to <= size)) {
      throw fail("invalid_range", `Range ${r.from}..${r.to} is outside block ${r.blockId} (0..${size})`);
    }
  }

  const resolveText = (resolve: (id: string) => Pos | null, r: { blockId: string; from: number; to: number }) => {
    const b = resolve(r.blockId);
    if (!b) return null;
    return { from: Math.min(b.from + r.from, b.to), to: Math.min(b.from + r.to, b.to) };
  };

  const actions: Record<string, AgentActionDef> = {
    "doc.read": {
      summary: "Read blocks (id, type, Markdown source text) of the open document, or all of it as Markdown with {all:true}.",
      example: { blockIds: ["b1", "b2"] },
      run(params: { blockIds?: string[]; all?: boolean }) {
        if (params.all) {
          const md = deps.getMarkdown();
          return { result: { markdown: md.slice(0, READ_CAP), truncated: md.length > READ_CAP || undefined } };
        }
        const doc = view().state.doc;
        const list = deps.tracker.list();
        const wanted = params.blockIds ?? list.map((b) => b.id);
        let size = 0;
        const blocks: Record<string, unknown>[] = [];
        let truncated = false;
        for (const id of wanted) {
          const b = list.find((x) => x.id === id);
          if (!b) throw fail("not_found", `No block ${id} in the open document`);
          const text = doc.sliceString(b.from, Math.min(b.to, b.from + READ_CAP));
          size += text.length;
          if (size > READ_CAP) {
            truncated = true;
            break;
          }
          const out: Record<string, unknown> = { blockId: id, type: b.type, text };
          if (b.level !== undefined) out.level = b.level;
          if (b.language) out.language = b.language;
          blocks.push(out);
        }
        return { result: truncated ? { blocks, truncated: true } : { blocks } };
      },
    },
    "doc.insert": {
      summary: "Insert Markdown before or after a block (or at the document start or end with at:\"start\"/\"end\").",
      example: { at: { blockId: "b1", side: "after" }, markdown: "## New section\n\nText." },
      run(params: { at: { blockId: string; side?: "before" | "after" } | "end" | "start"; markdown: string }) {
        writable();
        const md = blockText(params.markdown);
        if (!md) throw fail("invalid_params", "doc.insert needs markdown");
        const at = params.at;
        if (at === "end" || at === "start") {
          queue.push((doc) => {
            if (!doc.length) return [{ from: 0, insert: md }];
            if (at === "start") return [{ from: 0, insert: `${md}\n\n` }];
            const tail = doc.sliceString(Math.max(0, doc.length - 2));
            const sep = tail.endsWith("\n\n") ? "" : tail.endsWith("\n") ? "\n" : "\n\n";
            return [{ from: doc.length, insert: `${sep}${md}` }];
          });
          return { touched: [] };
        }
        block(at.blockId);
        queue.push((_doc, resolve) => {
          const b = resolve(at.blockId);
          if (!b) return [];
          return at.side === "before" ? [{ from: b.from, insert: `${md}\n\n` }] : [{ from: b.to, insert: `\n\n${md}` }];
        });
        // The anchor block is unchanged; the inserted blocks are highlighted at
        // the end of the batch (flashChanged).
        return { touched: [] };
      },
    },
    "doc.replace": {
      summary: "Replace a whole block, or a text range of its Markdown source, with Markdown.",
      example: { blockId: "b2", markdown: "Rewritten paragraph." },
      run(params: { blockId?: string; range?: { blockId: string; from: number; to: number }; markdown: string }) {
        writable();
        if (params.range) {
          const r = params.range;
          textRange(r);
          const text = inlineText(params.markdown);
          queue.push((_doc, resolve) => {
            const p = resolveText(resolve, r);
            return p ? [{ from: p.from, to: p.to, insert: text }] : [];
          });
          return { touched: [{ kind: "doc.range", ids: [r.blockId] }] };
        }
        const id = params.blockId;
        if (!id) throw fail("invalid_params", "doc.replace needs blockId or range");
        block(id);
        consumed.add(id);
        const md = blockText(params.markdown);
        queue.push((doc, resolve) => {
          const b = resolve(id);
          if (!b) return [];
          return md ? [{ from: b.from, to: b.to, insert: md }] : [removal(doc, b)];
        });
        return { touched: [{ kind: "doc.range", ids: [id] }] };
      },
    },
    "doc.delete": {
      summary: "Delete whole blocks, or a text range of one block's Markdown source.",
      example: { blockIds: ["b3"] },
      run(params: { blockIds?: string[]; range?: { blockId: string; from: number; to: number } }) {
        writable();
        if (params.range) {
          const r = params.range;
          textRange(r);
          queue.push((_doc, resolve) => {
            const p = resolveText(resolve, r);
            return p ? [{ from: p.from, to: p.to }] : [];
          });
          return { touched: [{ kind: "doc.range", ids: [r.blockId] }] };
        }
        const ids = params.blockIds ?? [];
        if (!ids.length) throw fail("invalid_params", "doc.delete needs blockIds or range");
        for (const id of ids) block(id);
        for (const id of ids) {
          consumed.add(id);
          queue.push((doc, resolve) => {
            const b = resolve(id);
            return b ? [removal(doc, b)] : [];
          });
        }
        return {};
      },
    },
    "doc.format": {
      summary: `Wrap a text range of a block's Markdown source in marks (${Object.keys(MARKS).join(", ")}).`,
      example: { range: { blockId: "b2", from: 0, to: 5 }, marks: ["bold"] },
      run(params: { range: { blockId: string; from: number; to: number }; marks: string[] }) {
        writable();
        textRange(params.range);
        const marks = (params.marks ?? []).map((name) => {
          const m = MARKS[name];
          if (!m) throw fail("invalid_params", `Unknown mark "${name}"`);
          return m;
        });
        if (!marks.length) throw fail("invalid_params", "doc.format needs marks");
        const open = marks.map((m) => m[0]).join("");
        const close = marks.map((m) => m[1]).reverse().join("");
        const r = params.range;
        queue.push((_doc, resolve) => {
          const p = resolveText(resolve, r);
          return p ? [{ from: p.from, insert: open }, { from: p.to, insert: close }] : [];
        });
        return { touched: [{ kind: "doc.range", ids: [r.blockId] }] };
      },
    },
    "doc.select": {
      summary: "Show the person which text you mean (does not move their cursor).",
      example: { range: { blockId: "b2", from: 0, to: 5 } },
      run(params: { range?: { blockId: string; from: number; to: number }; blockId?: string }) {
        view(); // not_ready when the editor is missing
        const id = params.range?.blockId ?? params.blockId;
        if (!id) throw fail("invalid_params", "doc.select needs range or blockId");
        const b = block(id);
        if (params.range) textRange(params.range);
        const p = params.range ? { from: b.from + params.range.from, to: b.from + params.range.to } : b;
        // The Collaboration UI keeps the selection drawn and following the text.
        deps.agent.presence.setSelection({ blockId: id, from: p.from, to: p.to });
        return {};
      },
    },
    "doc.open": {
      summary: "Open another file of this Docs folder.",
      example: { file: "/path/to/notes.md" },
      async run(params: { file: string }) {
        await deps.openFile(params.file);
        return { result: { file: params.file } };
      },
    },
  };

  return {
    describe() {
      const v = deps.getView();
      const blocks = deps.tracker.list();
      const outline = v
        ? blocks
          .filter((b) => b.type === "heading")
          .slice(0, 60)
          .map((b) => ({ blockId: b.id, level: b.level ?? null, text: headingText(v.state.doc.sliceString(b.from, Math.min(b.to, b.from + 200))) }))
        : [];
      let selection: unknown = null;
      if (v) {
        const { from, to } = v.state.selection.main;
        const id = deps.tracker.idAt(from);
        const b = id ? deps.tracker.rangeOf(id) : null;
        if (id && b) {
          selection = {
            blockId: id,
            from: from - b.from,
            to: Math.min(to, b.to) - b.from,
            text: v.state.doc.sliceString(from, Math.min(to, from + TEXT_CAP)),
          };
        }
      }
      return {
        selection,
        status: deps.getStatus(),
        summary: { file: deps.getFile().path, blocks: blocks.length, outline },
      };
    },
    actions,
    batch: {
      begin() {
        queue = [];
        consumed = new Set();
      },
      end() {
        const ops = queue;
        queue = [];
        const v = deps.getView();
        if (!v || ops.length === 0) return { undoSteps: 0 };
        const start = v.state.doc;
        let doc = start;
        let acc = ChangeSet.empty(start.length);
        // Positions come from the tracker (kept current with the person's own
        // edits) and are mapped through the ops already applied in this batch.
        const resolve = (id: string): Pos | null => {
          const r = deps.tracker.rangeOf(id);
          return r ? { from: acc.mapPos(r.from, 1), to: acc.mapPos(r.to, -1) } : null;
        };
        for (const op of ops) {
          const specs = op(doc, resolve);
          if (!specs.length) continue;
          const step = ChangeSet.of(specs, doc.length);
          acc = acc.compose(step);
          doc = step.apply(doc);
        }
        if (acc.empty) return { undoSteps: 0 };
        v.dispatch({
          changes: acc,
          annotations: [agentEdit.of(true), isolateHistory.of("full"), Transaction.userEvent.of("input.agent")],
        });
        // Where the batch changed the document, in final positions.
        const changed: Pos[] = [];
        acc.iterChangedRanges((_fA, _tA, fromB, toB) => changed.push({ from: fromB, to: toB }));
        flashChanged(changed);
        return { undoSteps: 1 };
      },
    },
  };

  /** Highlight every block the batch changed, including blocks it inserted, and
   *  put the agent's caret at the end of its last change. The tracker is current
   *  here: the editor's update listener applied the batch during dispatch. */
  function flashChanged(ranges: Pos[]) {
    const ids: string[] = [];
    for (const b of deps.tracker.list()) {
      if (ranges.some((r) => (r.from < b.to && r.to > b.from) || (r.from === r.to && r.from > b.from && r.from < b.to))) ids.push(b.id);
    }
    if (ids.length) deps.agent.presence.flash([{ kind: "doc.range", ids }]);
    const last = ranges[ranges.length - 1];
    if (last) deps.agent.presence.setCaret?.({ from: last.to, to: last.to });
  }
}

/** A whole block with the blank lines after it (or, for the last block, before it). */
function removal(doc: Text, b: Pos): { from: number; to: number } {
  const after = doc.sliceString(b.to, Math.min(doc.length, b.to + 4096));
  const m = /^(?:\n[ \t]*)*\n/.exec(after);
  if (m && b.to + m[0].length < doc.length) return { from: b.from, to: b.to + m[0].length };
  const before = doc.sliceString(Math.max(0, b.from - 4096), b.from);
  const n = /\n(?:[ \t]*\n)*$/.exec(before);
  return { from: n ? b.from - n[0].length : b.from, to: Math.min(doc.length, m ? b.to + m[0].length : b.to) };
}

function headingText(source: string): string {
  return source.split("\n")[0].replace(/^ {0,3}#{1,6}\s*/, "").replace(/\s#+\s*$/, "").slice(0, 80);
}
