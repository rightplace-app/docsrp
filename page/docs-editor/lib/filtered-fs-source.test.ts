import { expect, it } from "vitest";
import { createFilteredFsSource } from "./filtered-fs-source";
import type { FileNode } from "@rightplace/file-navigator";

it("keeps the library private to the media picker and shows nested project assets", async () => {
  const media: FileNode = { id: "media", name: "media", type: "folder" };
  const image: FileNode = { id: "page/media/a.WEBP", name: "a.WEBP", type: "file" };
  const source = createFilteredFsSource({
    fetchRoots: async () => [media],
    fetchChildren: async () => [media, image, { ...image, name: ".rightplacedoc" }],
  }, { excludeRootFolders: ["media"], extensions: [".webp"], exclude: [".rightplacedoc"] });
  expect(await source.fetchRoots()).toEqual([]);
  expect(await source.fetchChildren("page")).toEqual([media, image]);
});
