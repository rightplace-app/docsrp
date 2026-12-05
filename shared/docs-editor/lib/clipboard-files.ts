// Bundle-local clipboard helpers. Factory pattern matches `fs-source.ts`.

import type { DocsDataSource } from "../adapter/index.js";

let pendingCutPaths: string[] | null = null;

export interface ClipboardHelpers {
  copyFilesToClipboard(paths: string[]): Promise<void>;
  readFilesFromClipboard(): Promise<string[]>;
  cutFilesToClipboard(paths: string[]): Promise<void>;
  consumeCutPaths(): string[] | null;
}

export function createClipboardHelpers(adapter: DocsDataSource): ClipboardHelpers {
  return {
    async copyFilesToClipboard(paths) {
      pendingCutPaths = null;
      await adapter.clipboardCopyFiles({ paths });
    },
    async readFilesFromClipboard() {
      return adapter.clipboardReadFiles();
    },
    async cutFilesToClipboard(paths) {
      await adapter.clipboardCopyFiles({ paths });
      pendingCutPaths = paths;
    },
    consumeCutPaths() {
      const paths = pendingCutPaths;
      pendingCutPaths = null;
      return paths;
    },
  };
}
