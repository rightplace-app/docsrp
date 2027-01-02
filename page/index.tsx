// Docs (in-app layout): one page drawn by ctx.tabPath: the Docs page, its Appearance settings
// tab, and the two side panels ("panel/docs-pdf-pages-widget", "panel/docs-links-widget").

import { createElement } from "react";
import { appletOpenedAs, defineApplet, type AppletCtx } from "@rightplace/applet-sdk/v2";

import App from "./App.js";
import DocsFileTool from "./tool/DocsFileTool.js";
import DocsAppearance from "./docs-editor/components/DocsAppearance";
import PdfPagesPanel from "./docs-editor/pdf/WidgetPanel";
import LinksPanel from "./docs-editor/links/LinksPanel";
import { registerLifecycle } from "./lifecycle.js";
import { loadFileUrls, setDocsCtx } from "./host.js";
import { routeRemoteMediaThroughCore } from "./remote-media.js";

const APPLET_ID = "@rightplace/docs";

export const DOCS_APPLET_ID = APPLET_ID;

export const mount = defineApplet({
  id: APPLET_ID,
  bundleId: APPLET_ID,
  resourceTypes: ["docs"],
  render: async ({ ctx, tabPath }) => {
    setDocsCtx(ctx as AppletCtx);
    routeRemoteMediaThroughCore(ctx as AppletCtx);
    await loadFileUrls();
    if (tabPath === "panel/docs-pdf-pages-widget") return createElement(PdfPagesPanel);
    if (tabPath === "panel/docs-links-widget") return createElement(LinksPanel, { resourceId: ctx.resourceId, projectId: ctx.projectId });
    // Docs settings > Appearance (registered in applet.json tabs[]): the content width.
    if (tabPath === "appearance") return createElement(DocsAppearance, { ctx });
    if (tabPath === "settings" || tabPath === "agent" || tabPath === "automate") return null;
    if ((ctx.openedAs ?? appletOpenedAs(ctx.resourceId)) === "tool") return createElement(DocsFileTool, { ctx: ctx as AppletCtx });
    void registerLifecycle(ctx as AppletCtx);
    return createElement(App, { ctx });
  },
}).mount;
