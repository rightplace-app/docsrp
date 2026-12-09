# Docs

Create and edit Markdown documents, CSV spreadsheets and multi-page canvases in one library.

Applet id: `@rightplace/docs`.

This repository holds the Applet's source and its history from the RightPlace Core Applets workspace. It holds no release package.

## App icon

The Docs icon is a folded-paper diary puppet.

| Large | Medium | Tab preview | Sidebar preview |
| --- | --- | --- | --- |
| <img src="icons/docs-512.webp" width="160" height="160" alt="Docs diary puppet on ivory paper"> | <img src="icons/docs-128.webp" width="96" height="96" alt="Docs diary puppet on ivory paper"> | <img src="icons/docs-32.png" width="12" height="12" alt="Plain blue notebook for the Docs tab"> | <img src="icons/docs-32.png" width="14" height="14" alt="Plain blue notebook for the Docs sidebar"> |
| [512 × 512 WebP](icons/docs-512.webp) | [128 × 128 WebP](icons/docs-128.webp) | [32 × 32 transparent PNG](icons/docs-32.png) | [32 × 32 transparent PNG](icons/docs-32.png) |

The small PNG shows a plain notebook with a transparent background. It is sized for high-density displays at the tab and sidebar sizes shown above.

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
