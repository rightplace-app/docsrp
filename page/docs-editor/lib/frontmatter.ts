// A note's leading YAML frontmatter block (`---` ... `---`) is not Markdown the visual editor can
// keep: it turns the block into a heading. It is cut off before the editor sees the note and put
// back, byte for byte, in front of whatever the editor writes. `prefix + body` is always the input.
//
// The prefix holds the optional BOM, the block, its closing line with its line ending, and the blank
// lines after it, so the gap between the block and the first content survives untouched.

const FRONTMATTER = /^(?:\uFEFF)?---[ \t]*\r?\n(?:[^\n]*\n)*?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/;

// A line that can appear inside a YAML block: blank, a comment, `key: value`, a list item or an
// indented continuation. A plain sentence cannot, so two horizontal rules around prose are not
// frontmatter (that text would otherwise be hidden from the editor).
const YAML_LINE = /^(?:\s*|\s*#.*|[^\s:#-][^:]*:.*|\s*-(?:\s.*)?|\s+.*)$/;

export function splitFrontmatter(text: string): { prefix: string; body: string } {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const plain = { prefix: bom, body: text.slice(bom.length) };
  const match = FRONTMATTER.exec(text);
  if (!match) return plain;
  const lines = match[0].replace(/^\uFEFF/, "").split(/\r?\n/);
  const closing = lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
  if (closing < 1 || !lines.slice(1, closing).every((line) => YAML_LINE.test(line))) return plain;
  return { prefix: match[0], body: text.slice(match[0].length) };
}
