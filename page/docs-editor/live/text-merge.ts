// Takes a change that was made to an older text into the text as it is now. Used when a file was
// changed outside the shared session, and when somebody joins with changes of their own.
// PROTOTYPE, not used by any page yet.

/** In `[from, to)` of the old text stands `text` now. Positions are UTF-16, as in the editor. */
export interface TextEdit { from: number; to: number; text: string }

interface Hunk { a0: number; a1: number; b0: number; b1: number }

/** More differences than this are not searched for: the whole stretch counts as replaced. */
const MAX_STEPS = 1_500;

/** Letters that are not the same twice by chance. */
const PASSAGE = 8;

const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
/** Words, and the signs of scripts that write without spaces one by one. */
const signs = (text: string): string[] => text.match(/\n|[^\S\n]+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{N}_]+?(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[^\p{L}\p{N}_]|$)|[^\s\p{L}\p{N}_]/gu) ?? [];

/** Myers' shortest edit script, as the stretches that differ; null when there are too many. */
function hunks(a: readonly string[], b: readonly string[]): Hunk[] | null {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  if (!n && !m) return [];
  if (!n || !m) return [{ a0: head, a1: head + n, b0: head, b1: head + m }];

  const max = Math.min(n + m, MAX_STEPS);
  let v = new Map<number, number>([[1, 0]]);
  const trace: Map<number, number>[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1)) ? v.get(k + 1) ?? 0 : (v.get(k - 1) ?? 0) + 1;
      while (x < n && x - k < m && a[head + x] === b[head + x - k]) x++;
      v.set(k, x);
      if (x >= n && x - k >= m) { found = d; break; }
    }
  }
  if (found < 0) return null;

  const steps: Hunk[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    v = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1));
    const px = v.get(down ? k + 1 : k - 1) ?? 0;
    const py = px - (down ? k + 1 : k - 1);
    steps.push(down ? { a0: px, a1: px, b0: py, b1: py + 1 } : { a0: px, a1: px + 1, b0: py, b1: py });
    x = px;
    y = py;
  }
  const joined: Hunk[] = [];
  for (const step of steps.reverse()) {
    const last = joined[joined.length - 1];
    if (last && last.a1 === step.a0 && last.b1 === step.b0) {
      last.a1 = step.a1;
      last.b1 = step.b1;
    } else joined.push({ ...step });
  }
  return joined.map((h) => ({ a0: h.a0 + head, a1: h.a1 + head, b0: h.b0 + head, b1: h.b1 + head }));
}

type Finer = (before: string, after: string) => TextEdit[];

/** The edits by these parts; a stretch that was replaced is looked at more closely by `finer`. */
function edits(a: readonly string[], b: readonly string[], finer?: Finer): TextEdit[] | null {
  const found = hunks(a, b);
  if (!found) return null;
  const starts = [0];
  for (const part of a) starts.push(starts[starts.length - 1] + part.length);
  return found.flatMap((h) => {
    const [from, to, text] = [starts[h.a0], starts[h.a1], b.slice(h.b0, h.b1).join("")];
    if (!finer || h.a1 === h.a0 || h.b1 === h.b0) return [{ from, to, text }];
    return finer(a.slice(h.a0, h.a1).join(""), text).map((edit) => ({ ...edit, from: edit.from + from, to: edit.to + from }));
  });
}

/** Word by word; when nearly everything differs, only in the lines that do. */
function compare(before: string, after: string, finer?: Finer): TextEdit[] {
  if (before === after) return [];
  const whole: Finer = (a, b) => [{ from: 0, to: a.length, text: b }];
  const inWords: Finer = (a, b) => edits(signs(a), signs(b), finer) ?? whole(a, b);
  return edits(signs(before), signs(after), finer) ?? edits(lines(before), lines(after), inWords) ?? whole(before, after);
}

/** What makes `after` out of `before`: word by word, and letter by letter in the words that changed. */
export function diffText(before: string, after: string): TextEdit[] {
  return compare(before, after, (a, b) => edits([...a], [...b]) ?? [{ from: 0, to: a.length, text: b }]);
}

/** Which positions of `after` hold something that `before` did not have. */
function added(before: string, after: string): Uint8Array {
  const marks = new Uint8Array(after.length);
  let shift = 0;
  for (const { from, to, text } of diffText(before, after)) {
    marks.fill(1, from + shift, from + shift + text.length);
    shift += text.length - (to - from);
  }
  return marks;
}

