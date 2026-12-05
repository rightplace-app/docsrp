#!/usr/bin/env node
// Build this repository's Applet(s): the page (Vite), the extra page targets
// (`vite.config.<slug>-addform.ts`, `vite.config.<slug>-tool.ts`), the Rust
// methods module (portable-wasm-v1) and, when the Applet declares one, its
// native sheet engine. Same steps and order as the Core Applets workspace's
// scripts/build-all-applets.mjs, for the Applets of this repository only.
//
//   node scripts/build.mjs            every Applet of this repository
//   node scripts/build.mjs --page     pages only (no Rust)

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRustMethods, rustMethodsEntry } from "@rightplace/applet-build/rust-methods";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pageOnly = process.argv.includes("--page");

// One Applet at the root, or a family: one folder per member.
const applets = existsSync(join(ROOT, "applet.json"))
  ? [{ slug: null, path: "." }]
  : readdirSync(ROOT)
      .filter((d) => statSync(join(ROOT, d)).isDirectory() && existsSync(join(ROOT, d, "applet.json")))
      .sort()
      .map((d) => ({ slug: d, path: d }));

function vite(config) {
  console.log(`\n[build] vite build --config ${config}`);
  const r = spawnSync("vite", ["build", "--config", config], { cwd: ROOT, stdio: "inherit", shell: false });
  if (r.status !== 0) process.exit(1);
}

for (const a of applets) {
  vite(a.slug ? `vite.config.${a.slug}.ts` : "vite.config.ts");
  const name = a.slug ?? JSON.parse(readFileSync(join(ROOT, "applet.json"), "utf8")).id.split("/")[1];
  for (const extra of [`vite.config.${name}-tool.ts`, `vite.config.${name}-addform.ts`]) {
    if (existsSync(join(ROOT, extra))) vite(extra);
  }
}

if (!pageOnly) {
  for (const a of applets) {
    const manifest = JSON.parse(readFileSync(join(ROOT, a.path, "applet.json"), "utf8"));
    const entry = rustMethodsEntry(manifest);
    if (entry) buildRustMethods(ROOT, a.path, entry);
    if ((manifest.nativeWorkers ?? []).length > 0) {
      const engine = join(ROOT, "native", "build-sheet-engine.mjs");
      if (!existsSync(engine)) {
        console.error(`[build] ${manifest.id} declares a native worker but native/build-sheet-engine.mjs is missing`);
        process.exit(1);
      }
      const { buildSheetEngine } = await import(engine);
      buildSheetEngine(join(ROOT, a.path));
    }
  }
}
console.log("\n[build] done");
