// One open note, shared: gives the session (text-session.ts) what happens to the file and in the
// editor, and writes the file when the session says so. While nobody else has the note open the
// page loads and saves as ever, and this only listens.

import { sha256Hex } from "../lib/guarded-write.js";
import type { LiveText } from "./live-file.js";
import { TextSession } from "./text-session.js";
import { diffText, mergeInto, type TextEdit } from "./text-merge.js";
import type { TextValue } from "./text-value.js";

/** A longer note is not shared: whoever joins would wait too long for its text (design 6.9). */
export const SHARED_NOTE_BYTES = 50_000;

/** After a failed write another computer saves; this one tries again later. */
const SAVE_AGAIN_MS = 30_000;

export interface SharedNoteHost {
  /** Others' edits, and the text after them. */
  show(edits: readonly TextEdit[], text: string): void;
  /** Writes the file if it still holds what was last read or written. "changed": it does not. */
  write(text: string): Promise<"written" | "changed" | "failed">;
  /** The file holds something else than expected: read it and call `disk`. */
  readAgain(): void;
  /** Whether closing would lose something has changed, or who decides about saving. */
  onState(): void;
  /** Sharing has ended, and somebody else has everything that was changed here: it reaches the file by them. */
  onHeld(): void;
}

/** Whether this text can be shared. Other line ends than the editor's would shift every position. */
export const canShare = (text: string): boolean =>
  !text.includes("\r") && text.length <= SHARED_NOTE_BYTES && new TextEncoder().encode(text).length <= SHARED_NOTE_BYTES;

const newId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(5)), (byte) => byte.toString(16).padStart(2, "0")).join("");

export class SharedNote implements LiveText {
  private readonly session: TextSession;
  private state = "";
  private ended = false;
  private writing: Promise<unknown> = Promise.resolve();
  private failedAt = -Infinity;

  constructor(disk: { text: string; sha: string }, canWrite: boolean, private readonly host: SharedNoteHost, private readonly now: () => number = Date.now) {
    this.session = new TextSession(newId(), disk, canWrite, now());
    this.session.onChange = (edits) => { if (!this.ended) this.host.show(edits, this.session.text); };
  }

  get text(): string { return this.session.text; }
  /** The session decides about saving; the page's own autosave rests. */
  get managed(): boolean { return !this.ended && this.session.managed; }
  /** Closing now would lose something. */
  get needsSave(): boolean { return this.session.needsSave; }
  get id(): string { return this.session.id; }

  typed(edits: readonly TextEdit[]): void {
    if (!this.ended) this.session.type(edits);
  }
  /** The page changed the file itself, from `before` to `after`: the same change here. */
  change(before: string, after: string): void {
    const edits = mergeInto(before, this.session.text, after);
    if (this.ended || !edits.length || !this.session.type(edits)) return;
    this.host.show(edits, this.session.text);
  }
  setCanWrite(canWrite: boolean): void {
    this.session.setCanWrite(canWrite);
  }

  /** The editor already shows more than the file has. */
  adopt(text: string): void {
    this.session.type(diffText(this.session.text, text));
  }

  /** The page itself wrote the file. */
  async saved(text: string): Promise<void> {
    const sha = await sha256Hex(text);
    if (!this.ended) this.session.saved(text, sha);
  }
  /** The file holds this now. `here`: a program on this computer wrote it, not sync. */
  async disk(text: string, here: boolean): Promise<void> {
    const sha = await sha256Hex(text);
    if (!this.ended) this.session.file({ text, sha }, !here);
  }

  receive(values: readonly TextValue[], devices: readonly string[], online: boolean): void {
    if (this.ended) return;
    this.session.setOnline(online);
    this.session.receive(values, devices);
    this.report();
  }

  tick(now: number): TextValue | null {
    if (this.ended) return null;
    if (now - this.failedAt > SAVE_AGAIN_MS) this.session.setCanSave(true);
    const { value, save } = this.session.tick(now);
    if (save) {
      // Without a session the page saves by itself.
      if (this.session.managed) this.writing = this.write(save.text);
      else this.session.saveRefused();
    }
    this.report();
    return value;
  }

  private async write(text: string): Promise<boolean> {
    const outcome = await this.host.write(text).catch(() => "failed" as const);
    if (outcome === "written") {
      this.session.saved(text, await sha256Hex(text));
      return true;
    }
    this.session.saveRefused();
    if (outcome === "changed") this.host.readAgain();
    else {
      this.failedAt = this.now();
      this.session.setCanSave(false);
    }
    return false;
  }

  /** Before the note is left. False: something could not be written and would be lost. */
  async finish(): Promise<boolean> {
    if (!this.managed) return true;
    await this.writing;
    const text = this.session.closing();
    return text === null || this.write(text);
  }

  leave(): TextValue {
    if (this.managed) {
      const text = this.session.closing();
      if (text === null) this.host.onHeld();
      else void this.write(text);
    }
    this.ended = true;
    return this.session.leave();
  }

  private report(): void {
    const state = `${this.managed} ${this.needsSave}`;
    if (state === this.state) return;
    this.state = state;
    this.host.onState();
  }
}
