// The one file-name rule of Docs (Obsidian design Step 1b; research §10.2). A title is a file name,
// so the title field, the tree rename, the new-document dialog and (in Rust, methods-rs
// file_name.rs) the engine's rename/create methods all apply this rule. Both implementations run
// the same vectors (file-name-vectors.json).
//
// Checks run in this order and the first failure wins:
//   empty, dot_name, forbidden_char, link_char, leading_dot, trailing_dot_or_space, reserved, too_long.
// link_char and leading_dot apply only to the kinds with a hidden extension (markdown, sheet,
// canvas): they keep `[[links]]` working and keep the note visible. The OS rules apply to every
// entry, folders included.

export type NameKind = "markdown" | "sheet" | "canvas" | "other" | "folder";

export type NameProblemCode =
  | "empty"
  | "dot_name"
  | "forbidden_char"
  | "link_char"
  | "leading_dot"
  | "trailing_dot_or_space"
  | "reserved"
  | "too_long";

export interface NameProblem {
  code: NameProblemCode;
  /** The offending character for forbidden_char and link_char; the reserved word for reserved. */
  char?: string;
}

/** `/ \ : * ? " < > |` (Windows), controls U+0000-001F and U+007F. */
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001F\u007F]/u;
/** Legal in a file name but they end or split a `[[link]]` target. */
const LINK_BREAKING = /[[\]#^]/u;
const RESERVED = new Set([
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "COM¹", "COM²", "COM³",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "LPT¹", "LPT²", "LPT³",
]);
/** Bytes of the whole entry name, extension included (Linux counts bytes; APFS and NTFS count UTF-16 units). */
export const MAX_NAME_BYTES = 255;
/** The absolute path (Windows MAX_PATH, applied on every OS so a deep folder still opens on Windows). */
export const MAX_PATH_CHARS = 259;

const EXTENSIONS: Record<"markdown" | "sheet" | "canvas", string> = { markdown: ".md", sheet: ".csv", canvas: ".rpcanvas" };

/** The kind of an entry by its name (the kinds Docs hides the extension of, else other or folder). */
export function nameKind(name: string, isFolder: boolean): NameKind {
  if (isFolder) return "folder";
  const lower = name.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".csv")) return "sheet";
  if (lower.endsWith(".rpcanvas")) return "canvas";
  return "other";
}

