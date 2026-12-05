import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { rightplaceAppletPreset } from "@rightplace/applet-build/vite-preset";

const preset = rightplaceAppletPreset({
  entry: "src/index.ts",
});

// Same `@/lib/utils` workaround as spreadsheet — `@rightplace/smart-table`
// gets inlined into bundles and uses package-local `@/*` imports that need
// an alias the consuming bundle declares.
const smartTableUtils = fileURLToPath(
  new URL("../../rightplace-project/packages/smart-table/src/lib/utils.ts", import.meta.url),
);
const sharedDir = fileURLToPath(new URL("./shared", import.meta.url));
// Host adapters shared with the In-house repository (repo-split design 4.3).
const hostCompatDir = fileURLToPath(new URL("./node_modules/@rightplace/applet-host-compat/src", import.meta.url));

const coreFrontend = fileURLToPath(
  new URL("../../rightplace-project/apps/rightplace-core/package.json", import.meta.url),
);

export default defineConfig({
  ...preset,
  plugins: [
    ...(preset.plugins ?? []),
    {
      name: "rightplace-docs-canvas-engine-styles",
      enforce: "pre",
      resolveId(source) {
        if (source !== "@excalidraw/excalidraw/index.css") return null;
        // The Applet renders with Core's externalized engine, so bundle its matching CSS.
        return this.resolve(source, coreFrontend, { skipSelf: true });
      },
    },
  ],
  resolve: {
    ...preset.resolve,
    alias: {
      ...((preset.resolve?.alias as Record<string, string> | undefined) ?? {}),
      "@/lib/utils": smartTableUtils,
      // sql-asm's Node branch loads crypto. Browser builds use Web Crypto.
      crypto: "node:crypto",
      "@rightplace/applet-host-compat": hostCompatDir,
      "@shared": sharedDir,
    },
  },
  build: {
    ...preset.build,
    outDir: "dist",
    emptyOutDir: true,
  },
});
