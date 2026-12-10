import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { FileChangedError, FileUnavailableError, TEXT_HASH_LIMIT, createGuardedWriter, sha256Hex } from "./guarded-write.js";

/** An in-memory file system that behaves as Core's root writeText with `expectedSha256`. */
function fakeDisk(initial: Record<string, string>) {
  const files = new Map(Object.entries(initial));
  const calls: Array<{ path: string; hash?: string }> = [];
  const unavailable = (path: string) => Object.assign(new Error(`resource_file_unavailable: ${path}`), { code: "resource_file_unavailable" });
  return {
    files,
    calls,
    deps: {
      async write(path: string, text: string, expectedSha256?: string) {
        calls.push({ path, hash: expectedSha256 });
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (expectedSha256 !== undefined) {
          const current = files.get(path);
          if (current === undefined || createHash("sha256").update(current, "utf8").digest("hex") !== expectedSha256) {
            throw new Error("File changed on disk");
          }
        }
        files.set(path, text);
      },
      async read(path: string) {
        const text = files.get(path);
        if (text === undefined) throw unavailable(path);
        return text;
      },
      isUnavailable: (error: unknown) => (error as { code?: string })?.code === "resource_file_unavailable",
    },
  };
}

describe("guarded writer", () => {
  it("hashes the exact UTF-8 bytes as Core does (BOM, CRLF, non-ASCII)", async () => {
    const text = "﻿Café\r\nline end";
    expect(await sha256Hex(text)).toBe(createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex"));
  });

  it("types and autosaves many times without a conflict", async () => {
    const disk = fakeDisk({ "/d/a.md": "start" });
    const writer = createGuardedWriter(disk.deps);
    writer.noteRead("/d/a.md", "start");
    // Several saves queued before the first lands, as fast autosaves are.
    const saves = ["s", "st", "sta", "star", "start!", "start!!"].map((text) => writer.write("/d/a.md", text));
    await Promise.all(saves);
    for (let i = 0; i < 5; i++) await writer.write("/d/a.md", `more ${i}`);
    expect(disk.files.get("/d/a.md")).toBe("more 4");
    expect(disk.calls.every((call) => call.hash !== undefined)).toBe(true);
  });

  it("never recreates a renamed file and says it is gone", async () => {
    const disk = fakeDisk({ "/d/a.md": "x" });
    const writer = createGuardedWriter(disk.deps);
    writer.noteRead("/d/a.md", "x");
    disk.files.set("/d/b.md", disk.files.get("/d/a.md")!);
    disk.files.delete("/d/a.md");
    await expect(writer.write("/d/a.md", "edited")).rejects.toBeInstanceOf(FileUnavailableError);
    expect(disk.files.has("/d/a.md")).toBe(false);
    // Followed: the base moves with the file and the edits land in the renamed file.
    writer.move("/d/a.md", "/d/b.md");
    await writer.write("/d/b.md", "edited");
    expect(disk.files.get("/d/b.md")).toBe("edited");
    expect(disk.files.has("/d/a.md")).toBe(false);
  });

  it("refuses to overwrite an outside change", async () => {
    const disk = fakeDisk({ "/d/a.md": "x" });
    const writer = createGuardedWriter(disk.deps);
    writer.noteRead("/d/a.md", "x");
    disk.files.set("/d/a.md", "remote edit");
    await expect(writer.write("/d/a.md", "mine")).rejects.toBeInstanceOf(FileChangedError);
    expect(disk.files.get("/d/a.md")).toBe("remote edit");
  });

  it("tells a refusal apart whatever shape the error has", async () => {
    for (const shape of [
      { error: { code: "conflict", message: "File changed on disk" } },
      { code: "conflict", message: "conflict" },
      new Error("Method failed"),
      "opaque",
    ]) {
      const disk = fakeDisk({ "/d/a.md": "x" });
      const writer = createGuardedWriter({ ...disk.deps, write: async () => { throw shape; } });
      writer.noteRead("/d/a.md", "x");
      disk.files.delete("/d/a.md");
      await expect(writer.write("/d/a.md", "y")).rejects.toBeInstanceOf(FileUnavailableError);
      disk.files.set("/d/a.md", "other");
      await expect(writer.write("/d/a.md", "y")).rejects.toBeInstanceOf(FileChangedError);
    }
  });

  it("passes on a failure that is not a refusal (the file still holds the base)", async () => {
    const disk = fakeDisk({ "/d/a.md": "x" });
    const failure = new Error("transport down");
    const writer = createGuardedWriter({ ...disk.deps, write: async () => { throw failure; } });
    writer.noteRead("/d/a.md", "x");
    await expect(writer.write("/d/a.md", "y")).rejects.toBe(failure);
  });

  it("settled waits for the writes already queued", async () => {
    const disk = fakeDisk({ "/d/a.md": "x" });
    const writer = createGuardedWriter(disk.deps);
    writer.noteRead("/d/a.md", "x");
    void writer.write("/d/a.md", "one");
    void writer.write("/d/a.md", "two");
    await writer.settled("/d/a.md");
    expect(disk.files.get("/d/a.md")).toBe("two");
    await writer.settled("/d/other.md");
  });

  it("saves a text over the request limit without a hash", async () => {
    const disk = fakeDisk({ "/d/big.md": "x" });
    const writer = createGuardedWriter(disk.deps);
    writer.noteRead("/d/big.md", "x");
    const big = "a".repeat(TEXT_HASH_LIMIT + 1);
    await writer.write("/d/big.md", big);
    expect(disk.files.get("/d/big.md")).toBe(big);
    expect(disk.calls.at(-1)?.hash).toBeUndefined();
  });

  it("saves over a disk text above 16 MiB without a hash", async () => {
    const huge = "b".repeat(16 * 1024 * 1024 + 1);
    const disk = fakeDisk({ "/d/huge.md": huge });
    const writer = createGuardedWriter(disk.deps);
    writer.noteRead("/d/huge.md", huge);
    await writer.write("/d/huge.md", "small now");
    expect(disk.files.get("/d/huge.md")).toBe("small now");
    expect(disk.calls.at(-1)?.hash).toBeUndefined();
  });

  it("reads once when the base is unknown", async () => {
    const disk = fakeDisk({ "/d/a.md": "on disk" });
    const writer = createGuardedWriter(disk.deps);
    await writer.write("/d/a.md", "new");
    expect(disk.files.get("/d/a.md")).toBe("new");
    await expect(createGuardedWriter(disk.deps).write("/d/gone.md", "x")).rejects.toBeInstanceOf(FileUnavailableError);
    expect(disk.files.has("/d/gone.md")).toBe(false);
  });
});
