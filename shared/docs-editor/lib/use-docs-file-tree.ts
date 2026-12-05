import { useEffect, useMemo, useSyncExternalStore } from "react";
import { findNodeById, spliceChildren, type AsyncFileSource, type FileNode } from "@rightplace/file-navigator";

type Listing = FileNode[] | undefined;

interface PendingRead {
  result: Promise<Listing>;
  followUp?: Promise<Listing>;
}

function sameEntry(previous: FileNode, next: FileNode): boolean {
  const keys = Object.keys(next) as Array<keyof FileNode>;
  return keys.length === Object.keys(previous).length && keys.every((key) => Object.is(previous[key], next[key]));
}

function reconcileListing(previous: Listing, entries: FileNode[]): FileNode[] {
  if (!previous) return entries;
  const existing = new Map(previous.map((entry) => [entry.id, entry]));
  const updated = entries.map((entry) => {
    const old = existing.get(entry.id);
    if (!old || old.type !== entry.type) return entry;
    // Docs reads one directory at a time. A shallow result has no information
    // about the children of folders that are still present.
    const next = entry.type === "folder" && entry.children == null && old.children
      ? { ...entry, children: old.children }
      : entry;
    return sameEntry(old, next) ? old : next;
  });
  return updated.length === previous.length && updated.every((entry, index) => entry === previous[index])
    ? previous
    : updated;
}

function createTree(source: AsyncFileSource, rootId: string) {
  const listeners = new Set<() => void>();
  const pending = new Map<string, PendingRead>();
  const empty: FileNode[] = [];
  let rootLoaded = false;
  let snapshot = { data: empty, loadingIds: new Set<string>(), errors: new Map<string, Error>() };

  function publish(update: Partial<typeof snapshot>) {
    snapshot = { ...snapshot, ...update };
    for (const listener of listeners) listener();
  }

  function readFolder(id: string, refresh: boolean): Promise<Listing> {
    if (!listeners.size) return Promise.resolve(undefined);
    const isRoot = id === rootId;
    const folder = isRoot ? undefined : findNodeById(snapshot.data, id);
    if (!isRoot && folder?.type !== "folder") return Promise.resolve(undefined);
    const loaded = isRoot ? (rootLoaded ? snapshot.data : undefined) : folder?.children;

    const active = pending.get(id);
    if (active) {
      // A write may have committed after the active read took its snapshot.
      // Coalesce refreshes into one read after the active request finishes.
      if (refresh && !active.followUp) active.followUp = active.result.then(() => readFolder(id, true));
      return active.followUp ?? active.result;
    }
    if (!refresh && loaded) return Promise.resolve(loaded);

    const showLoading = !isRoot && !loaded;
    const errorId = isRoot ? "__roots__" : id;
    const result = Promise.resolve().then(async () => {
      try {
        const entries = await (isRoot ? source.fetchRoots() : source.fetchChildren(id));
        // A newer parent response may have removed this folder during the read.
        const current = isRoot ? undefined : findNodeById(snapshot.data, id);
        if (!isRoot && current?.type !== "folder") return undefined;
        const previous = isRoot ? snapshot.data : current?.children;
        const listing = reconcileListing(previous, entries);
        if (isRoot) rootLoaded = true;
        if (listing !== previous) publish({ data: isRoot ? listing : spliceChildren(snapshot.data, id, listing) });
        if (snapshot.errors.has(errorId)) {
          const errors = new Map(snapshot.errors);
          errors.delete(errorId);
          publish({ errors });
        }
        return listing;
      } catch (error) {
        if (!isRoot || !rootLoaded) {
          publish({ errors: new Map(snapshot.errors).set(errorId, error as Error) });
        }
        return undefined;
      } finally {
        pending.delete(id);
        if (showLoading) {
          const loadingIds = new Set(snapshot.loadingIds);
          loadingIds.delete(id);
          publish({ loadingIds });
        }
      }
    });
    pending.set(id, { result });
    if (showLoading) publish({ loadingIds: new Set(snapshot.loadingIds).add(id) });
    return result;
  }

  async function reloadExpanded(id: string, expandedIds: readonly string[]) {
    const expanded = new Set(expandedIds);
    async function reloadBranch(folderId: string) {
      const listing = await readFolder(folderId, true);
      if (!listing) return;
      await Promise.all(listing
        .filter((entry) => entry.type === "folder" && expanded.has(entry.id))
        .map((entry) => reloadBranch(entry.id)));
    }
    await reloadBranch(id);
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    loadChildren: (id: string) => readFolder(id, false),
    reloadFolder: (id: string) => readFolder(id, true),
    reloadExpanded,
  };
}

export function useDocsFileTree(source: AsyncFileSource, rootId: string) {
  const tree = useMemo(() => createTree(source, rootId), [source, rootId]);
  const snapshot = useSyncExternalStore(tree.subscribe, tree.getSnapshot);
  useEffect(() => { void tree.loadChildren(rootId); }, [tree, rootId]);
  return { ...snapshot, loadChildren: tree.loadChildren, reloadFolder: tree.reloadFolder, reloadExpanded: tree.reloadExpanded };
}
