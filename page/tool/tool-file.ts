// A file handed to Docs as a tool: `{ file: { appletId, resourceId, folder, path, name } }`, where
// `appletId` is the Applet that holds the folder (Local Folder's "Open with").

import { isDocsFileUnavailable } from "../docs-editor/lib/docs-file-unavailable";
import { callMethod } from "../host.js";
import { methodErrorText } from "../lib/method-error";

export interface ToolFile {
  resourceId: string;
  folder: string;
  path: string;
  name: string;
  /** In a folder opened in this tab itself: Docs' own methods reach it, not Local Folder's. */
  own?: true;
}

export function toolFileOf(seed: unknown): ToolFile | null {
  const o = (seed as { file?: Record<string, unknown> } | null | undefined)?.file;
  const text = (value: unknown): value is string => typeof value === "string" && value !== "";
  if (!o || o.appletId !== "@rightplace/local-folder" || !text(o.resourceId) || !text(o.folder) || !text(o.path)) return null;
  const name = o.path.split(/[\\/]/).pop();
  return name && kindOfToolFile(name) ? { resourceId: o.resourceId, folder: o.folder, path: o.path, name } : null;
}

export function kindOfToolFile(name: string): "markdown" | "html" | null {
  if (/\.(md|markdown)$/i.test(name)) return "markdown";
  return /\.html?$/i.test(name) ? "html" : null;
}

const where = (file: ToolFile) => ({ hostUuid: file.resourceId, folder: file.folder });

/** Whether the file was moved or deleted. The Local Folder says it in other words than a Docs folder does. */
export function isToolFileGone(error: unknown): boolean {
  return isDocsFileUnavailable(error) || /\broot file is unavailable\b/i.test(methodErrorText(error));
}

/** The file, or with `path` a style or script it names. */
export async function readToolFile(file: ToolFile, path = file.path): Promise<string> {
  const answer = file.own
    ? await callMethod<{ content?: unknown }>("@rightplace/docs.readFile", { path, basePath: file.folder })
    : await callMethod<{ content?: unknown }>("@rightplace/docs.readToolFile", { ...where(file), path });
  if (typeof answer?.content !== "string") throw new Error(`${path} is not a text file`);
  return answer.content;
}

export async function writeToolFile(file: ToolFile, content: string, expectedSha256?: string): Promise<void> {
  const more = { path: file.path, content, ...(expectedSha256 ? { expectedSha256 } : {}) };
  if (file.own) await callMethod("@rightplace/docs.writeFile", { ...more, basePath: file.folder });
  else await callMethod("@rightplace/docs.writeToolFile", { ...where(file), ...more });
}

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  bmp: "image/bmp", avif: "image/avif", ico: "image/x-icon",
};

/** A picture of the folder, by its whole path, as a `data:` address. */
export async function toolPicture(file: ToolFile, path: string): Promise<string> {
  const base64 = file.own
    ? await callMethod<string>("@rightplace/docs.readFileBase64", { path, basePath: file.folder })
    : await callMethod<string>("@rightplace/docs.readToolPicture", { ...where(file), path });
  return `data:${MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream"};base64,${base64}`;
}

/** The whole path an address in the file means, or null for one that is not in the folder. */
export function fileBeside(file: ToolFile, source: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(source)) return null;
  let plain = source.trim().replace(/^<|>$/g, "").split(/[?#]/, 1)[0];
  try { plain = decodeURIComponent(plain); } catch { /* A name with a bare %. */ }
  const slashes = (value: string) => value.replace(/\\/g, "/");
  const folder = slashes(file.folder).replace(/\/+$/, "");
  const from = plain.startsWith("/") ? folder : slashes(file.path).replace(/\/[^/]*$/, "");
  const whole: string[] = [];
  for (const part of `${from}/${slashes(plain)}`.split("/")) {
    if (part === "..") whole.pop();
    else if (part && part !== ".") whole.push(part);
  }
  const path = `${folder.startsWith("/") ? "/" : ""}${whole.join("/")}`;
  return path.startsWith(`${folder}/`) ? path : null;
}

/** The same for a picture's address: null as well for what is no picture. */
export function picturePath(file: ToolFile, source: string): string | null {
  const path = fileBeside(file, source);
  return path && MIME[path.split(".").pop()?.toLowerCase() ?? ""] ? path : null;
}

/** The addresses of the styles and scripts an HTML page names. */
export function linkedTextsOf(html: string): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/<(?:link\b[^>]*?\shref|script\b[^>]*?\ssrc)\s*=\s*["']([^"']+)["']/gi)) {
    if (/\.(css|m?js)$/i.test(match[1].split(/[?#]/, 1)[0])) found.add(match[1]);
  }
  return [...found];
}

/** The addresses of the pictures a Markdown text shows. */
export function picturesOf(markdown: string): string[] {
  const found = new Set<string>();
  for (const match of markdown.matchAll(/!\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)/g)) found.add(match[1].replace(/^<|>$/g, ""));
  for (const match of markdown.matchAll(/<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)) found.add(match[1]);
  return [...found];
}
