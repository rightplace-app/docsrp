import { isImagePath } from "./lib/docs-media.js";
import { rewriteCssImages, rewriteDocumentImages } from "./lib/preview-images.js";
import { fileDataUrl } from "../host.js";
import { createDocument } from "@mixmark-io/domino";
import { pathJoin, pathSegments } from "./lib/path-utils.js";
import { containsDocsPath } from "./lib/tree-file-operations.js";

/** Keep the sandboxed HTML viewer's scrollbar visible against light documents. */
export const VIEWER_SCROLLBAR_CSS = `
html, body {
  scrollbar-color: rgba(71, 85, 105, 0.62) transparent !important;
  scrollbar-width: thin !important;
}
html::-webkit-scrollbar, body::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}
html::-webkit-scrollbar-track, body::-webkit-scrollbar-track {
  background: transparent;
}
html::-webkit-scrollbar-thumb, body::-webkit-scrollbar-thumb {
  background: rgba(71, 85, 105, 0.62) !important;
  border: 2px solid transparent;
  background-clip: padding-box;
  border-radius: 999px;
}
html::-webkit-scrollbar-thumb:hover, body::-webkit-scrollbar-thumb:hover {
  background: rgba(51, 65, 85, 0.82) !important;
}
`;

export function injectViewerStyles(html: string): string {
  const style = `<style data-rightplace-html-viewer="scrollbar">${VIEWER_SCROLLBAR_CSS}</style>`;
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${style}</head>`);
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${style}</body>`);
  return `${html}${style}`;
}

