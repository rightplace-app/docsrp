export interface ImportQueueItem {
  id: string;
}

/** A duplicate-safe FIFO queue that runs exactly one import at a time. */
export class SerialImportQueue<T extends ImportQueueItem> {
  private readonly pendingIds = new Set<string>();
  private readonly items: T[] = [];
  private draining = false;

  enqueue(item: T): boolean {
    if (this.pendingIds.has(item.id)) return false;
    this.pendingIds.add(item.id);
    this.items.push(item);
    return true;
  }

  hasPending(id: string): boolean {
    return this.pendingIds.has(id);
  }

  queuedItems(): T[] {
    return [...this.items];
  }

  clearQueued(): void {
    for (const item of this.items) this.pendingIds.delete(item.id);
    this.items.length = 0;
  }

  async drain(handle: (item: T) => Promise<void>): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.items.length > 0) {
        const item = this.items.shift();
        if (!item) continue;
        try {
          await handle(item);
        } finally {
          this.pendingIds.delete(item.id);
        }
      }
    } finally {
      this.draining = false;
    }
  }
}
