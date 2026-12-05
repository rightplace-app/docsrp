// Browser-local working copies are separate from Applet UI state and from the
// authoritative Docs file. Each mounted editor owns a distinct writer, so
// simultaneous tabs never overwrite each other's recovery copies.
export interface BrowserDocsDraft {
  id: string;
  scope: string;
  resourceId: string;
  path: string;
  content: string;
  updatedAt: number;
}

let databasePromise: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  if (!databasePromise) {
    databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("rightplace-docs-recovery", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("drafts", { keyPath: "id" });
        store.createIndex("document", ["scope", "resourceId", "path"]);
      };
      request.onerror = () => reject(request.error ?? new Error("Draft storage unavailable"));
      request.onblocked = () => reject(new Error("Draft storage unavailable"));
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); databasePromise = undefined; };
        resolve(db);
      };
    }).catch((error) => { databasePromise = undefined; throw error; });
  }
  return databasePromise;
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Draft storage unavailable"));
    transaction.onerror = () => reject(transaction.error ?? new Error("Draft storage unavailable"));
  });
}

export class BrowserDocsDraftStore {
  private readonly writerId = crypto.randomUUID();
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly scope: string, private readonly resourceId: string) {}

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const next = this.tail.catch(() => {}).then(operation);
    this.tail = next;
    return next;
  }

  write(path: string, content: string): Promise<void> {
    const draft: BrowserDocsDraft = {
      id: `${this.writerId}:${path}`, scope: this.scope, resourceId: this.resourceId,
      path, content, updatedAt: Date.now(),
    };
    return this.enqueue(async () => {
      const db = await database();
      const transaction = db.transaction("drafts", "readwrite");
      transaction.objectStore("drafts").put(draft);
      await transactionDone(transaction);
    });
  }

  // Remove only this writer's exact acknowledged content. A newer edit queued
  // while an earlier save was in flight must remain recoverable.
  clearSaved(path: string, content: string): Promise<void> {
    return this.enqueue(async () => {
      const db = await database();
      const transaction = db.transaction("drafts", "readwrite");
      const store = transaction.objectStore("drafts");
      const read = store.get(`${this.writerId}:${path}`);
      read.onsuccess = () => {
        const draft = read.result as BrowserDocsDraft | undefined;
        if (draft?.content === content) store.delete(draft.id);
      };
      await transactionDone(transaction);
    });
  }

  async list(path: string): Promise<BrowserDocsDraft[]> {
    const db = await database();
    const transaction = db.transaction("drafts", "readonly");
    const request = transaction.objectStore("drafts").index("document")
      .getAll(IDBKeyRange.only([this.scope, this.resourceId, path]));
    const records = await new Promise<BrowserDocsDraft[]>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result as BrowserDocsDraft[]);
      request.onerror = () => reject(request.error ?? new Error("Draft storage unavailable"));
    });
    return records.filter((draft) => draft && typeof draft.id === "string"
      && draft.id !== `${this.writerId}:${path}`
      && draft.scope === this.scope && draft.resourceId === this.resourceId && draft.path === path
      && typeof draft.content === "string" && Number.isFinite(draft.updatedAt))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

}
