// The one writer for the text of an open document on desktop (design
// docs/design/docs-applet/portable-names-and-outside-renames.md 6.2, decision P1-B).
//
// Every save passes `expectedSha256`: the SHA-256 of the exact text last read from or written to
// the file. Core's root writeText then writes only when the file still holds those bytes, so a
// save can never recreate a file renamed or removed under the editor, and never overwrites an
// outside change made after the read. Saves of one path run one after another, so a second
// autosave compares against the text the first one wrote.
//
// Limits: Core's request limit is 4 MiB and its hash check refuses a file over 16 MiB. A text
// over TEXT_HASH_LIMIT bytes, or a known disk text over DISK_HASH_LIMIT bytes, is written as
// before, without a hash (such a file can still be recreated).

import { isReadOnlyRefusal } from "./read-only.js";

export const TEXT_HASH_LIMIT = 3_900_000;
export const DISK_HASH_LIMIT = 16 * 1024 * 1024;

/** The file is gone (renamed, moved or deleted). Nothing was written. */
export class FileUnavailableError extends Error {
  constructor(readonly path: string) {
    super("This document was moved or deleted.");
  }
}

/** The file holds other bytes than the editor last read or wrote. Nothing was written. */
export class FileChangedError extends Error {
  constructor(readonly path: string) {
    super("This document changed elsewhere.");
  }
}

export interface GuardedWriterDeps {
  write(path: string, text: string, expectedSha256?: string): Promise<void>;
  read(path: string): Promise<string>;
  isUnavailable(error: unknown): boolean;
}

export interface GuardedWriter {
  /** Records the exact text just read from `path` (the base of the next save). */
  noteRead(path: string, text: string): void;
  /** The file was renamed: its base follows it. */
  move(from: string, to: string): void;
  forget(path: string): void;
  /** The text last read from or written to `path`, if any. */
  base(path: string): string | undefined;
  /** Writes `text` to `path` if the file still holds its base. */
  write(path: string, text: string): Promise<void>;
  /** Resolves when every write queued for `path` so far has finished (either way). */
  settled(path: string): Promise<void>;
}

export async function sha256Hex(text: string): Promise<string> {
  return sha256BytesHex(new TextEncoder().encode(text));
}

export async function sha256BytesHex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function isChangedOnDisk(error: unknown): boolean {
  const envelope = error as { code?: unknown; message?: unknown; error?: unknown } | null;
  if (envelope?.error && envelope.error !== error) return isChangedOnDisk(envelope.error);
  if (envelope?.code === "conflict") return true;
  const message = typeof envelope?.message === "string" ? envelope.message : String(error);
  return message.includes("File changed on disk");
}

export function createGuardedWriter(deps: GuardedWriterDeps): GuardedWriter {
  const disk = new Map<string, string>();
  const chains = new Map<string, Promise<unknown>>();

  const readBase = async (path: string): Promise<string> => {
    try {
      return await deps.read(path);
    } catch (error) {
      if (deps.isUnavailable(error)) throw new FileUnavailableError(path);
      throw error;
    }
  };

  const writeOnce = async (path: string, text: string): Promise<void> => {
    let base = disk.get(path);
    // Not expected (every open reads first); the file is read once and its text is the base.
    if (base === undefined) base = await readBase(path);
    if (utf8Length(text) > TEXT_HASH_LIMIT || utf8Length(base) > DISK_HASH_LIMIT) {
      await deps.write(path, text);
      disk.set(path, text);
      return;
    }
    try {
      await deps.write(path, text, await sha256Hex(base));
    } catch (error) {
      // Refused before the file was looked at: nothing to tell apart.
      if (isReadOnlyRefusal(error)) throw error;
      // Core answers the same for a changed and a missing file, and the shape the refusal
      // reaches the page in is not relied on: one read tells the cases apart.
      let current: string;
      try {
        current = await deps.read(path);
      } catch (readError) {
        if (deps.isUnavailable(readError)) throw new FileUnavailableError(path);
        throw readError;
      }
      if (current === text) {
        // The file already holds what this save wanted (an earlier write landed): settled.
        disk.set(path, text);
        return;
      }
      // Still the base: the write failed for another reason (not a refusal).
      if (current === base && !isChangedOnDisk(error)) throw error;
      throw new FileChangedError(path);
    }
    disk.set(path, text);
  };

  return {
    noteRead(path, text) {
      disk.set(path, text);
    },
    move(from, to) {
      if (from === to) return;
      const base = disk.get(from);
      disk.delete(from);
      if (base !== undefined) disk.set(to, base);
      const chain = chains.get(from);
      chains.delete(from);
      if (chain) chains.set(to, chain);
    },
    forget(path) {
      disk.delete(path);
    },
    base: (path) => disk.get(path),
    async settled(path) {
      await (chains.get(path) ?? Promise.resolve()).catch(() => undefined);
    },
    write(path, text) {
      const previous = chains.get(path) ?? Promise.resolve();
      const run = previous.catch(() => undefined).then(() => writeOnce(path, text));
      chains.set(path, run);
      void run.catch(() => undefined).then(() => {
        if (chains.get(path) === run) chains.delete(path);
      });
      return run;
    },
  };
}
