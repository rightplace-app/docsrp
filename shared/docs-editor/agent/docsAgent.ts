// Docs view actions for the agent view contract (APP14.AgentViewBridge).
//
// Uses only the live Tiptap editor instance (no @tiptap/pm import): the
// editor package is host-provided at runtime. One act() batch is one
// editor command, so one undo step; ops are validated when they run and
// applied together at the end of the batch.
// Spec: docs/superpowers/specs/2026-11-21-agent-view-contract-design.md §6.5, §6.7

import type {
  AgentActionDef,
  AgentRegistration,
  AgentStatus,
  AppletAgent,
} from "@rightplace/applet-sdk/v2";
import type { BlockIdTracker, DocLike } from "./blockIds";

/** prosemirror-history's PluginKey("closeHistory") meta key. Setting it makes
 *  a transaction start a new undo group (and an empty one closes the group). */
export const CLOSE_HISTORY_META = "closeHistory$";
/** Marks a transaction made by an agent batch. */
export const AGENT_META = "rpAgent";

const READ_CAP = 20_000;
const TEXT_CAP = 200;

interface TrLike {
  docChanged: boolean;
  steps: { getMap(): { forEach(fn: (oldStart: number, oldEnd: number, newStart: number, newEnd: number) => void): void } }[];
  mapping: { map(pos: number, assoc?: number): number; slice(from: number): { map(pos: number, assoc?: number): number } };
  setMeta(key: string, value: unknown): TrLike;
  delete(from: number, to: number): TrLike;
  addMark(from: number, to: number, mark: unknown): TrLike;
}

interface CommandsLike {
  insertContentAt(at: number | { from: number; to: number }, content: string): boolean;
}

export interface DocsEditorLike {
  state: {
    doc: DocLike & { textBetween(from: number, to: number, sep?: string): string; content: { size: number } };
    selection: { from: number; to: number };
    tr: unknown;
  };
  schema: { marks: Record<string, { create(attrs?: Record<string, unknown>): unknown } | undefined> };
  commands: { command(fn: (props: { tr: TrLike; commands: CommandsLike }) => boolean): boolean };
  view: {
    dispatch(tr: unknown): void;
    nodeDOM(pos: number): unknown;
    coordsAtPos(pos: number): { left: number; top: number; right: number; bottom: number };
  };
}

export interface DocsRegistrationDeps {
  getEditor(): DocsEditorLike | null;
  tracker: BlockIdTracker;
  toHtml(markdown: string): string;
  getMarkdown(): string;
  getFile(): { path: string | null };
  openFile(path: string): Promise<void>;
  getStatus(): AgentStatus;
  agent: AppletAgent;
}

type Pos = { from: number; to: number };
/** A queued op: positions are resolved when the batch is applied. */
type Queued = (tr: TrLike, commands: CommandsLike, resolve: (id: string) => Pos | null) => void;

/** One paragraph of HTML becomes its inline content, so text replaced inside a
 *  block stays in that block; anything else stays block content. */
