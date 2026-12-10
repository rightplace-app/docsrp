import type { ComponentProps } from "react";
import { Excalidraw } from "@excalidraw/excalidraw";

/** Both applets use the host's installed drawing engine and binary-file contract. */
export function CanvasSurface(props: ComponentProps<typeof Excalidraw>) {
  return <Excalidraw {...props} />;
}
