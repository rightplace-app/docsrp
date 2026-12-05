// Bundle-local clone of `apps/rightplace-core/src/lib/resourcePaths.ts`.
// Resolves a resource's `configJson.folderPath` against its owning
// project's folder. Relative paths (the standard form per CLAUDE.md #16)
// get joined; absolute paths pass through.

const SEP_RE = /\\|\//;

function isAbsolute(p: string): boolean {
  if (!p) return false;
  if (p.startsWith("/")) return true;
  // Windows drive letter (e.g. C:\)
  if (/^[a-zA-Z]:[\\/]/.test(p)) return true;
  return false;
}

function trimTrailingSep(p: string): string {
  return p.replace(/[\\/]+$/, "");
}

export function resolveConfigFolderPath(
  projectFolder: string,
  configFolderPath: string,
): string {
  if (isAbsolute(configFolderPath)) return configFolderPath;
  if (!projectFolder) return configFolderPath;
  const sep = projectFolder.includes("\\") && !projectFolder.includes("/") ? "\\" : "/";
  return `${trimTrailingSep(projectFolder)}${sep}${configFolderPath}`;
}

export { SEP_RE };
