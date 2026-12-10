// Decides whether the visual editor can keep a Markdown note safely. The editor rewrites some
// syntax when it saves (for example frontmatter, footnotes, math, comments, strikethrough, a checked
// parent task, the content of code blocks, table alignment, inline HTML). Such a note opens
// "protected": it is edited as source and its text is written verbatim.
//
// A note is protected when the editor's text differs from the file in any way that is not on the
// explicit benign list below. The list is measured, not guessed: every entry has a case in
// protected-note.test.ts built from the real editor output. Anything not on the list protects the note.
//
// Benign (a style change only, the meaning is the same): line endings, trailing spaces, blank lines
// outside code, list markers and list indentation, `1)` ordered lists, `_x_` / `__x__` emphasis,
// the escapes backslash-underscore, backslash-asterisk and backslash-hash, horizontal rule spellings, setext headings, closing `#` of headings,
// `~~~` fences, table cell padding and dash counts.

import { marked } from "marked";
import { splitFrontmatter } from "./frontmatter.js";

/** True when the file starts with a YAML frontmatter block (`---` ... `---`). */
export function hasFrontmatter(text: string): boolean {
  return /^(?:\uFEFF)?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.test(text);
}

const FENCE = /^( {0,7})(`{3,}|~{3,})(.*)$/;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HR = /^ {0,3}([-*_])(?: *\1){2,} *$/;

function outsideCode(line: string, fn: (segment: string) => string): string {
  return line
    .split(/(`+[^`]*`+)/)
    .map((part, index) => (index % 2 === 1 ? part : fn(part)))
    .join("");
}

// Inline math: `$` followed by a non-space, closing `$` after a non-space and not before a digit, so
// currency ("$5 and $6") is not math. Escapes inside math change the formula, so math is never
// rewritten by the benign rules below.
const MATH_SPAN = /(\$\$.+?\$\$|\$(?!\s)[^$\n]*?[^\s$]\$(?!\d))/;

function inline(segment: string): string {
  return segment.split(MATH_SPAN).map((part, index) => (index % 2 === 1 ? part : benign(part))).join("");
}

