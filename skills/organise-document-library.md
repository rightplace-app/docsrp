# Organise the Document Library

Rename, move, copy, delete, and restructure documents. Always preview the
intended change before applying.

## Resource and path arguments

- **`basePath`** is the Docs resource's absolute root. Read `configJson.folderPath` and `projectId`
  with `rprp resource get <resourceId>`. If `folderPath` is relative, join it to `project.folderPath`
  from `rprp project get <projectId>`.
- **`path` / `oldPath` / `newPath` / `destDir`** are absolute paths rooted under
  `basePath` (e.g. `${basePath}/archive/old-note.md`). `sourcePaths` is an array of these paths.
- Pass `--resource <resourceId>` to `rprp call` with the listed arguments in `--args`.

## When to use this skill

- "Rename / move / reorganise / restructure / delete" docs.
- Bulk moves — e.g. "move all notes tagged 'archive' into archive/".
- Creating a new folder hierarchy.

## Steps

1. **Resolve the absolute `basePath`** using the resource and project paths above.

2. **Map the current structure** with
   `@rightplace/docs.listEntries({ path: basePath, basePath })` before changing anything.

3. **Create missing folders** first:
   `@rightplace/docs.createFolder({ path: "${basePath}/sub", basePath })`.

4. **Apply the change:**
   - Rename (same or different folder) →
     `@rightplace/docs.rename({ oldPath, newPath, basePath })`. Both paths absolute.
   - Move one or more files →
     `@rightplace/docs.moveFiles({ sourcePaths: [...], destDir, basePath })`.
     To match the document tree's skip-on-conflict behavior, list the destination
     and use the exact `rename` tool for each eligible source and its unchanged
     basename. Skip existing names and leave any source whose destination was
     claimed concurrently. If both a folder and one of its descendants were
     selected, move the folder once.
   - Copy →
     `@rightplace/docs.copyFiles({ sourcePaths: [...], destDir, basePath })`.
   - Put a file or folder in the system Trash → `@rightplace/docs.trash({ path, basePath })`. Use this unless
     the user asked to delete it for good.
   - Delete for good → `@rightplace/docs.delete({ path, basePath })`. **Irreversible** — see guardrails.

5. **Confirm** the new state with `listEntries`.

## Delete guardrails

- **Only on an explicit user instruction** ("delete X", "remove the draft"). Never
  delete to "tidy up" on your own initiative.
- Echo the exact target path back to the user before calling `delete`.
- RightPlace asks the user each time. The call answers `approval_required` and nothing is deleted yet; after
  their yes RightPlace runs it itself. Do not repeat the call, and never delete another way.
- Deleting a folder removes it and everything under it.

## Notes

- Paths are absolute (basePath + relative); never pass a bare relative path.
- Do not rename or delete the resource root itself (`path: basePath`).
- For bulk operations, surface a preview list and get confirmation first.
