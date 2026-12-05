// shared/docs-editor/docx/lib/docxMethods.ts
//
// Method resolver for the docx panel. Mirrors pdf/pdfMethods.ts minus its
// namespace rewriting — the docx components were written against the
// `@rightplace/docs.*` names directly, so no translation is needed.
//
// `opts.silent` routes each call through `hostInvoke("cmd_method_invoke_devtool")`
// DIRECTLY instead of the `ctx.methods` proxy. That proxy dispatches a global
// `applet-method-error` event on every rejection (→ AppletMethodErrorBridge
// toast) which a local try/catch cannot suppress. Best-effort READ probes
// (readFileBase64 / docxExtractText) fire from effects and legitimately reject
// when the open file was just deleted; the silent path keeps those quiet since
// the caller has its own fallback. Mutations keep the loud default so genuine
// user-initiated failures still surface.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { hostInvoke } from "@rightplace/applet-host-compat/host-invoke";

type Method = (p: unknown) => Promise<unknown>;
type Methods = Record<string, Method>;

export function resolveDocsMethods(ctx: AppletCtx, opts?: { silent?: boolean }): Methods {
  const c = ctx as unknown as { methods?: Methods; hooks?: Methods; resourceId?: string };

  if (opts?.silent) {
    const resourceId = c.resourceId ?? "";
    return new Proxy({} as Methods, {
      get(_t, prop: string | symbol): Method | undefined {
        if (typeof prop !== "string") return undefined;
        return (params: unknown) =>
          hostInvoke("cmd_method_invoke_devtool", {
            name: prop,
            resourceId,
            paneId: null,
            params: params ?? {},
          });
      },
    });
  }

  return (c.methods ?? c.hooks ?? {}) as Methods;
}
