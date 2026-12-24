// Resource lifecycle. Bundle path: host's BundleAddModalFactory inserts the
// row via `cmd_create_resource` with empty configJson, then fires
// `applet:resource-created:@rightplace/docs`. We listen and call
// `ctx.methods["@rightplace/docs.initResource"]({ resourceId })` to lay down the folder +
// .rightplacedoc marker + HOME.md template, persisting the merged
// configJson back. Idempotent. DocsPage also invokes the same method before
// mounting the editor so any previously affected resource self-heals on open.
//
// Adopt-existing-folder is handled inside initResource itself so the generic
// Add Applet form's awaited init call and this event fallback share one
// race-free implementation.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { methodErrorText } from "./lib/method-error.js";
import { isJoinPending } from "./docs-editor/lib/docs-sync.js";
import { isForeign, isReadOnly, isReadOnlyRefusal } from "./docs-editor/lib/read-only.js";
import { DEFAULT_INDEX_HTML } from "./lib/default-index-html.js";

interface InitResourceHook {
  (params: { resourceId: string; folderPath?: string; welcome?: boolean }): Promise<unknown>;
}

type DocsMethod = (params: Record<string, unknown>) => Promise<unknown>;

/** Seed a default `index.html` next to HOME.md — exactly ONCE per resource.
 *  Bundle-side (no Rust). A hidden marker file in the folder root records that
 *  seeding already happened, so a user-DELETED index.html stays deleted
 *  instead of resurrecting on every mount.
 *
 *  Two hard-won constraints shape this implementation:
 *  - NEVER use readFile/stat as an existence probe: every rejected
 *    ctx.methods call pops a global host toast (AppletMethodErrorBridge) that
 *    a local catch cannot suppress. listEntries on the folder succeeds and
 *    returns dotfiles, so it's the non-throwing probe.
 *  - cmd_fs_* READ paths must be ABSOLUTE (the read guard rejects relative
 *    paths); writes happen to join relative against base, but we pass
 *    absolute everywhere for consistency.
 *  Note: `.rightplacedoc` is a FILE (the resource marker), not a directory —
 *  the marker must live in the folder root, not under it. */
const INDEX_SEED_MARKER = ".index-html-seeded";

async function seedIndexHtml(ctx: AppletCtx): Promise<void> {
  const basePath = ctx.resourceFolderPath;
  if (!basePath) return;
  const methods = ctx.methods as unknown as Record<string, DocsMethod | undefined>;
  const listEntries = methods["@rightplace/docs.listEntries"];
  const writeFile = methods["@rightplace/docs.writeFile"];
  if (!listEntries || !writeFile) return;
  try {
    const entries = (await listEntries({ path: basePath, basePath, depth: 1 })) as Array<
      { name?: string } | null | undefined
    >;
    const names = new Set(entries.map((e) => e?.name).filter(Boolean) as string[]);
    // Already seeded once for this resource? Never seed again (even if the
    // user deleted index.html — that deletion is intentional).
    if (names.has(INDEX_SEED_MARKER)) return;
    if (!names.has("index.html")) {
      await writeFile({ path: `${basePath}/index.html`, basePath, content: DEFAULT_INDEX_HTML });
    }
    await writeFile({ path: `${basePath}/${INDEX_SEED_MARKER}`, basePath, content: "seeded\n" });
  } catch (err) {
    if (isReadOnlyRefusal(err)) return;
    console.error("[docs] index.html seed failed:", err);
  }
}

/** Mount-time setup of the open Docs Resource. */
export async function registerLifecycle(ctx: AppletCtx): Promise<void> {
  // A folder this account can only read is its owner's: nothing is laid down in it.
  if (isReadOnly()) return;
  // Bracket access by full canonical name — avoids the verb collision check.
  const initResource = (ctx.methods as unknown as Record<string, InitResourceHook | undefined>)[
    "@rightplace/docs.initResource"
  ];

  if (ctx.resourceId && initResource) {
    try {
      const basePath = ctx.resourceFolderPath;
      // Nothing is laid down in somebody else's Docs by opening it: what is written syncs to everybody.
      await initResource({ resourceId: ctx.resourceId, folderPath: basePath, ...(isForeign() ? { welcome: false } : {}) });
      // Seed the default HTML welcome page — once ever per resource (marker-
      // guarded), so a user-deleted index.html stays deleted.
      if (!isForeign()) await seedIndexHtml(ctx);
    } catch (err) {
      // A synced folder still arriving is not a failure: the page shows "Syncing" and opens it later.
      // Nor is a refusal to write: the page shows the folder as one to view.
      if (isJoinPending(err) || isReadOnlyRefusal(err)) return;
      console.error("[docs] mount-time bootstrap failed:", err);
      // The page in this same frame shows it (DocsPage).
      window.dispatchEvent(new CustomEvent("docs:bootstrap-error", {
        detail: { resourceId: ctx.resourceId, message: methodErrorText(err) },
      }));
    }
  }

  // A new Docs Resource is initialized by the portable trigger (applet.json, resource-created).
}
