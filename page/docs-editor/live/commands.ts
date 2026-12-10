// Markdown text commands for the live editor (design docs/design/docs-applet/live-markdown-editor.md).
// Every command edits the Markdown text itself; there is no separate document model.

import { EditorSelection, type ChangeSpec, type EditorState, type Line } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export type ListKind = "bullet" | "numbered" | "task";

const HEADING = /^(#{1,6})\s+/;
const BULLET = /^(\s*)([-*+])\s+(?!\[[ xX]\]\s)/;
const TASK = /^(\s*)([-*+])\s+\[[ xX]\]\s+/;
const NUMBERED = /^(\s*)(\d+)[.)]\s+/;
const QUOTE = /^>\s?/;

function selectedLines(state: EditorState): Line[] {
  const seen = new Set<number>();
  const lines: Line[] = [];
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    // A selection ending at the start of a line does not include that line.
    const lastLine = state.doc.lineAt(range.to);
    const last = range.to > range.from && lastLine.from === range.to ? lastLine.number - 1 : lastLine.number;
    for (let n = first; n <= Math.max(first, last); n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      lines.push(state.doc.line(n));
    }
  }
  return lines;
}

/** Wraps or unwraps each selection with `mark` (`**`, `*`, `~~`, `==`, `` ` ``). */
export function toggleInline(view: EditorView, mark: string): boolean {
  const { state } = view;
  const tr = state.changeByRange((range) => {
    const len = mark.length;
    const before = state.sliceDoc(range.from - len, range.from);
    const after = state.sliceDoc(range.to, range.to + len);
    if (before === mark && after === mark) {
      return {
        changes: [{ from: range.from - len, to: range.from }, { from: range.to, to: range.to + len }],
        range: EditorSelection.range(range.from - len, range.to - len),
      };
    }
    const text = state.sliceDoc(range.from, range.to);
    if (text.length >= 2 * len && text.startsWith(mark) && text.endsWith(mark)) {
      return {
        changes: { from: range.from, to: range.to, insert: text.slice(len, text.length - len) },
        range: EditorSelection.range(range.from, range.to - 2 * len),
      };
    }
    return {
      changes: [{ from: range.from, insert: mark }, { from: range.to, insert: mark }],
      range: EditorSelection.range(range.from + len, range.to + len),
    };
  });
  view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: "input.format" }));
  view.focus();
  return true;
}

function replaceLinePrefixes(view: EditorView, map: (line: Line, index: number) => { from: number; to: number; insert: string } | null) {
  const { state } = view;
  const changes: ChangeSpec[] = [];
  selectedLines(state).forEach((line, index) => {
    const change = map(line, index);
    if (change) changes.push(change);
  });
  if (!changes.length) return;
  view.dispatch(state.update({ changes, scrollIntoView: true, userEvent: "input.format" }));
  view.focus();
}

/** level 0 turns the lines into paragraphs. */
export function setHeading(view: EditorView, level: number): boolean {
  const lines = selectedLines(view.state);
  const allAtLevel = level > 0 && lines.every((line) => HEADING.exec(line.text)?.[1].length === level);
  const target = allAtLevel ? 0 : level;
  replaceLinePrefixes(view, (line) => {
    const existing = HEADING.exec(line.text);
    const insert = target ? `${"#".repeat(target)} ` : "";
    return { from: line.from, to: line.from + (existing?.[0].length ?? 0), insert };
  });
  return true;
}

export function headingLevelAt(state: EditorState): number {
  const line = state.doc.lineAt(state.selection.main.head);
  return HEADING.exec(line.text)?.[1].length ?? 0;
}

export function toggleList(view: EditorView, kind: ListKind): boolean {
  const lines = selectedLines(view.state);
  const has = (text: string) =>
    kind === "task" ? TASK.test(text) : kind === "numbered" ? NUMBERED.test(text) : BULLET.test(text);
  const remove = lines.every((line) => has(line.text));
  replaceLinePrefixes(view, (line, index) => {
    const existing = TASK.exec(line.text) ?? NUMBERED.exec(line.text) ?? BULLET.exec(line.text);
    const indent = existing?.[1] ?? /^\s*/.exec(line.text)?.[0] ?? "";
    const prefixEnd = line.from + (existing?.[0].length ?? indent.length);
    if (remove) return { from: line.from + indent.length, to: prefixEnd, insert: "" };
    const marker = kind === "task" ? "- [ ] " : kind === "numbered" ? `${index + 1}. ` : "- ";
    return { from: line.from + indent.length, to: prefixEnd, insert: marker };
  });
  return true;
}

