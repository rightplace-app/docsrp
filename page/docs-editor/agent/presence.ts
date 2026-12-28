// Collaboration UI in the live Markdown editor (APP16.CollaborationPresence).
//
// Draws each participant's caret, selection and just-changed blocks from a
// Collaboration UI room as CodeMirror decorations, so they move with the text
// while the person scrolls or types. Decorations never enter the document, the
// saved Markdown or the undo history. Same classes and attributes as the
// ProseMirror plugin in `@rightplace/markdown-editor` (presencePlugin.ts), so the
// host's Collaboration UI stylesheet applies unchanged.
// Spec: docs/superpowers/specs/2026-11-22-collaboration-ui-design.md §5.3

import { StateEffect, StateField, type EditorState, type Extension, type Range as CmRange } from "@codemirror/state";
import { chipElement } from "../live/peer-label.js";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";

export interface PresenceParticipantLike {
  id: string;
  name: string;
  kind: "agent" | "human";
  color?: string;
  /** A person's small picture, or the letter in its place (live/peer-label.ts). */
  picture?: string | null;
  letter?: string | null;
}

export interface PresenceTargetLike {
  kind: string;
  from?: number;
  to?: number;
  ids?: string[];
  [k: string]: unknown;
}

export interface PresenceStateLike {
  participant: PresenceParticipantLike;
  caret: PresenceTargetLike | null;
  selection: PresenceTargetLike | null;
  flashes: { id: number; target: PresenceTargetLike; until: number }[];
  lastActiveAt: number;
}

export interface PresenceRoomLike {
  list(): PresenceStateLike[];
  subscribe(fn: () => void): () => void;
}

export interface PresenceOptions {
  resolveBlock?: (id: string) => { from: number; to: number } | null;
  colorVar?: (p: PresenceParticipantLike) => string;
  ensureStyles?: (doc: Document) => void;
  idleAfterMs?: number;
  now?: () => number;
}

interface Span {
  from: number;
  to: number;
}

interface Tracked {
  caretSrc: PresenceTargetLike | null;
  caret: Span | null;
  selectionSrc: PresenceTargetLike | null;
  selection: Span | null;
}

type Tracking = Map<string, Tracked>;

function asSpan(t: PresenceTargetLike | null): Span | null {
  if (!t || t.kind !== "doc.range" || typeof t.from !== "number") return null;
  const to = typeof t.to === "number" ? t.to : t.from;
  return { from: Math.min(t.from, to), to: Math.max(t.from, to) };
}

function clamp(r: Span, size: number): Span {
  const from = Math.max(0, Math.min(r.from, size));
  return { from, to: Math.max(from, Math.min(r.to, size)) };
}

function defaultColor(p: PresenceParticipantLike): string {
  if (p.color && /^rp-collab-[1-8]$/.test(p.color)) return `var(--${p.color})`;
  return p.kind === "agent" ? "var(--rp-collab-1)" : "var(--rp-collab-2)";
}

