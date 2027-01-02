# Work with Word Documents (.docx)

Read `.docx` files stored in a docs resource, convert them to editable RightPlace
docs, and make safe text-only edits in place.

## Identifier conventions

Every method here takes **`path` + `basePath`**, both absolute, and the Docs resource with
`--resource <resourceId>` on `rprp execute`. `basePath` is the Docs resource's
absolute root. Read `configJson.folderPath` and `projectId` with
`rprp resource get <resourceId>`; a relative `folderPath` is joined to `project.folderPath`
from `rprp project get <projectId>`.
`path` is the file's whole path, e.g. `${basePath}/proposals/acme.docx`.

## When to use this skill

- "What does this Word doc say?", "summarise contract.docx".
- "Fix the date in every proposal", "replace the old company name".
- "Make this Word document editable" / the user wants to work on its content.

## Read first

Always start with `docxExtractText`. It returns the whole text plus indexed
paragraphs:

```
@rightplace/docs.docxExtractText { "path": "${basePath}/proposals/acme.docx", "basePath": "${basePath}" }
→ { ok: true, text: "…", paragraphs: [{ index, text, locked }] }
```

`locked: true` marks a paragraph inside a tracked-changes region. In-place edits
refuse to touch those.

## Heavy editing → convert to a Doc

If the user wants to restructure, restyle, or substantially rewrite, convert
rather than patch:

```
@rightplace/docs.docxToMarkdown { "path": "${basePath}/proposals/acme.docx", "basePath": "${basePath}" }
→ { ok: true, outPath: "${basePath}/proposals/acme.md", warnings: [...] }
```

The original `.docx` is never modified. **Always report the `warnings`** — they
list what could not be carried over (unrecognised styles, and so on). Then edit
`outPath` with the normal docs methods (`readFile`, `writeFile`).

Pass `overwrite: true` only when the user has confirmed replacing an existing
file; otherwise the call fails with `DOCX_OUT_EXISTS`.

## Small text fixes → edit in place

Both of these are **destructive** — they rewrite the user's original Word
document. Confirm intent before calling.

```
@rightplace/docs.docxReplaceText {
  "path": "…", "basePath": "…", "find": "2025", "replace": "2026",
  "matchCase": false, "maxReplacements": 10
}
→ { ok: true, replacements, skippedCrossRun, skippedLocked }
```

Only matches that sit inside a single formatting run are replaced. A phrase that
Word split across runs (common when part of it is bold, or after heavy editing)
is counted in `skippedCrossRun` and left alone. Matches inside tracked changes
are counted in `skippedLocked`.

**Report skips honestly — they are not failures, and they are not errors.** If
skips block the user's goal, use `docxSetParagraphText` on the affected
paragraph, or convert to a Doc.

```
@rightplace/docs.docxSetParagraphText {
  "path": "…", "basePath": "…", "paragraphIndex": 4, "text": "New wording."
}
→ { ok: true }
```

`paragraphIndex` comes from `docxExtractText` — re-read after any edit that
changes paragraph count. The paragraph keeps its formatting; images, breaks and
fields inside it survive.

## What in-place editing cannot do

Change formatting, add or remove paragraphs, edit tables structurally, or touch
headers, footers and comments. Everything the edit doesn't touch is preserved
exactly, which is the point. For anything beyond text, convert to a Doc.

## Errors

| Error | Meaning | What to do |
| --- | --- | --- |
| `DOCX_LEGACY_OR_ENCRYPTED` | A legacy `.doc`, or password-protected | Ask the user to open it in Word and save as `.docx` |
| `DOCX_INVALID` | Not a valid `.docx` container | Check the path; the file may be corrupt |
| `DOCX_TRACKED_CHANGES` | Target paragraph is inside a tracked change | Ask the user to accept/reject changes first, or convert to a Doc |
| `DOCX_PARAGRAPH_OOB` | `paragraphIndex` past the end | Re-run `docxExtractText` — indexes are stale |
| `DOCX_OUT_EXISTS` | Conversion target already exists | Confirm with the user, then pass `overwrite: true` |
