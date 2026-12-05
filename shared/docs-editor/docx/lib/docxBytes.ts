// shared/docs-editor/docx/lib/docxBytes.ts
//
// base64 <-> bytes for the webview side, plus container sniffing so the panel
// can show a useful message for a legacy .doc instead of a parse failure.

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** "zip" = plausible docx · "cfb" = legacy .doc / password-protected · "unknown" */
export function sniffMagic(bytes: Uint8Array): "zip" | "cfb" | "unknown" {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
  ) {
    return "zip";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0
  ) {
    return "cfb";
  }
  return "unknown";
}
