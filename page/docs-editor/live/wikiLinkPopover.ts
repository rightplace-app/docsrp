// Doc-link popover for the live editor: hovering or clicking a `[[target#anchor|alias]]`
// link (or ⌘K) shows the same small box as a URL link, where its target can be edited,
// opened or removed. The link's Markdown brackets stay hidden.

import { type EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, showTooltip, type Tooltip, type TooltipView } from "@codemirror/view";
import { livePreviewHost } from "./livePreview.js";

const WIKI = /\[\[([^\]\n|#]*)(#[^\]\n|]*)?(?:\|([^\]\n]*))?\]\]/g;

/** A `[[target#anchor|alias]]` doc link and the display range that is shown for it. */
export interface WikiLinkAt {
  from: number;
  to: number;
  /** The target text that may be edited (target plus optional #anchor). */
  destFrom: number;
  destTo: number;
  dest: string;
  target: string;
  anchor?: string;
  alias?: string;
  displayFrom: number;
  displayTo: number;
}

/** The wiki link around `pos`, or null. */
export function wikiLinkAt(state: EditorState, pos: number): WikiLinkAt | null {
  const clamped = Math.max(0, Math.min(pos, state.doc.length));
  const line = state.doc.lineAt(clamped);
  const text = line.text;
  if (!text.includes("[[")) return null;
  WIKI.lastIndex = 0;
  for (let m; (m = WIKI.exec(text));) {
    const from = line.from + m.index;
    const to = from + m[0].length;
    if (clamped < from || clamped > to) continue;
    const targetRaw = m[1] ?? "";
    const anchorRaw = m[2] ?? "";
    const alias = m[3];
    const dest = `${targetRaw}${anchorRaw}`.trim();
    const destFrom = from + 2;
    const destTo = destFrom + targetRaw.length + anchorRaw.length;
    const hasAlias = alias !== undefined && alias.length > 0;
    const displayFrom = hasAlias ? to - 2 - alias.length : from + 2;
    const displayTo = to - 2;
    return {
      from,
      to,
      destFrom,
      destTo,
      dest,
      target: targetRaw.trim(),
      anchor: anchorRaw ? anchorRaw.slice(1) : undefined,
      alias,
      displayFrom,
      displayTo,
    };
  }
  return null;
}

/** Sets the target of the doc link at `pos`; an empty target removes the link and keeps its text. */
export function setWikiLinkDest(view: EditorView, pos: number, raw: string): boolean {
  const link = wikiLinkAt(view.state, pos);
  if (!link) return false;
  const next = raw.trim();
  if (!next) return unlinkWikiLink(view, pos);
  if (next === link.dest) return true;
  view.dispatch({
    changes: { from: link.destFrom, to: link.destTo, insert: next },
    userEvent: "input.link",
  });
  return true;
}

/** Replaces the doc link at `pos` with its shown text. */
export function unlinkWikiLink(view: EditorView, pos: number): boolean {
  const link = wikiLinkAt(view.state, pos);
  if (!link) return false;
  const shown = link.alias !== undefined && link.alias.length > 0 ? link.alias : link.target;
  view.dispatch({
    changes: { from: link.from, to: link.to, insert: shown },
    userEvent: "delete.link",
  });
  return true;
}

/** Opens a doc link from a target like `Note#Heading`. */
export function openWikiLink(view: EditorView, dest: string): void {
  const value = dest.trim();
  if (!value) return;
  const hash = value.indexOf("#");
  const target = (hash >= 0 ? value.slice(0, hash) : value).trim();
  const anchor = hash >= 0 ? value.slice(hash + 1) : undefined;
  if (target) view.state.facet(livePreviewHost).current.onWikiLinkClick?.(target, anchor);
}

// ── Popover state ────────────────────────────────────────────────────────────────────────────

interface Popover {
  pos: number;
  /** Focus the target field when shown (⌘K), rather than only showing it (hover/click). */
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
      if (value && value.pos === next.pos && !next.focus) return value;
      return { ...next, tooltip: { pos: next.pos, above: false, arrow: false, create: (view) => createPopover(view) } };
    }
    if (!value || !tr.docChanged) return value;
    const pos = tr.changes.mapPos(value.pos, 1);
    if (!wikiLinkAt(tr.state, pos)) return null;
    return { ...value, pos, tooltip: { ...value.tooltip, pos } };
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
    const box = view.dom.querySelector<HTMLElement>(".cm-rp-wiki-popover");
    if (box && (box.matches(":hover") || box.contains(box.ownerDocument.activeElement))) return;
    const hovered = view.contentDOM.querySelector(".cm-rp-wiki:hover");
    if (hovered && wikiLinkAt(view.state, view.posAtDOM(hovered))) return;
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
  dom.className = "cm-rp-link-popover cm-rp-wiki-popover";
  const glyph = icon(ICON_LINK);
  glyph.classList.add("cm-rp-link-popover__icon");
  const input = document.createElement("input");
  input.className = "cm-rp-link-popover__input";
  input.type = "text";
  input.spellcheck = false;
  input.placeholder = "Link to doc";
  input.setAttribute("aria-label", "Linked document");
  input.readOnly = readOnly;
  const current = () => view.state.field(popoverField, false);
  input.value = wikiLinkAt(view.state, state.pos)?.dest ?? "";
  let done = false;

  const commit = () => {
    if (done || readOnly) return;
    const value = current();
    if (!value) return;
    const link = wikiLinkAt(view.state, value.pos);
    if (!link) return;
    const next = input.value.trim();
    if (next !== link.dest) setWikiLinkDest(view, value.pos, next);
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
    scheduleHide(view, 0);
  });
  input.addEventListener("focus", () => { done = false; });
  dom.addEventListener("mouseenter", () => cancelHide(view));
  dom.addEventListener("mouseleave", () => { if (!dom.contains(document.activeElement)) scheduleHide(view); });

  dom.append(glyph, input);
  dom.append(button("Open doc", ICON_OPEN, () => openWikiLink(view, input.value)));
  if (!readOnly) {
    dom.append(button("Remove link", ICON_UNLINK, () => {
      const value = current();
      done = true;
      if (value) unlinkWikiLink(view, value.pos);
      closePopover(view, false);
    }));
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
      if (!update.docChanged || dom.contains(document.activeElement)) return;
      const value = update.state.field(popoverField, false);
      if (value) input.value = wikiLinkAt(update.state, value.pos)?.dest ?? "";
    },
  };
}

