import type { DocsDataSource, FileEntry } from "../adapter/types.js";
import { pathSegments } from "./path-utils.js";
import { containsDocsPath } from "./tree-file-operations.js";

export const MEDIA_DIR = "media";
export const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"]);

export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.has(path.split(".").pop()?.toLowerCase() ?? "");
}

export function isDocsMediaPath(path: string): boolean {
  const [directory, ...segments] = path.split("/");
  return directory === MEDIA_DIR && segments.length > 0 && !path.includes("\\") &&
    segments.every((segment) => segment && segment !== "." && segment !== "..");
}

export interface DocsMediaAsset {
  path: string;
  relativePath: string;
  name: string;
  bytes?: number;
}

export async function listDocsMediaAssets(
  adapter: Pick<DocsDataSource, "listEntries">,
  root: string,
  signal: AbortSignal,
): Promise<DocsMediaAsset[]> {
  const directories = new Set([root]);
  const rootDepth = pathSegments(root).length;
  const assets = new Map<string, DocsMediaAsset>();

  function collect(entries: FileEntry[]) {
    for (const entry of entries) {
      if (!containsDocsPath(root, entry.id)) continue;
      if (entry.type === "folder") {
        // Canvas packages own their private assets. The Docs library keeps
        // their files with the package instead of linking to its internals.
        if (/\.rpcanvas$/i.test(entry.name)) continue;
        if (entry.children) collect(entry.children);
        else directories.add(entry.id);
      } else if (isImagePath(entry.name)) {
        const relativePath = pathSegments(entry.id).slice(rootDepth).join("/");
        assets.set(relativePath, { path: entry.id, relativePath, name: entry.name, bytes: entry.size });
      }
    }
  }

  for (const path of directories) {
    if (signal.aborted) return [];
    collect(await adapter.listEntries({ path, basePath: root, depth: 10 }));
  }
  return [...assets.values()].sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}
