// "Save as resource" for a file open in the Docs tool: the new Docs Resource gets a copy of the file in its
// own folder, with the pictures, styles and scripts it shows, laid out so that the links between them still
// work. The file in its Local Folder stays as it is.

import { callMethod } from "../host.js";
import { freePortableName, portableName } from "../docs-editor/lib/file-name";
import { withScriptMark } from "../docs-editor/lib/script-mark";
import { pathDirname, pathJoin } from "../docs-editor/lib/path-utils";
import { fileBeside, kindOfToolFile, linkedTextsOf, picturePath, picturesOf, readToolFile, toolPicture, type ToolFile } from "./tool-file.js";

/** What the tool tells RightPlace is open in it, in the form every tool gets a file. */
export const sessionOfFile = (file: ToolFile) => ({ file: { appletId: "@rightplace/local-folder", ...file } });

const MOST_LINKED = 100;
const slashes = (path: string) => path.replace(/\\/g, "/");

/** Where the files go below the Docs folder: from the deepest folder that holds them all. */
export function placesOf(paths: readonly string[]): Map<string, string> {
  const parts = paths.map((path) => slashes(path).split("/"));
  let shared = Math.min(...parts.map((one) => one.length - 1));
  for (let at = 0; at < shared; at += 1) if (parts.some((one) => one[at] !== parts[0][at])) shared = at;
  return new Map(paths.map((path, at) => [path, parts[at].slice(shared).join("/")]));
}

/** Copies `file` into the Docs folder `docs` and answers its whole path there. */
export async function keepToolFile(file: ToolFile, docs: string): Promise<string> {
  const text = await readToolFile(file);
  const html = kindOfToolFile(file.name) === "html";
  const linked = new Map<string, "picture" | "text">();
  for (const source of picturesOf(text)) {
    const path = picturePath(file, source);
    if (path) linked.set(path, "picture");
  }
  if (html) {
    for (const source of linkedTextsOf(text)) {
      const path = fileBeside(file, source);
      if (path) linked.set(path, "text");
    }
  }
  linked.delete(slashes(file.path));
  const contents = new Map<string, { text: string } | { base64: string }>();
  await Promise.all([...linked].slice(0, MOST_LINKED).map(async ([path, kind]) => {
    try {
      contents.set(path, kind === "text"
        ? { text: await readToolFile(file, path) }
        : { base64: (await toolPicture(file, path)).split(",", 2)[1] });
    } catch (error) {
      // It is missing in the Local Folder too.
      console.warn("[docs] not copied:", path, error);
    }
  }));

  const places = placesOf([file.path, ...contents.keys()]);
  const made = new Set<string>();
  const folderFor = async (place: string) => {
    const above = place.split("/").slice(0, -1);
    for (let depth = 1; depth <= above.length; depth += 1) {
      const folder = above.slice(0, depth).join("/");
      if (made.has(folder)) continue;
      made.add(folder);
      await callMethod("@rightplace/docs.createFolder", { path: pathJoin(docs, folder), basePath: docs });
    }
  };
  for (const [path, content] of contents) {
    const place = places.get(path)!;
    try {
      await folderFor(place);
      const to = { path: pathJoin(docs, place), basePath: docs };
      if ("text" in content) await callMethod("@rightplace/docs.writeFile", { ...to, content: content.text, overwrite: false });
      else await callMethod("@rightplace/docs.writeBase64", { ...to, base64: content.base64 });
    } catch (error) {
      console.warn("[docs] not copied:", path, error);
    }
  }
  const place = places.get(file.path)!;
  await folderFor(place);
  const folder = pathDirname(pathJoin(docs, place));
  // A new Docs folder may have a page of this name already (HOME.md).
  const there = await callMethod<Array<{ name?: string } | null>>("@rightplace/docs.listEntries", { path: folder, basePath: docs, depth: 1 });
  const name = freePortableName(portableName(file.name), there.flatMap((one) => (one?.name ? [one.name] : [])));
  const path = pathJoin(folder, name);
  await callMethod("@rightplace/docs.writeFile", { path, basePath: docs, content: html ? withScriptMark(text) : text, overwrite: false });
  return path;
}
