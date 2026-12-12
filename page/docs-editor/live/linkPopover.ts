// Link popover for the live editor: hovering a Markdown link (or ⌘K) shows a small box with the
// link's address, which can be changed in place, opened or removed. The link's Markdown is never
// shown for this.

import { syntaxTree } from "@codemirror/language";
import { type EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, showTooltip, type Tooltip, type TooltipView } from "@codemirror/view";
import { livePreviewHost } from "./livePreview.js";

/** A `[text](url)` link: the whole link, its text and its address (`urlFrom === urlTo` when empty). */
export interface LinkAt {
  from: number;
  to: number;
  textFrom: number;
  textTo: number;
  urlFrom: number;
  urlTo: number;
  url: string;
}

/** The inline `[text](url)` link around `pos`, or null (reference links and callouts are not). */
export function linkAt(state: EditorState, pos: number): LinkAt | null {
  for (const side of [1, -1] as const) {
    for (let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, side); node; node = node.parent) {
      if (node.name !== "Link") continue;
      if (state.sliceDoc(node.from, node.from + 2) === "[!") return null;
      const marks = node.getChildren("LinkMark");
      if (marks.length < 3 || state.sliceDoc(marks[2].from, marks[2].to) !== "(") return null;
      const url = node.getChild("URL");
      const urlFrom = url ? url.from : marks[2].to;
      const urlTo = url ? url.to : marks[2].to;
      let text = state.sliceDoc(urlFrom, urlTo);
      if (text.startsWith("<") && text.endsWith(">")) text = text.slice(1, -1);
      return { from: node.from, to: node.to, textFrom: marks[0].to, textTo: marks[1].from, urlFrom, urlTo, url: text };
    }
  }
  return null;
}

/** The address as Markdown link destination text (wrapped in `<>` when it has spaces). */
export function linkDestination(url: string): string {
  return /[\s()<>]/.test(url) ? `<${url.replace(/[<>]/g, (c) => encodeURIComponent(c))}>` : url;
}

/** Sets the address of the link at `pos`; an empty address removes the link and keeps its text. */
export function setLinkUrl(view: EditorView, pos: number, url: string): boolean {
  const link = linkAt(view.state, pos);
  if (!link) return false;
  const next = url.trim();
  if (!next) return unlink(view, pos);
  if (next === link.url) return true;
  view.dispatch({ changes: { from: link.urlFrom, to: link.urlTo, insert: linkDestination(next) }, userEvent: "input.link" });
  return true;
}

/** Replaces the link at `pos` with its text. */
export function unlink(view: EditorView, pos: number): boolean {
  const link = linkAt(view.state, pos);
  if (!link) return false;
  view.dispatch({
    changes: { from: link.from, to: link.to, insert: view.state.sliceDoc(link.textFrom, link.textTo) },
    userEvent: "delete.link",
  });
  return true;
}

// ── Popover state ────────────────────────────────────────────────────────────────────────────

interface Popover {
  /** "link": an existing link at `pos`; "new": a link to make from the selection [pos, end). */
  mode: "link" | "new";
  pos: number;
  end: number;
  /** Focus the address field when shown (⌘K), rather than only showing it (hover). */
  focus: boolean;
  tooltip: Tooltip;
}

const openPopover = StateEffect.define<Omit<Popover, "tooltip"> | null>();

const popoverField = StateField.define<Popover | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(openPopover)) continue;
      if (!effect.value) return null;
      const next = effect.value;
      // The same popover (same link, same mode) keeps its box; anything else makes a new one.
      if (value && value.mode === next.mode && value.pos === next.pos && !next.focus) return value;
      // A new create function: CodeMirror reuses a tooltip's box for the same function.
      return { ...next, tooltip: { pos: next.pos, above: false, arrow: false, create: (view) => createPopover(view) } };
    }
    if (!value || !tr.docChanged) return value;
    const pos = tr.changes.mapPos(value.pos, 1);
    const end = tr.changes.mapPos(value.end, -1);
    if (value.mode === "link" && !linkAt(tr.state, pos)) return null;
    return { ...value, pos, end, tooltip: { ...value.tooltip, pos } };
  },
  provide: (field) => showTooltip.from(field, (value) => value?.tooltip ?? null),
});

const hideTimers = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

function cancelHide(view: EditorView): void {
  clearTimeout(hideTimers.get(view));
}

function scheduleHide(view: EditorView, delay = 250): void {
  cancelHide(view);
  hideTimers.set(view, setTimeout(() => {
    const value = view.state.field(popoverField, false);
    if (!value || !view.dom.isConnected) return;
    const box = view.dom.querySelector<HTMLElement>(".cm-rp-link-popover");
    if (box && (box.matches(":hover") || box.contains(box.ownerDocument.activeElement))) return;
    const hovered = view.contentDOM.querySelector(".cm-rp-link:hover");
    if (hovered && value.mode === "link" && linkAt(view.state, view.posAtDOM(hovered))) return;
    view.dispatch({ effects: openPopover.of(null) });
  }, delay));
}

function closePopover(view: EditorView, refocus: boolean): void {
  cancelHide(view);
  if (view.state.field(popoverField, false)) view.dispatch({ effects: openPopover.of(null) });
  if (refocus) view.focus();
}

function icon(paths: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.innerHTML = paths;
  return svg;
}

