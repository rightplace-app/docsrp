// The address an image of a Markdown note is loaded from.

import { convertFileSrc } from "../../host.js";
import { containsDocsPath } from "./tree-file-operations.js";

/** An address of this computer: a server running here would answer it. */
function isLocalAddress(src: string): boolean {
  let host: string;
  try {
    host = new URL(src).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  return host === "localhost" || host.endsWith(".localhost") || /^127(\.\d+){3}$/.test(host)
    || host === "0.0.0.0" || host === "[::]" || host === "[::1]" || host.startsWith("[::ffff:7f");
}

/** `..` and `.` taken out, so a path cannot leave the folder behind its prefix. */
function collapsed(path: string): string {
  const parts: string[] = [];
  for (const part of path.split(/[\\/]/)) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** "" shows the missing image. In somebody else's Docs a note may not make this computer load
 *  what is outside the folder or answers on it. */
export function resolveImageSrc(src: string, folderPath: string, foreign: boolean): string {
  if (src.startsWith("data:")) return src;
  if (/^https?:\/\//i.test(src)) return foreign && isLocalAddress(src) ? "" : src;
  // Decode URL-encoded paths from markdown roundtrip (spaces → %20, / → %2F)
  const decoded = decodeURIComponent(src);
  const absolute = decoded.startsWith("/") || /^[a-z]:[\\/]/i.test(decoded);
  const absPath = absolute ? decoded : `${folderPath}/${decoded}`;
  if (foreign && !containsDocsPath(folderPath, collapsed(absPath))) return "";
  return convertFileSrc(absPath);
}
