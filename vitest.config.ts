// Test-only resolution: one React and one CodeMirror for the page and the linked packages it imports.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const smartTableUtils = fileURLToPath(new URL("../../rightplace-project/packages/smart-table/src/lib/utils.ts", import.meta.url));

export default defineConfig({
  test: { server: { deps: { inline: [/@tanstack/, /file-navigator/, /smart-table/, /packages\/ui/, /@radix-ui/] } } },
  resolve: {
    dedupe: ["react", "react-dom", "jotai", "@codemirror/state", "@codemirror/view", "@codemirror/language", "@codemirror/commands", "@codemirror/autocomplete", "@codemirror/lang-markdown", "@codemirror/search", "@lezer/highlight", "@lezer/markdown"],
    alias: {
      "@/lib/utils": smartTableUtils,
      react: path.resolve(__dirname, "node_modules/react"),
      "react-dom": path.resolve(__dirname, "node_modules/react-dom"),
    },
  },
});
