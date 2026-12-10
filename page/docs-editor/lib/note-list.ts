// The Docs folder's note list for link suggestions and link chips (Obsidian design Step 2): the
// index-backed `listNotes`, kept for a few seconds so typing after `[[` does not call the engine
// on every keystroke, with calls in flight shared. A changed list tells the link chips to look again.

import { rankLinkTargets, resolveLink, type LinkTargetItem, type NoteRef, type Resolution } from "./link-resolver.js";

/** How long a list answers without asking the engine again. */
export const NOTE_LIST_TTL_MS = 5000;
export const WIKI_LINKS_CHANGED = "rp:wiki-links-changed";

export interface NoteListSource {
  listNotes(): Promise<NoteRef[]>;
}

export class NoteList {
  private notes: NoteRef[] = [];
  private loadedAt = 0;
  private inflight: Promise<NoteRef[]> | null = null;

  constructor(
    private readonly source: NoteListSource,
    private readonly now: () => number = Date.now,
    private readonly announce: () => void = () => {
      if (typeof window !== "undefined") window.dispatchEvent(new Event(WIKI_LINKS_CHANGED));
    },
  ) {}

  /** The last list, synchronously (empty until the first load). */
  current(): NoteRef[] {
    return this.notes;
  }

  /** The list, asked again when it is older than the TTL (or `force`). A failed read keeps the last list. */
  async load(force = false): Promise<NoteRef[]> {
    if (!force && this.now() - this.loadedAt < NOTE_LIST_TTL_MS && this.loadedAt > 0) return this.notes;
    if (this.inflight) return this.inflight;
    this.inflight = this.source
      .listNotes()
      .then((fresh) => {
        const changed = JSON.stringify(fresh) !== JSON.stringify(this.notes);
        this.notes = fresh;
        this.loadedAt = this.now();
        if (changed) this.announce();
        return fresh;
      })
      .catch((error: unknown) => {
        console.warn("[docs] listNotes failed", error instanceof Error ? error.message : String(error));
        return this.notes;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  /** Forget the cached list (a note was created, renamed or deleted). */
  invalidate(): void {
    this.loadedAt = 0;
  }

  async suggest(query: string): Promise<LinkTargetItem[]> {
    return rankLinkTargets(query, await this.load());
  }

  resolve(target: string): Resolution {
    return resolveLink(target, this.notes);
  }
}
