// Shows the open file in the tab (Docs and Code): the tab's title is the file's name and its icon the
// file type's. One helper for both editors. The host call is `ctx.sdk.workspaces.updateTab` (own tab only);
// a host without it is left alone, so an applet package can ship before the Core UI that has it.
//
// Icons are names from the host's ICON_MAP (apps/rightplace-core/src/pages/projectIconData.ts); a test checks
// that every name used here is a key there.

import { useCallback, useMemo, useRef } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

export interface TabFileMeta {
  title: string;
  icon: string;
  iconColor?: string;
}

interface UpdateTabPatch {
  title?: string;
  icon?: string;
  iconColor?: string;
  dirty?: boolean;
}

type UpdateTab = (patch: UpdateTabPatch) => unknown;
type CtxWithTabs = { sdk?: { workspaces?: { updateTab?: UpdateTab } } };

/** The generic file icon (an ICON_MAP name). */
export const OTHER_ICON = "file";

interface Kind {
  icon: string;
  iconColor?: string;
  ext: readonly string[];
}

// Colors follow the Docs tree (docs-nav.css): md stays the default color, sheets green, PDF red, HTML blue,
// canvas and DBML violet. `undefined` = the host's default tab icon color.
const KINDS: readonly Kind[] = [
  { icon: "file-text", ext: ["md", "markdown", "mdx", "txt", "rtf", "doc", "docx", "odt"] },
  { icon: "table", iconColor: "#059669", ext: ["csv", "tsv", "xls", "xlsx", "ods"] },
  { icon: "pen-tool", iconColor: "#8b5cf6", ext: ["rpcanvas"] },
  { icon: "database", iconColor: "#8b5cf6", ext: ["dbml", "sql", "db", "sqlite"] },
  { icon: "file-type", iconColor: "#ef4444", ext: ["pdf"] },
  { icon: "globe", iconColor: "#3b82f6", ext: ["html", "htm"] },
  { icon: "palette", ext: ["css", "scss", "sass", "less"] },
  { icon: "terminal", ext: ["sh", "bash", "zsh", "fish", "ps1", "bat", "cmd"] },
  {
    icon: "file-code",
    ext: ["js", "jsx", "mjs", "cjs", "ts", "tsx", "py", "rs", "go", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "rb", "php", "lua", "dart", "vue", "svelte"],
  },
  { icon: "braces", ext: ["json", "jsonc", "xml", "yaml", "yml", "toml", "ini", "env"] },
  { icon: "image", ext: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif", "heic", "jfif"] },
  { icon: "music", ext: ["mp3", "wav", "m4a", "flac", "ogg", "aac"] },
  { icon: "video", ext: ["mp4", "mov", "webm", "mkv", "avi", "m4v"] },
  { icon: "archive", ext: ["zip", "tar", "gz", "tgz", "7z", "rar"] },
];

const BY_EXT = new Map<string, Kind>();
for (const kind of KINDS) for (const ext of kind.ext) BY_EXT.set(ext, kind);

/** The tab icon (and its color) for a file extension, without the dot, any case. Unknown: the generic file icon. */
export function iconForExt(ext: string | undefined): { icon: string; iconColor?: string } {
  const kind = BY_EXT.get((ext ?? "").replace(/^\./, "").toLowerCase());
  return kind ? { icon: kind.icon, ...(kind.iconColor ? { iconColor: kind.iconColor } : {}) } : { icon: OTHER_ICON };
}

function extOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1) : "";
}

/**
 * The tab title and icon of a file; `ext` defaults to the file name's extension. `title` replaces the
 * file name as the tab title (Docs shows its notes without the extension, as its tree does); the icon
 * always follows the extension.
 */
export function tabMetaForFile(filename: string, ext?: string, title?: string): TabFileMeta {
  const name = filename.split(/[\\/]/).pop() ?? filename;
  return { title: title ?? name, ...iconForExt(ext ?? extOf(name)) };
}

function updateTabOf(ctx: CtxWithTabs | undefined): UpdateTab | null {
  const update = ctx?.sdk?.workspaces?.updateTab;
  return typeof update === "function" ? update.bind(ctx?.sdk?.workspaces) : null;
}

function send(ctx: CtxWithTabs | undefined, patch: UpdateTabPatch): boolean {
  const update = updateTabOf(ctx);
  if (!update) return false;
  try {
    const result = update(patch);
    if (result && typeof (result as Promise<unknown>).catch === "function") (result as Promise<unknown>).catch(() => {});
  } catch {
    // A tab that cannot be updated is not worth interrupting the editor.
  }
  return true;
}

/** Shows the file in this tab. Returns false (and does nothing) when the host has no `updateTab`. */
export function syncTabToFile(ctx: Pick<AppletCtx, "sdk"> | undefined, filename: string, ext?: string, title?: string): boolean {
  return send(ctx as CtxWithTabs, tabMetaForFile(filename, ext, title));
}

/** Marks this tab's unsaved state. Returns false when the host has no `updateTab`. */
export function syncTabDirty(ctx: Pick<AppletCtx, "sdk"> | undefined, dirty: boolean): boolean {
  return send(ctx as CtxWithTabs, { dirty });
}

/**
 * The two editor signals as stable callbacks: `onFileOpen(filename, ext, title?)` and `onDirtyChange(dirty)`.
 * Each is sent to the host only when it differs from what was last sent, because the editors signal on
 * every keystroke (the dirty flag) and on every reopen of the same file.
 */
export function useSyncTabToFile(ctx: Pick<AppletCtx, "sdk"> | undefined) {
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const lastFile = useRef<string | null>(null);
  const lastDirty = useRef<boolean | null>(null);
  const onFileOpen = useCallback((filename: string, ext?: string, title?: string) => {
    const meta = tabMetaForFile(filename, ext, title);
    const key = JSON.stringify(meta);
    if (key === lastFile.current) return;
    if (send(ctxRef.current as CtxWithTabs, meta)) lastFile.current = key;
  }, []);
  const onDirtyChange = useCallback((dirty: boolean) => {
    if (dirty === lastDirty.current) return;
    if (syncTabDirty(ctxRef.current, dirty)) lastDirty.current = dirty;
  }, []);
  return useMemo(() => ({ onFileOpen, onDirtyChange }), [onFileOpen, onDirtyChange]);
}
