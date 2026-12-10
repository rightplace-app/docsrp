// Mermaid diagrams in the live Markdown editor. Imported statically: an Applet
// is one bundle (dynamic imports are inlined), and a dynamic import of mermaid
// was tree-shaken to an empty namespace. Colours come from the page's theme
// variables, as in the former editor (@rightplace/markdown-editor
// CodeBlockComponent), so diagrams match light and dark themes.

import mermaidLib from "mermaid";

type MermaidApi = typeof mermaidLib;

let themeKey = "";
let seq = 0;
const cache = new Map<string, { svg?: string; error?: string }>();
const CACHE_MAX = 50;

/** A theme colour as rgb()/rgba(): Mermaid's colour parser reads no oklch() or hsl triple. */
function color(name: string, fallback: string): string {
  const probe = document.createElement("span");
  probe.style.cssText = `position:absolute;visibility:hidden;color:var(${name}, ${fallback})`;
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color || fallback;
  probe.remove();
  return toRgb(resolved) ?? toRgb(fallback) ?? fallback;
}

let canvas: CanvasRenderingContext2D | null | undefined;

function toRgb(value: string): string | null {
  if (canvas === undefined) {
    const el = document.createElement("canvas");
    el.width = el.height = 1;
    canvas = el.getContext("2d", { willReadFrequently: true });
  }
  if (!canvas) return null;
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = "rgba(0, 0, 0, 0)";
  canvas.fillStyle = value;
  canvas.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
  if (a === 0) return null;
  return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

function initialize(mermaid: MermaidApi): string {
  const bg = color("--background", "#ffffff");
  const fg = color("--foreground", "#1a1a1a");
  const primary = color("--primary", "#6366f1");
  const border = color("--border", "#e2e2e2");
  const card = color("--card", bg);
  const key = [bg, fg, primary, border, card].join("|");
  if (key === themeKey) return key;
  cache.clear();
  mermaid.initialize({
    startOnLoad: false,
    theme: "base",
    themeVariables: {
      background: "transparent",
      mainBkg: card,
      nodeBkg: card,
      clusterBkg: "transparent",
      primaryTextColor: fg,
      nodeTextColor: fg,
      textColor: fg,
      titleColor: fg,
      edgeLabelBackground: bg,
      primaryBorderColor: border,
      nodeBorder: border,
      clusterBorder: border,
      lineColor: border,
      primaryColor: card,
      secondaryColor: card,
      tertiaryColor: card,
      noteBkgColor: card,
      noteTextColor: fg,
      noteBorderColor: border,
      actorBkg: card,
      actorTextColor: fg,
      actorBorder: border,
      signalColor: fg,
      labelBoxBkgColor: card,
      labelBoxBorderColor: border,
      labelTextColor: fg,
      loopTextColor: fg,
      activationBorderColor: primary,
      activationBkgColor: card,
      sequenceNumberColor: fg,
    },
    flowchart: { htmlLabels: true, curve: "basis", padding: 16 },
    securityLevel: "strict",
    fontFamily: "inherit",
    fontSize: 13,
    logLevel: "error",
  });
  themeKey = key;
  return key;
}

/** The last rendering of `code` in the current theme, if any (draws without a flash). */
export function cachedDiagram(code: string): { svg?: string; error?: string } | undefined {
  return cache.get(code);
}

/** Renders `code` to SVG; a syntax error resolves to `{ error }`. */
export async function renderDiagram(code: string): Promise<{ svg?: string; error?: string }> {
  const mermaid: MermaidApi = mermaidLib;
  try {
    initialize(mermaid);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to load diagrams" };
  }
  const hit = cache.get(code);
  if (hit) return hit;
  let out: { svg?: string; error?: string };
  const scratch = document.createElement("div");
  scratch.style.cssText = "position:absolute;left:-10000px;top:0;visibility:hidden";
  document.body.appendChild(scratch);
  try {
    const { svg } = await mermaid.render(`rp-docs-mermaid-${++seq}`, code, scratch);
    out = { svg };
  } catch (err) {
    out = { error: err instanceof Error ? err.message : "Failed to render diagram" };
  } finally {
    scratch.remove();
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(code, out);
  return out;
}
