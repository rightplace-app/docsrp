// Method access for the PDF viewer inside the docs applet.
//
// The viewer components were lifted from the standalone `@rightplace/pdf`
// applet (deleted 2026-07-10); their call sites now name the docs methods
// directly (`@rightplace/docs.<verb>`, the same verbs; the former
// `announceContentChanged` is `resourceContentChanged`).

import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { callMethod } from "../../host.js";
import { guardWrites } from "../lib/read-only.js";

type Method = (p: unknown) => Promise<unknown>;
type Methods = Record<string, Method>;

/**
 * Resolve the applet's method proxy (the per-file `resolveMethods(ctx)` the
 * copied components used).
 *
 * `opts.silent` routes each call through `callMethod` (the frame's ctx.methods)
 * DIRECTLY instead of the `ctx.methods` proxy. The proxy dispatches a global
 * `applet-method-error` event on every rejection (→ AppletMethodErrorBridge
 * toast) that a local `try/catch` can't suppress. Best-effort READ probes
 * (pageCount / readFileBase64 / renderPage) fire reactively from effects and
 * legitimately reject when the open file was just deleted; the silent path
 * keeps those failures quiet (the caller already has its own fallback), matching
 * how the Pages widget calls the same ops. Mutations keep the loud default so
 * genuine user-initiated failures still surface.
 */
export function resolveMethods(ctx: AppletCtx, opts?: { silent?: boolean }): Methods {
  const c = ctx as unknown as { methods?: Methods; hooks?: Methods; resourceId?: string };
  if (opts?.silent) {
    return new Proxy({} as Methods, {
      get(_t, prop: string | symbol): Method | undefined {
        if (typeof prop !== "string") return undefined;
        return (params: unknown) =>
          callMethod(prop, params ?? {});
      },
    });
  }
  const base = guardWrites(c.methods ?? c.hooks ?? {});
  return new Proxy({} as Methods, {
    get(_t, prop: string | symbol): Method | undefined {
      if (typeof prop !== "string") return undefined;
      return base[prop];
    },
  });
}
