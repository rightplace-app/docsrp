/**
 * OS-aware path utilities for display and manipulation.
 *
 * RULE: Never use hardcoded "/" or "\" for splitting, joining, or displaying
 * file system paths. Always use these utilities instead.
 *
 * Note: These handle LOCAL filesystem paths only.
 * For remote paths (WordPress, URLs, MIME types) continue using "/".
 */

const _isWindows =
  typeof navigator !== "undefined" && /Win/i.test(navigator.userAgent);

/** OS-native path separator: `\` on Windows, `/` on macOS/Linux. */
export const pathSeparator = _isWindows ? "\\" : "/";

/** Regex that matches either `/` or `\` as a path separator. */
const SEP_RE = /[/\\]/;
const SEP_RE_GLOBAL = /[/\\]/g;

/**
 * Convert a path to use OS-native separators for display.
 *
 *   displayPath("C:/Users/foo/bar")  → "C:\\Users\\foo\\bar"  (Windows)
 *   displayPath("C:\\Users\\foo")    → "C:/Users/foo"         (macOS)
 */
export function displayPath(path: string): string {
  if (!path) return path;
  return path.replace(SEP_RE_GLOBAL, pathSeparator);
}

/**
 * Extract the last segment (file/folder name) from a path.
 * Replaces all `.split("/").pop()` patterns.
 *
 *   pathBasename("/Users/foo/bar.txt")      → "bar.txt"
 *   pathBasename("C:\\Users\\foo\\bar.txt")  → "bar.txt"
 *   pathBasename("bar.txt")                 → "bar.txt"
 */
export function pathBasename(path: string, fallback = ""): string {
  if (!path) return fallback;
  const trimmed = path.replace(/[/\\]+$/, "");
  return trimmed.split(SEP_RE).pop() || fallback;
}

/**
 * Get the parent directory of a path.
 *
 *   pathDirname("/Users/foo/bar.txt")      → "/Users/foo"
 *   pathDirname("C:\\Users\\foo\\bar.txt")  → "C:\\Users\\foo"
 */
export function pathDirname(path: string): string {
  if (!path) return path;
  const trimmed = path.replace(/[/\\]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (idx <= 0) return trimmed.charAt(0) === "/" || trimmed.charAt(0) === "\\" ? pathSeparator : ".";
  return trimmed.slice(0, idx);
}

/**
 * Join path segments with the OS-native separator.
 * Avoids double separators.
 *
 *   pathJoin("C:\\Users", "foo", "bar.txt")  → "C:\\Users\\foo\\bar.txt"  (Windows)
 *   pathJoin("/Users", "foo", "bar.txt")     → "/Users/foo/bar.txt"       (macOS)
 */
export function pathJoin(...segments: string[]): string {
  return segments
    .filter(Boolean)
    .map((s, i) => {
      if (i > 0) s = s.replace(/^[/\\]+/, "");
      if (i < segments.length - 1) s = s.replace(/[/\\]+$/, "");
      return s;
    })
    .join(pathSeparator);
}

/**
 * Split a path into its segments.
 * Handles both `/` and `\` separators.
 *
 *   pathSegments("/Users/foo/bar")      → ["Users", "foo", "bar"]
 *   pathSegments("C:\\Users\\foo\\bar")  → ["C:", "Users", "foo", "bar"]
 */
export function pathSegments(path: string): string[] {
  if (!path) return [];
  return path.split(SEP_RE).filter(Boolean);
}

/**
 * Remove trailing path separators.
 *
 *   trimTrailingSep("/Users/foo/")      → "/Users/foo"
 *   trimTrailingSep("C:\\Users\\foo\\")  → "C:\\Users\\foo"
 */
export function trimTrailingSep(path: string): string {
  return path.replace(/[/\\]+$/, "");
}
