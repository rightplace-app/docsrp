// Raw markdown imports (prompt templates, etc.) — Vite `?raw` suffix.
declare module "*.md?raw" {
  const content: string
  export default content
}
