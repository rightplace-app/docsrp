// Shared docs-editor types kept outside DocsEditorPanel.tsx so atoms
// (and any future hooks) can import them without dragging in the panel.

export interface GraphCameraInfo {
  x: number;
  y: number;
  z: number;
  zoom: number;
}
