# {{applet.name}} - find a doc

- Applet: `{{applet.id}}`
- `projectId: {{project.id}}`  ·  `resourceId: {{resource.id}}`
- `basePath: {{context.basePath}}`

**Looking for:** {{form.query}}

<!-- rp:section find -->
## Find
- Search by title/body: run `rprp tool get @rightplace/docs.searchDocs`, then execute it with the query above.
- List a folder: `rprp execute --id @rightplace/docs.listEntries --args '{"path":"{{context.basePath}}","basePath":"{{context.basePath}}"}'`.
- Once found, read it: `rprp execute --id @rightplace/docs.readFile --args '{"path":"<rel>","basePath":"{{context.basePath}}"}'`.
<!-- /rp:section -->

{{custom}}

> **Required before starting:** run the `rightplace` skill first.
