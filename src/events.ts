// Cross-window event declarations for the docs bundle.
//
// `docs.changed` is emitted by the host's `cmd_notify_resource_content_changed`
// after every doc save. Other windows of the same resource subscribe via
// `ctx.sdk.events.listen("docs.changed", ...)` to refetch.
export {};
