// Docs navigation rules: which entries the tree hides, how a row is named
// and which kind (icon) it shows. Design:
// docs/superpowers/specs/2026-11-25-docs-navigation-mockup.html.

import { sidebarNavigation } from "@rightplace/file-navigator";
import type { LucideIcon } from "lucide-react";
import { Braces, Database, FileCode, FileText, FileType, FileType2, Folder, FolderUp, Images, Paintbrush, PenTool, Sheet, Table2 } from "lucide-react";
import { isImagePath } from "./docs-media.js";
import { FileNameError, checkEntryName, nameKind } from "./file-name.js";

export const docsSidebarRowStyle = {
  minHeight: `calc(${sidebarNavigation.rowHeight} - 2px)`,
  paddingBlock: sidebarNavigation.rowPaddingBlock - 1,
  paddingInline: sidebarNavigation.rowPaddingInline,
};

export const docsSidebarItemStyle = { fontSize: "calc(var(--rp-text-size, 13px) - 0.5px)" };

/**
 * Names the sync team (김도윤 부장, Docs file sync) places next to Docs files.
 * Provisional until their design is final; follow their constants if the
 * names change. Conflict copies ("<name> (conflict).md") are ordinary files
 * and stay visible.
 */
export const SYNC_HIDDEN = {
  /** Temporary files, sync side constant `MIRROR_STAGE_PREFIX`. */
  stagePrefix: ".zerosync-stage-",
  /** `.<root folder name>.zerosync-mirror-state` directories. */
  mirrorStateSuffix: ".zerosync-mirror-state",
} as const;

/** Whether the Docs tree hides this entry: sync scratch names and dot-folders. */
export function isHiddenDocsEntry(name: string, type: "file" | "folder"): boolean {
  if (name.startsWith(SYNC_HIDDEN.stagePrefix)) return true;
  // Write temporaries the sync engine also treats as internal (is_internal_name):
  // Core's streamed write `.{uuid}.rightplace-part-{name}` and `.tmpXXXXXX`.
  if (name.includes(".rightplace-part") || (type === "file" && name.startsWith(".tmp"))) return true;
  if (name.startsWith(".") && name.endsWith(SYNC_HIDDEN.mirrorStateSuffix)) return true;
  return type === "folder" && name.startsWith(".");
}

const SOURCE_LANGUAGES = { ".css": "css", ".js": "javascript" } as const;
export const SOURCE_FILE_EXTENSIONS = Object.keys(SOURCE_LANGUAGES);
export type SourceFileLanguage = (typeof SOURCE_LANGUAGES)[keyof typeof SOURCE_LANGUAGES];

export function sourceFileLanguage(name: string): SourceFileLanguage | undefined {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return undefined;
  const extension = name.slice(dot).toLowerCase();
  return SOURCE_LANGUAGES[extension as keyof typeof SOURCE_LANGUAGES];
}

export type DocsKind = "markdown" | "sheet" | "canvas" | "folder" | SourceFileLanguage | "other";

export function docsKind(name: string, type: "file" | "folder"): DocsKind {
  const lower = name.toLowerCase();
  if (lower.endsWith(".rpcanvas")) return "canvas";
  if (type === "folder") return "folder";
  if (nameKind(name, false) === "markdown") return "markdown";
  if (lower.endsWith(".csv")) return "sheet";
  return sourceFileLanguage(name) ?? "other";
}

