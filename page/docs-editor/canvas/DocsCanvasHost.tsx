// Mounts a `.rpcanvas` scene over the Docs root and its shared media folder.

import { useMemo, useRef } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { assetName } from "./engine/document";

import type { DocsDataSource } from "../adapter/types.js";
import { docsRelativePath } from "../lib/docs-nav.js";
import type { DocsMediaAsset } from "../lib/docs-media.js";
import { pathBasename, pathJoin } from "../lib/path-utils.js";
import { resolveCanvasMediaPath } from "./lib/asset-paths.js";
import type { CanvasDataSource } from "./adapter/types.js";
import CanvasPage from "./CanvasPage.js";

interface Props {
  ctx: AppletCtx;
  adapter: DocsDataSource;
  /** Absolute path of the `.rpcanvas` package. */
  filePath: string;
  /** Docs folder root. */
  folderPath: string;
  /** Called after the page saved the package and announced the change. */
  onSaved: () => void;
  /** Copies images from anywhere on this computer into the Docs media folder; returns their new paths. */
  onImportImages: (paths: string[]) => Promise<string[]>;
  onOpenMediaLibrary: (insert: (asset: DocsMediaAsset) => Promise<boolean>) => void;
  /** Receives the page's "save pending edits now" function, so a rename waits for it. */
  registerFlush?: (flush: (() => Promise<void>) | null) => void;
}

function isInside(path: string, root: string): boolean {
  const base = root.replace(/[\\/]+$/, "");
  return path === base || path.startsWith(base + "/") || path.startsWith(base + "\\");
}

export default function DocsCanvasHost({ ctx, adapter, filePath, folderPath, onSaved, onImportImages, onOpenMediaLibrary, registerFlush }: Props) {
  const importRef = useRef(onImportImages);
  importRef.current = onImportImages;
  const savedRef = useRef(onSaved);
  savedRef.current = onSaved;
  // A rename of the open package changes `filePath` only. The data source reads it from this ref, so
  // it stays the same object and the page follows the new path without loading the canvas again.
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;

  const canvasCtx = useMemo<AppletCtx>(() => ({ ...ctx, resourceFolderPath: filePath }), [ctx, filePath]);

  const canvasAdapter = useMemo<CanvasDataSource>(() => {
    // Paths inside the Docs folder are checked against the Docs root.
    const base = (path: string, given: string) => (isInside(path, folderPath) ? folderPath : given);
    // Asset writes create missing parent folders. Before writing inside the package, check that it
    // still exists, so a package renamed or removed under the open page is never recreated
    // (design portable-names-and-outside-renames.md 2.4). A rename between the check and the
    // write can still create the old folder: a known window of milliseconds.
    const insidePackage = async <T,>(path: string, write: () => Promise<T>): Promise<T> => {
      const filePath = filePathRef.current;
      if (isInside(path, filePath)) {
        const entries = await adapter
          .listEntries({ path: filePath, basePath: folderPath, depth: 1 }, { errorPresentation: "caller" })
          .catch(() => null);
        if (!entries?.some(({ name, type }) => type === "file" && name.toLowerCase() === "canvas.json")) {
          throw new Error("resource_file_unavailable: the canvas was moved or deleted");
        }
      }
      return write();
    };
    return {
      // CanvasPage shows its own "could not be opened" screen for these two reads.
      loadDocument: ({ path, basePath }) =>
        adapter.readFile({ path, basePath: base(path, basePath) }, { errorPresentation: "caller" }),
      saveDocument: ({ path, basePath, content, expectedSha256 }) =>
        adapter.writeFile({ path, basePath: base(path, basePath), content, expectedSha256 }),
      saveAssetBytes: ({ path, basePath, data }) =>
        insidePackage(path, () => adapter.writeBinary({ path, basePath: base(path, basePath), data })),
      loadImage: (meta) => adapter.readFileBase64({
        path: meta.mediaPath ? resolveCanvasMediaPath(folderPath, meta.mediaPath) : pathJoin(filePathRef.current, "assets", assetName(meta)),
        basePath: folderPath,
      }),
      saveImage: (meta, data) => adapter.writeBinary({
        path: resolveCanvasMediaPath(folderPath, meta.mediaPath ?? ""), basePath: folderPath, data,
      }),
      // Docs' backend reads only inside the Docs folder, so a file from outside is copied in first
      // (by Core) and then read as any other media image.
      importImage: async (source) => {
        const [path] = await importRef.current([source]);
        if (!path) throw new Error("The image could not be copied to the media folder");
        return { path, relativePath: docsRelativePath(path, folderPath), name: pathBasename(path) };
      },
      listConflictScenes: async () => {
        const filePath = filePathRef.current;
        const entries = await adapter.listEntries(
          { path: filePath, basePath: folderPath, depth: 1 },
          { errorPresentation: "caller" },
        );
        return entries.filter(({ name, type }) =>
          type === "file" && /^canvas \(conflict(?: [a-z0-9-]+|-[a-z0-9-]+)?\)\.json$/i.test(name),
        ).map(({ name }) => name).sort();
      },
      createConflictScene: async (content) => {
        const filePath = filePathRef.current;
        const name = `canvas (conflict ${crypto.randomUUID()}).json`;
        // A refused scene save is also what a renamed or removed package gives: no copy then.
        await insidePackage(`${filePath}/${name}`, () => adapter.writeFile({
          path: `${filePath}/${name}`,
          basePath: folderPath,
          content,
          overwrite: false,
        }));
        return name;
      },
      fetchRemoteToTemp: (args) => adapter.fetchRemoteToTemp(args),
      announceContentChanged: async () => {
        savedRef.current();
      },
      bootstrap: () => Promise.reject(new Error("A Docs canvas package needs no bootstrap")),
    };
  }, [adapter, folderPath]);

  return <CanvasPage ctx={canvasCtx} adapter={canvasAdapter}
    relativePath={docsRelativePath(filePath, folderPath)} onOpenMediaLibrary={onOpenMediaLibrary}
    registerFlush={registerFlush} />;
}