export function inlineIfSingleParagraph(html: string): string {
  const m = /^\s*<p>([\s\S]*)<\/p>\s*$/.exec(html);
  if (!m || /<\/?p[\s>]/.test(m[1])) return html;
  return m[1];
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

const MARKS = ["bold", "italic", "underline", "strike", "code"] as const;

export function createDocsRegistration(deps: DocsRegistrationDeps): AgentRegistration {
  let queue: Queued[] = [];
  let consumed = new Set<string>();

  function editor(): DocsEditorLike {
    const e = deps.getEditor();
    if (!e) throw fail("not_ready", "The document editor is not ready");
    return e;
  }

  function block(id: string): Pos {
    if (consumed.has(id)) throw fail("not_found", `Block ${id} was removed earlier in this batch`);
    const range = deps.tracker.rangeOf(id);
    if (!range) throw fail("not_found", `No block ${id} in the open document`);
    return range;
  }

  /** Text offsets inside a block → document positions (content starts at from + 1). */
  function textRange(r: { blockId: string; from: number; to: number }): void {
    const b = block(r.blockId);
    const size = b.to - b.from - 2;
    if (!(r.from >= 0 && r.to >= r.from && r.to <= size)) {
      throw fail("invalid_range", `Range ${r.from}..${r.to} is outside block ${r.blockId} (0..${size})`);
    }
  }

  const resolveText = (resolve: (id: string) => Pos | null, r: { blockId: string; from: number; to: number }) => {
    const b = resolve(r.blockId);
    if (!b) return null;
    return { from: b.from + 1 + r.from, to: b.from + 1 + r.to };
  };

  const actions: Record<string, AgentActionDef> = {
    "doc.read": {
      summary: "Read blocks (id, type, text) of the open document, or all of it as Markdown with {all:true}.",
      example: { blockIds: ["b1", "b2"] },
      run(params: { blockIds?: string[]; all?: boolean }) {
        if (params.all) {
          const md = deps.getMarkdown();
          return { result: { markdown: md.slice(0, READ_CAP), truncated: md.length > READ_CAP || undefined } };
        }
        const wanted = params.blockIds ?? deps.tracker.list().map((b) => b.id);
        const blocks = wanted.map((id) => {
          const b = deps.tracker.list().find((x) => x.id === id);
          if (!b) throw fail("not_found", `No block ${id} in the open document`);
          const out: Record<string, unknown> = { blockId: id, type: b.node.type.name, text: b.node.textContent };
          const level = b.node.attrs?.level;
          if (typeof level === "number") out.level = level;
          return out;
        });
        let size = 0;
        const kept = blocks.filter((b) => (size += String(b.text).length) <= READ_CAP);
        return { result: kept.length < blocks.length ? { blocks: kept, truncated: true } : { blocks } };
      },
    },
    "doc.insert": {
      summary: "Insert Markdown before or after a block (or at the document end with at:\"end\").",
      example: { at: { blockId: "b1", side: "after" }, markdown: "## New section\n\nText." },
      run(params: { at: { blockId: string; side?: "before" | "after" } | "end" | "start"; markdown: string }) {
        editor();
        const html = deps.toHtml(params.markdown);
        const at = params.at;
        if (at === "end" || at === "start") {
          queue.push((_tr, commands) => {
            const e = editor();
            commands.insertContentAt(at === "end" ? e.state.doc.content.size : 0, html);
          });
          return { touched: [] };
        }
        block(at.blockId);
        queue.push((tr, commands, resolve) => {
          const b = resolve(at.blockId);
          if (!b) return;
          commands.insertContentAt(at.side === "before" ? b.from : b.to, html);
        });
        // The anchor block is unchanged; the inserted blocks are highlighted at
        // the end of the batch (flashChanged).
        return { touched: [] };
      },
    },
    "doc.replace": {
      summary: "Replace a whole block, or a text range inside one, with Markdown.",
      example: { blockId: "b2", markdown: "Rewritten paragraph." },
      run(params: { blockId?: string; range?: { blockId: string; from: number; to: number }; markdown: string }) {
        editor();
        const html = deps.toHtml(params.markdown);
        if (params.range) {
          const r = params.range;
          textRange(r);
          const inline = inlineIfSingleParagraph(html);
          queue.push((_tr, commands, resolve) => {
            const p = resolveText(resolve, r);
            if (p) commands.insertContentAt(p, inline);
          });
          return { touched: [{ kind: "doc.range", ids: [r.blockId] }] };
        }
        const id = params.blockId;
        if (!id) throw fail("invalid_params", "doc.replace needs blockId or range");
        block(id);
        consumed.add(id);
        queue.push((_tr, commands, resolve) => {
          const b = resolve(id);
          if (b) commands.insertContentAt(b, html);
        });
        return { touched: [{ kind: "doc.range", ids: [id] }] };
      },
    },
    "doc.delete": {
      summary: "Delete whole blocks, or a text range inside one block.",
      example: { blockIds: ["b3"] },
      run(params: { blockIds?: string[]; range?: { blockId: string; from: number; to: number } }) {
        editor();
        if (params.range) {
          const r = params.range;
          textRange(r);
          queue.push((tr, _c, resolve) => {
            const p = resolveText(resolve, r);
            if (p) tr.delete(p.from, p.to);
          });
          return { touched: [{ kind: "doc.range", ids: [r.blockId] }] };
        }
        const ids = params.blockIds ?? [];
        if (!ids.length) throw fail("invalid_params", "doc.delete needs blockIds or range");
        for (const id of ids) block(id);
        for (const id of ids) {
          consumed.add(id);
          queue.push((tr, _c, resolve) => {
            const b = resolve(id);
            if (b) tr.delete(b.from, b.to);
          });
        }
        return {};
      },
    },
    "doc.format": {
      summary: `Add marks (${MARKS.join(", ")}) to a text range inside a block.`,
      example: { range: { blockId: "b2", from: 0, to: 5 }, marks: ["bold"] },
      run(params: { range: { blockId: string; from: number; to: number }; marks: string[] }) {
        const e = editor();
        textRange(params.range);
        const marks = params.marks.map((name) => {
          const type = (MARKS as readonly string[]).includes(name) ? e.schema.marks[name] : undefined;
          if (!type) throw fail("invalid_params", `Unknown mark "${name}"`);
          return type.create();
        });
        const r = params.range;
        queue.push((tr, _c, resolve) => {
          const p = resolveText(resolve, r);
          if (p) for (const m of marks) tr.addMark(p.from, p.to, m);
        });
        return { touched: [{ kind: "doc.range", ids: [r.blockId] }] };
      },
    },
    "doc.select": {
      summary: "Show the person which text you mean (does not move their cursor).",
      example: { range: { blockId: "b2", from: 0, to: 5 } },
      run(params: { range?: { blockId: string; from: number; to: number }; blockId?: string }) {
        editor(); // not_ready when the editor is missing
        const id = params.range?.blockId ?? params.blockId;
        if (!id) throw fail("invalid_params", "doc.select needs range or blockId");
        const b = block(id);
        const p = params.range ? { from: b.from + 1 + params.range.from, to: b.from + 1 + params.range.to } : b;
        if (params.range) textRange(params.range);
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
      const e = deps.getEditor();
      const blocks = deps.tracker.list();
      const outline = blocks
        .filter((b) => b.node.type.name === "heading")
        .slice(0, 60)
        .map((b) => ({ blockId: b.id, level: b.node.attrs?.level ?? null, text: b.node.textContent.slice(0, 80) }));
      let selection: unknown = null;
      if (e) {
        const { from, to } = e.state.selection;
        const id = deps.tracker.idAt(from);
        const b = id ? deps.tracker.rangeOf(id) : null;
        if (id && b) {
          selection = {
            blockId: id,
            from: from - b.from - 1,
            to: to - b.from - 1,
            text: e.state.doc.textBetween(from, to, "\n").slice(0, TEXT_CAP),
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
        const e = deps.getEditor();
        if (!e || ops.length === 0) return { undoSteps: 0 };
        let changed = false;
        const changedRanges: Pos[] = [];
        e.commands.command(({ tr, commands }) => {
          // Positions come from the tracker (kept current with the person's
          // own edits) and are mapped through the steps already in this tr.
          const resolve = (id: string) => {
            const r = deps.tracker.rangeOf(id);
            return r ? { from: tr.mapping.map(r.from), to: tr.mapping.map(r.to, -1) } : null;
          };
          for (const op of ops) op(tr, commands, resolve);
          tr.setMeta(CLOSE_HISTORY_META, true);
          tr.setMeta(AGENT_META, true);
          changed = tr.docChanged;
          // Where the batch changed the document, in final positions.
          tr.steps.forEach((step, i) => {
            const rest = tr.mapping.slice(i + 1);
            step.getMap().forEach((_os, _oe, ns, ne) => {
              changedRanges.push({ from: rest.map(ns, -1), to: rest.map(ne, 1) });
            });
          });
          return true;
        });
        if (!changed) return { undoSteps: 0 };
        // Close the group so the person's next keystroke is its own undo step.
        e.view.dispatch((e.state.tr as { setMeta(k: string, v: unknown): unknown }).setMeta(CLOSE_HISTORY_META, true));
        flashChanged(e, changedRanges);
        return { undoSteps: 1 };
      },
    },
  };

  /** Highlight every block the batch changed, including blocks it inserted, and
   *  put the agent's caret at the end of its last change. Targets are semantic
   *  (block ids, positions), so the Collaboration UI keeps them on the text. The
   *  tracker is current here: the transaction listener ran during dispatch. */
  function flashChanged(_e: DocsEditorLike, ranges: Pos[]) {
    const blocks = deps.tracker.list();
    const ids: string[] = [];
    for (const b of blocks) {
      // Inside the block's content (b.from + 1 .. b.to - 1): a change that only
      // touches its boundary (an insert right after it) leaves it unchanged.
      if (ranges.some((r) => r.from < b.to - 1 && r.to > b.from + 1)) ids.push(b.id);
    }
    if (ids.length) deps.agent.presence.flash([{ kind: "doc.range", ids }]);
    const last = ranges[ranges.length - 1];
    if (last) {
      const at = caretInside(blocks, last.to);
      deps.agent.presence.setCaret?.({ from: at, to: at });
    }
  }

  /** A position on a block boundary moves to the end of the block before it,
   *  so the caret is drawn on the text it follows, not on a line of its own. */
  function caretInside(blocks: { from: number; to: number }[], pos: number): number {
    const ending = blocks.find((b) => b.to === pos);
    if (ending) return ending.to - 1;
    const starting = blocks.find((b) => b.from === pos);
    return starting ? starting.from + 1 : pos;
  }
}
