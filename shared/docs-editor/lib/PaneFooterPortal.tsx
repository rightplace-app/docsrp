// Bundle-local stub for `PaneFooterPortal`. Cross-root context propagation
// from host React → bundle React isn't possible (separate `createRoot`
// boundaries), and rendering an inline footer breaks layouts that expect
// the editor to fill 100% height. Match spreadsheet bundle's pattern:
// silently drop the footer. Future v2 may bridge into the host's
// `#pane-footer` slot via a window.__rp.uiPortals registry.

interface Props {
  connectionInfo?: React.ReactNode;
  label?: string | null;
  right?: React.ReactNode;
}

export function PaneFooterPortal(_props: Props): null {
  return null;
}
