# Publish Docs to the Web

Provision a published site and set access for explicitly published content. **Publish ops take
`projectId`** (the resource's project — `rprp context project`), not `resourceId`.

## When to use this skill

- "Publish my docs", "make this public", "create a website from these notes".
- Updating who can access an already-published site.

## Steps

1. **Resolve `projectId`** from `rprp context project` (confirm the `resourceId`
   with the user if not given).

2. **Check current access** with `@rightplace/docs.getAcl({ projectId })` to see
   whether a site already exists and what its ACL rows are.

3. **Create the site** (first time only):
   `@rightplace/docs.createSite({ projectId, hostname, kind })`.
   `hostname` is the target hostname; `kind` is the site kind (confirm the valid
   value with the user / project setup). Returns are untyped — surface whatever
   the host returns.

4. **Set access control:**
   `@rightplace/docs.setAcl({ ...aclRows })`. **Confirm with the user before
   changing access**, especially before making content public. `setAcl` REPLACES
   the project's ACL rows and its params are a free-form record — call `getAcl`
   first and mirror the row shape it returns so you overwrite intentionally.

## Notes

- Always `getAcl` before `setAcl` — know the current state before overwriting.
- Private Sync V3 never publishes content. The app's explicit publication
  workflow writes selected folders to the separate `pub/*` store.
- **Tearing down a published site is UI-only** — there is no agent tool to delete
  a site. If the user asks to remove a site, point them to the Publish settings
  in the app.