/** ⌘K on a doc link: the popover for editing, opening or removing it. */
export function editWikiLink(view: EditorView): boolean {
  const range = view.state.selection.main;
  const link = wikiLinkAt(view.state, range.head);
  if (!link) return false;
  view.dispatch({ effects: openPopover.of({ pos: link.displayFrom, focus: true }) });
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
      const target = event.target instanceof Element ? event.target.closest(".cm-rp-wiki") : null;
      if (target === this.hovered) return;
      this.hovered = target;
      clearTimeout(this.showTimer);
      if (!target) {
        if (this.view.state.field(popoverField, false)) scheduleHide(this.view);
        return;
      }
      cancelHide(this.view);
      this.showTimer = setTimeout(() => {
        if (!target.isConnected || !target.matches(":hover")) return;
        const box = this.view.dom.querySelector(".cm-rp-wiki-popover");
        if (box?.contains(document.activeElement)) return;
        const link = wikiLinkAt(this.view.state, this.view.posAtDOM(target));
        if (!link) return;
        this.view.dispatch({ effects: openPopover.of({ pos: link.displayFrom, focus: false }) });
      }, 300);
    },
    mousedown(event) {
      // A plain click shows the menu at once instead of following the link; Cmd/Ctrl+click
      // follows it directly (the livePreview click handler). Let the click also place the caret.
      if (event.button !== 0 || event.metaKey || event.ctrlKey) return false;
      const target = event.target instanceof Element ? event.target.closest(".cm-rp-wiki") : null;
      if (!target) return false;
      const link = wikiLinkAt(this.view.state, this.view.posAtDOM(target));
      if (!link) return false;
      clearTimeout(this.showTimer);
      cancelHide(this.view);
      this.view.dispatch({ effects: openPopover.of({ pos: link.displayFrom, focus: false }) });
      return false;
    },
    mouseleave() {
      this.hovered = null;
      clearTimeout(this.showTimer);
      if (this.view.state.field(popoverField, false)) scheduleHide(this.view);
    },
  },
});

export function wikiLinkPopover(): Extension {
  return [popoverField, hover];
}
