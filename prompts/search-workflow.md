# {{applet.name}} - find & edit a doc

- Applet: `{{applet.id}}`
- `projectId: {{project.id}}`  ·  `resourceId: {{resource.id}}`
- `basePath: {{context.basePath}}`

**Find:** {{form.target}}
**Update:** {{form.change}}

<!-- rp:section find -->
## Find
- Search by title/body: run `rprp tool get @rightplace/docs.searchDocs`, then execute it with the doc described above.
- List a folder: `rprp execute --id @rightplace/docs.listEntries --args '{"path":"{{context.basePath}}","basePath":"{{context.basePath}}"}'`.
<!-- /rp:section -->

<!-- rp:section edit -->
## Read & edit
- Read: `rprp execute --id @rightplace/docs.readFile --args '{"path":"<rel>","basePath":"{{context.basePath}}"}'`.
- Write: `rprp execute --id @rightplace/docs.writeFile --args '{"path":"<rel>","basePath":"{{context.basePath}}","content":"<markdown>"}'`.
<!-- /rp:section -->

{{custom}}

> **Required before starting:** run the `rightplace` skill first.
