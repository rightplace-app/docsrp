// Bundle-local fs source. Cloned from the host's `tauriFsSource.ts`. The
// helpers are emitted as a factory: `createFsHelpers(adapter)` returns an
// object with the same call signatures as the host's free functions, so
// cloned consumer code can keep `readFileContent(path, basePath)` shape
// (just prefix with the helper instance).

import type { AsyncFileSource, FileNode } from "@rightplace/file-navigator";

import type { DocsDataSource, DocsReadOptions } from "../adapter/types.js";

function tagIgnored(entries: FileNode[], ignoredNames: string[]): FileNode[] {
  if (ignoredNames.length === 0) return entries;
  const set = new Set(ignoredNames);
  return entries.map((e) => (set.has(e.name) ? { ...e, ignored: true } : e));
}

export interface FsHelpers {
  createTauriFsSource(basePath: string): AsyncFileSource;
  readFileContent(path: string, basePath: string, options?: DocsReadOptions): Promise<string>;
  writeFileContent(path: string, basePath: string, content: string, expectedContent?: string): Promise<void>;
  writeBinaryFile(path: string, basePath: string, data: number[]): Promise<void>;
  writeNewBinaryFile(path: string, basePath: string, data: number[]): Promise<string>;
  writeBase64File(path: string, basePath: string, base64: string): Promise<void>;
  createFile(path: string, basePath: string): Promise<void>;
  createFolder(path: string, basePath: string): Promise<void>;
  deleteEntry(path: string, basePath: string): Promise<void>;
  renameEntry(oldPath: string, newPath: string, basePath: string): Promise<void>;
  copyFiles(sourcePaths: string[], destDir: string, basePath: string): Promise<string[]>;
  moveFiles(sourcePaths: string[], destDir: string, basePath: string): Promise<string[]>;
}

export function createFsHelpers(adapter: DocsDataSource): FsHelpers {
  return {
    createTauriFsSource(basePath: string): AsyncFileSource {
      return {
        async fetchRoots(opts) {
          console.debug("[docs-editor/fs-source] fetchRoots", { basePath, opts });
          try {
            const [entries, ignored] = await Promise.all([
              adapter.listEntries({
                path: basePath,
                basePath,
                depth: 1,
                foldersOnly: opts?.foldersOnly ?? false,
              }) as unknown as Promise<FileNode[]>,
              adapter.gitIgnoredPaths({ path: basePath, basePath }).catch((err) => {
                console.warn("[docs-editor/fs-source] gitIgnoredPaths(roots) failed", err);
                return [] as string[];
              }),
            ]);
            console.debug("[docs-editor/fs-source] fetchRoots ->", {
              count: entries.length,
              ignoredCount: ignored.length,
            });
            return tagIgnored(entries, ignored);
          } catch (err) {
            console.error("[docs-editor/fs-source] fetchRoots failed", err, { basePath });
            throw err;
          }
        },
        async fetchChildren(folderId, opts) {
          console.debug("[docs-editor/fs-source] fetchChildren", { folderId, basePath, opts });
          try {
            const [entries, ignored] = await Promise.all([
              adapter.listEntries({
                path: folderId,
                basePath,
                depth: 1,
                foldersOnly: opts?.foldersOnly ?? false,
              }) as unknown as Promise<FileNode[]>,
              adapter.gitIgnoredPaths({ path: folderId, basePath }).catch((err) => {
                console.warn("[docs-editor/fs-source] gitIgnoredPaths(children) failed", err);
                return [] as string[];
              }),
            ]);
            console.debug("[docs-editor/fs-source] fetchChildren ->", {
              folderId,
              count: entries.length,
              ignoredCount: ignored.length,
            });
            return tagIgnored(entries, ignored);
          } catch (err) {
            console.error("[docs-editor/fs-source] fetchChildren failed", err, {
              folderId,
              basePath,
            });
            throw err;
          }
        },
      };
    },

    async readFileContent(path, basePath, options) {
      const r = await adapter.readFile({ path, basePath }, options);
      return r.content;
    },

    async writeFileContent(path, basePath, content, expectedContent) {
      await adapter.writeFile({ path, basePath, content, ...(expectedContent === undefined ? {} : { __rpExpectedContent: expectedContent }) });
    },

    async writeBinaryFile(path, basePath, data) {
      await adapter.writeBinary({ path, basePath, data });
    },

    async writeNewBinaryFile(path, basePath, data) {
      return adapter.writeNewBinary({ path, basePath, data });
    },

    async writeBase64File(path, basePath, base64) {
      await adapter.writeBase64({ path, basePath, base64 });
    },

    async createFile(path, basePath) {
      await adapter.createFile({ path, basePath });
    },

    async createFolder(path, basePath) {
      await adapter.createFolder({ path, basePath });
    },

    async deleteEntry(path, basePath) {
      await adapter.trash({ path, basePath });
    },

    async renameEntry(oldPath, newPath, basePath) {
      await adapter.rename({ oldPath, newPath, basePath });
    },

    async copyFiles(sourcePaths, destDir, basePath) {
      return adapter.copyFiles({ sourcePaths, destDir, basePath });
    },

    async moveFiles(sourcePaths, destDir, basePath) {
      return adapter.moveFiles({ sourcePaths, destDir, basePath });
    },
  };
}
