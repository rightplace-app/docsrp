// What a computer tells the others that have the same file open: where its person is and what is
// selected. It goes out as a latest-value stream (`ctx.sdk.ephemeral`): never stored, and gone when
// the person is gone. Design: rightplace-project docs/proposals/2026-12-24-live-cursors-and-co-editing.md
//
// Everything received is input: a value with an unknown field, a wrong type or a size over its
// limit is dropped whole, and text loses the characters that could make it look like other text.

import { sha256Hex } from "../lib/guarded-write.js";
import { readTextValue, type TextValue } from "./text-value.js";

/** A position in a text that may differ a little on the other computer. */
export interface Place {
  /** Line, from 1. */
  line: number;
  col: number;
  /** Hash of the line's text, and of the line before it ("" in the first line). */
  hash: string;
  before: string;
}
export interface Cell { r: string; c: string }

export interface MarkdownPart { a: Place; h: Place; typing: boolean }
export interface SheetPart {
  cell: Cell | null;
  /** First and last cell of a selection of several. */
  range: [Cell, Cell] | null;
  edit: { cell: Cell; text: string; cut: boolean } | null;
}
export interface CanvasPart { page: string; x: number | null; y: number | null; ids: string[] }

export interface LivePart { md?: MarkdownPart; sheet?: SheetPart; canvas?: CanvasPart }
export interface LiveValue extends LivePart {
  v: 1;
  /** The person's account id, from `ctx.sdk.people`. Said by the sender: a name on a mark, never a right. */
  who: string | null;
  /** Goes up with everything the person does, and not when a value is only renewed. */
  n: number;
  /** The shared text of a note (text-session.ts). */
  text?: TextValue;
}

export const EDIT_TEXT_BYTES = 512;
export const MAX_IDS = 40;
/** RightPlace takes at most 2,048 bytes, with the Applet id and the stream name in it. */
export const VALUE_BYTES = 1_900;
const MAX_NAME = 128;
const MAX_NUMBER = 1e9;

export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** Without control characters and those that turn the reading direction. */
export function cleanText(text: string): string {
  return text.replace(/[\r\n\t]+/g, " ").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
}

/** The start of `text` that fits into `bytes`, never half a character. */
export function cutText(text: string, bytes: number): { text: string; cut: boolean } {
  if (text.length <= bytes && byteLength(text) <= bytes) return { text, cut: false };
  let kept = "";
  let size = 0;
  for (const char of text) {
    size += byteLength(char);
    if (size > bytes) break;
    kept += char;
  }
  return { text: kept, cut: true };
}

/** The value as it is sent: what does not fit is left out, the text being typed first. */
export function fitValue(value: LiveValue): LiveValue {
  let fitted = value;
  while (byteLength(JSON.stringify(fitted)) > VALUE_BYTES) {
    const { sheet, canvas } = fitted;
    if (sheet?.edit?.text) {
      const shorter = cutText(sheet.edit.text, Math.floor(byteLength(sheet.edit.text) / 2));
      fitted = { ...fitted, sheet: { ...sheet, edit: { ...sheet.edit, text: shorter.text, cut: true } } };
    } else if (canvas?.ids.length) {
      fitted = { ...fitted, canvas: { ...canvas, ids: canvas.ids.slice(0, Math.floor(canvas.ids.length / 2)) } };
    } else {
      return { v: 1, who: value.who, n: value.n, ...(value.text ? { text: value.text } : {}) };
    }
  }
  return fitted;
}

type Fields = Record<string, unknown>;

/** `raw` as an object that has exactly these fields; the optional ones may be missing. */
function fields(raw: unknown, required: readonly string[], optional: readonly string[] = []): Fields | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const keys = Object.keys(raw);
  if (required.some((key) => !keys.includes(key))) return null;
  return keys.every((key) => required.includes(key) || optional.includes(key)) ? (raw as Fields) : null;
}
const whole = (raw: unknown, least: number): raw is number => Number.isInteger(raw) && (raw as number) >= least && (raw as number) <= MAX_NUMBER;
const name = (raw: unknown): raw is string => typeof raw === "string" && raw.length > 0 && raw.length <= MAX_NAME && cleanText(raw) === raw;
const hash = (raw: unknown): raw is string => typeof raw === "string" && /^[0-9a-f]{0,8}$/.test(raw);

function place(raw: unknown): Place | null {
  const p = fields(raw, ["line", "col", "hash", "before"]);
  return p && whole(p.line, 1) && whole(p.col, 0) && hash(p.hash) && hash(p.before) ? (p as unknown as Place) : null;
}
function cell(raw: unknown): Cell | null {
  const c = fields(raw, ["r", "c"]);
  return c && name(c.r) && name(c.c) ? (c as unknown as Cell) : null;
}

function markdown(raw: unknown): MarkdownPart | null {
  const part = fields(raw, ["a", "h", "typing"]);
  const [a, h] = [place(part?.a), place(part?.h)];
  return part && a && h && typeof part.typing === "boolean" ? { a, h, typing: part.typing } : null;
}

function sheet(raw: unknown): SheetPart | null {
  const part = fields(raw, ["cell", "range", "edit"]);
  if (!part) return null;
  const active = part.cell === null ? null : cell(part.cell);
  if (part.cell !== null && !active) return null;
  let range: SheetPart["range"] = null;
  if (part.range !== null) {
    if (!Array.isArray(part.range) || part.range.length !== 2) return null;
    const [from, to] = part.range.map(cell);
    if (!from || !to) return null;
    range = [from, to];
  }
  let edit: SheetPart["edit"] = null;
  if (part.edit !== null) {
    const typed = fields(part.edit, ["cell", "text", "cut"]);
    const at = cell(typed?.cell);
    if (!typed || !at || typeof typed.text !== "string" || typeof typed.cut !== "boolean" || byteLength(typed.text) > EDIT_TEXT_BYTES) return null;
    edit = { cell: at, text: cleanText(typed.text), cut: typed.cut };
  }
  return { cell: active, range, edit };
}

function canvas(raw: unknown): CanvasPart | null {
  const part = fields(raw, ["page", "x", "y", "ids"]);
  if (!part || !name(part.page) || !Array.isArray(part.ids) || part.ids.length > MAX_IDS || !part.ids.every(name)) return null;
  const point = (at: unknown) => typeof at === "number" && Number.isFinite(at) && Math.abs(at) <= MAX_NUMBER;
  const none = part.x === null && part.y === null;
  if (!none && !(point(part.x) && point(part.y))) return null;
  return { page: part.page, x: part.x as number | null, y: part.y as number | null, ids: part.ids as string[] };
}

/** A received value, or null when anything about it is not as agreed. */
export function readValue(raw: unknown): LiveValue | null {
  const value = fields(raw, ["v", "who", "n"], ["md", "sheet", "canvas", "text"]);
  if (!value || value.v !== 1 || !whole(value.n, 0) || (value.who !== null && !name(value.who))) return null;
  const read: LiveValue = { v: 1, who: value.who as string | null, n: value.n };
  for (const [key, part] of [["md", markdown], ["sheet", sheet], ["canvas", canvas], ["text", readTextValue]] as const) {
    if (!(key in value)) continue;
    const known = part(value[key]);
    if (!known) return null;
    Object.assign(read, { [key]: known });
  }
  return read;
}

/** FNV-1a, 32 bits. Finds the same line again; protects nothing. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/** The stream of one file: the same on every computer that has it, whatever its folder is called there. */
export async function streamName(relativePath: string): Promise<string> {
  return `f-${(await sha256Hex(relativePath.replace(/\\/g, "/").normalize("NFC"))).slice(0, 28)}`;
}
