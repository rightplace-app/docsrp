# Search and Navigate the Docs Library

Find documents by keyword or tag, or browse by folder. Read-only; no writes.

## Identifier conventions — this skill spans three call shapes

- `searchDocs` takes **`resourceId`** directly.
- `getTags` takes **`projectId`**, and the Docs resource with `--resource <resourceId>` on
  `rprp execute`; without it the answer is empty.
- `listEntries` and `readFile` take **`path` + `basePath`**, both absolute, and `--resource`
  too. `basePath` is the Docs resource's absolute root. Read `configJson.folderPath` and `projectId` with
  `rprp resource get <resourceId>`; a relative `folderPath` is joined to `project.folderPath`
  from `rprp project get <projectId>`.

## When to use this skill

- "Find notes about X", "which docs mention Y", "show me everything tagged Z".
- Scoping a larger task — identify relevant docs before editing or publishing.
- Browsing the library structure without a specific target.

## Steps

1. **Resolve identifiers:** `resourceId` (given), its `projectId`, and the absolute
   `basePath`, as above.

2. **Choose the right lookup:**
   - Keyword in body/path →
     `@rightplace/docs.searchDocs({ resourceId, query: "X" })`.
     Every word of `query` has to be in the document, in any order; case does not
     matter. Optional `pathContains` narrows by path (alone, it lists those documents);
     `limit` caps results (default 50, max 200). Returns
     `{ ok, matches: [{ path, snippet, lineNumber? }], truncated }`. A match without
     `lineNumber` was found by its path.
   - Open a match → `@rightplace/docs.readFile({ path: "${basePath}/${match.path}", basePath })`:
     a match's `path` starts at the Docs folder.
   - All known tags →
     `@rightplace/docs.getTags({ projectId })` with `--resource <resourceId>`. Returns the tag index with file
     references. Use it to confirm a tag exists or to list tags.
   - Browse by folder →
     `@rightplace/docs.listEntries({ path: basePath, basePath, depth? })`.
     Drill into a subfolder with `path: "${basePath}/sub"`.

3. **Surface results** — path + snippet. Keep it concise; do not read full file
   bodies unless the user asks for one.

## Notes

- `searchDocs` covers Markdown documents in all subfolders, not templates, and not `.html`,
  `.csv`, `.docx` or `.pdf` files; look for those with `listEntries`.
- It matches letters, not meaning: try the other words a person could have used
  ("invoice", "bill"), and the other language when the notes are in two.
- At most 10 lines of one document come back. `truncated: true`: narrow it with more words
  or `pathContains`. `skipped` names documents over 4 MB, which were not read.
- `searchDocs` has **no `tag` arg**.
  To work by tag, call `getTags` first to find which files carry it, then read those.
- Empty results do not mean "no docs exist" — suggest a broader query or `listEntries`.
- Tags are case-sensitive on most file systems — present them exactly as returned.
