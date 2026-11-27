// Docs browser entry. Backend methods are registered by the Node sidecar
// through index.node.ts; this UI mount uses the bootstrap registration flow.

import { createElement } from "react";
import { defineApplet } from "@rightplace/applet-sdk/v2";

import App from "./App.js";
import DocsAppearance from "@shared/docs-editor/components/DocsAppearance";
import { registerLifecycle } from "./lifecycle.js";
import { DocsContentCache } from "@shared/docs-editor/lib/docs-content-cache";

// Pages widget for an open PDF (folded in from the standalone PDF applet).
// Registered via applet.json::widgetPanels[]; the host loads this export into
// the right pane. Self-gated: shows thumbnails only when a PDF is open (reads
// the bridged PDF_VIEWER_KEY atom the docs PdfViewer publishes).
export { default as WidgetPanel } from "@shared/docs-editor/pdf/WidgetPanel";
// Links panel for an open Markdown note (backlinks, outgoing links, unlinked mentions).
export { default as LinksPanel } from "@shared/docs-editor/links/LinksPanel";

const APPLET_ID = "@rightplace/docs";
const BUNDLE_ID = "rightplace-core-applets";

export const DOCS_APPLET_ID = APPLET_ID;

export { warmup } from "./warmup.js";

export const mount = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  // The Node sidecar registers backend methods during boot through
  // index.node.ts. This browser mount does not register those methods.
  useBootstrap: true,
  entities: [],
  events: [],
  resourceTypes: ["docs"],
  lifecycle: registerLifecycle,
  // Per-resource in-memory cache of file content (HTML + markdown).
  // Survives panel remounts within the host session via the host's
  // AppletDataCache (idle-TTL eviction, resource-delete eviction).
  // DocsEditorPanel reads the slot via `useAppletData<DocsContentCache>()`.
  dataCache: {
    mode: "resource",
    load: async ({ resourceId }) => {
      if (!resourceId) {
        throw new Error("@rightplace/docs: dataCache.load called without resourceId");
      }
      return new DocsContentCache();
    },
    onEvict: (cache) => {
      cache.dispose();
    },
    canEvict: (cache) => cache.canEvict(),
    estimateSizeBytes: (cache) => cache.estimateSizeBytes(),
  },
  render: ({ ctx, tabPath }) => {
    // Docs settings > Appearance (registered in applet.json tabs[]): the content width.
    if (tabPath === "appearance") return createElement(DocsAppearance, { ctx });
    if (tabPath === "settings" || tabPath === "agent" || tabPath === "automate") return null;
    return createElement(App, { ctx });
  },
}).mount;
