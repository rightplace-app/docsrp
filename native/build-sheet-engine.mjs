import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = resolve(here, "sheet-engine/Cargo.toml");

// Vendored from the Core Applets workspace (shared-native/build-sheet-engine.mjs); takes the Applet folder.
export function buildSheetEngine(appletDir) {
  const key = `${process.platform}-${process.arch}`;
  if (!["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"].includes(key)) throw new Error(`Unsupported native host ${key}`);
  const cargo = spawnSync("cargo", ["build", "--release", "--manifest-path", manifest, "--locked", "--features", "engine", "--bin", "sheet-engine", "--message-format=json-render-diagnostics"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (cargo.error || cargo.status !== 0) throw new Error(`sheet-engine build failed: ${cargo.error?.message ?? cargo.stderr}`);
  let executable;
  for (const line of cargo.stdout.split("\n")) {
    if (!line) continue;
    let item;
    try { item = JSON.parse(line); } catch { continue; }
    if (item.reason === "compiler-message" && item.message?.rendered) process.stderr.write(item.message.rendered);
    if (item.reason === "compiler-artifact" && item.target?.name === "sheet-engine" && item.executable) executable = item.executable;
  }
  if (!executable || !isAbsolute(executable)) throw new Error("Cargo did not report a sheet-engine executable");
  const inspection = spawnSync("file", ["-b", executable], { encoding: "utf8" });
  const expectedArch = process.arch === "arm64" ? /arm64|aarch64/i : /x86[_-]64/i;
  const expectedOs = process.platform === "darwin" ? /Mach-O/i : process.platform === "linux" ? /ELF/i : /PE32/i;
  if (inspection.status !== 0 || !expectedArch.test(inspection.stdout) || !expectedOs.test(inspection.stdout)) throw new Error(`sheet-engine artifact does not match ${key}: ${inspection.stdout.trim()}`);
  {
    const applet = appletDir;
    const data = JSON.parse(readFileSync(resolve(applet, "applet.json"), "utf8"));
    const entries = new Set((data.nativeWorkers ?? []).map((worker) => worker.entryByTarget?.[key]).filter(Boolean));
    if (entries.size !== 1) throw new Error(`Missing or inconsistent sheet-engine entry on ${key}`);
    const dist = resolve(applet, "dist");
    const destination = resolve(dist, [...entries][0]);
    const rel = relative(dist, destination);
    if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) throw new Error("Worker destination escapes dist");
    mkdirSync(dirname(destination), { recursive: true });
    const actualDist = realpathSync(dist);
    const actualParent = realpathSync(dirname(destination));
    const parentRel = relative(actualDist, actualParent);
    if (parentRel === ".." || parentRel.startsWith(`..${sep}`) || isAbsolute(parentRel)) throw new Error("Worker destination resolves outside dist");
    const temp = `${destination}.${randomUUID()}.tmp`;
    try {
      copyFileSync(executable, temp);
      if (process.platform !== "win32") chmodSync(temp, 0o700);
      // A release bundle is signed over its contents, so the native worker
      // must receive its Apple signature before the applet is packaged.
      const signingIdentity = process.env.RP_MACOS_NATIVE_SIGN_IDENTITY;
      if (signingIdentity) {
        if (process.platform !== "darwin") throw new Error("Apple native signing requires macOS");
        const signed = spawnSync("codesign", ["--force", "--options", "runtime", "--timestamp", "--sign", signingIdentity, temp], { encoding: "utf8" });
        if (signed.error || signed.status !== 0) throw new Error(`sheet-engine signing failed: ${signed.error?.message ?? signed.stderr}`);
        const verified = spawnSync("codesign", ["--verify", "--strict", temp], { encoding: "utf8" });
        if (verified.error || verified.status !== 0) throw new Error(`sheet-engine signature verification failed: ${verified.error?.message ?? verified.stderr}`);
      }
      renameSync(temp, destination);
    } finally { rmSync(temp, { force: true }); }
  }
}