const ICON_LINK = '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>';
const ICON_OPEN = '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>';
const ICON_UNLINK = '<path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"/><line x1="8" x2="8" y1="2" y2="5"/><line x1="2" x2="5" y1="8" y2="8"/><line x1="16" x2="16" y1="19" y2="22"/><line x1="19" x2="22" y1="16" y2="16"/>';

function button(title: string, svg: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "cm-rp-link-popover__button";
  b.title = title;
  b.setAttribute("aria-label", title);
  b.appendChild(icon(svg));
  b.addEventListener("mousedown", (event) => event.preventDefault());
  b.addEventListener("click", (event) => { event.preventDefault(); onClick(); });
  return b;
}

function createPopover(view: EditorView): TooltipView {
  const state = view.state.field(popoverField)!;
  const readOnly = view.state.readOnly;
  const dom = document.createElement("div");
  dom.className = "cm-rp-link-popover";
  const glyph = icon(ICON_LINK);
  glyph.classList.add("cm-rp-link-popover__icon");
  const input = document.createElement("input");
  input.className = "cm-rp-link-popover__input";
  input.type = "text";
  input.spellcheck = false;
  input.placeholder = "Paste or type a link";
  input.setAttribute("aria-label", "Link address");
  input.readOnly = readOnly;
  const current = () => view.state.field(popoverField, false);
  const initial = state.mode === "link" ? linkAt(view.state, state.pos)?.url ?? "" : "";
  input.value = initial;
  let done = false;

  const commit = () => {
    if (done || readOnly) return;
    const value = current();
    if (!value) return;
    const url = input.value.trim();
    if (value.mode === "link") {
      if (url !== (linkAt(view.state, value.pos)?.url ?? "")) setLinkUrl(view, value.pos, url);
    } else if (url) {
      const text = view.state.sliceDoc(value.pos, value.end) || url;
      const insert = `[${text.replace(/([[\]])/g, "\\$1")}](${linkDestination(url)})`;
      view.dispatch({
        changes: { from: value.pos, to: value.end, insert },
        selection: { anchor: value.pos + insert.length },
        userEvent: "input.link",
      });
    }
  };

  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
      done = true;
      closePopover(view, true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      done = true;
      closePopover(view, true);
    }
  });
  input.addEventListener("blur", () => {
    commit();
    done = true;
    // Leaving the box for the page closes it; a hover keeps it until the pointer leaves.
    scheduleHide(view, 0);
  });
  input.addEventListener("focus", () => { done = false; });
  dom.addEventListener("mouseenter", () => cancelHide(view));
  dom.addEventListener("mouseleave", () => { if (!dom.contains(document.activeElement)) scheduleHide(view); });

  dom.append(glyph, input);
  if (state.mode === "link") {
    dom.append(button("Open link", ICON_OPEN, () => {
      const url = input.value.trim();
      if (url) view.state.facet(livePreviewHost).current.openLink?.(url);
    }));
    if (!readOnly) {
      dom.append(button("Remove link", ICON_UNLINK, () => {
        const value = current();
        done = true;
        if (value) unlink(view, value.pos);
        closePopover(view, false);
      }));
    }
  }

  return {
    dom,
    mount() {
      if (state.focus) {
        input.focus();
        input.select();
      }
    },
    update(update) {
      // Another edit changed the address under the box (undo, a collaborator): show it.
      if (!update.docChanged || dom.contains(document.activeElement)) return;
      const value = update.state.field(popoverField, false);
      if (value?.mode === "link") input.value = linkAt(update.state, value.pos)?.url ?? "";
    },
  };
}

/** ⌘K: the popover for the link at the cursor, or for making a link from the selection. */
export function editLink(view: EditorView): boolean {
  const range = view.state.selection.main;
  const link = linkAt(view.state, range.head);
  if (link) {
    view.dispatch({ effects: openPopover.of({ mode: "link", pos: link.textFrom, end: link.textTo, focus: true }) });
  } else {
    if (view.state.readOnly) return false;
    view.dispatch({ effects: openPopover.of({ mode: "new", pos: range.from, end: range.to, focus: true }) });
  }
  return true;
}

const hover = ViewPlugin.fromClass(class {
  showTimer: ReturnType<typeof setTimeout> | undefined;
  hovered: Element | null = null;
  constructor(readonly view: EditorView) {}
  destroy() {
    clearTimeout(this.showTimer);
    cancelHide(this.view);
  }
}, {
  eventHandlers: {
    mouseover(event) {
      const target = event.target instanceof Element ? event.target.closest(".cm-rp-link") : null;
      if (target === this.hovered) return;
      this.hovered = target;
      clearTimeout(this.showTimer);
      if (!target) {
        if (this.view.state.field(popoverField, false)?.mode === "link") scheduleHide(this.view);
        return;
      }
      cancelHide(this.view);
      this.showTimer = setTimeout(() => {
        if (!target.isConnected || !target.matches(":hover")) return;
        const box = this.view.dom.querySelector(".cm-rp-link-popover");
        if (box?.contains(document.activeElement)) return;
        const link = linkAt(this.view.state, this.view.posAtDOM(target));
        if (!link) return;
        this.view.dispatch({ effects: openPopover.of({ mode: "link", pos: link.textFrom, end: link.textTo, focus: false }) });
      }, 300);
    },
    mouseleave() {
      this.hovered = null;
      clearTimeout(this.showTimer);
      if (this.view.state.field(popoverField, false)?.mode === "link") scheduleHide(this.view);
    },
  },
});

export function linkPopover(): Extension {
  return [popoverField, hover];
}
