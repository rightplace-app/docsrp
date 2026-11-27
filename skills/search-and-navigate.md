# Search and Navigate the Docs Library

Find documents by keyword or tag, or browse by folder. Read-only; no writes.

## Identifier conventions — this skill spans three call shapes

- `searchDocs` takes **`resourceId`** directly.
- `getTags` takes **`projectId`** (the resource's project — `rprp context project`).
- `listEntries` takes **`path` + `basePath`** (absolute; `basePath` = resource root
  from `rprp resource get <resourceId>` → `configJson.folderPath`).

## When to use this skill

- "Find notes about X", "which docs mention Y", "show me everything tagged Z".
- Scoping a larger task — identify relevant docs before editing or publishing.
- Browsing the library structure without a specific target.

## Steps

1. **Resolve identifiers:** `resourceId` (given), `projectId`
   (`rprp context project`), and `basePath` (`rprp resource get <resourceId>`
   → `configJson.folderPath`).

2. **Choose the right lookup:**
   - Keyword in body/path →
     `@rightplace/docs.searchDocs({ resourceId, query: "X" })`.
     Optional `pathContains` narrows by path substring; `limit` caps results
     (default 50, max 200). Returns `{ ok, matches: [{ path, snippet, lineNumber? }] }`.
   - All known tags →
     `@rightplace/docs.getTags({ projectId })`. Returns the tag index with file
     references. Use it to confirm a tag exists or to list tags.
   - Browse by folder →
     `@rightplace/docs.listEntries({ path: basePath, basePath, depth? })`.
     Drill into a subfolder with `path: "${basePath}/sub"`.

3. **Surface results** — path + snippet. Keep it concise; do not read full file
   bodies unless the user asks for one.

## Notes

- `searchDocs` searches body text and path substrings — there is **no `tag` arg**.
  To work by tag, call `getTags` first to find which files carry it, then read those.
- Empty results do not mean "no docs exist" — suggest a broader query or `listEntries`.
- Tags are case-sensitive on most file systems — present them exactly as returned.
