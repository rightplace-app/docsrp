// Tauri-only escape hatch.
//
// The applet must mount unchanged in BOTH the Tauri webview AND the
// localhost web shell (`127.0.0.1:<port>/app/r/{id}`). Any direct
// `@tauri-apps/*` import that runs on the web tier reaches into
// `window.__TAURI_INTERNALS__` and crashes the bundle on first paint.
//
// Every Tauri call site in the docs editor goes through this module.
// All `@tauri-apps/*` and `@crabnebula/*` modules are loaded via dynamic
// `import()` inside an `isTauri` guard so the web bundle never executes
// any Tauri runtime code. Each helper either:
//   - Falls back to a no-op (drag-drop / reveal / file-dialog / drag-out
//     have no web-tier equivalent yet), or
//   - Returns a sensible default (`assetUrl` returns the raw path so the
//     caller can fall back to a project-fs URL once the host serves one).

export const isTauri =
  typeof (globalThis as unknown as { __TAURI_INTERNALS__?: unknown })
    .__TAURI_INTERNALS__ !== "undefined";

export async function tauriInvoke<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T | null> {
  if (!isTauri) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export async function tauriListen<T = unknown>(
  name: string,
  cb: (evt: { payload: T }) => void,
): Promise<() => void> {
  if (!isTauri) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(name, cb);
}

export async function tauriRevealInDir(absPath: string): Promise<void> {
  if (!isTauri) return;
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(absPath);
}

export async function tauriPickFile(
  opts: Record<string, unknown>,
): Promise<string | string[] | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const selected = await (open as any)(opts);
  if (selected == null) return null;
  return Array.isArray(selected) ? (selected as string[]) : String(selected);
}

/** Convert an absolute filesystem path to a URL the webview can fetch.
 *  Tauri webview: routes through `convertFileSrc` (sync, lazy module load
 *  primed at the first call). Web shell tier: returns the raw path —
 *  host has no project-fs proxy yet, so img/video/audio src will fail
 *  to load until one ships.
 *
 *  Note: this helper is sync to keep call sites unchanged. The Tauri
 *  module is loaded once on first call and cached. */
let convertFileSrcImpl: ((path: string) => string) | null = null;
const convertFileSrcLoading: Promise<void> | null = isTauri
  ? import("@tauri-apps/api/core").then((m) => {
      convertFileSrcImpl = m.convertFileSrc;
    })
  : null;
export function assetUrl(absPath: string): string {
  if (!isTauri) return absPath;
  if (convertFileSrcImpl) return convertFileSrcImpl(absPath);
  // Module still loading — return raw path. UI re-renders once the
  // cache populates and subsequent calls hit the fast path.
  return absPath;
}
// Keep the loading promise alive for tooling that wants to await it.
void convertFileSrcLoading;

/** Drag a file out of the webview to Finder / another pane via Tauri's
 *  drag plugin. Web tier has no equivalent — bundles can fall back to
 *  HTML5 `dragstart` + `setDragImage` for in-browser-only drags. */
export async function tauriStartDrag(opts: {
  item: string[];
  icon: string | null;
}): Promise<void> {
  if (!isTauri) return;
  const { startDrag } = await import("@crabnebula/tauri-plugin-drag");
  await startDrag({ item: opts.item, icon: opts.icon ?? "" });
}

type TauriDragDropPayload =
  | { type: "over" }
  | { type: "drop"; paths: string[] }
  | { type: "leave" };

/** Subscribe to Tauri's OS-level file-drop channel for the current
 *  webview. Web tier has no equivalent — applets that want browser-tier
 *  drag-drop should layer HTML5 `dragover`/`drop` on top. */
export async function subscribeNativeFileDrop(
  cb: (event: { payload: TauriDragDropPayload }) => void,
): Promise<() => void> {
  if (!isTauri) return () => {};
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  const wv = getCurrentWebview();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return wv.onDragDropEvent(cb as any);
}
