import type { FileMeta } from "../components/canvas-types.js";

// Docs resolves canvas documents and shared images within the resource root.

export interface CanvasDataSource {
  // ── Filesystem ──
  loadDocument(args: { path: string; basePath: string }): Promise<{ content: string }>;
  loadAssetBytes(args: { path: string; basePath: string }): Promise<string>;
  saveDocument(args: { path: string; basePath: string; content: string; expectedSha256?: string }): Promise<void>;
  saveAssetBytes(args: { path: string; basePath: string; data: number[] }): Promise<void>;
  loadImage(meta: FileMeta): Promise<string>;
  saveImage(meta: FileMeta, data: number[]): Promise<void>;
  listConflictScenes(): Promise<string[]>;
  createConflictScene(content: string): Promise<string>;
  fetchRemoteToTemp(args: { url: string }): Promise<string>;

  // ── Notify ──
  announceContentChanged(args: { resourceId: string }): Promise<void>;

  // ── Lifecycle ──
  bootstrap(args: { resourceId: string }): Promise<string>;
}
