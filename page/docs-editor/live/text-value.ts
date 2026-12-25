// What an open text file tells the others beside the cursor: which session it is in, what it
// holds, and its messages (stream.ts). Everything received is input, as in live-value.ts.

import type { StreamValue } from "./stream.js";

/** Of the 1,900 bytes of a live value; the rest is for the cursor. */
export const TEXT_BYTES = 1_450;

export interface TextValue {
  /** This open file, for as long as its page lives. The channel's own peer id changes when it reconnects. */
  id: string;
  /** The session: the hash of the text it started from. */
  sid: string;
  born: number;
  /** The how-manieth to join. 0: not in a session yet. The smallest that can write saves. */
  since: number;
  /** Can write the file. */
  w: boolean;
  /** Is leaving for this session. */
  mv: string | null;
  /** What it holds, to compare. */
  dig: string;
  /** The last file this one wrote or took in: a message about it can get lost when the page closes. */
  sv: string | null;
  /** Others that are not counted: the same computer has the file open a second time. */
  no?: string[];
  full?: true;
  bye?: true;
  s: StreamValue;
}

const hex = (raw: unknown, most: number): raw is string => typeof raw === "string" && raw.length <= most && /^[0-9a-z]*$/.test(raw);
const count = (raw: unknown): raw is number => Number.isSafeInteger(raw) && (raw as number) >= 0;

/** A received value, or null when anything about it is not as agreed. */
export function readTextValue(raw: unknown): TextValue | null {
  const v = raw as TextValue | null;
  if (!v || typeof v !== "object" || !hex(v.id, 16) || !v.id || !hex(v.sid, 16) || !hex(v.dig, 16) || !(v.mv === null || hex(v.mv, 16)) || !(v.sv === null || hex(v.sv, 16))) return null;
  if (!count(v.born) || !count(v.since) || typeof v.w !== "boolean") return null;
  if (v.no !== undefined && !(Array.isArray(v.no) && v.no.length <= 8 && v.no.every((id) => hex(id, 16)))) return null;
  const s = v.s as StreamValue | null;
  if (!s || typeof s !== "object" || !count(s.t) || !count(s.b) || !count(s.f) || s.f < s.b) return null;
  if (!Array.isArray(s.parts) || s.parts.length > 200 || !s.parts.every((part) => typeof part === "string")) return null;
  if (!s.ack || typeof s.ack !== "object" || !Object.entries(s.ack).every(([id, no]) => hex(id, 16) && count(no))) return null;
  return v;
}