function benign(segment: string): string {
  // A literal tilde can start a GFM strike. Only fold escapes when the
  // inline parser produces the same result, including link destinations.
  if (segment.includes("\\~")) {
    const plain = segment.replace(/(?<!\\)\\~/g, "~");
    if (marked.parseInline(plain) === marked.parseInline(segment)) segment = plain;
  }
  // Only ordinary prose spaces are interchangeable. Do not rewrite
  // destinations, raw HTML attributes or escaped entity text.
  if (segment.includes("&#") && !/[\[<\\]/.test(segment)) {
    segment = segment.replace(/(?<=[\p{L}\p{N}])&#(?:0{0,5}32|[xX]0{0,4}20);(?=[\p{L}\p{N}])/gu, " ");
  }
  return segment
    .replace(/\\([_*#])/g, "$1")
    .replace(/(?<![\w*])__(?=\S)(.+?)(?<=\S)__(?![\w*])/g, "**$1**")
    .replace(/(?<![\w*])_(?=\S)(.+?)(?<=\S)_(?![\w*])/g, "*$1*");
}

function tableRow(line: string): string {
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
  const delimiter = cells.every((cell) => /^:?-+:?$/.test(cell));
  return `| ${cells.map((cell) => (delimiter ? cell.replace(/-+/, "---") : outsideCode(cell, inline))).join(" | ")} |`;
}

/** The text with every benign difference removed. Code fences keep their content exactly. */
export function canonicalForCompare(text: string, sourceLines?: number[]): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fence: { char: string; length: number; indent: number } | null = null;
  let mathBlock = false;
  let indents: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    // Blockquote markers are compared as a depth, so the indentation inside a quote is not a difference.
    const quoted = /^(?:\s{0,3}>\s?)+/.exec(lines[index]);
    const line = quoted ? lines[index].slice(quoted[0].length) : lines[index];
    const quote = quoted ? `${">".repeat((quoted[0].match(/>/g) ?? []).length)} ` : "";
    const emit = (value: string) => {
      sourceLines?.push(index + 1);
      out.push(quote + value);
    };
    if (fence) {
      const close = /^ {0,7}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        emit("```");
        fence = null;
      } else {
        // Code is compared relative to the fence's own indentation (a fence inside a list item).
        emit(line.replace(new RegExp(`^ {0,${fence.indent}}`), ""));
      }
      continue;
    }
    const mathMarker = line.trim() === "$$";
    if (mathBlock || mathMarker) {
      // A `$$` block keeps its content exactly, like a code fence.
      if (mathMarker) mathBlock = !mathBlock;
      emit(mathMarker ? "$$" : line);
      continue;
    }
    const open = FENCE.exec(line);
    if (open) {
      fence = { char: open[2][0], length: open[2].length, indent: open[1].length };
      emit(`\`\`\`${open[3].trim()}`);
      indents = [];
      continue;
    }
    if (line.trim() === "") continue;
    const next = lines[index + 1];
    const underline = next === undefined ? null : /^ {0,3}(=+|-+)\s*$/.exec(next);
    if (underline && !LIST.test(line) && !/^\s*[|>#]/.test(line) && !HR.test(line)) {
      emit(`${underline[1][0] === "=" ? "#" : "##"} ${outsideCode(line.trim(), inline)}`);
      index += 1;
      continue;
    }
    if (HR.test(line)) {
      emit("---");
      indents = [];
      continue;
    }
    const list = LIST.exec(line);
    if (list) {
      const indent = list[1].replace(/\t/g, "    ").length;
      while (indents.length && indent < indents[indents.length - 1]) indents.pop();
      if (!indents.length || indent > indents[indents.length - 1]) indents.push(indent);
      const marker = /^\d/.test(list[2]) ? `${parseInt(list[2], 10)}.` : "-";
      emit(`${"  ".repeat(indents.length - 1)}${marker} ${outsideCode(list[3].trimEnd(), inline)}`);
      continue;
    }
    indents = [];
    if (/^\s*\|.*\|\s*$/.test(line)) {
      emit(tableRow(line));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (heading) {
      emit(`${heading[1]} ${outsideCode(heading[2], inline)}`);
      continue;
    }
    // An encoded indent before a literal dash disappears after a break.
    // Keep real list markers, indented code and other structural prefixes distinct.
    const prose = line.replace(/^&#(?:0{0,5}32|[xX]0{0,4}20);[ \t]*(?=\\[-+*] )/, "");
    emit(outsideCode(prose.trimEnd(), inline));
  }
  return out.join("\n");
}

/** `raw` is the file text, `normalized` is what the visual editor reports for it after loading. */
export function isProtectedNote(raw: string, normalized: string): boolean {
  return firstChangedSourceLine(raw, normalized) !== null;
}

/** First source line where the formatted editor would change meaning. */
export function firstChangedSourceLine(raw: string, normalized: string): number | null {
  if (hasFrontmatter(raw)) return 1;
  const lines: number[] = [];
  const source = canonicalForCompare(raw, lines);
  const formatted = canonicalForCompare(normalized);
  if (source === formatted) return null;
  const other = formatted.split("\n");
  const first = firstDifferentRow(source.split("\n"), other);
  return lines[first] ?? lines[lines.length - 1] ?? 1;
}


export interface MarkdownNoteWarning {
  sourceLine: number;
  renderedRow: number;
  renderedRows: string[];
  sourceOnly: boolean;
}

function firstDifferentRow(source: string[], rendered: string[]): number {
  let row = 0;
  while (row < source.length && row < rendered.length && source[row] === rendered[row]) row++;
  return row;
}

/** Locate the first loss in the source and its position in the rendered content. */
export function findMarkdownWarning(full: string, editorBody: string | null): MarkdownNoteWarning | null {
  if (editorBody === null) return null;
  const { prefix, body } = splitFrontmatter(full);
  const sourceLines: number[] = [];
  const source = canonicalForCompare(body, sourceLines).split("\n").filter((_, index) => index < sourceLines.length);
  const normalized = canonicalForCompare(editorBody);
  const renderedRows = normalized ? normalized.split("\n") : [];
  const renderedRow = firstDifferentRow(source, renderedRows);
  if (renderedRow === source.length && renderedRow === renderedRows.length) return null;

  let sourceEnd = source.length;
  let renderedEnd = renderedRows.length;
  while (sourceEnd > renderedRow && renderedEnd > renderedRow
    && source[sourceEnd - 1] === renderedRows[renderedEnd - 1]) {
    sourceEnd--;
    renderedEnd--;
  }
  const firstSourceLine = sourceLines[renderedRow] ?? sourceLines.at(-1) ?? 1;
  return {
    sourceLine: firstSourceLine + (prefix.match(/\r\n?|\n/g)?.length ?? 0),
    renderedRow,
    renderedRows,
    sourceOnly: renderedEnd === renderedRow,
  };
}

/** Independently serialized blocks must agree with the editor output before we highlight one. */
export function warningBlockIndex(blocks: Iterable<string>, warning: MarkdownNoteWarning): number | null {
  let row = 0;
  let index = 0;
  for (const block of blocks) {
    const canonical = canonicalForCompare(block);
    const rows = canonical ? canonical.split("\n") : [];
    if (rows.some((line, offset) => line !== warning.renderedRows[row + offset])) return null;
    if (warning.renderedRow < row + rows.length) return index;
    row += rows.length;
    index++;
  }
  return warning.renderedRow === row ? index : null;
}
