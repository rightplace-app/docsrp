// How a widget panel calls a Docs method: through the host (the panel is mounted by the host, not by
// the Docs page), as the PDF pages widget does. Kept in its own module so tests can replace it.

import { hostInvoke } from "@rightplace/applet-host-compat/host-invoke";

export function callDocs<T>(name: string, resourceId: string, params: Record<string, unknown>): Promise<T> {
  return hostInvoke<T>("cmd_method_invoke_devtool", { name: `@rightplace/docs.${name}`, resourceId, paneId: null, params });
}
