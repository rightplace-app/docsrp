import type { BinaryFileData, BinaryFiles } from "@excalidraw/excalidraw/types";
import type { CanvasDocument, CanvasPage, FileMeta } from "./types.js";

export interface CanvasStorage {
  readScene(): Promise<string>;
  writeScene(content: string): Promise<void>;
  readAsset(name: string): Promise<string>;
  writeAsset(name: string, base64: string): Promise<void>;
  removeAsset(name: string): Promise<void>;
}

export function assetName(meta: Pick<FileMeta, "id" | "mimeType">) {
  const mime = meta.mimeType.toLowerCase().split(";")[0];
  if (!/^[a-z0-9_-]+$/i.test(meta.id) || !/^image\/[a-z0-9]+(?:\+[a-z0-9]+)?$/.test(mime)) {
    throw new Error("Invalid canvas image metadata");
  }
  const extension = mime.split("/")[1].split("+")[0];
  return meta.id + "." + (extension === "jpeg" ? "jpg" : extension);
}

export function newPage(order: number): CanvasPage {
  return { id: crypto.randomUUID(), name: "Page " + (order + 1), order, elements: [], appState: {} };
}

export async function loadCanvas(storage: CanvasStorage) {
  const parsed: CanvasDocument = JSON.parse(await storage.readScene());
  if (parsed?.version !== 2 || !Array.isArray(parsed.pages) || !parsed.pages.length ||
      !parsed.pages.every(p => typeof p.id === "string" && Array.isArray(p.elements)) ||
      !Array.isArray(parsed.fileMetas)) throw new Error("Invalid canvas document");
  const files: BinaryFiles = {};
  for (const meta of parsed.fileMetas) {
    const base64 = await storage.readAsset(assetName(meta));
    files[meta.id] = { ...meta, dataURL: "data:" + meta.mimeType + ";base64," + base64 } as BinaryFileData;
  }
  return { document: parsed, files };
}

export function referencedImages(pages: CanvasPage[]) {
  const referenced = new Set<string>();
  for (const page of pages) for (const element of page.elements) {
    if (!element.isDeleted && element.type === "image" && element.fileId) referenced.add(element.fileId);
  }
  return referenced;
}

/** Publish the scene only when every newly referenced image is durable. */
export async function saveCanvas(storage: CanvasStorage, pages: CanvasPage[], previous: FileMeta[], files: BinaryFiles) {
  const referenced = referencedImages(pages);
  const known = new Map(previous.map(meta => [meta.id, meta]));
  const fileMetas: FileMeta[] = [];
  for (const id of referenced) {
    const existing = known.get(id);
    if (existing) { fileMetas.push(existing); continue; }
    const file = files[id];
    if (!file?.dataURL) throw new Error("Missing data for canvas image " + id);
    const meta = { id, mimeType: file.mimeType, created: file.created };
    const prefix = "data:" + file.mimeType + ";base64,";
    if (!file.dataURL.startsWith(prefix)) throw new Error("Invalid canvas image data");
    await storage.writeAsset(assetName(meta), file.dataURL.slice(prefix.length));
    fileMetas.push(meta);
  }
  const document: CanvasDocument = { version: 2, pages, fileMetas };
  await storage.writeScene(JSON.stringify(document));
  for (const meta of previous) if (!referenced.has(meta.id)) {
    // A cleanup failure leaves an unused image; the committed scene is complete.
    try { await storage.removeAsset(assetName(meta)); } catch (error) { console.warn("Canvas image cleanup failed", error); }
  }
  return document;
}
