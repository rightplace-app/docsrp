// A Docs file opened in a NEW tab of the same pane (right-click "Open in New Tab"). The tab's path carries
// the file in its query: `/tab/resource/<id>?docsTab=<uuid>&file=<encoded relative path>`. The query is
// stored in the tab's path by the host (unique per tab, restored after a restart) and read back through
// `ctx.tabPath`. Only a RELATIVE path to the Docs folder travels (rules 16 and 17); it is resolved against
// this device's folder when the tab opens, and a path that escapes the folder is refused.

import { pathJoin, pathSegments, trimTrailingSep } from "./path-utils.js";

export interface DocsTabTarget {
  /** Unique per tab: the per-tab state key and the tab's dedupe key. */
  docsTab: string;
  /** The file relative to the Docs folder, always with `/`. */
  file: string;
}

/** `file` relative to `folder`, `/`-separated; null when it is not inside the folder. */
export function toRelativePath(folder: string, file: string): string | null {
  const base = trimTrailingSep(folder).replace(/\\/g, "/");
  const full = file.replace(/\\/g, "/");
  if (!base || !full.startsWith(`${base}/`)) return null;
  const rel = full.slice(base.length + 1);
  return isSafeRelative(rel) ? rel : null;
}

function isSafeRelative(rel: string): boolean {
  if (!rel || rel.startsWith("/") || /^[A-Za-z]:/.test(rel) || rel.includes("\0")) return false;
  return !rel.split("/").some((part) => part === ".." || part === ".");
}

/** The tab path for one file: unique (`docsTab`), relative only, fully encoded. */
export function buildDocsTabPath(resourceId: string, relativeFile: string, docsTab: string): string {
  return `/tab/resource/${resourceId}?docsTab=${encodeURIComponent(docsTab)}&file=${encodeURIComponent(relativeFile)}`;
}

/** A seed-backed tab path for a file whose encoded query would exceed an older host's path limit. */
export function buildDocsSeedTabPath(resourceId: string, docsTab: string): string {
  return `/tab/resource/${resourceId}?docsTab=${encodeURIComponent(docsTab)}`;
}

/** What a tab's path asks for; null for the primary tab (no query) or a malformed one. */
export function parseDocsTabPath(tabPath: string | undefined | null): DocsTabTarget | null {
  if (!tabPath) return null;
  const q = tabPath.split("#", 1)[0];
  const at = q.indexOf("?");
  if (at < 0) return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(q.slice(at + 1));
  } catch {
    return null;
  }
  const docsTab = params.get("docsTab");
  const file = params.get("file");
  if (!docsTab || !file || !isSafeRelative(file)) return null;
  return { docsTab, file };
}

/** Returns the `docsTab` id when the tab path carries `docsTab` without an inline `file` (seed fallback). */
export function parseDocsSeedTabId(tabPath: string | undefined | null): string | null {
  if (!tabPath) return null;
  const q = tabPath.split("#", 1)[0];
  const at = q.indexOf("?");
  if (at < 0) return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(q.slice(at + 1));
  } catch {
    return null;
  }
  const docsTab = params.get("docsTab");
  const file = params.get("file");
  if (!docsTab || file) return null;
  return docsTab;
}

/** The absolute file on this device, or null when the relative path is unsafe. */
export function resolveTabFile(folder: string, relativeFile: string): string | null {
  if (!isSafeRelative(relativeFile)) return null;
  return pathJoin(folder, ...pathSegments(relativeFile));
}

/**
 * Whether the host can hand a tab's query to the new mount: either the explicit marker
 * `ctx.sdk.workspaces.capabilities.tabQuery === true` or a framed host that exposes
 * `ctx.sdk.workspaces.openResource` (introduced after `ctx.tabPath` support in the iframe tier).
 * `ctx.tabPath` itself cannot be the marker: it is undefined on the primary tab.
 */
export function hostSupportsTabQuery(ctx: unknown): boolean {
  const workspaces = (ctx as {
    sdk?: { workspaces?: { capabilities?: { tabQuery?: unknown }; openResource?: unknown } };
  } | null | undefined)?.sdk?.workspaces;
  return workspaces?.capabilities?.tabQuery === true || typeof workspaces?.openResource === "function";
}