export function toggleQuote(view: EditorView): boolean {
  const lines = selectedLines(view.state);
  const remove = lines.every((line) => QUOTE.test(line.text));
  replaceLinePrefixes(view, (line) => {
    const existing = QUOTE.exec(line.text);
    if (remove) return existing ? { from: line.from, to: line.from + existing[0].length, insert: "" } : null;
    return { from: line.from, to: line.from, insert: "> " };
  });
  return true;
}

/** Inserts `block` as its own lines at the cursor (blank lines around it). */
export function insertBlock(view: EditorView, block: string, cursorOffset = block.length): boolean {
  const { state } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const empty = line.text.trim() === "";
  const at = empty ? line.from : line.to;
  const to = empty ? line.to : line.to;
  const before = empty ? (line.number > 1 && state.doc.line(line.number - 1).text.trim() !== "" ? "\n" : "") : "\n\n";
  const nextLine = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  const after = nextLine && nextLine.text.trim() !== "" ? "\n" : "";
  const insert = before + block + after;
  view.dispatch(state.update({
    changes: { from: at, to, insert },
    selection: EditorSelection.cursor(at + before.length + cursorOffset),
    scrollIntoView: true,
    userEvent: "input.format",
  }));
  view.focus();
  return true;
}

export function codeBlock(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const text = state.sliceDoc(range.from, range.to);
  if (text) {
    view.dispatch(state.update({
      changes: { from: range.from, to: range.to, insert: "```\n" + text + "\n```" },
      selection: EditorSelection.cursor(range.from + 3),
      scrollIntoView: true,
      userEvent: "input.format",
    }));
    view.focus();
    return true;
  }
  return insertBlock(view, "```\n\n```", 4);
}

export const TABLE_TEMPLATE = "| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |";

export function callout(view: EditorView, type: string): boolean {
  return insertBlock(view, `> [!${type}]\n> `, `> [!${type}]\n> `.length);
}

export function insertText(view: EditorView, text: string): boolean {
  const range = view.state.selection.main;
  view.dispatch(view.state.update({
    changes: { from: range.from, to: range.to, insert: text },
    selection: EditorSelection.cursor(range.from + text.length),
    scrollIntoView: true,
    userEvent: "input",
  }));
  view.focus();
  return true;
}

/** `[text](url)` around the selection; the cursor lands in the url. */
export function link(view: EditorView, url = ""): boolean {
  const { state } = view;
  const range = state.selection.main;
  const text = state.sliceDoc(range.from, range.to);
  const insert = `[${text}](${url})`;
  const cursor = text ? range.from + text.length + 3 : range.from + 1;
  view.dispatch(state.update({
    changes: { from: range.from, to: range.to, insert },
    selection: EditorSelection.cursor(cursor + (text ? url.length : 0)),
    scrollIntoView: true,
    userEvent: "input.format",
  }));
  view.focus();
  return true;
}

/** Starts a `[[` link at the cursor so the link suggestions open. */
export function wikiLink(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const text = state.sliceDoc(range.from, range.to);
  view.dispatch(state.update({
    changes: { from: range.from, to: range.to, insert: `[[${text}` },
    selection: EditorSelection.cursor(range.from + 2 + text.length),
    scrollIntoView: true,
    userEvent: "input.type",
  }));
  view.focus();
  return true;
}

/** Toggles `- [ ]` / `- [x]` whose `[` is at `bracket`. */
export function toggleTaskAt(view: EditorView, bracket: number): void {
  const char = view.state.sliceDoc(bracket + 1, bracket + 2);
  view.dispatch(view.state.update({
    changes: { from: bracket + 1, to: bracket + 2, insert: char === " " ? "x" : " " },
    userEvent: "input.toggle",
  }));
}

/** The command object slash-menu items receive (`useSlashCommandItems`). */
export interface LiveCommands {
  toggleHeading(level: number): void;
  toggleList(kind: ListKind): void;
  toggleQuote(): void;
  codeBlock(): void;
  rule(): void;
  table(): void;
  callout(type: string): void;
  insertText(text: string): void;
  wikiLink(): void;
}

export function liveCommands(view: EditorView): LiveCommands {
  return {
    toggleHeading: (level) => { setHeading(view, level); },
    toggleList: (kind) => { toggleList(view, kind); },
    toggleQuote: () => { toggleQuote(view); },
    codeBlock: () => { codeBlock(view); },
    rule: () => { insertBlock(view, "---\n", 4); },
    table: () => { insertBlock(view, TABLE_TEMPLATE, 2); },
    callout: (type) => { callout(view, type); },
    insertText: (text) => { insertText(view, text); },
    wikiLink: () => { wikiLink(view); },
  };
}
