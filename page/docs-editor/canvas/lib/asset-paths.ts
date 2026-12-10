import { assetName } from "@rightplace/applet-host-compat/canvas/document";
import { MEDIA_DIR, isDocsMediaPath } from "../../lib/docs-media.js";
import { pathJoin } from "../../lib/path-utils.js";
import type { FileMeta } from "../components/canvas-types.js";

export function newCanvasImage(meta: FileMeta): FileMeta {
  const name = assetName(meta.mimeType === "image/x-icon" ? { id: meta.id, mimeType: "image/ico" } : meta);
  return { ...meta, mediaPath: `${MEDIA_DIR}/${name}` };
}

export function resolveCanvasMediaPath(docsRoot: string, mediaPath: string): string {
  if (!isDocsMediaPath(mediaPath)) throw new Error("Invalid Docs media path");
  return pathJoin(docsRoot, ...mediaPath.split("/"));
}