function hasHiddenExtension(kind: NameKind): kind is "markdown" | "sheet" | "canvas" {
  return kind === "markdown" || kind === "sheet" || kind === "canvas";
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** `name` is the full entry name with its extension (no trimming: callers trim what the user typed). */
export function checkEntryName(name: string, kind: NameKind): NameProblem | null {
  const extension = kind === "markdown" && /\.markdown$/i.test(name)
    ? ".markdown"
    : hasHiddenExtension(kind) ? EXTENSIONS[kind] : "";
  const stem = extension && name.toLowerCase().endsWith(extension) ? name.slice(0, name.length - extension.length) : name;
  if (stem === "" || name === "") return { code: "empty" };
  if (name === "." || name === "..") return { code: "dot_name" };
  const forbidden = FORBIDDEN.exec(name);
  if (forbidden) return { code: "forbidden_char", char: forbidden[0] };
  if (hasHiddenExtension(kind)) {
    const link = LINK_BREAKING.exec(name);
    if (link) return { code: "link_char", char: link[0] };
    if (stem.startsWith(".")) return { code: "leading_dot" };
  }
  if (/[. ]$/.test(stem)) return { code: "trailing_dot_or_space" };
  const first = name.split(".")[0].toUpperCase();
  if (RESERVED.has(first)) return { code: "reserved", char: first };
  if (utf8Length(name) > MAX_NAME_BYTES) return { code: "too_long" };
  return null;
}

/** True when an absolute path is longer than the cross-OS limit. */
export function pathTooLong(absolutePath: string): boolean {
  return Array.from(absolutePath).length > MAX_PATH_CHARS;
}

/** Wording B (research §10.3): short, naming the one character refused. `noun` is "title" for notes and "name" otherwise. */
export function nameProblemMessage(problem: NameProblem, noun: "title" | "name" = "title"): string {
  const shown = (char: string) => (/[\u0000-\u001F\u007F]/u.test(char) ? "That character" : `"${char}"`);
  switch (problem.code) {
    case "empty":
      return noun === "title" ? "A title is required." : "A name is required.";
    case "dot_name":
      return `That can't be used as a ${noun}.`;
    case "forbidden_char":
    case "link_char":
      return `${shown(problem.char ?? "")} can't be used in a ${noun}.`;
    case "leading_dot":
      return `Titles can't start with a dot.`;
    case "trailing_dot_or_space":
      return `${noun === "title" ? "Titles" : "Names"} can't end with a dot or a space.`;
    case "reserved":
      return `"${problem.char ?? ""}" is reserved. Choose another ${noun}.`;
    case "too_long":
      return `${noun === "title" ? "Title" : "Name"} is too long.`;
  }
}

export class FileNameError extends Error {
  constructor(readonly problem: NameProblem, noun: "title" | "name" = "title") {
    super(nameProblemMessage(problem, noun));
    this.name = "FileNameError";
  }
}

/** The key two names collide under on macOS and Windows: NFC and case folded. */
export function collisionKey(name: string): string {
  return name.normalize("NFC").toLocaleLowerCase("en");
}

/** Pasted text: forbidden characters (and the link-breaking ones for notes) removed. */
export function cleanPastedTitle(text: string): { clean: string; removed: boolean } {
  const clean = text.replace(/[\r\n\t]+/g, " ").replace(new RegExp(FORBIDDEN.source + "|" + LINK_BREAKING.source, "gu"), "");
  return { clean, removed: clean !== text.replace(/[\r\n\t]+/g, " ") };
}

/** True when a typed character may not enter a note title (forbidden or link-breaking). */
export function isRefusedTitleChar(char: string): boolean {
  return FORBIDDEN.test(char) || LINK_BREAKING.test(char);
}

// ── Portable names (doc 94 section 3.3, rule N2) ─────────────────────────────
// A name that enters Docs from outside (upload, drop, paste, folder upload) gets the form the
// sync Mirror would give it, so the Mirror never renames a file Docs just made. The normative
// cases are portable-names.json (a copy of the 0Sync table, see portable-names.source.json).
// Typed names keep the refusal above.

/** Unicode category Cc and `< > : " / \ | ? *`. */
const PORTABLE_REFUSED = /[<>:"/\\|?*\u0000-\u001F\u007F-\u009F]/gu;
/** A UTF-16 code unit outside a valid pair: text that cannot be read as a name. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu;
const PORTABLE_RESERVED = /^(CON|PRN|AUX|NUL|(COM|LPT)[1-9¹²³])$/;
const KNOWN_SUFFIXES = [".csv.layout.json", ".csv", ".md"];
const MAX_SUFFIX_BYTES = 64;

function cutToBytes(text: string, maxBytes: number): string {
  let out = "";
  let used = 0;
  for (const char of text) {
    const size = utf8Length(char);
    if (used + size > maxBytes) break;
    out += char;
    used += size;
  }
  return out;
}

/** The suffix kept when a name is cut or numbered (rule step 6). */
function portableSuffix(name: string): string {
  const lower = name.replace(/[A-Z]/g, (c) => c.toLowerCase());
  for (const suffix of KNOWN_SUFFIXES) {
    if (lower.endsWith(suffix) && name.length > suffix.length) return name.slice(name.length - suffix.length);
  }
  const dot = name.lastIndexOf(".");
  if (dot > 0 && utf8Length(name.slice(dot)) <= MAX_SUFFIX_BYTES) return name.slice(dot);
  return "";
}

/** `stem + middle + suffix` within 255 bytes: the stem is cut, then loses trailing spaces and dots. */
function fitStem(name: string, middle: string): string {
  const suffix = portableSuffix(name);
  const stem = name.slice(0, name.length - suffix.length);
  const room = Math.max(0, MAX_NAME_BYTES - utf8Length(middle) - utf8Length(suffix));
  const cut = cutToBytes(stem, room).replace(/[ .]+$/u, "") || "_";
  return cut + middle + suffix;
}

/** The portable form of one path component (the same result as the Mirror's `portable_component`). */
export function portableName(component: string): string {
  let name = component.replace(LONE_SURROGATE, "_").normalize("NFC").replace(PORTABLE_REFUSED, "_");
  name = name.replace(/[ .]+$/u, "");
  if (name === "") return "_";
  const firstDot = name.indexOf(".");
  const base = (firstDot < 0 ? name : name.slice(0, firstDot)).replace(/ +$/u, "");
  if (PORTABLE_RESERVED.test(base.replace(/[a-z]/g, (c) => c.toUpperCase()))) {
    name = base + "_" + name.slice(base.length);
  }
  return utf8Length(name) > MAX_NAME_BYTES ? fitStem(name, "") : name;
}

/** True when the component is already in its portable form. */
export function isPortableName(component: string): boolean {
  return portableName(component) === component;
}

/** A taken portable `name` with ` (n)` between stem and suffix, within 255 bytes. */
export function numberedName(name: string, n: number): string {
  return fitStem(name, ` (${n})`);
}

/** The portable form of `name` that is free among `taken` (compared lower-cased, as the Mirror does). */
export function freePortableName(name: string, taken: Iterable<string>): string {
  const keys = new Set(Array.from(taken, collisionKey));
  const portable = portableName(name);
  if (!keys.has(collisionKey(portable))) return portable;
  for (let n = 2; ; n++) {
    const candidate = numberedName(portable, n);
    if (!keys.has(collisionKey(candidate))) return candidate;
  }
}
