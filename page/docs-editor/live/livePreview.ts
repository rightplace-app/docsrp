// Live Preview: Markdown formatting drawn with decorations on the visible lines only
// (design docs/design/docs-applet/live-markdown-editor.md, "Live Preview").
// A construct shows its Markdown marks while the selection touches it; otherwise the marks are
// hidden and the content is styled.

import { syntaxTree } from "@codemirror/language";
import { cachedDiagram, renderDiagram } from "./mermaid";
import { type EditorState, type Range, RangeSetBuilder, StateEffect, StateField, type Extension, Facet } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { redo, undo } from "@codemirror/commands";
import { toggleTaskAt } from "./commands.js";
import { applyTableOp, cellEdit, splitRow, tableCells } from "./table.js";

export interface LiveImageClick {
  src: string;
  from: number;
  to: number;
  alt: string;
}

export interface LivePreviewHost {
  resolveImageSrc?: (src: string) => string;
  resolveWikiLink?: (target: string) => unknown | null;
  onWikiLinkClick?: (target: string, anchor?: string) => void;
  onTagClick?: (tag: string) => void;
  openLink?: (url: string) => void;
}

/** Selects one Markdown image in the editor; null clears the selection. */
export const setSelectedImageEffect = StateEffect.define<LiveImageClick | null>();

export const selectedImageField = StateField.define<LiveImageClick | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    for (const effect of tr.effects) if (effect.is(setSelectedImageEffect)) next = effect.value;
    if (!next) return null;
    if (tr.docChanged) return null;
    return next;
  },
});

/** The host callbacks, read at draw and click time (the editor updates the ref). */
export const livePreviewHost = Facet.define<{ current: LivePreviewHost }, { current: LivePreviewHost }>({
  combine: (values) => values[0] ?? { current: {} },
});

/** Turns all of Live Preview off (source mode). */
export const sourceModeEffect = StateEffect.define<boolean>();
export const sourceModeField = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(sourceModeEffect)) value = effect.value;
    return value;
  },
});

const hide = Decoration.replace({});
const lineClass = (cls: string) => Decoration.line({ class: cls });
const mark = (cls: string, attributes?: Record<string, string>) => Decoration.mark({ class: cls, attributes });

class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-rp-bullet";
    span.textContent = "•";
    return span;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly bracket: number) { super(); }
  eq(other: CheckboxWidget) { return other.checked === this.checked && other.bracket === this.bracket; }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-rp-task";
    box.checked = this.checked;
    box.setAttribute("aria-label", this.checked ? "Done" : "Not done");
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("click", (event) => {
      event.preventDefault();
      if (!view.state.readOnly) toggleTaskAt(view, this.bracket);
    });
    return box;
  }
  ignoreEvent() { return true; }
}

class LabelWidget extends WidgetType {
  constructor(readonly label: string) { super(); }
  eq(other: LabelWidget) { return other.label === this.label; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-rp-callout-label";
    span.textContent = this.label;
    return span;
  }
}

class RuleWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const hr = document.createElement("span");
    hr.className = "cm-rp-rule";
    return hr;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly resolved: string,
    readonly alt: string,
    readonly width: string | null,
    readonly from: number,
    readonly to: number,
    readonly selected: boolean,
  ) { super(); }
  eq(other: ImageWidget) {
    return other.src === this.src && other.resolved === this.resolved && other.alt === this.alt
      && other.width === this.width && other.from === this.from && other.to === this.to
      && other.selected === this.selected;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = this.selected ? "cm-rp-image cm-rp-image--selected" : "cm-rp-image";
    wrap.dataset.rpImageSrc = this.src;
    wrap.dataset.rpImageFrom = String(this.from);
    wrap.dataset.rpImageTo = String(this.to);
    const img = document.createElement("img");
    img.src = this.resolved;
    img.alt = this.alt;
    img.draggable = false;
    if (this.width) img.style.width = /^\d+$/.test(this.width) ? `${this.width}px` : this.width;
    wrap.appendChild(img);
    wrap.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || view.state.readOnly) return;
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({
        effects: setSelectedImageEffect.of({ src: this.src, from: this.from, to: this.to, alt: this.alt }),
      });
    });
    return wrap;
  }
  get estimatedHeight() { return 200; }
}

