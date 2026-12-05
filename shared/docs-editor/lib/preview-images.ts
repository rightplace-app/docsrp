import { convertFileSrc } from "@tauri-apps/api/core";
import { isTokenComment, isTokenFunction, isTokenString, isTokenURL, isTokenWhitespace, tokenize } from "@csstools/css-tokenizer";

// WebKit caches asset URLs even after the underlying file is replaced.
// One revision per open keeps repeated references cacheable within the page.
export function previewFileUrls(convert: (path: string) => string = convertFileSrc) {
  const revision = crypto.randomUUID();
  return (path: string) => convert(path) + "?v=" + revision;
}

type ResolveImage = (address: string) => string | null;

// In srcset, commas inside a URL (including data: URLs) belong to that URL.
// Descriptors end at a comma outside parentheses. Leave validation to WebKit.
function rewriteCandidates(value: string, resolve: ResolveImage): string {
  const candidates: string[] = [];
  const space = /[\t\n\f\r ]/;
  let i = 0;
  while (i < value.length) {
    while (i < value.length && (space.test(value[i]) || value[i] === ",")) i++;
    const start = i;
    while (i < value.length && !space.test(value[i])) i++;
    const url = value.slice(start, i).replace(/,+$/, "");
    if (!url) continue;
    const end = i;
    if (value[end - 1] !== ",") {
      let depth = 0;
      while (i < value.length && (depth || value[i] !== ",")) {
        if (value[i] === "(") depth++;
        if (value[i] === ")" && depth) depth--;
        i++;
      }
    }
    const target = resolve(url);
    if (target) candidates.push(target + value.slice(end, i));
  }
  return candidates.join(", ");
}

export function rewriteCssImages(css: string, resolve: ResolveImage): string {
  if (!css.includes("(")) return css;
  let quotedUrl = false;
  return tokenize({ css }).map(token => {
    if (isTokenWhitespace(token) || isTokenComment(token)) return token[1];
    const quoted = quotedUrl && isTokenString(token);
    quotedUrl = isTokenFunction(token) && token[4].value.toLowerCase() === "url";
    if (!isTokenURL(token) && !quoted) return token[1];
    const address = token[4].value;
    const target = resolve(address);
    if (target === address) return token[1];
    const escaped = JSON.stringify(target ?? "data:,");
    return quoted ? escaped : "url(" + escaped + ")";
  }).join("");
}

export function rewriteDocumentImages(doc: Document, resolve: ResolveImage): void {
  for (const img of Array.from(doc.querySelectorAll("img[src]"))) {
    const address = img.getAttribute("src")!;
    const target = resolve(address);
    if (!target) img.removeAttribute("src");
    else if (target !== address) img.setAttribute("src", target);
  }
  for (const el of Array.from(doc.querySelectorAll("img[srcset], picture source[srcset]"))) {
    const set = rewriteCandidates(el.getAttribute("srcset")!, resolve);
    if (set) el.setAttribute("srcset", set);
    else el.removeAttribute("srcset");
  }
  for (const el of Array.from(doc.querySelectorAll("style"))) {
    el.textContent = rewriteCssImages(el.textContent ?? "", resolve);
  }
  for (const el of Array.from(doc.querySelectorAll("[style]"))) {
    el.setAttribute("style", rewriteCssImages(el.getAttribute("style")!, resolve));
  }
}
