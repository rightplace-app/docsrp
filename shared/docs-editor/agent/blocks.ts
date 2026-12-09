// Top-level blocks of a Markdown document, for the agent view contract
// (APP14.AgentViewBridge). The live editor holds Markdown source, so a block is
// a span of source lines: a heading line, a fenced code block, a thematic break,
// or a run of non-blank lines (paragraph, list, quote, table). Blank lines
// separate blocks and belong to none. One pass over the lines, no parser, so a
// 16 MB note is split in a few tens of milliseconds.

import type { Text } from "@codemirror/state";

export interface MarkdownBlock {
  /** Source offsets: `from` is the first character, `to` the end of the last line (no newline). */
  from: number;
  to: number;
  type: string;
  level?: number;
  language?: string;
}

const BLANK = /^\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const ATX = /^ {0,3}(#{1,6})(?:\s|$)/;
const SETEXT = /^ {0,3}(=+|-+)\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;

function typeOf(line: string): string {
  if (/^ {0,3}[-*+]\s+\[[ xX]\]\s/.test(line)) return "taskList";
  if (/^ {0,3}[-*+]\s/.test(line)) return "bulletList";
  if (/^ {0,3}\d{1,9}[.)]\s/.test(line)) return "orderedList";
  if (/^ {0,3}>/.test(line)) return "blockquote";
  if (/^ {0,3}\|/.test(line)) return "table";
  if (/^ {0,3}\$\$/.test(line)) return "math";
  if (/^ {0,3}<[a-zA-Z!/]/.test(line)) return "html";
  return "paragraph";
}

/** Splits `doc` (or a string) into its top-level blocks, in order. */
export function scanBlocks(doc: Text | string): MarkdownBlock[] {
  const lines: Iterable<string> = typeof doc === "string" ? doc.split("\n") : doc.iterLines();
  const out: MarkdownBlock[] = [];
  let pos = 0;
  let open: MarkdownBlock | null = null;
  let fence: { char: string; size: number } | null = null;

  const close = () => {
    if (open) out.push(open);
    open = null;
  };

  for (const raw of lines) {
    // A CRLF document read as a string keeps "\r" at line ends; the editor's Text has none.
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const start = pos;
    const end = start + raw.length;
    pos = end + 1;

    if (fence) {
      open!.to = end;
      const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (m && m[1][0] === fence.char && m[1].length >= fence.size) {
        fence = null;
        close();
      }
      continue;
    }
    if (BLANK.test(line)) {
      close();
      continue;
    }
    const f = FENCE.exec(line);
    if (f) {
      close();
      fence = { char: f[1][0], size: f[1].length };
      open = { from: start, to: end, type: "codeBlock", ...(f[2] ? { language: f[2] } : {}) };
      continue;
    }
    const h = ATX.exec(line);
    if (h) {
      close();
      out.push({ from: start, to: end, type: "heading", level: h[1].length });
      continue;
    }
    const cur = open as MarkdownBlock | null;
    if (cur && cur.type === "paragraph") {
      const s = SETEXT.exec(line);
      if (s) {
        cur.to = end;
        cur.type = "heading";
        cur.level = s[1][0] === "=" ? 1 : 2;
        close();
        continue;
      }
    }
    if (RULE.test(line)) {
      close();
      out.push({ from: start, to: end, type: "horizontalRule" });
      continue;
    }
    if (cur) {
      cur.to = end;
      continue;
    }
    open = { from: start, to: end, type: typeOf(line) };
  }
  close();
  return out;
}