/** The words of a text with their places; spaces and punctuation say nothing about who has what. */
function placed(text: string): { word: string; at: number }[] {
  let at = 0;
  return signs(text).flatMap((word) => {
    at += word.length;
    return /[\p{L}\p{N}]/u.test(word) ? [{ word, at: at - word.length }] : [];
  });
}

/** Of what `theirs` added to `base`, the positions that `mine` has added as well. */
function addedByBoth(base: string, mine: string, theirs: string): Uint8Array {
  const both = new Uint8Array(theirs.length);
  const [mineNew, theirsNew] = [added(base, mine), added(base, theirs)];
  const [m, t] = [placed(mine), placed(theirs)];
  const found = hunks(m.map(({ word }) => word), t.map(({ word }) => word));
  if (!found) return both;
  let [i, j] = [0, 0];
  for (const { a0, a1, b1 } of [...found, { a0: m.length, a1: 0, b1: 0 }]) {
    for (; i < a0; i++, j++) {
      const { word, at } = t[j];
      for (let k = 0; k < word.length; k++) if (mineNew[m[i].at + k] && theirsNew[at + k]) both[at + k] = 1;
      // And the space or line break behind it, when both have the same one.
      for (let k = word.length; both[at + k - 1] && mineNew[m[i].at + k] && theirsNew[at + k] && mine[m[i].at + k] === theirs[at + k] && !/[\p{L}\p{N}]/u.test(theirs[at + k]); k++) both[at + k] = 1;
    }
    [i, j] = [a1, b1];
  }
  // A longer passage that both have is the same one, also when it stands in another place.
  for (let from = 0; from < t.length; from++) {
    let end = 0;
    for (let to = from; to < t.length; to++) {
      const { at, word } = t[to];
      if (!theirsNew[at] || both[at]) break;
      const found = mine.indexOf(theirs.slice(t[from].at, at + word.length));
      if (found < 0 || !mineNew[found]) break;
      end = at + word.length;
    }
    if (end - t[from].at < PASSAGE) continue;
    both.fill(1, t[from].at, end);
    while (from + 1 < t.length && t[from + 1].at < end) from++;
  }
  return both;
}

/**
 * The edits that take `base` → `theirs` into `mine`, which came from `base` too. Nothing somebody
 * wrote is lost: where both wrote in one place, theirs comes after mine; what both have since
 * then, because it reached one from the other, is there once. In order, in positions of `mine`.
 */
export function mergeInto(base: string, mine: string, theirs: string): TextEdit[] {
  if (mine === base) return diffText(base, theirs);
  const own = diffText(base, mine);
  const both = addedByBoth(base, mine, theirs);
  // How far a position has moved by what I did before it; an insertion of mine right there counts.
  const shift = (at: number) => own.reduce((sum, edit) => (edit.to <= at ? sum + edit.text.length - (edit.to - edit.from) : sum), 0);
  const result: TextEdit[] = [];
  let moved = 0;
  for (const edit of diffText(base, theirs)) {
    const start = edit.from + moved;
    moved += edit.text.length - (edit.to - edit.from);
    // Takes away what is still there of the stretch, and leaves what I wrote inside it.
    let at = edit.from;
    const drop = (to: number) => {
      if (to > at) result.push({ from: at + shift(at), to: to + shift(at), text: "" });
    };
    for (const mineHere of own) {
      if (mineHere.to < edit.from || mineHere.from >= edit.to) continue;
      drop(mineHere.from);
      at = Math.max(at, mineHere.to);
    }
    drop(edit.to);
    let text = "";
    for (let i = 0; i < edit.text.length; i++) if (!both[start + i]) text += edit.text[i];
    if (!text) continue;
    const around = own.find((mineHere) => mineHere.from < edit.to && edit.to < mineHere.to);
    const place = around ? around.from + shift(around.from) + around.text.length : edit.to + shift(edit.to);
    const last = result[result.length - 1];
    if (last && last.to === place && !last.text) last.text = text;
    else result.push({ from: place, to: place, text });
  }
  return result;
}

export function applyEdits(text: string, changes: readonly TextEdit[]): string {
  let result = text;
  for (const { from, to, text: put } of [...changes].reverse()) result = result.slice(0, from) + put + result.slice(to);
  return result;
}
