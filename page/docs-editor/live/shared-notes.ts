// Which open note is shared, over the life of the page: starts sharing when the note's file has
// been read and its live stream is there, and ends it when either goes away.

import { sha256Hex } from "../lib/guarded-write.js";
import type { LiveFile } from "./live-file.js";
import type { NoteBinding } from "./note-binding.js";
import { canShare, SharedNote } from "./shared-note.js";

export interface SharedNotesHost {
  /** The whole file as the editor shows it; null without an editor. */
  text(): string | null;
  canWrite(): boolean;
  write(path: string, text: string): Promise<"written" | "changed" | "failed">;
  readAgain(path: string): void;
  onState(path: string): void;
  onHeld(path: string): void;
  /** Shows the file as it is on the disk. */
  reload(path: string): void;
}

export class SharedNotes {
  private live: LiveFile | null = null;
  private livePath: string | null = null;
  private loadedFile: { path: string; text: string } | null = null;
  private note: SharedNote | null = null;
  private notePath: string | null = null;
  private turn = 0;

  constructor(private readonly binding: NoteBinding, private readonly host: SharedNotesHost) {}

  /** The stream of the note at `path`; null while the page is hidden or shows no note. */
  attach(live: LiveFile | null, path: string | null): void {
    if (live === this.live && path === this.livePath) return;
    this.end();
    this.live = live;
    this.livePath = path;
    if (live && path && !this.loadedFile) this.host.reload(path);
    void this.start();
  }

  /** The file was read and is what the editor shows. */
  loaded(path: string, text: string): void {
    this.loadedFile = { path, text };
    void this.start();
  }

  private async start(): Promise<void> {
    const turn = ++this.turn;
    const { live, livePath: path, loadedFile: file } = this;
    if (!live || !path || file?.path !== path || !canShare(file.text)) {
      this.end();
      return;
    }
    const sha = await sha256Hex(file.text);
    if (turn !== this.turn) return;
    const shown = this.host.text();
    if (shown === null) return;
    const note = new SharedNote({ text: file.text, sha }, true, {
      show: (edits, text) => this.binding.show(edits, text),
      write: async (text) => {
        const outcome = await this.host.write(path, text);
        if (outcome === "written" && this.loadedFile?.path === path) this.loadedFile = { path, text };
        return outcome;
      },
      readAgain: () => this.host.readAgain(path),
      onState: () => this.host.onState(path),
      onHeld: () => {
        if (this.loadedFile?.path === path) this.loadedFile = null;
        this.host.onHeld(path);
      },
    });
    // What was typed since the file was read.
    note.adopt(shown);
    note.setCanWrite(this.host.canWrite());
    this.note = note;
    this.notePath = path;
    this.binding.listen((edits) => note.typed(edits));
    live.setText(note);
  }

  private end(): void {
    this.turn++;
    const { live, note } = this;
    this.note = null;
    this.notePath = null;
    this.binding.listen(null);
    if (!note) return;
    if (live) live.setText(null);
    else note.leave();
  }

  /** The session decides about saving this note; the page's autosave and reload rest. */
  managed(path: string | null): boolean {
    return path !== null && path === this.notePath && !!this.note?.managed;
  }
  needsSave(path: string): boolean {
    return this.managed(path) && this.note!.needsSave;
  }
  text(path: string): string | null {
    return this.managed(path) ? this.note!.text : null;
  }
  disk(path: string, text: string, here: boolean): void {
    if (!this.managed(path)) return;
    // Line ends the editor cannot share: from here on as without anybody else.
    if (text.includes("\r")) {
      this.end();
      this.loadedFile = null;
      this.host.reload(path);
      return;
    }
    this.loadedFile = { path, text };
    void this.note!.disk(text, here);
  }
  /** The page's own autosave wrote the file. */
  saved(path: string, text: string): void {
    if (path === this.notePath) void this.note?.saved(text);
    if (this.loadedFile?.path === path) this.loadedFile = { path, text };
  }
  /** The page changed the file of this note itself. */
  change(before: string, after: string): void {
    this.note?.change(before, after);
  }
  /** The editor is about to show this file: another note's changes must not reach it. */
  only(path: string): void {
    if (this.notePath !== null && this.notePath !== path) this.end();
  }
  setCanWrite(canWrite: boolean): void {
    this.note?.setCanWrite(canWrite);
  }
  /** Before the note is left. False: something could not be saved and stays on screen. */
  async finish(path: string): Promise<boolean> {
    return this.managed(path) ? this.note!.finish() : true;
  }
}
