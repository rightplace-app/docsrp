# {{applet.name}} - docs library

- Applet: `{{applet.id}}`
- {{host.line}}
- `projectId: {{project.id}}`
- `resourceId: {{resource.id}}`
- `basePath: {{context.basePath}}`

This is a RightPlace **docs** resource - a folder of markdown files under `basePath`. Use the `@rightplace/docs.*` tools to browse, search, read, and edit them. Every file tool takes `{ path, basePath }` where `path` is relative to `basePath`.

<!-- rp:section browse -->
## Browse
- List entries: `rprp execute --id @rightplace/docs.listEntries --args '{"path":"{{context.basePath}}","basePath":"{{context.basePath}}"}'`.
- Full-text search: run `rprp tool get @rightplace/docs.searchDocs` for its parameters, then execute it.
<!-- /rp:section -->

{{custom}}

> **Required before starting:** run the `rightplace` skill first - it knows the project conventions and the `rprp` CLI.
