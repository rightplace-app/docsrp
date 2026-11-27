# Start a New Doc from a Template

The docs resource can hold markdown templates in `_templates/*.md`. Use these to
start a new doc from a boilerplate (meeting notes, weekly review, brief) instead
of writing from scratch.

## Identifier conventions

`listTemplates` and `getTemplate` take **`folderPath`** = the docs resource's
absolute root (`rprp resource get <resourceId>` → `configJson.folderPath`). The
final write uses the fs `path` + `basePath` convention (same root as `basePath`).

## When to use this skill

- "Create a new meeting-notes doc", "start a weekly review", "use the X template".
- The user wants a consistent structure without retyping it.

## Steps

1. **Resolve `folderPath`** from `rprp resource get <resourceId>`
   → `configJson.folderPath`.

2. **List available templates:**
   `@rightplace/docs.listTemplates({ folderPath })` → the `_templates/*.md` filenames.

3. **Read the chosen template's expanded content:**
   `@rightplace/docs.getTemplate({ folderPath, templateName, projectName? })`.
   `templateName` is a filename from step 2 (e.g. `meeting-notes.md`). Date / time
   / project variables in the template are expanded for you. `projectName` is
   optional.

4. **Write the new doc:** take the expanded content from step 3 and write it to the
   target path with
   `@rightplace/docs.writeFile({ path, basePath, content })`, where `basePath` is
   the same root and `path` is `${basePath}/<new-doc>.md`. (See
   `create-and-edit-documents` for the path+basePath convention.)

## Notes

- Templates live under `_templates/`; `listTemplates` returns just the filenames.
- `getTemplate` returns the body with variables expanded — write that body, not the
  raw template text.
- If `listTemplates` returns empty, no templates are installed — fall back to
  `create-and-edit-documents` and write from scratch.
