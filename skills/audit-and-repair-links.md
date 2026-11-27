# Audit and Repair Document Links

Find broken wiki-links, missing backlinks, and unlinked mentions. Surface issues;
offer to fix with `writeFile` only on explicit request.

## Identifier conventions

- `linkAudit` takes **`resourceId`** directly.
- `scanLinks`, `getBacklinks`, `getUnlinkedMentions` take **`projectId`** (the
  resource's project — `rprp context project`).
- `scanLinks` and `getUnlinkedMentions` also take **`folderPath`** = the docs
  resource's absolute root (`rprp resource get <resourceId>` → `configJson.folderPath`).
- `getBacklinks` takes **`fileName`** (the target file's name, e.g. `meeting-notes.md`).

## When to use this skill

- "What links are broken", "are there dead links in my docs", "what links to this
  page", "find mentions of X that aren't linked".
- Maintenance pass before publishing — catch broken references early.

## Steps

1. **Resolve identifiers:** `resourceId` (given), `projectId`
   (`rprp context project`), `folderPath` (`rprp resource get <resourceId>`
   → `configJson.folderPath`).

2. **Run the appropriate audit:**
   - Overall health rollup →
     `@rightplace/docs.linkAudit({ resourceId })`. Returns
     `{ ok, brokenLinks: <n>, orphanDocs: <n>, unlinkedMentions: <n> }`. Start here.
   - Backlinks for one doc →
     `@rightplace/docs.getBacklinks({ projectId, fileName })`.
   - Unlinked mentions (text citing a file that isn't wiki-linked) →
     `@rightplace/docs.getUnlinkedMentions({ projectId, folderPath, fileName })`.
   - Re-scan to refresh the index →
     `@rightplace/docs.scanLinks({ projectId, folderPath })`. Run this if `linkAudit`
     or `getBacklinks` look stale.

3. **Surface findings** — group broken links by source doc; show the broken target
   alongside a context snippet. Keep it scannable; don't paste full documents.

4. **Offer to fix** — on approval, `readFile` → edit the link → `writeFile`
   (path+basePath; see `create-and-edit-documents`). Do NOT auto-apply fixes.

## Notes

- `linkAudit` can be slow on large libraries — warn the user if the resource has
  many docs.
- Repairs are text edits only — never `delete` or `rename` from this skill.
- Only internal document paths are validated; external URL reachability is not
  checked.
