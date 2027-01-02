# Audit and Repair Document Links

Find broken wiki-links, missing backlinks, and unlinked mentions. Surface issues;
offer to fix with `writeFile` only on explicit request.

## Identifier conventions

- `linkAudit` takes **`resourceId`** directly.
- `scanLinks`, `getBacklinks`, `getUnlinkedMentions` take **`projectId`** (the
  resource's project), and the Docs resource with `--resource <resourceId>` on `rprp execute`.
- `scanLinks` and `getUnlinkedMentions` also take **`folderPath`** = the Docs resource's
  absolute root. Read `configJson.folderPath` and `projectId` with
  `rprp resource get <resourceId>`; a relative `folderPath` is joined to `project.folderPath`
  from `rprp project get <projectId>`.
- `getBacklinks` takes **`fileName`** (the target file's name, e.g. `meeting-notes.md`).

## When to use this skill

- "What links are broken", "are there dead links in my docs", "what links to this
  page", "find mentions of X that aren't linked".
- Maintenance pass before publishing — catch broken references early.

## Steps

1. **Resolve identifiers:** `resourceId` (given), its `projectId`, and the
   absolute `folderPath`, as above.

2. **Run the appropriate audit:**
   - Overall health rollup →
     `@rightplace/docs.linkAudit({ resourceId })`. Returns
     the counts `brokenLinks`, `orphanDocs`, `unlinkedMentions`, and the places:
     `broken: [{ path, lineNumber, target }]`, `orphans: [path]`,
     `mentions: [{ path, lineNumber, doc, snippet }]` (the first 100 of each; `limit` up
     to 500). Start here; most questions need nothing else.
   - Backlinks for one doc →
     `@rightplace/docs.getBacklinks({ projectId, fileName })`.
   - Unlinked mentions (text citing a file that isn't wiki-linked) →
     `@rightplace/docs.getUnlinkedMentions({ projectId, folderPath, fileName })`.
   - Every wiki link, working or not → `@rightplace/docs.scanLinks({ projectId, folderPath })`.
     All of these read the files when they are called; nothing has to be refreshed first.

3. **Surface findings** — group broken links by source doc; show the broken target
   and its line. Keep it scannable; don't paste full documents.

4. **Offer to fix** — on approval, `readFile` → edit the link → `writeFile`
   (path+basePath; see `create-and-edit-documents`). Do NOT auto-apply fixes.

## Notes

- `linkAudit` reads every document, so it takes a while on a large library.
- Checked: `[[wiki links]]` and `[text](other.md)` links to files of the folder, pictures
  included. Text in code is left out. Links with a path that starts with `/` or leaves the
  folder are not checked.
- An orphan is no mistake by itself: a note may stand alone. Show the list, suggest where a
  link would fit, and delete nothing. `HOME.md` is never listed.
- Before you turn a mention into a link, read the line: a document named `Plan` is also named
  by "the plan is to leave early". Very short names and dates are not looked for.
- Repairs are text edits only — never `delete` or `rename` from this skill.
- Web addresses are not checked.