const WIKI = /\[\[([^\]\n|#]*)(#[^\]\n|]*)?(?:\|([^\]\n]*))?\]\]/g;
const TAG = /(^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;
const HIGHLIGHT = /==(?!=|\s)([^\n]+?)(?<!\s)==(?!=)/g;
const HTML_IMG = /<img\b[^>]*>/gi;
const CALLOUT = /^>\s*\[!(\w+)\]([+-])?\s*(.*)$/;

function attr(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return match ? (match[2] ?? match[3] ?? match[4] ?? "") : null;
}

/** False while drawing for an unfocused editor: an opened note shows formatting, not marks. */
let selectionShown = true;

function touches(state: EditorState, from: number, to: number): boolean {
  if (!selectionShown) return false;
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

function lineTouched(state: EditorState, from: number, to: number): boolean {
  const start = state.doc.lineAt(from).from;
  const end = state.doc.lineAt(to).to;
  return touches(state, start, end);
}

function indentLevel(ws: string): number {
  let cols = 0;
  for (let i = 0; i < ws.length; i++) cols += ws[i] === "\t" ? 4 : 1;
  return cols / 2;
}

const CODE_NODES = new Set(["InlineCode", "FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock"]);

function inCode(state: EditorState, pos: number): boolean {
  let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, 1);
  for (; node; node = node.parent) if (CODE_NODES.has(node.name)) return true;
  return false;
}

function build(view: EditorView): DecorationSet {
  const { state } = view;
  if (state.field(sourceModeField, false)) return Decoration.none;
  const host = state.facet(livePreviewHost).current;
  const selectedImage = state.field(selectedImageField, false);
  const out: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  selectionShown = view.hasFocus;
  try {

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;
        const heading = /^ATXHeading(\d)$/.exec(name) ?? /^SetextHeading(\d)$/.exec(name);
        if (heading) {
          const line = state.doc.lineAt(node.from);
          out.push(lineClass(`cm-rp-h cm-rp-h${heading[1]}`).range(line.from));
          return;
        }
        switch (name) {
          case "HeaderMark": {
            if (lineTouched(state, node.from, node.to)) return;
            const parent = node.node.parent?.name ?? "";
            if (parent.startsWith("SetextHeading")) {
              out.push(hide.range(node.from, node.to));
              return;
            }
            // `## ` (the mark and the space after it), or a closing `##`.
            let end = node.to;
            if (state.sliceDoc(end, end + 1) === " ") end++;
            out.push(hide.range(node.from, end));
            return;
          }
          case "EmphasisMark":
          case "StrikethroughMark":
          case "CodeMark": {
            const parent = node.node.parent;
            if (!parent || parent.name === "FencedCode") return;
            if (touches(state, parent.from, parent.to)) return;
            out.push(hide.range(node.from, node.to));
            return;
          }
          case "Emphasis":
            out.push(mark("cm-rp-em").range(node.from, node.to));
            return;
          case "StrongEmphasis":
            out.push(mark("cm-rp-strong").range(node.from, node.to));
            return;
          case "Strikethrough":
            out.push(mark("cm-rp-strike").range(node.from, node.to));
            return;
          case "InlineCode":
            out.push(mark("cm-rp-code").range(node.from, node.to));
            return;
          case "Link": {
            // `[!type]` opens a callout; it is not a link.
            if (state.sliceDoc(node.from, node.from + 2) === "[!") return false;
            const n = node.node;
            const marks = n.getChildren("LinkMark");
            const url = n.getChild("URL");
            // Only inline `[text](url)` links, which the UI creates, are links here. A bare
            // `[text]` (shortcut/reference syntax) stays ordinary editable text: typing brackets
            // must not turn words into link code or require escaping. A `[target]` inside
            // `[[target]]` is a doc link, not a bare bracket; its own preview style applies.
            const isInline = marks.length >= 3 && state.sliceDoc(marks[2].from, marks[2].to) === "(";
            if (!isInline) {
              const inWiki = node.from > 0 && node.to < state.doc.length
                && state.sliceDoc(node.from - 1, node.from) === "["
                && state.sliceDoc(node.to, node.to + 1) === "]";
              if (!inWiki) out.push(mark("cm-rp-nolink").range(node.from, node.to));
              return false;
            }
            if (marks.length < 2 || node.to <= node.from) return;
            const textEnd = marks[1].from;
            const href = url ? state.sliceDoc(url.from, url.to) : "";
            out.push(mark("cm-rp-link", { "data-href": href }).range(marks[0].to, Math.max(marks[0].to, textEnd)));
            // The marks stay hidden while the text is edited; the address is edited in the link
            // popover (linkPopover.ts). A link with no text shows its Markdown, or nothing would show.
            if (textEnd > marks[0].to || !touches(state, node.from, node.to)) {
              out.push(hide.range(marks[0].from, marks[0].to));
              out.push(hide.range(textEnd, node.to));
            }
            return false;
          }
          case "Image": {
            const n = node.node;
            const url = n.getChild("URL");
            const marks = n.getChildren("LinkMark");
            if (!url || marks.length < 2) return false;
            const src = state.sliceDoc(url.from, url.to);
            const alt = state.sliceDoc(marks[0].to, marks[1].from);
            const resolved = host.resolveImageSrc ? host.resolveImageSrc(src) : src;
            const selected = selectedImage?.from === node.from && selectedImage?.to === node.to;
            const widget = new ImageWidget(src, resolved, alt, null, node.from, node.to, selected);
            out.push(Decoration.replace({ widget }).range(node.from, node.to));
            return false;
          }
          case "ListItem": {
            const listName = node.node.parent?.name;
            const task = node.node.getChild("Task");
            const isTask = !!task;
            if (!isTask && listName !== "BulletList") return;
            const firstLine = state.doc.lineAt(node.from);
            const firstIndent = /^(\s*)/.exec(firstLine.text)?.[1] ?? "";
            const level = indentLevel(firstIndent);
            const content = task ?? node.node.getChild("Paragraph");
            const contentEndLine = content ? state.doc.lineAt(content.to).number : firstLine.number;
            const cls = isTask ? "cm-rp-task-cont" : "cm-rp-bullet-cont";
            for (let n = firstLine.number + 1; n <= contentEndLine; n++) {
              const contLine = state.doc.line(n);
              if (contLine.from > to || contLine.to < from) continue;
              if (!contLine.text.trim()) continue;
              out.push(Decoration.line({
                class: cls,
                attributes: { style: `--rp-list-level: ${level};` },
              }).range(contLine.from));
              const lead = /^(\s+)/.exec(contLine.text)?.[1];
              if (lead && !touches(state, contLine.from, contLine.from + lead.length - 1)) {
                out.push(hide.range(contLine.from, contLine.from + lead.length));
              }
            }
            // An empty continuation line right after the item (e.g. just created with Shift+Enter)
            // is not yet part of the Task/Paragraph node; keep the caret aligned under the item text.
            if (contentEndLine < state.doc.lines) {
              const nextLine = state.doc.line(contentEndLine + 1);
              if (nextLine.from <= to && nextLine.to >= from && /^[ \t]+$/.test(nextLine.text)
                && indentLevel(nextLine.text) >= level + 1) {
                out.push(Decoration.line({
                  class: cls,
                  attributes: { style: `--rp-list-level: ${level};` },
                }).range(nextLine.from));
                if (!touches(state, nextLine.from, nextLine.to - 1)) {
                  out.push(hide.range(nextLine.from, nextLine.to));
                }
              }
            }
            return;
          }
          case "ListMark": {
            const item = node.node.parent;
            const listName = item?.parent?.name;
            const isTask = !!item?.getChild("Task") || !!item?.getChild("Paragraph")?.getChild("Task");
            if (listName === "BulletList" && !isTask && !touches(state, node.from, node.to)) {
              const line = state.doc.lineAt(node.from);
              const indent = /^(\s*)/.exec(line.text)?.[1] ?? "";
              const start = line.from + indent.length;
              const level = indentLevel(indent);
              out.push(Decoration.line({
                class: "cm-rp-bullet-line",
                attributes: { style: `--rp-list-level: ${level};` },
              }).range(line.from));
              if (indent.length > 0 && !touches(state, line.from, start)) {
                out.push(hide.range(line.from, start));
              }
              const afterSpace = state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
              out.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, afterSpace));
            }
            return;
          }
          case "TaskMarker": {
            const checked = /x/i.test(state.sliceDoc(node.from, node.to));
            if (touches(state, node.from, node.to)) return;
            // Hide the list mark before the box: `- [ ]` reads as one checkbox.
            const line = state.doc.lineAt(node.from);
            const listMark = /^(\s*)([-*+]|\d+[.)])\s+$/.exec(state.sliceDoc(line.from, node.from));
            const indent = listMark ? listMark[1] : "";
            const start = listMark ? line.from + indent.length : node.from;
            const level = indentLevel(indent);
            out.push(Decoration.line({
              class: checked ? "cm-rp-task-line cm-rp-task-done" : "cm-rp-task-line",
              attributes: { style: `--rp-list-level: ${level};` },
            }).range(line.from));
            if (indent.length > 0 && !touches(state, line.from, start)) {
              out.push(hide.range(line.from, start));
            }
            const afterSpace = state.sliceDoc(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            out.push(Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }).range(start, afterSpace));
            return;
          }
          case "Blockquote": {
            const first = state.doc.lineAt(node.from);
            const callout = CALLOUT.exec(first.text);
            const last = state.doc.lineAt(node.to);
            for (let n = first.number; n <= last.number; n++) {
              const line = state.doc.line(n);
              if (line.from > to || line.to < from) continue;
              out.push(lineClass(callout ? `cm-rp-callout cm-rp-callout--${callout[1].toLowerCase()}${n === first.number ? " cm-rp-callout__title" : ""}` : "cm-rp-quote").range(line.from));
            }
            // `[!type]` (and `+`/`-`) is hidden on a callout title line that is not being edited; a
            // title-less callout shows its type name instead.
            if (callout && !lineTouched(state, first.from, first.to)) {
              const marker = /\[!\w+\][+-]?\s*/.exec(first.text);
              if (marker) {
                const start = first.from + marker.index;
                const end = start + marker[0].length;
                const label = callout[1].charAt(0).toUpperCase() + callout[1].slice(1).toLowerCase();
                out.push(callout[3].trim()
                  ? hide.range(start, end)
                  : Decoration.replace({ widget: new LabelWidget(label) }).range(start, end));
              }
            }
            return;
          }
          case "QuoteMark": {
            if (lineTouched(state, node.from, node.to)) return;
            let end = node.to;
            if (state.sliceDoc(end, end + 1) === " ") end++;
            out.push(hide.range(node.from, end));
            return;
          }
          case "HorizontalRule": {
            if (lineTouched(state, node.from, node.to)) return;
            out.push(Decoration.replace({ widget: new RuleWidget() }).range(node.from, node.to));
            return;
          }
          case "FencedCode": {
            const first = state.doc.lineAt(node.from);
            const last = state.doc.lineAt(node.to);
            for (let n = first.number; n <= last.number; n++) {
              const line = state.doc.line(n);
              if (line.from > to || line.to < from) continue;
              const edge = n === first.number ? " cm-rp-fence--first" : n === last.number ? " cm-rp-fence--last" : "";
              out.push(lineClass(`cm-rp-fence${edge}`).range(line.from));
            }
            return;
          }
          case "HTMLTag":
          case "HTMLBlock": {
            const text = state.sliceDoc(node.from, node.to);
            HTML_IMG.lastIndex = 0;
            for (let m; (m = HTML_IMG.exec(text));) {
              const src = attr(m[0], "src");
              if (!src) continue;
              const start = node.from + m.index;
              const end = start + m[0].length;
              const resolved = host.resolveImageSrc ? host.resolveImageSrc(src) : src;
              const selected = selectedImage?.from === start && selectedImage?.to === end;
              const widget = new ImageWidget(src, resolved, attr(m[0], "alt") ?? "", attr(m[0], "width"), start, end, selected);
              out.push(Decoration.replace({ widget }).range(start, end));
            }
            return false;
          }
        }
        return;
      },
    });

    // Docs syntax that the Markdown grammar does not know: wiki links, tags, ==highlight==.
    for (let pos = from; pos <= to;) {
      const line = state.doc.lineAt(pos);
      const text = line.text;
      if (text.includes("[[")) {
        WIKI.lastIndex = 0;
        for (let m; (m = WIKI.exec(text));) {
          const start = line.from + m.index;
          const end = start + m[0].length;
          if (inCode(state, start)) continue;
          const target = m[1].trim();
          const anchor = m[2]?.slice(1);
          const resolved = host.resolveWikiLink ? host.resolveWikiLink(target) !== null : true;
          const cls = `cm-rp-wiki${resolved ? "" : " cm-rp-wiki--unresolved"}`;
          const attrs = { "data-wiki-link": target, ...(anchor ? { "data-wiki-anchor": anchor } : {}) };
          // Like a URL link, the Markdown brackets stay hidden while editing; the target is
          // edited in the doc-link popover (wikiLinkPopover.ts), and the whole shown text keeps
          // its spaces and link styling.
          const hasAlias = m[3] !== undefined && m[3].length > 0;
          const shownFrom = hasAlias ? end - 2 - m[3].length : start + 2;
          const shownTo = end - 2;
          out.push(hide.range(start, shownFrom));
          if (shownTo > shownFrom) out.push(mark(cls, attrs).range(shownFrom, shownTo));
          out.push(hide.range(shownTo, end));
        }
      }
      if (text.includes("#")) {
        TAG.lastIndex = 0;
        for (let m; (m = TAG.exec(text));) {
          const start = line.from + m.index + m[1].length;
          const end = start + 1 + m[2].length;
          // `# Heading` has a space; `[[a#b]]` and URLs are skipped by the code / link checks.
          if (inCode(state, start)) continue;
          const node = syntaxTree(state).resolveInner(start, 1);
          if (node.name === "URL" || node.name === "HeaderMark" || node.parent?.name === "Link") continue;
          out.push(mark("cm-rp-tag", { "data-tag": m[2] }).range(start, end));
        }
      }
      if (text.includes("==")) {
        HIGHLIGHT.lastIndex = 0;
        for (let m; (m = HIGHLIGHT.exec(text));) {
          const start = line.from + m.index;
          const end = start + m[0].length;
          if (inCode(state, start)) continue;
          if (touches(state, start, end)) {
            out.push(mark("cm-rp-highlight").range(start, end));
          } else {
            out.push(hide.range(start, start + 2));
            out.push(mark("cm-rp-highlight").range(start + 2, end - 2));
            out.push(hide.range(end - 2, end));
          }
        }
      }
      pos = line.to + 1;
    }
  }
  } finally {
    selectionShown = true;
  }
  return Decoration.set(out, true);
}

const inlinePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state) ||
        update.startState.field(sourceModeField, false) !== update.state.field(sourceModeField, false) ||
        update.startState.field(selectedImageField, false) !== update.state.field(selectedImageField, false)
      ) {
        this.decorations = build(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// ── Tables: block widgets, which CodeMirror accepts only from state ─────────────────────────────

/** Cell to focus after the next redraw of a table (a row added by Tab or Enter). */
const pendingCellFocus = new WeakMap<HTMLElement, { row: number; col: number }>();

function tableRange(wrap: HTMLElement): { from: number; to: number } {
  return { from: Number(wrap.dataset.rpTableFrom), to: Number(wrap.dataset.rpTableTo) };
}

function cellAt(wrap: HTMLElement, row: number, col: number): HTMLElement | null {
  return wrap.querySelector<HTMLElement>(`[data-rp-table-row="${row}"][data-rp-table-col="${col}"]`);
}

function placeCaret(cell: HTMLElement, offset: number | "end"): void {
  cell.focus({ preventScroll: true });
  const selection = cell.ownerDocument.getSelection();
  if (!selection) return;
  const range = cell.ownerDocument.createRange();
  const text = cell.firstChild;
  if (text && text.nodeType === Node.TEXT_NODE) {
    const length = text.textContent?.length ?? 0;
    range.setStart(text, offset === "end" ? length : Math.min(offset, length));
  } else {
    range.selectNodeContents(cell);
    range.collapse(false);
  }
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function caretOffset(cell: HTMLElement): number {
  const selection = cell.ownerDocument.getSelection();
  if (!selection || !selection.rangeCount || !cell.contains(selection.anchorNode)) return 0;
  return selection.anchorOffset;
}

/**
 * A Markdown table drawn as a table whose cells are edited in place: each cell's text is written
 * back into that cell of the Markdown, so the table's Markdown is never shown for editing.
 */
class TableWidget extends WidgetType {
  constructor(readonly source: string, readonly from: number) { super(); }
  eq(other: TableWidget) { return other.source === this.source && other.from === this.from; }

  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-rp-table";
    wrap.appendChild(document.createElement("table"));
    this.fill(wrap, view);
    wireTable(wrap, view);
    return wrap;
  }

  updateDOM(dom: HTMLElement, view: EditorView) {
    if (!dom.classList.contains("cm-rp-table")) return false;
    const shown = Array.from(dom.querySelectorAll("tr"), (tr) => Array.from(tr.children, (cell) => cell.textContent ?? ""));
    const next = tableCells(this.source);
    const same = shown.length === next.length && shown.every((row, i) => row.length === next[i].length && row.every((cell, j) => cell === next[i][j]));
    if (same && dom.dataset.rpTableAligns === this.aligns().join(",") && !pendingCellFocus.has(dom)) {
      // The cells already show this text (it was typed into them): keep the DOM and the caret.
      dom.dataset.rpTableFrom = String(this.from);
      dom.dataset.rpTableTo = String(this.from + this.source.length);
      return true;
    }
    this.fill(dom, view);
    return true;
  }

  private aligns(): string[] {
    const delimiter = this.source.split("\n").filter((line) => line.trim() !== "")[1];
    return delimiter ? splitRow(delimiter).map((cell) =>
      cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : "") : [];
  }

  private fill(wrap: HTMLElement, view: EditorView) {
    const doc = wrap.ownerDocument;
    const active = doc.activeElement instanceof HTMLElement && wrap.contains(doc.activeElement) ? doc.activeElement : null;
    const restore = pendingCellFocus.get(wrap) ?? (active?.dataset.rpTableRow !== undefined
      ? { row: Number(active.dataset.rpTableRow), col: Number(active.dataset.rpTableCol), offset: caretOffset(active) }
      : null);
    pendingCellFocus.delete(wrap);
    wrap.dataset.rpTableFrom = String(this.from);
    wrap.dataset.rpTableTo = String(this.from + this.source.length);
    const aligns = this.aligns();
    wrap.dataset.rpTableAligns = aligns.join(",");
    const table = wrap.querySelector("table")!;
    table.replaceChildren();
    const editable = !view.state.readOnly;
    tableCells(this.source).forEach((row, index) => {
      const tr = doc.createElement("tr");
      row.forEach((text, column) => {
        const cell = doc.createElement(index === 0 ? "th" : "td");
        cell.textContent = text;
        // Row 0 is the header; body rows count from 1 (table.ts editTable).
        cell.dataset.rpTableRow = String(index);
        cell.dataset.rpTableCol = String(column);
        if (editable) {
          cell.contentEditable = "plaintext-only";
          // Older engines without plaintext-only fall back to plain contenteditable.
          if (cell.contentEditable !== "plaintext-only") cell.contentEditable = "true";
          cell.spellcheck = false;
        }
        if (aligns[column]) cell.style.textAlign = aligns[column];
        tr.appendChild(cell);
      });
      table.appendChild(tr);
    });
    if (restore) {
      const rows = table.rows.length;
      const row = Math.min(restore.row, rows - 1);
      const cell = cellAt(wrap, row, Math.min(restore.col, (table.rows[row]?.cells.length ?? 1) - 1));
      if (cell) placeCaret(cell, "offset" in restore ? (restore as { offset: number }).offset : "end");
    }
  }

  // Events inside the table are the cells' own (typing, selecting); the context menu goes to the
  // editor, which offers the row and column commands.
  ignoreEvent(event: Event) { return event.type !== "contextmenu"; }
}

/** Writes the cell's text into the Markdown. */
function commitCell(view: EditorView, wrap: HTMLElement, cell: HTMLElement): void {
  if (view.state.readOnly) return;
  const { from, to } = tableRange(wrap);
  const source = view.state.sliceDoc(from, to);
  const row = Number(cell.dataset.rpTableRow);
  const col = Number(cell.dataset.rpTableCol);
  const edit = cellEdit(source, row, col, cell.textContent ?? "");
  if (!edit || source.slice(edit.from, edit.to) === edit.insert) return;
  view.dispatch({
    changes: { from: from + edit.from, to: from + edit.to, insert: edit.insert },
    userEvent: "input.type",
  });
}

/**
 * Puts the cursor in the text above (`side` -1) or below (1) the table: the nearest line with text,
 * since a line typed right against the table would join it as a row. With no such line, a
 * paragraph is opened, a blank line away from the table.
 */
function leaveTable(view: EditorView, wrap: HTMLElement, side: -1 | 1): void {
  const { from, to } = tableRange(wrap);
  const doc = view.state.doc;
  if (side < 0) {
    for (let n = doc.lineAt(from).number - 1; n >= 1; n--) {
      const line = doc.line(n);
      if (line.text.trim() !== "") {
        view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
        view.focus();
        return;
      }
    }
    view.dispatch({ changes: { from, insert: "\n\n" }, selection: { anchor: from }, scrollIntoView: true, userEvent: "input" });
  } else {
    for (let n = doc.lineAt(to).number + 1; n <= doc.lines; n++) {
      const line = doc.line(n);
      if (line.text.trim() !== "") {
        view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
        view.focus();
        return;
      }
    }
    view.dispatch({
      changes: { from: to, to: doc.length, insert: "\n\n" },
      selection: { anchor: to + 2 },
      scrollIntoView: true,
      userEvent: "input",
    });
  }
  view.focus();
}

function wireTable(wrap: HTMLElement, view: EditorView): void {
  const cellOf = (target: EventTarget | null) =>
    target instanceof HTMLElement ? target.closest<HTMLElement>("[data-rp-table-row]") : null;

  wrap.addEventListener("mousedown", (event) => {
    if (event.button === 2) {
      // Prevent macOS/Chromium right-click word-selection from leaking out of
      // the block widget and selecting text below the table.
      event.preventDefault();
      event.stopPropagation();
    }
  });
  wrap.addEventListener("beforeinput", (event) => {
    const type = (event as InputEvent).inputType;
    if (view.state.readOnly || type === "insertParagraph" || type === "insertLineBreak" || type.startsWith("format")) {
      event.preventDefault();
    }
  });
  wrap.addEventListener("input", (event) => {
    const cell = cellOf(event.target);
    if (!cell || (event as InputEvent).isComposing) return;
    commitCell(view, wrap, cell);
  });
  wrap.addEventListener("compositionend", (event) => {
    const cell = cellOf(event.target);
    if (cell) commitCell(view, wrap, cell);
  });
  wrap.addEventListener("paste", (event) => {
    const cell = cellOf(event.target);
    if (!cell) return;
    event.preventDefault();
    const text = (event.clipboardData?.getData("text/plain") ?? "").replace(/\r?\n/g, " ");
    if (text) document.execCommand("insertText", false, text);
  });
  wrap.addEventListener("drop", (event) => { event.preventDefault(); });
  wrap.addEventListener("keydown", (event) => {
    const cell = cellOf(event.target);
    if (!cell || event.isComposing) return;
    const row = Number(cell.dataset.rpTableRow);
    const col = Number(cell.dataset.rpTableCol);
    const table = wrap.querySelector("table")!;
    const lastRow = table.rows.length - 1;
    const lastCol = (table.rows[row]?.cells.length ?? 1) - 1;
    const mod = event.metaKey || event.ctrlKey;
    const go = (r: number, c: number) => {
      const next = cellAt(wrap, r, c);
      if (next) placeCaret(next, "end");
      return !!next;
    };
    const addRowAfter = (r: number, c: number) => {
      if (view.state.readOnly) return;
      const { from, to } = tableRange(wrap);
      pendingCellFocus.set(wrap, { row: r + 1, col: c });
      applyTableOp(view, from, to, "rowBelow", r, c);
      // applyTableOp focuses the editor; give focus back to the new row's cell.
      const next = cellAt(wrap, r + 1, c);
      if (next) placeCaret(next, "end");
    };
    if (mod && !event.altKey && (event.key === "z" || event.key === "Z" || event.key === "y")) {
      event.preventDefault();
      if (event.key === "y" || event.shiftKey) redo(view); else undo(view);
      return;
    }
    if (mod) return;
    switch (event.key) {
      case "Tab":
        event.preventDefault();
        if (event.shiftKey) {
          if (!go(row, col - 1) && row > 0) go(row - 1, (table.rows[row - 1]?.cells.length ?? 1) - 1);
        } else if (!go(row, col + 1)) {
          if (row < lastRow) go(row + 1, 0);
          else addRowAfter(row, 0);
        }
        return;
      case "Enter":
        event.preventDefault();
        if (event.shiftKey) { if (row > 0) go(row - 1, col); return; }
        if (row < lastRow) go(row + 1, col);
        else addRowAfter(row, col);
        return;
      case "Escape":
        event.preventDefault();
        leaveTable(view, wrap, 1);
        return;
      case "ArrowUp":
        event.preventDefault();
        if (row > 0) go(row - 1, col); else leaveTable(view, wrap, -1);
        return;
      case "ArrowDown":
        event.preventDefault();
        if (row < lastRow) go(row + 1, col); else leaveTable(view, wrap, 1);
        return;
      case "ArrowLeft":
      case "ArrowRight": {
        const selection = document.getSelection();
        if (!selection?.isCollapsed) return;
        const length = cell.textContent?.length ?? 0;
        const offset = caretOffset(cell);
        if (event.key === "ArrowLeft" && offset === 0 && col > 0) {
          event.preventDefault();
          go(row, col - 1);
        } else if (event.key === "ArrowRight" && offset >= length && col < lastCol) {
          event.preventDefault();
          const next = cellAt(wrap, row, col + 1);
          if (next) placeCaret(next, 0);
        }
        return;
      }
    }
  });
}

// ── Mermaid: a fenced ```mermaid block shows its diagram; a click shows its Markdown ────────────

class MermaidWidget extends WidgetType {
  constructor(readonly code: string, readonly from: number, readonly editAt: number) { super(); }
  eq(other: MermaidWidget) { return other.code === this.code && other.from === this.from; }
  get estimatedHeight() { return 160; }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-rp-mermaid mermaid-container";
    wrap.dataset.rpMermaidFrom = String(this.from);
    const show = (result: { svg?: string; error?: string }) => {
      wrap.replaceChildren();
      if (result.svg) {
        const diagram = document.createElement("div");
        diagram.className = "cm-rp-mermaid__diagram mermaid-diagram";
        diagram.innerHTML = result.svg;
        wrap.appendChild(diagram);
      } else {
        const error = document.createElement("div");
        error.className = "cm-rp-mermaid__error mermaid-error";
        const label = document.createElement("span");
        label.className = "mermaid-error__label";
        label.textContent = "Syntax Error";
        const message = document.createElement("span");
        message.className = "mermaid-error__message";
        message.textContent = (result.error ?? "").split("\n")[0];
        error.append(label, message);
        wrap.appendChild(error);
      }
      view.requestMeasure();
    };
    const cached = cachedDiagram(this.code);
    if (cached) show(cached);
    else {
      const loading = document.createElement("div");
      loading.className = "cm-rp-mermaid__loading mermaid-loading";
      loading.textContent = "Rendering diagram…";
      wrap.appendChild(loading);
      void renderDiagram(this.code).then((result) => { if (wrap.isConnected) show(result); });
    }
    // A click shows the diagram's Markdown for editing.
    wrap.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.editAt }, scrollIntoView: false });
      view.focus();
    });
    return wrap;
  }
  ignoreEvent() { return false; }
}

