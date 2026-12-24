// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DocsAsideLine, DocsMassDelete, DocsRootUnavailable, DocsSyncBadge } from "./DocsSyncScreens";
import { SYNC_STRINGS } from "../lib/sync-status-strings";

const markup = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el).replace(/&#x27;/g, "'");

const hold = { removed: 23, total: 30, reviewToken: "rt", samplePaths: ["Notes/Meeting.md", "Plan.md"] };

describe("Docs sync screens", () => {
  it("mass delete shows the table copy, Restore files first, Delete everywhere second", () => {
    const html = renderToStaticMarkup(createElement(DocsMassDelete, { hold, busy: false, onResolve: vi.fn(async () => {}) }));
    expect(html).toContain(SYNC_STRINGS.massDelete.title);
    expect(html).toContain("23 of 30 files are missing here. Nothing has been removed on your other devices yet.");
    expect(html).toContain(SYNC_STRINGS.massDelete.restoreHelp);
    expect(html.indexOf(SYNC_STRINGS.massDelete.restore)).toBeLessThan(html.indexOf(SYNC_STRINGS.massDelete.deleteEverywhere));
    expect(html).toContain("comp-docs-mass-delete__restore-button");
    // Details start collapsed.
    expect(html).not.toContain("Notes/Meeting.md");
  });

  it("folder not available has the copy and no buttons", () => {
    const html = markup(createElement(DocsRootUnavailable));
    expect(html).toContain(SYNC_STRINGS.rootUnavailable.title);
    expect(html).toContain(SYNC_STRINGS.rootUnavailable.body);
    expect(html).not.toContain("<button");
  });

  it("the in-page file list says how many files only this computer has, with a button to their folder", () => {
    const html = markup(createElement(DocsAsideLine, { files: 1, onOpen: vi.fn() }));
    expect(html).toContain(">1 file only on this computer<");
    expect(html).toContain('aria-label="Open folder"');
  });

  it("tree marks", () => {
    expect(renderToStaticMarkup(createElement(DocsSyncBadge, { badge: "deviceOnly" }))).toContain(SYNC_STRINGS.tree.deviceOnly);
    expect(markup(createElement(DocsSyncBadge, { badge: "deviceOnly" }))).toContain(SYNC_STRINGS.tree.deviceOnlyTooltip);
    expect(renderToStaticMarkup(createElement(DocsSyncBadge, { badge: "conflictCopy" }))).toContain(SYNC_STRINGS.tree.conflictCopy);
    expect(renderToStaticMarkup(createElement(DocsSyncBadge, { badge: null }))).toBe("");
    // Design-system rule: a synced file draws nothing; pending and conflict draw a dot only.
    expect(renderToStaticMarkup(createElement(DocsSyncBadge, { badge: "synced" }))).toBe("");
    expect(renderToStaticMarkup(createElement(DocsSyncBadge, { badge: "pending" }))).toContain("comp-docs-sync-dot--syncing");
    // A file still syncing pulses like every syncing mark; a synced file shows nothing.
    expect(renderToStaticMarkup(createElement(DocsSyncBadge, { badge: "pending" }))).toContain("border-radius:50%");
    expect(renderToStaticMarkup(createElement(DocsSyncBadge, { badge: "synced" }))).toBe("");
    expect(renderToStaticMarkup(createElement(DocsSyncBadge, { badge: "conflict" }))).toContain("comp-docs-sync-dot--attention");
  });
});
