// A caret on another computer, found again in this computer's text. The two files can differ for up
// to 20 seconds, so a place names its line by number and by content. A caret in the wrong place is
// worse than none: what cannot be found is not drawn.

import type { Text } from "@codemirror/state";
import { shortHash, type Place } from "./live-value.js";

/** How far a line may have moved. */
const REACH = 50;
const BLANK = shortHash("");

export function placeAt(doc: Text, position: number): Place {
  const line = doc.lineAt(Math.max(0, Math.min(position, doc.length)));
  return {
    line: line.number,
    col: Math.max(0, position - line.from),
    hash: shortHash(line.text),
    before: line.number > 1 ? shortHash(doc.line(line.number - 1).text) : "",
  };
}

/** The position of `place` in `doc`, or null. */
export function findPlace(doc: Text, place: Place): number | null {
  const textHash = (number: number) => shortHash(doc.line(number).text);
  const beforeHash = (number: number) => (number > 1 ? textHash(number - 1) : "");
  const inside = (number: number) => number >= 1 && number <= doc.lines;
  const position = (number: number) => {
    const line = doc.line(number);
    return Math.min(line.from + place.col, line.to);
  };
  const nearest = (fits: (number: number) => boolean): number | null => {
    for (let step = 1; step <= REACH; step++) {
      for (const number of [place.line - step, place.line + step]) {
        if (inside(number) && fits(number)) return position(number);
      }
    }
    return null;
  };

  const here = inside(place.line);
  if (here && textHash(place.line) === place.hash) return position(place.line);
  // Moved. Blank lines are all alike, so one of those needs its line before it too.
  const moved = nearest((number) => textHash(number) === place.hash && (place.hash !== BLANK || beforeHash(number) === place.before));
  if (moved !== null) return moved;
  // The person is typing in it: the line differs, the one before it does not.
  if (here && beforeHash(place.line) === place.before) return position(place.line);
  if (place.before === "" || place.before === BLANK) return null;
  return nearest((number) => beforeHash(number) === place.before);
}
