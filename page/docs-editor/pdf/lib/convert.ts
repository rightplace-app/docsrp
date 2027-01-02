// applets/pdf/src/lib/convert.ts
//
// Frontend (webview) PDF converts via pdf.js — no sidecar round-trip.
//   - renderPagesToImages: render pages to <canvas> → PNG/JPEG data URLs.
//   - extractText: page.getTextContent() → text per page (no canvas needed).

import { pdfjsLib } from "./pdfjs.js";
import { pageText } from "./page-text.js";

export async function renderPagesToImages(
  bytes: Uint8Array,
  opts: { pages?: number[]; format?: "png" | "jpg"; scale?: number },
): Promise<{ page: number; dataUrl: string }[]> {
  const doc = await pdfjsLib.getDocument({ data: bytes }).promise;
  const indices = opts.pages?.length
    ? opts.pages
    : Array.from({ length: doc.numPages }, (_, i) => i);
  const out: { page: number; dataUrl: string }[] = [];
  for (const i of indices) {
    const page = await doc.getPage(i + 1);
    const viewport = page.getViewport({ scale: opts.scale ?? 2 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) continue;
    const task = page.render({ canvasContext: ctx2d, viewport });
    await task.promise;
    const mime = (opts.format ?? "png") === "jpg" ? "image/jpeg" : "image/png";
    out.push({ page: i + 1, dataUrl: canvas.toDataURL(mime, 0.9) });
  }
  return out;
}

export async function extractText(
  bytes: Uint8Array,
  opts: { pages?: number[] },
): Promise<{ page: number; text: string }[]> {
  const doc = await pdfjsLib.getDocument({ data: bytes }).promise;
  const indices = opts.pages?.length
    ? opts.pages
    : Array.from({ length: doc.numPages }, (_, i) => i);
  const out: { page: number; text: string }[] = [];
  for (const i of indices) {
    const page = await doc.getPage(i + 1);
    const content = await pageText(page);
    const text = content.items
      .map((it) => ("str" in it ? (it as { str: string }).str : ""))
      .join(" ");
    out.push({ page: i + 1, text });
  }
  return out;
}
