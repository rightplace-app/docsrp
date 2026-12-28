import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { registerRemoteMediaAcquire } from "@rightplace/ui";

let registeredFor: AppletCtx | null = null;

/**
 * Let `<RemoteMedia>` load pictures through Core's media cache. A framed page may show only its
 * own files and that cache, so without this the stock photo results stay blank ("Refused to load
 * ... img-src"). Needs the `media:read` scope.
 *
 * Once per ctx: `<RemoteMedia>` loads again whenever the function changes. A paired browser tab
 * keeps the route its shell registered.
 */
export function routeRemoteMediaThroughCore(ctx: AppletCtx): void {
  if (registeredFor === ctx) return;
  const media = ctx.sdk.remoteMedia;
  const browserTab = (globalThis as { __rp?: { appletBrowserMode?: boolean } }).__rp?.appletBrowserMode;
  if (!media || browserTab) return;
  registeredFor = ctx;
  registerRemoteMediaAcquire((resourceId, url) => media.acquire(resourceId, url));
}