/** The three Docs kinds the extension is hidden for; other files keep it. */
export function displayName(name: string, type: "file" | "folder"): string {
  const kind = docsKind(name, type);
  if (kind !== "markdown" && kind !== "sheet" && kind !== "canvas") return name;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Whether Docs hides this entry's extension (Markdown, Sheet, Canvas). */
export function hidesExtension(name: string, type: "file" | "folder"): boolean {
  const kind = docsKind(name, type);
  return kind === "markdown" || kind === "sheet" || kind === "canvas";
}

/**
 * The entry name an inline rename produces (owner rule, 2026-11-25): the
 * input shows the name without a hidden extension, and the extension is
 * added back, so a rename never changes the kind.
 * - Typing the same extension is ignored ("Plan.md" stays "Plan.md").
 * - Typing another extension keeps it as part of the name
 *   ("report.v2" -> "report.v2.md").
 * - Folders keep the name as typed, dots included.
 * - Files whose extension is shown keep today's rule (an extension-less
 *   name gets the old extension back).
 * Throws a FileNameError on an empty or invalid name: every result goes through the one Docs
 * file-name rule (lib/file-name.ts, shared with the engine).
 */
export function renamedEntryName(originalName: string, typed: string, type: "file" | "folder"): string {
  // P2-B: a typed name is composed (NFC) before the rule, so a decomposed accent from a macOS input
  // method gives the same name the engine and the sync Mirror keep.
  const name = typed.trim().normalize("NFC");
  const noun = (kind: ReturnType<typeof nameKind>) => (kind === "markdown" || kind === "sheet" || kind === "canvas" ? "title" : "name");
  const originalNoun = noun(nameKind(originalName, type === "folder"));
  if (!name) throw new FileNameError({ code: "empty" }, originalNoun);
  if (name === "." || name === "..") throw new FileNameError({ code: "dot_name" }, originalNoun);
  const result = proposedEntryName(originalName, name, type);
  const kind = nameKind(result, type === "folder");
  const problem = checkEntryName(result, kind);
  if (problem) throw new FileNameError(problem, noun(kind));
  return result;
}

function proposedEntryName(originalName: string, typed: string, type: "file" | "folder"): string {
  let name = typed;
  if (type === "folder") return name;
  const dot = originalName.lastIndexOf(".");
  const extension = dot > 0 ? originalName.slice(dot) : "";
  if (hidesExtension(originalName, type)) {
    if (name.toLowerCase().endsWith(extension.toLowerCase())) name = name.slice(0, -extension.length).trim();
    // An empty stem is refused by the rule (empty); a trailing dot or space is refused there too.
    return name + extension;
  }
  if (!/\.[^.]+$/.test(name)) return name + extension;
  if (/\.htm$/i.test(name)) return name.slice(0, -4) + ".html";
  return name;
}

/** Kinds differ by shape as well as color (one size and stroke for all). */
export const KIND_ICONS: Record<Exclude<DocsKind, "other">, LucideIcon> = {
  markdown: FileText,
  sheet: Table2,
  canvas: PenTool,
  css: Paintbrush,
  javascript: Braces,
  folder: Folder,
};

/** Kind accents from the host theme. */
export const KIND_ICON_CLASS: Partial<Record<DocsKind, string>> = {
  markdown: "text-muted-foreground",
  sheet: "text-emerald-600",
  canvas: "text-amber-600",
  css: "text-blue-500",
  javascript: "text-amber-600",
  folder: "text-muted-foreground",
};

export interface DocsItemIcon {
  icon: LucideIcon | undefined;
  className: string | undefined;
}

/**
 * The icon and accent class of a tree row (shared by the in-page navigator and
 * the host sidebar model). Phantom upload rows use the folder-upload icon.
 */
export function docsItemIcon(
  name: string,
  type: "file" | "folder",
  options: { phantom?: boolean } = {},
): DocsItemIcon {
  if (options.phantom) return { icon: FolderUp, className: undefined };
  const kind = docsKind(name, type);
  if (kind === "folder") return { icon: undefined, className: KIND_ICON_CLASS.folder };
  if (kind !== "other") return { icon: KIND_ICONS[kind], className: KIND_ICON_CLASS[kind] };
  if (isImagePath(name)) return { icon: Images, className: undefined };
  if (/\.html?$/i.test(name)) return { icon: FileCode, className: "text-blue-500" };
  if (/\.pdf$/i.test(name)) return { icon: FileType2, className: "text-red-500" };
  if (/\.docx$/i.test(name)) return { icon: FileType, className: "text-indigo-500" };
  if (/\.(xlsx|xlsm|xlsb|xls|ods)$/i.test(name)) return { icon: Sheet, className: "text-emerald-600" };
  if (/\.dbml$/i.test(name)) return { icon: Database, className: "text-violet-500" };
  return { icon: undefined, className: undefined };
}

/** Docs-root-relative path with extension, `/`-separated (sync contract key). */
export function docsRelativePath(id: string, root: string): string {
  const base = root.replace(/[\\/]+$/, "");
  const rest = id.startsWith(base) ? id.slice(base.length) : id;
  return rest.replace(/^[\\/]+/, "").replace(/\\/g, "/");
}
