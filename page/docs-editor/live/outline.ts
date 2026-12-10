// Headings and word counts of a Markdown text, by line (no syntax tree, so a large file is not
// fully parsed for them). Positions are UTF-16 offsets into the text.

import type { Text } from "@codemirror/state";

export interface LiveHeading {
  id: string;
  level: number;
  text: string;
  pos: number;
}

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

export function headingId(pos: number, text: string): string {
  return `heading-${pos}-${text.slice(0, 20).replace(/\s+/g, "-").toLowerCase()}`;
}

/** ATX headings outside fenced code. */
export function scanHeadings(doc: Text): LiveHeading[] {
  const headings: LiveHeading[] = [];
  let fence: string | null = null;
  let pos = 0;
  for (const iter = doc.iterLines(); !iter.next().done;) {
    const line = iter.value;
    const fenceMatch = FENCE.exec(line);
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = null;
    } else if (fenceMatch) {
      fence = fenceMatch[1];
    } else if (line.charCodeAt(line.search(/\S|$/)) === 35 /* # */) {
      const match = ATX.exec(line);
      if (match) {
        const text = (match[2] ?? "").trim();
        headings.push({ id: headingId(pos, text), level: match[1].length, text, pos });
      }
    }
    pos += line.length + 1;
  }
  return headings;
}

/** Words (runs of non-space) and characters, without copying the text. */
export function countText(doc: Text): { wordCount: number; charCount: number } {
  let words = 0;
  let inWord = false;
  for (const iter = doc.iter(); !iter.next().done;) {
    const chunk = iter.value;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk.charCodeAt(i);
      const space = c === 32 || c === 10 || c === 9 || c === 13 || c === 12 || c === 160;
      if (space) inWord = false;
      else if (!inWord) {
        inWord = true;
        words++;
      }
    }
    // A line break between chunks of iter() is part of the chunk text.
  }
  return { wordCount: words, charCount: doc.length };
}
