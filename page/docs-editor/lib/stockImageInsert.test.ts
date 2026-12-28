import type { NormalizedImage } from "@rightplace/stock-images-picker";
import type { LiveEditorImageTarget } from "@rightplace/markdown-editor";
import { expect, it, vi } from "vitest";
import { insertStockImage } from "./stockImageInsert.js";

const image = { provider: "unsplash", id: "a", full: "https://images.example/a", description: "Sea" } as unknown as NormalizedImage;

function setup() {
  const insertImage = vi.fn(() => true);
  const args = {
    target: { isCurrent: () => true, editor: { insertImage } } as unknown as LiveEditorImageTarget,
    image,
    isCancelled: () => false,
    download: async () => "https://images.example/a.jpg",
    fetchToTemp: async () => "/tmp/rp-drag-1.jpg",
    importImage: vi.fn(async () => "docs://media/rp-drag-1.jpg"),
    attribution: () => "Photo by A",
  };
  return { args, insertImage };
}

it("inserts the picture from its copy in the Docs folder, not from the temp file", async () => {
  const { args, insertImage } = setup();
  await expect(insertStockImage(args)).resolves.toBe("inserted");
  expect(args.importImage).toHaveBeenCalledWith("/tmp/rp-drag-1.jpg");
  expect(insertImage).toHaveBeenCalledWith("docs://media/rp-drag-1.jpg", "Photo by A");
});

it("inserts nothing when the copy fails", async () => {
  const { args, insertImage } = setup();
  args.importImage.mockRejectedValueOnce(new Error("copy refused"));
  await expect(insertStockImage(args)).rejects.toThrow("copy refused");
  expect(insertImage).not.toHaveBeenCalled();
});
