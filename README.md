# Docs

Create and edit Markdown documents, CSV spreadsheets and multi-page canvases in one library.

Applet id: `@rightplace/docs`.

This repository holds the Applet's source and its history from the RightPlace Core Applets workspace. It holds no release package.

## Not in this repository yet

This source does not build from this repository alone. It imports, or is built with, the following, which are not included here.

Workspace packages:

- `@rightplace/applet-build`
- `@rightplace/applet-host-compat`
- `@rightplace/applet-sdk`
- `@rightplace/code-editor`
- `@rightplace/file-navigator`
- `@rightplace/markdown-editor`
- `@rightplace/smart-table`
- `@rightplace/stock-images-picker`
- `@rightplace/ui`
- `rp-applet-guest` (Rust crate, the guest SDK of the Applet's methods)

Shared folders of the workspace (`shared/`):

- `shared/docs-editor/`
- `shared/tab-sync/`

Build setup:

- the workspace `package.json` and lockfile (third-party dependency versions) and `tsconfig.json` (path aliases)
- the Vite build configuration at the workspace root: `vite.config.docs.ts`
- the Rust methods build script (`shared-native/build-rust-methods.mjs`) and the workspace `.cargo/config.toml`, which locates the guest crate
- RightPlace Core's frontend package, from which the build takes the Excalidraw stylesheet; some tests also read files of the RightPlace app repository

## License

Apache License 2.0. See [LICENSE](LICENSE).
