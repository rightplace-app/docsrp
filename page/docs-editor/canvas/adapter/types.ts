import type { DocsMediaAsset } from "../../lib/docs-media.js";
import type { FileMeta } from "../components/canvas-types.js";

// Docs resolves canvas documents and shared images within the resource root.

export interface CanvasDataSource {
  // ── Filesystem ──
  loadDocument(args: { path: string; basePath: string }): Promise<{ content: string }>;
  saveDocument(args: { path: string; basePath: string; content: string; expectedSha256?: string }): Promise<void>;
  saveAssetBytes(args: { path: string; basePath: string; data: number[] }): Promise<void>;
  loadImage(meta: FileMeta): Promise<string>;
  saveImage(meta: FileMeta, data: number[]): Promise<void>;
  /** Copy an image from outside the Docs folder (a dropped file, a downloaded temp file) into the shared media folder. */
  importImage(path: string): Promise<DocsMediaAsset>;
  listConflictScenes(): Promise<string[]>;
  createConflictScene(content: string): Promise<string>;
  fetchRemoteToTemp(args: { url: string }): Promise<string>;

  // ── Notify ──
  announceContentChanged(args: { resourceId: string }): Promise<void>;

  // ── Lifecycle ──
  bootstrap(args: { resourceId: string }): Promise<string>;
}
