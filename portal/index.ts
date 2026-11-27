import DocsPortalView from "./DocsPortalView";

/** Portal-end registration for the docs applet. The host (rightplace-portal /
 * rightplace-studio) renders `component` for portal resources whose `type` is in
 * `resourceTypes`. NOTE: this is the PORTAL resource type ("doc"), not the
 * rightplace-core applet resourceType ("docs") — a docs resource is created in a
 * portal as `{ type: "doc" }`. Convention: every applet that ships a portal-end
 * exports a `portalEnd` of this shape from its `portal/index.ts`. */
export const portalEnd = {
  resourceTypes: ["doc"] as string[],
  component: DocsPortalView,
};