const regionEffect = StateEffect.define<{ from: number; to: number }>();

/** Whether the editor has focus, kept in state so the table field (state-only) can read it. */
const focusEffect = StateEffect.define<boolean>();
const focusField = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(focusEffect)) value = effect.value;
    return value;
  },
});
const focusReporter = ViewPlugin.fromClass(class {
  update(update: ViewUpdate) {
    if (!update.focusChanged) return;
    const view = update.view;
    const focused = view.hasFocus;
    requestAnimationFrame(() => {
      if (view.dom.isConnected && view.state.field(focusField, false) !== focused) {
        view.dispatch({ effects: focusEffect.of(focused) });
      }
    });
  }
});

interface TableState {
  region: { from: number; to: number };
  decorations: DecorationSet;
}

function buildTables(state: EditorState, region: { from: number; to: number }): DecorationSet {
  if (state.field(sourceModeField, false)) return Decoration.none;
  const builder = new RangeSetBuilder<Decoration>();
  const from = Math.max(0, region.from);
  const to = Math.min(state.doc.length, region.to);
  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      if (node.name === "FencedCode") {
        const info = node.node.getChild("CodeInfo");
        if (!info || state.sliceDoc(info.from, info.to).trim().toLowerCase() !== "mermaid") return false;
        const first = state.doc.lineAt(node.from);
        const last = state.doc.lineAt(node.to);
        const closed = last.number > first.number && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(last.text);
        if (!closed) return false;
        if (!state.field(focusField, false) || !touches(state, first.from, last.to)) {
          const code = state.sliceDoc(Math.min(first.to + 1, last.from), Math.max(first.to + 1, last.from - 1));
          const editAt = Math.min(first.to + 1, last.from);
          builder.add(first.from, last.to, Decoration.replace({ widget: new MermaidWidget(code, first.from, editAt), block: true }));
        }
        return false;
      }
      if (node.name !== "Table") return;
      // Tables are always drawn: their cells are edited in place (source mode shows the Markdown).
      const start = state.doc.lineAt(node.from).from;
      const end = state.doc.lineAt(node.to).to;
      builder.add(start, end, Decoration.replace({ widget: new TableWidget(state.sliceDoc(start, end), start), block: true }));
      return false;
    },
  });
  return builder.finish();
}

