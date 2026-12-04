# Create and Edit Documents

Create new markdown docs or update existing ones. Write with
`@rightplace/docs.writeFile`, read with `@rightplace/docs.readFile`. Always read
before overwriting an existing doc.

## Resolve the resource and absolute paths

- Read `configJson.folderPath` and `projectId` with `rprp resource get <resourceId>`. An absolute
  `folderPath` is the **`basePath`**. Resolve a relative `folderPath` against `project.folderPath`
  from `rprp project get <projectId>` to obtain the absolute `basePath`.
- Join any document path with `basePath` to obtain the absolute **`path`** (e.g.
  `${basePath}/meeting-notes.md`).
- Supply `--resource <resourceId>` on `rprp call` and include `path` and `basePath` in the method
  arguments. For `searchDocs` and `linkAudit`, see their resource-index skills. Graph and publish
  operations use `projectId`.

## When to use this skill

- "Create a new note / doc / page about X."
- "Update / rewrite / append to" an existing document.
- Generating structured content (meeting notes, briefs, how-tos) into the library.

## Steps

1. **Resolve the resource root** using the steps above. Reuse that absolute `basePath` for every
   call below.

2. **Determine the target path.** If the user gave a path, use
   `${basePath}/<given>`. Otherwise browse with
   `@rightplace/docs.listEntries({ path: basePath, basePath })` to confirm the
   folder, then derive a filename from the title (lowercase, hyphen-separated,
   `.md`).

3. **Create the parent folder if missing:**
   `@rightplace/docs.createFolder({ path: "${basePath}/sub", basePath })`.

4. **Write the document.** `@rightplace/docs.writeFile({ path, basePath, content })`
   creates the file if it doesn't exist and overwrites it if it does. `content`
   is the full markdown body — you do not need `createFile` first.

5. **Editing an existing doc — never blindly overwrite:**
   - `@rightplace/docs.readFile({ path, basePath })` → current content.
   - Apply the requested change to the string.
   - `@rightplace/docs.writeFile({ path, basePath, content })` to write it back.

6. **Confirm** the final absolute path and a one-sentence summary of what was written.

## Docs media

Store every Docs-managed media file in the resource root's `media/` folder.
Use the Docs Media library to import an image once and reuse it in Markdown or
Canvas. Write document references relative to the Docs resource root, such as
`media/diagram.png`, so the same file is used across editors and document folders.

## Notes

- `createFile({ path, basePath })` creates an **empty** file (it has no `content`
  field). For a doc with body text, just `writeFile`.
- Use `.md` for new text docs unless the user specifies otherwise.
- Deletion and rename/move/copy belong to the `organise-document-library` skill.
- To start a doc from a boilerplate, see `start-doc-from-template` instead of
  writing from scratch.
