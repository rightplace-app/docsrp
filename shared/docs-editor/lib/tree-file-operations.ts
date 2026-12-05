import { collisionKey } from "./file-name.js";
import { pathBasename, pathDirname, pathJoin, trimTrailingSep } from "./path-utils.js";

function comparablePath(path: string) {
  return trimTrailingSep(path).replace(/\\/g, "/");
}

export function containsDocsPath(parent: string, path: string): boolean {
  const outer = comparablePath(parent);
  const candidate = comparablePath(path);
  return candidate === outer || candidate.startsWith(outer + "/");
}

export function selectedRoots(paths: string[]): string[] {
  const unique = [...new Map(paths.map((path) => [comparablePath(path), path])).values()];
  return unique.filter((path) => !unique.some((parent) => parent !== path && containsDocsPath(parent, path)));
}

export interface DocsTreeMove {
  from: string;
  to: string;
}

export function movedDocsPath(path: string, moves: readonly DocsTreeMove[]): string {
  const move = moves.find(({ from }) => containsDocsPath(from, path));
  if (!move) return path;
  const relative = comparablePath(path).slice(comparablePath(move.from).length);
  return relative ? pathJoin(move.to, relative) : move.to;
}

export async function moveSelectedDocsEntries({
  paths, base, destination, existingNames, canMove, rename,
}: {
  paths: string[];
  base: string;
  destination: string;
  existingNames: string[];
  canMove: (path: string) => boolean;
  rename: (from: string, to: string) => Promise<void>;
}) {
  const moved: DocsTreeMove[] = [];
  let skipped = 0;
  let failed = 0;
  const names = new Set(existingNames.map(collisionKey));
  for (const from of selectedRoots(paths)) {
    const name = pathBasename(from);
    const key = collisionKey(name);
    if (!name || comparablePath(from) === comparablePath(base) || !containsDocsPath(base, from)
      || !containsDocsPath(base, destination) || containsDocsPath(from, destination)
      || comparablePath(pathDirname(from)) === comparablePath(destination) || names.has(key) || !canMove(from)) {
      skipped++;
      continue;
    }
    const to = pathJoin(destination, name);
    try {
      // Exact rename uses the host's no-replacement operation, including if
      // another client claims the name after the directory was listed.
      await rename(from, to);
      names.add(key);
      moved.push({ from, to });
    } catch (error) {
      if (/already exists|already_exists|destination_exists/i.test(String(error))) skipped++;
      else failed++;
    }
  }
  return { moved, skipped, failed };
}
