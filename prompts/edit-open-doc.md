Exported from a RightPlace doc.

# {{context.docName}}

- Applet: `{{applet.id}}`
- {{host.line}}
- `projectId: {{project.id}}`
- `resourceId: {{resource.id}}`
- `basePath: {{context.basePath}}`
- `path: {{context.relPath}}`
- Route: `{{route}}`

**Goal:** {{form.intent}}.

<!-- rp:section workflow -->
## Workflow

- You must run the `rightplace` skill first (if not already run) - it knows the project conventions and the `rprp` CLI.
- Read this doc: `rprp execute --id @rightplace/docs.readFile --args '{"path":"{{context.relPath}}","basePath":"{{context.basePath}}"}'`.
- Edit this doc: `rprp execute --id @rightplace/docs.writeFile --args '{"path":"{{context.relPath}}","basePath":"{{context.basePath}}","content":"<new markdown>"}'`.
<!-- /rp:section -->

<!-- rp:section content -->
## Content

{{context.docContent}}
<!-- /rp:section -->

<!-- rp:section notes -->
## Notes

- `path` is relative to `basePath` (the docs resource folder). Every `@rightplace/docs.*` file tool is constrained to `basePath`.
- List other docs in this library: `rprp execute --id @rightplace/docs.listEntries --args '{"path":"{{context.basePath}}","basePath":"{{context.basePath}}"}'`.
- Full-text search: run `rprp tool get @rightplace/docs.searchDocs` for its parameters, then execute it.
- Run `rprp tool get @rightplace/docs.writeFile` for the full parameter schema (also: readFile, listEntries, createFile, rename, delete).
<!-- /rp:section -->

{{custom}}

> **Required before starting:** You must run the `rightplace` skill first - it knows the project conventions and the `rprp` CLI.
