import { describe, expect, it, vi } from "vitest";

import { deleteDocsEntryAndNotify } from "./deleteDocsEntryAndNotify";

describe("deleteDocsEntryAndNotify", () => {
  it("clears the deleted view before notifying other views", async () => {
    const deleteEntry = vi.fn().mockResolvedValue(undefined);
    const markLocalSave = vi.fn();
    const onDeleted = vi.fn();
    const notifyResourceContentChanged = vi.fn().mockResolvedValue(undefined);

    await deleteDocsEntryAndNotify({
      deleteEntry,
      path: "notes/a.md",
      basePath: "rightplace/docs/notes",
      resourceId: "resource-1",
      onDeleted,
      sync: { markLocalSave },
      adapter: { notifyResourceContentChanged },
    });

    expect(deleteEntry).toHaveBeenCalledWith("notes/a.md", "rightplace/docs/notes");
    expect(onDeleted).toHaveBeenCalledOnce();
    expect(onDeleted.mock.invocationCallOrder[0]).toBeGreaterThan(deleteEntry.mock.invocationCallOrder[0]);
    expect(onDeleted.mock.invocationCallOrder[0]).toBeLessThan(notifyResourceContentChanged.mock.invocationCallOrder[0]);
    expect(markLocalSave).toHaveBeenCalledTimes(1);
    expect(notifyResourceContentChanged).toHaveBeenCalledWith({ resourceId: "resource-1" });
  });

  it("does not notify when the filesystem delete fails", async () => {
    const error = new Error("delete failed");
    const deleteEntry = vi.fn().mockRejectedValue(error);
    const markLocalSave = vi.fn();
    const notifyResourceContentChanged = vi.fn();

    await expect(
      deleteDocsEntryAndNotify({
        deleteEntry,
        path: "notes/a.md",
        basePath: "rightplace/docs/notes",
        resourceId: "resource-1",
        sync: { markLocalSave },
        adapter: { notifyResourceContentChanged },
      }),
    ).rejects.toBe(error);
    expect(markLocalSave).not.toHaveBeenCalled();
    expect(notifyResourceContentChanged).not.toHaveBeenCalled();
  });

  it("deletes without notifying when there is no resource id", async () => {
    const deleteEntry = vi.fn().mockResolvedValue(undefined);
    const markLocalSave = vi.fn();
    const notifyResourceContentChanged = vi.fn();

    await deleteDocsEntryAndNotify({
      deleteEntry,
      path: "notes/a.md",
      basePath: "rightplace/docs/notes",
      sync: { markLocalSave },
      adapter: { notifyResourceContentChanged },
    });

    expect(markLocalSave).not.toHaveBeenCalled();
    expect(notifyResourceContentChanged).not.toHaveBeenCalled();
  });

  it("does not fail a successful delete when notification fails", async () => {
    const deleteEntry = vi.fn().mockResolvedValue(undefined);
    const markLocalSave = vi.fn();
    const notifyResourceContentChanged = vi.fn().mockRejectedValue(new Error("offline"));

    await expect(
      deleteDocsEntryAndNotify({
        deleteEntry,
        path: "notes/a.md",
        basePath: "rightplace/docs/notes",
        resourceId: "resource-1",
        sync: { markLocalSave },
        adapter: { notifyResourceContentChanged },
      }),
    ).resolves.toBeUndefined();
    expect(markLocalSave).toHaveBeenCalledTimes(1);
  });
});
