import type { AsyncFileSource, FileNode } from "@rightplace/file-navigator";
import { isHiddenDocsEntry } from "./docs-nav.js";

interface FilterOptions {
  /** Only show files matching these extensions (e.g. [".md"]). Folders always pass. */
  extensions?: string[];
  /** Hide entries whose name matches any of these (e.g. [".rightplacedoc"]). */
  exclude?: string[];
  /** Resource-owned folders only. Nested project folders can use the same name. */
  excludeRootFolders?: string[];
}

function filterNodes(nodes: FileNode[], opts: FilterOptions): FileNode[] {
  return nodes.filter(node => !/\.rpcanvas\.[a-f0-9-]+\.creating$/i.test(node.name) && !isHiddenDocsEntry(node.name, node.type)).map((node): FileNode =>
    node.type === "folder" && /\.rpcanvas$/i.test(node.name)
      ? { ...node, type: "file", children: undefined } : node
  ).filter((node) => {
    if (opts.exclude?.includes(node.name)) return false;
    if (node.type === "folder") return true;
    if (opts.extensions && opts.extensions.length > 0) {
      const dotIdx = node.name.lastIndexOf(".");
      if (dotIdx < 0) return false;
      const ext = node.name.slice(dotIdx).toLowerCase();
      return opts.extensions.includes(ext);
    }
    return true;
  });
}

export function createFilteredFsSource(
  base: AsyncFileSource,
  options: FilterOptions,
): AsyncFileSource {
  return {
    async fetchRoots(fetchOpts) {
      const roots = await base.fetchRoots(fetchOpts);
      return filterNodes(roots.filter(n => n.type !== "folder" || !options.excludeRootFolders?.includes(n.name)), options);
    },
    async fetchChildren(folderId, fetchOpts) {
      const children = await base.fetchChildren(folderId, fetchOpts);
      return filterNodes(children, options);
    },
  };
}
