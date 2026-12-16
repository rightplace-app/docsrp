import type { ComponentProps } from "react";
import { Excalidraw } from "@excalidraw/excalidraw";

// The drawing fonts come from the app's own copy. Without this Excalidraw asks esm.sh, which the
// page's frame policy refuses, and text falls back to a system font. `window.location.origin` is
// "null" in the sandboxed frame, so the address is resolved against the page's URL.
(window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH =
  new URL("/excalidraw-assets/", window.location.href).href;

/** Both applets use the host's installed drawing engine and binary-file contract. */
export function CanvasSurface(props: ComponentProps<typeof Excalidraw>) {
  return <Excalidraw {...props} />;
}
