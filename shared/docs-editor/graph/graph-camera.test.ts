import { describe, expect, it } from "vitest";
import { cameraKey, readCamera, writeCamera } from "./graph-camera";

describe("Docs graph camera storage", () => {
  it("shares Global across notes, and isolates Target by both resource and relative path", () => {
    expect(cameraKey("a", "global", "folder/A.md")).toBe(cameraKey("a", "global", "B.md"));
    expect(cameraKey("a", "global", null)).not.toBe(cameraKey("b", "global", null));
    expect(cameraKey("a", "target", "folder/A.md")).not.toBe(cameraKey("a", "target", "A.md"));
    expect(cameraKey("a", "target", "A.md")).not.toBe(cameraKey("b", "target", "A.md"));
    expect(cameraKey("a", "target", null)).toBeNull();
  });

  it("reopens on the last gesture even when the previous write is in flight", async () => {
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    let value: string | null = null;
    const storage = {
      get: async () => value,
      set: async (_key: string, next: string) => { await barrier; value = next; },
    };
    const key = cameraKey("resource", "target", "Notes/A.md")!;
    const first = { x: 18, y: -7, k: 1.9 };
    const last = { x: 40, y: 11, k: 2.4 };
    const writes = [writeCamera(storage, key, first), writeCamera(storage, key, last)];
    const reopened = readCamera(storage, key);
    release();
    await Promise.all(writes);
    expect(await reopened).toEqual(last);
  });
});
