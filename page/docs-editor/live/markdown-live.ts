// The Markdown editor's side of a shared file: sends this person's caret and selection, and draws
// the others' with the extension that draws the agent's (agent/presence.ts). Decorations only.

import { Transaction, type Extension } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { presenceExtension, type PresenceOptions, type PresenceStateLike, type PresenceTargetLike } from "../agent/presence.js";
import type { LiveFile, LivePeer } from "./live-file.js";
import type { LiveValue } from "./live-value.js";
import { findPlace, placeAt } from "./places.js";

/** "Typing" stays this long after the last letter. */
const TYPING_MS = 2_000;

export interface LiveMarkdown {
  /** Stays the same for the life of the page. */
  extension: Extension;
  attach(live: LiveFile | null): void;
}

/** What a person did in the editor, as opposed to a file that was loaded into it or an agent's edit. */
const byPerson = (u: ViewUpdate) => u.transactions.some((tr) => tr.annotation(Transaction.userEvent) !== undefined);

export function createLiveMarkdown(options: PresenceOptions): LiveMarkdown {
  let live: LiveFile | null = null;
  let stop: (() => void) | null = null;
  let view: EditorView | null = null;
  let typing = false;
  let typingTimer: ReturnType<typeof setTimeout> | null = null;
  let states: PresenceStateLike[] = [];
  /** The found marks of a peer. Kept while its value stays the same: the drawing moves them with the text. */
  let found = new Map<string, { value: LiveValue; caret: PresenceTargetLike | null; selection: PresenceTargetLike | null }>();
  const listeners = new Set<() => void>();

  const range = (from: number, to: number): PresenceTargetLike => ({ kind: "doc.range", from, to });

  function mark(peer: LivePeer): PresenceStateLike | null {
    const md = peer.value.md;
    if (!md || !view) return null;
    let at = found.get(peer.id);
    if (at?.value !== peer.value) {
      const doc = view.state.doc;
      const [anchor, head] = [findPlace(doc, md.a), findPlace(doc, md.h)];
      at = {
        value: peer.value,
        caret: head === null ? null : range(head, head),
        selection: head === null || anchor === null || anchor === head ? null : range(anchor, head),
      };
    }
    found.set(peer.id, at);
    return {
      participant: { id: `peer:${peer.id}`, name: md.typing ? `${peer.name} · typing` : peer.name, picture: peer.picture, letter: peer.letter, kind: "human", color: `rp-collab-${2 + peer.color}` },
      caret: at.caret,
      selection: at.selection,
      flashes: [],
      lastActiveAt: peer.lastActiveAt,
    };
  }

  function draw() {
    const peers = live?.peers() ?? [];
    if (!peers.length && !states.length) return;
    found = new Map([...found].filter(([id]) => peers.some((peer) => peer.id === id)));
    states = peers.map(mark).filter((state): state is PresenceStateLike => !!state);
    for (const listener of [...listeners]) listener();
  }

  /** Every place is looked for again: another text is shown now. */
  function redraw() {
    found.clear();
    draw();
  }

  function tell() {
    if (!live || !view) return;
    const { doc, selection } = view.state;
    live.publish({ md: { a: placeAt(doc, selection.main.anchor), h: placeAt(doc, selection.main.head), typing } });
  }

  function typed() {
    typing = true;
    if (typingTimer) clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      typing = false;
      typingTimer = null;
      tell();
    }, TYPING_MS);
  }

  function update(u: ViewUpdate) {
    if (u.docChanged) {
      // A lost place can be there now; after a load every place is a new question.
      const lost = byPerson(u) ? [...found].filter(([, at]) => !at.caret).map(([id]) => id) : [...found.keys()];
      for (const id of lost) found.delete(id);
      if (lost.length) queueMicrotask(draw);
    }
    if (!byPerson(u) || !(u.docChanged || u.selectionSet)) return;
    if (u.docChanged) typed();
    tell();
  }

  const bridge = ViewPlugin.define((shown) => {
    view = shown;
    queueMicrotask(redraw);
    return {
      update,
      destroy() {
        if (view === shown) view = null;
      },
    };
  });

  return {
    extension: [
      bridge,
      presenceExtension({
        list: () => states,
        subscribe(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
      }, options),
    ],
    attach(next) {
      stop?.();
      live = next;
      stop = next?.subscribe(draw) ?? null;
      if (!next && typingTimer) {
        clearTimeout(typingTimer);
        typingTimer = null;
        typing = false;
      }
      redraw();
    },
  };
}
