import type { AppletStateStorage } from "@rightplace/applet-sdk/v2";

export type GraphMode = "global" | "target";
export interface Camera { x: number; y: number; k: number; note?: string | null; layout?: number }

export function cameraKey(resource: string, mode: GraphMode, note: string | null): string | null {
  if (mode === "target" && !note) return null;
  return JSON.stringify(["docs.graph.camera", resource, mode, ...(mode === "target" ? [note] : [])]);
}

// Keep quick reopen and overlapping gesture writes ordered across mounts of the same resource.
const pending = new Map<string, Promise<void>>();

export async function readCamera(storage: AppletStateStorage, key: string): Promise<Camera | null> {
  await pending.get(key);
  const raw = await storage.get(key);
  if (!raw) return null;
  try {
    const camera = JSON.parse(raw);
    return camera && Number.isFinite(camera.x) && Number.isFinite(camera.y) &&
      Number.isFinite(camera.k) && camera.k > 0 ? camera : null;
  } catch {
    return null;
  }
}

export function writeCamera(storage: AppletStateStorage, key: string, camera: Camera) {
  const write = (pending.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(() => storage.set(key, JSON.stringify(camera)));
  pending.set(key, write);
  const release = () => { if (pending.get(key) === write) pending.delete(key); };
  void write.then(release, release);
  return write;
}