const tableField = StateField.define<TableState>({
  create: (state) => {
    const region = { from: 0, to: Math.min(state.doc.length, 20000) };
    return { region, decorations: buildTables(state, region) };
  },
  update: (value, tr) => {
    let region = value.region;
    let changed = false;
    if (tr.docChanged) {
      // Clamped: a region reported for a longer document may arrive after it shrank.
      const length = tr.startState.doc.length;
      region = {
        from: tr.changes.mapPos(Math.min(region.from, length), -1),
        to: tr.changes.mapPos(Math.min(region.to, length), 1),
      };
      changed = true;
    }
    for (const effect of tr.effects) {
      if (effect.is(regionEffect)) {
        const length = tr.state.doc.length;
        region = { from: Math.min(effect.value.from, length), to: Math.min(effect.value.to, length) };
        changed = true;
      }
      if (effect.is(sourceModeEffect) || effect.is(focusEffect)) changed = true;
    }
    if (!changed && !tr.selection && syntaxTree(tr.startState) === syntaxTree(tr.state)) return value;
    return { region, decorations: buildTables(tr.state, region) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

/** Reports the area around the viewport (two screens each way) to the table field. */
const tableRegion = ViewPlugin.fromClass(class {
  last = { from: -1, to: -1 };
  constructor(view: EditorView) { this.report(view); }
  update(update: ViewUpdate) {
    if (update.viewportChanged || update.docChanged) this.report(update.view);
  }
  report(view: EditorView) {
    const { from, to } = view.viewport;
    const span = Math.max(to - from, 4000);
    const region = { from: Math.max(0, from - 2 * span), to: Math.min(view.state.doc.length, to + 2 * span) };
    if (region.from >= this.last.from && region.to <= this.last.to && this.last.to - this.last.from < 8 * span) return;
    this.last = region;
    // Not inside an update: dispatch on the next frame.
    requestAnimationFrame(() => {
      if (view.dom.isConnected && view.state.field(tableField, false)) view.dispatch({ effects: regionEffect.of(region) });
    });
  }
});

/** Clicks on wiki links, tags and links (Cmd/Ctrl+click for Markdown links). */
const clicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    const target = event.target as HTMLElement | null;
    if (!target || event.button !== 0) return false;
    const host = view.state.facet(livePreviewHost).current;
    if (view.state.field(selectedImageField, false) && !target.closest(".cm-rp-image")) {
      view.dispatch({ effects: setSelectedImageEffect.of(null) });
    }
    const wiki = target.closest<HTMLElement>("[data-wiki-link]");
    if (wiki && (event.metaKey || event.ctrlKey)) {
      // A plain click shows the doc-link popover; Cmd/Ctrl+click opens it directly, as a URL link does.
      event.preventDefault();
      host.onWikiLinkClick?.(wiki.dataset.wikiLink ?? "", wiki.dataset.wikiAnchor);
      return true;
    }
    const tag = target.closest<HTMLElement>("[data-tag]");
    if (tag && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      host.onTagClick?.(tag.dataset.tag ?? "");
      return true;
    }
    const link = target.closest<HTMLElement>("[data-href]");
    if (link && (event.metaKey || event.ctrlKey) && link.dataset.href) {
      event.preventDefault();
      host.openLink?.(link.dataset.href);
      return true;
    }
    return false;
  },
});

export function livePreview(): Extension {
  return [sourceModeField, focusField, focusReporter, selectedImageField, inlinePreview, tableField, tableRegion, clicks];
}
