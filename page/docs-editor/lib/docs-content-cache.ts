// shared/docs-editor/lib/docs-content-cache.ts
//
// Per-resource in-memory LRU for rendered HTML + saved markdown.
// Plugged into the host AppletDataCache via `defineApplet({ dataCache })`
// in `applets/docs/src/index.ts`. The host owns the lifecycle:
//   - 30-minute idle TTL once refcount drops to zero
//   - eviction on resource delete / applet uninstall
//   - one instance per (appletId, resourceId)
// Inside `DocsEditorPanel` the cache is read via `useAppletData<DocsContentCache>()`.

const CONTENT_CACHE_MAX = 50;

export interface ContentCacheEntry {
  /** Resolved HTML, ready for the editor. */
  html: string;
  /** Saved markdown — used for dirty checks + re-rendering after disk reloads. */
  markdown: string;
  /** Last-access ms. Drives LRU eviction inside this slot. */
  ts: number;
}

export class DocsContentCache {
  private entries: Map<string, ContentCacheEntry> = new Map();

  get(filePath: string): ContentCacheEntry | null {
    const entry = this.entries.get(filePath);
    if (!entry) return null;
    entry.ts = Date.now();
    return entry;
  }

  set(filePath: string, html: string, markdown: string): void {
    this.entries.set(filePath, { html, markdown, ts: Date.now() });
    this.evictOldest();
  }

  remove(filePath: string): void {
    this.entries.delete(filePath);
  }

  /** Relocate an entry or every entry under a renamed folder prefix. */
  relocatePrefix(from: string, to: string): void {
    const normFrom = from.replace(/\\/g, "/").replace(/\/+$/, "");
    if (!normFrom || normFrom === to.replace(/\\/g, "/").replace(/\/+$/, "")) return;
    const moves: Array<[string, string, ContentCacheEntry]> = [];
    for (const [key, entry] of this.entries) {
      const normKey = key.replace(/\\/g, "/");
      if (normKey === normFrom) {
        moves.push([key, to, entry]);
      } else if (normKey.startsWith(normFrom + "/")) {
        const suffix = key.slice(normFrom.length);
        const sep = to.endsWith("/") || to.endsWith("\\") ? "" : "";
        moves.push([key, to.replace(/[\\/]+$/, "") + sep + suffix, entry]);
      }
    }
    for (const [oldKey, newKey, entry] of moves) {
      this.entries.delete(oldKey);
      this.entries.set(newKey, entry);
    }
  }

  dispose(): void {
    this.entries.clear();
  }

  /** The cache contains only saved, derived text/HTML and is safe to clear
   * once the host's mounted-view lease has ended. */
  canEvict(): boolean {
    return true;
  }

  /** Deterministic UTF-8 payload estimate; it excludes JS object overhead. */
  estimateSizeBytes(): number {
    const encoder = new TextEncoder();
    let total = 0;
    for (const [path, entry] of this.entries) {
      total += encoder.encode(path).byteLength;
      total += encoder.encode(entry.html).byteLength;
      total += encoder.encode(entry.markdown).byteLength;
    }
    return total;
  }

  private evictOldest(): void {
    if (this.entries.size <= CONTENT_CACHE_MAX) return;
    const arr = [...this.entries.entries()];
    arr.sort((a, b) => a[1].ts - b[1].ts);
    const drop = arr.length - CONTENT_CACHE_MAX;
    for (let i = 0; i < drop; i++) this.entries.delete(arr[i][0]);
  }
}