class CaretWidget extends WidgetType {
  constructor(readonly participant: PresenceParticipantLike, readonly color: string, readonly idle: boolean) {
    super();
  }
  eq(other: CaretWidget): boolean {
    return other.participant.id === this.participant.id && other.participant.name === this.participant.name
      && other.participant.picture === this.participant.picture && other.participant.letter === this.participant.letter
      && other.color === this.color && other.idle === this.idle;
  }
  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const el = doc.createElement("span");
    el.className = `rp-collab-caret${this.idle ? " rp-collab-mark--idle" : ""}`;
    el.setAttribute("aria-hidden", "true");
    el.setAttribute("data-rp-collab-participant", this.participant.id);
    el.setAttribute("data-rp-collab-kind", "caret");
    el.style.setProperty("--rp-collab-color", this.color);
    const chip = chipElement(doc, this.participant);
    chip.setAttribute("data-rp-collab-participant", this.participant.id);
    el.append(chip);
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** CodeMirror extension drawing a Collaboration UI room in this editor. */
export function presenceExtension(room: PresenceRoomLike, opts: PresenceOptions = {}): Extension {
  const colorVar = opts.colorVar ?? defaultColor;
  const idleAfter = opts.idleAfterMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const syncEffect = StateEffect.define<null>();

  /** Takes new targets from the room; unchanged targets keep their mapped positions. */
  function sync(prev: Tracking, size: number): Tracking {
    const next: Tracking = new Map();
    const pick = (src: PresenceTargetLike | null, oldSrc: PresenceTargetLike | null | undefined, old: Span | null) => {
      if (src === oldSrc) return old;
      const r = asSpan(src);
      return r ? clamp(r, size) : null;
    };
    for (const s of room.list()) {
      const old = prev.get(s.participant.id);
      next.set(s.participant.id, {
        caretSrc: s.caret,
        caret: pick(s.caret, old?.caretSrc, old?.caret ?? null),
        selectionSrc: s.selection,
        selection: pick(s.selection, old?.selectionSrc, old?.selection ?? null),
      });
    }
    return next;
  }

  const tracking = StateField.define<Tracking>({
    create: (state) => sync(new Map(), state.doc.length),
    update(prev, tr) {
      let next = prev;
      if (tr.docChanged) {
        next = new Map();
        for (const [id, t] of prev) {
          next.set(id, {
            ...t,
            caret: t.caret ? { from: tr.changes.mapPos(t.caret.from, 1), to: tr.changes.mapPos(t.caret.to, 1) } : null,
            selection: t.selection
              ? { from: tr.changes.mapPos(t.selection.from, 1), to: tr.changes.mapPos(t.selection.to, -1) }
              : null,
          });
        }
      }
      return tr.effects.some((e) => e.is(syncEffect)) ? sync(next, tr.state.doc.length) : next;
    },
  });

  function build(state: EditorState): DecorationSet {
    const states = room.list();
    if (!states.length) return Decoration.none;
    const tracked = state.field(tracking);
    const size = state.doc.length;
    const at = now();
    const decos: CmRange<Decoration>[] = [];
    for (const s of states) {
      const p = s.participant;
      const idle = at - s.lastActiveAt >= idleAfter;
      const color = colorVar(p);
      const style = `--rp-collab-color: ${color}`;
      const t = tracked.get(p.id);
      const sel = t?.selection && t.selection.to > t.selection.from ? t.selection : null;
      if (sel) {
        decos.push(Decoration.mark({
          class: `rp-collab-text--selection${idle ? " rp-collab-text--idle" : ""}`,
          attributes: { style, "data-rp-collab-participant": p.id, "data-rp-collab-kind": "selection" },
        }).range(sel.from, sel.to));
      }
      // One chip per participant: on the caret, else at the selection's end.
      const caretPos = t?.caret ? t.caret.to : sel ? sel.to : null;
      if (caretPos !== null && caretPos >= 0 && caretPos <= size) {
        decos.push(Decoration.widget({ widget: new CaretWidget(p, color, idle), side: 1 }).range(caretPos));
      }
      // Flashes: whole blocks by id, or explicit ranges; deduplicated.
      const seen = new Set<string>();
      for (const f of s.flashes) {
        if (f.until <= at || f.target.kind !== "doc.range") continue;
        const spans: Span[] = [];
        if (Array.isArray(f.target.ids)) {
          for (const id of f.target.ids) {
            const r = opts.resolveBlock?.(id);
            if (r) spans.push(r);
          }
        } else {
          const r = asSpan(f.target);
          if (r) spans.push(r);
        }
        for (const r0 of spans) {
          const r = clamp(r0, size);
          if (r.to <= r.from) continue;
          const k = `${r.from}-${r.to}`;
          if (seen.has(k)) continue;
          seen.add(k);
          decos.push(Decoration.mark({
            class: "rp-collab-text--flash",
            attributes: { style, "data-rp-collab-participant": p.id, "data-rp-collab-kind": "flash" },
          }).range(r.from, r.to));
        }
      }
    }
    return Decoration.set(decos, true);
  }

  const drawing = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private off: () => void;
      constructor(readonly view: EditorView) {
        opts.ensureStyles?.(view.dom.ownerDocument);
        this.decorations = build(view.state);
        let destroyed = false;
        const unsubscribe = room.subscribe(() => {
          // The room can notify while this view is dispatching; sync on the next task.
          queueMicrotask(() => {
            if (!destroyed) view.dispatch({ effects: syncEffect.of(null) });
          });
        });
        this.off = () => {
          destroyed = true;
          unsubscribe();
        };
      }
      update(u: ViewUpdate) {
        this.decorations = build(u.state);
      }
      destroy() {
        this.off();
      }
    },
    { decorations: (v) => v.decorations },
  );

  return [tracking, drawing];
}