/** Resolve a relative address from the HTML file without leaving its Docs resource. */
function resolvePreviewPath(href: string, filePath: string, folderPath: string): string | null {
  const link = href.trim();
  if (!link || !folderPath || !containsDocsPath(folderPath, filePath)) return null;

  const urlPath = link.split(/[?#]/, 1)[0];
  if (!urlPath || /^(?:[a-z][a-z0-9+.-]*:|[/\\])/i.test(urlPath)) return null;

  const parent = pathSegments(filePath).slice(pathSegments(folderPath).length, -1);
  try {
    for (const part of urlPath.split("/")) {
      const segment = decodeURIComponent(part);
      if (/[/\\:\x00-\x1f]/.test(segment)) return null;
      if (!segment || segment === ".") continue;
      if (segment === "..") {
        if (!parent.length) return null;
        parent.pop();
      } else {
        if (/[. ]$/.test(segment)) return null;
        parent.push(segment);
      }
    }
  } catch {
    return null;
  }

  if (!parent.length || urlPath.endsWith("/")) return null;
  return pathJoin(folderPath, ...parent);
}

export function resolveHtmlPreviewLink(href: string, filePath: string, folderPath: string): string | null {
  const path = resolvePreviewPath(href, filePath, folderPath);
  return path && /\.html?$/i.test(path) ? path : null;
}

/** Script elements, handler attributes and self-reloads, out of the preview copy. */
function removeScripts(parsed: Document): void {
  for (const element of Array.from(parsed.querySelectorAll('script, meta[http-equiv]'))) {
    if (element.localName === "script" || /^refresh$/i.test(element.getAttribute("http-equiv") ?? "")) {
      element.parentNode?.removeChild(element);
    }
  }
  for (const element of Array.from(parsed.querySelectorAll("*"))) {
    for (const { name } of Array.from(element.attributes)) {
      if (/^on/i.test(name)) element.removeAttribute(name);
    }
  }
}

/**
 * Lets `controller` run and no script of the document. The preview host draws the document with a
 * script of its own, so the frame keeps `allow-scripts`; this policy stands first in the document,
 * before anything of it is parsed, and admits only the one script with its random nonce.
 */
export function blockDocumentScripts(html: string, controller: string): string {
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const head = `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${nonce}'">`
    + controller.replace("<script>", `<script nonce="${nonce}">`);
  const doctype = /^(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i.exec(html)?.[0] ?? "";
  return doctype + head + html.slice(doctype.length);
}

type PreviewAsset = { token: string; source: string; type: "script" | "style" };

export async function prepareHtmlPreview(
  html: string,
  filePath: string,
  folderPath: string,
  readText: (path: string) => Promise<string>,
  readImage: (path: string) => Promise<string> = (path) => fileDataUrl(path, folderPath),
  { scripts = true }: { scripts?: boolean } = {},
): Promise<{ html: string; assets: PreviewAsset[]; missing: boolean }> {
  // This parser has no browser context. Parsing never executes content or requests URLs.
  const parsed = createDocument(html);
  let prefix = "__rp_docs_asset_";
  while (html.includes(prefix)) prefix += "_";
  // The preview document has no origin of its own, so it cannot load a file URL of the folder.
  // Each local picture gets a token here and is read below; the preview receives it as data.
  // Only the preview copy changes. Keep the editable source portable.
  const pictures = new Map<string, string>();
  const imageFrom = (owner: string) => (address: string): string | null => {
    const link = address.trim();
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(link)) return address;
    const path = resolvePreviewPath(link, owner, folderPath);
    if (!path || !isImagePath(path)) return null;
    let token = pictures.get(path);
    if (!token) {
      token = `${prefix}img${pictures.size}__`;
      pictures.set(path, token);
    }
    const hash = link.indexOf("#");
    return token + (hash < 0 ? "" : encodeURI(link.slice(hash)).replace(/'/g, "%27"));
  };
  if (!scripts) removeScripts(parsed);
  rewriteDocumentImages(parsed, imageFrom(filePath));
  const locations = Array.from(parsed.querySelectorAll('script[src], link[rel~="stylesheet"][href]' ))
    .map((element) => {
      const type = element.localName === "script" ? "script" as const : "style" as const;
      const attribute = type === "script" ? "src" : "href";
      const address = element.getAttribute(attribute) ?? "";
      const path = resolvePreviewPath(address, filePath, folderPath);
      return { element, type, attribute, path, address };
    });
  const assets: PreviewAsset[] = [];
  let missing = false;
  const reads = new Map<string, Promise<string>>();
  await Promise.all(locations.map(async ({ element, type, attribute, path, address }, index) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(address.trim())) return;
    if (!path || !(type === "script" ? /\.[cm]?js$/i : /\.css$/i).test(path)) {
      element.parentNode?.removeChild(element);
      return;
    }
    let read = reads.get(path);
    if (!read) {
      read = readText(path);
      reads.set(path, read);
    }
    try {
      const text = await read;
      const source = type === "style" ? rewriteCssImages(text, imageFrom(path)) : text;
      const token = `${prefix}${index}__`;
      element.setAttribute(attribute, token);
      assets.push({ type, token, source });
    } catch {
      missing = true;
      element.parentNode?.removeChild(element);
    }
  }));
  // Style sheets name their pictures too, so the pictures are read after the sheets.
  const data = await Promise.all(Array.from(pictures, async ([path, token]) => {
    try {
      return [token, await readImage(path)] as const;
    } catch {
      missing = true;
      return [token, "data:,"] as const;
    }
  }));
  const withPictures = (text: string) => data.reduce((filled, [token, url]) => filled.split(token).join(url), text);
  for (const asset of assets) asset.source = withPictures(asset.source);
  // Keep the doctype (including any quirks mode) and the original document structure.
  return {
    html: withPictures(parsed.documentElement ? Array.from(parsed.childNodes).map((node) => {
      if (node.nodeType === 10) {
        const { name, publicId, systemId } = node as DocumentType;
        return `<!DOCTYPE ${name}${publicId ? ` PUBLIC "${publicId}"` : systemId ? " SYSTEM" : ""}${systemId ? ` "${systemId}"` : ""}>`;
      }
      return node.nodeType === 1 ? (node as Element).outerHTML : `<!--${node.nodeValue ?? ""}-->`;
    }).join("") : html),
    assets,
    missing,
  };
}

/** Create script URLs inside the opaque preview origin so normal script ordering
 * is preserved and a literal closing tag in a JS file cannot alter the page. */
export function renderHtmlPreview(html: string, assets: PreviewAsset[]): string {
  if (!assets.length) return html;
  const payload = JSON.stringify({ html, assets }).replace(/</g, "\\u003c");
  return `<!doctype html><script>
setTimeout(() => {
  const payload = ${payload};
  let html = payload.html;
  for (const {token, source, type} of payload.assets) {
    const url = type === "script"
      ? URL.createObjectURL(new Blob([source], {type: "text/javascript"}))
      : "data:text/css;charset=utf-8," + encodeURIComponent(source).replace(/'/g, "%27");
    html = html.replaceAll(token, () => url);
  }
  document.open();
  document.write(html);
  document.close();
}, 0);
</script>`;
}
