// Read-only docs portal-end: rendered by rightplace-portal/studio for a "docs"
// resource. Two modes:
//   - content prop supplied (studio host already has it) -> single read-only doc.
//   - no content (portal) -> doc-list column + scrollable reading area, fetching
//     the file list + each file from the host API (-> studio-api -> cloud).
// Plain React + fetch — no applet ctx, host bridges, @tauri-apps/*, or host @/*.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { marked } from "marked";

interface Props {
  resourceId: string;
  slug?: string;
  /** When provided, render this markdown directly (single-doc mode, no list). */
  content?: string;
  /** Build the URL that serves an inline doc asset (image) by its doc-folder-
   * relative path. Defaults to the rightplace-portal route; the studio host passes
   * its own (/api/studio/resources/:id/asset) so images render there too. */
  assetUrl?: (path: string) => string;
}
interface DocFile {
  relativePath: string;
  size: number;
  mtime: string;
}

const CSS = `
.page-docs-portal { display: flex; height: 100%; min-height: 0; }
.page-docs-portal__list { width: 15rem; flex-shrink: 0; overflow-y: auto; border-right: 1px solid rgba(127,127,127,0.2); padding: 0.5rem; }
.page-docs-portal__list-title { padding: 0.25rem 0.6rem 0.5rem; opacity: 0.6; }
.page-docs-portal__item { display: block; width: 100%; text-align: left; padding: 0.4rem 0.6rem; border-radius: 6px; border: 0; background: transparent; color: inherit; cursor: pointer; line-height: 1.4; }
.page-docs-portal__item:hover { background: rgba(127,127,127,0.1); }
.page-docs-portal__item--active { background: rgba(127,127,127,0.16); font-weight: 600; }
.page-docs-portal__reading { flex: 1; min-width: 0; overflow-y: auto; }
.page-docs-portal__article { max-width: 48rem; margin: 0 auto; padding: 1.5rem 1.5rem 4rem; line-height: 1.7; }
.page-docs-portal__article > :first-child { margin-top: 0; }
.page-docs-portal__article h1 { font-size: 1.9em; }
.page-docs-portal__article h2 { font-size: 1.5em; }
.page-docs-portal__article h3 { font-size: 1.25em; }
.page-docs-portal__article h1,.page-docs-portal__article h2,.page-docs-portal__article h3,.page-docs-portal__article h4 { font-weight: 600; line-height: 1.25; margin: 1.6em 0 0.6em; }
.page-docs-portal__article p,.page-docs-portal__article ul,.page-docs-portal__article ol,.page-docs-portal__article blockquote,.page-docs-portal__article pre,.page-docs-portal__article table { margin: 0 0 1em; }
.page-docs-portal__article a { color: #2563eb; text-decoration: underline; }
.page-docs-portal__article code { background: rgba(127,127,127,0.15); padding: 0.15em 0.35em; border-radius: 4px; }
.page-docs-portal__article pre { background: rgba(127,127,127,0.12); padding: 1em; border-radius: 8px; overflow: auto; }
.page-docs-portal__article pre code { background: none; padding: 0; }
.page-docs-portal__article blockquote { border-left: 3px solid rgba(127,127,127,0.4); padding-left: 1em; opacity: 0.85; }
.page-docs-portal__article img { max-width: 100%; height: auto; }
.page-docs-portal__article table { border-collapse: collapse; }
.page-docs-portal__article th,.page-docs-portal__article td { border: 1px solid rgba(127,127,127,0.3); padding: 0.4em 0.7em; }
.page-docs-portal__state { padding: 2rem; opacity: 0.7; }
`;

function docName(relativePath: string): string {
  const base = relativePath.split("/").pop() ?? relativePath;
  return base.replace(/\.(md|markdown)$/i, "");
}

function renderMarkdown(md: string): string {
  return marked.parse(md, { async: false }) as string;
}

/** Collapse `.`/`..` segments; drops leading `..` rather than climbing past root
 * (the host guard rejects out-of-folder paths anyway, this just keeps it tidy). */
function normalizeRel(p: string): string {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

/** Point inline <img> at the host's binary asset route. Mirrors the desktop docs
 * editor's resolveImageSrc: http(s)/data srcs pass through; everything else is a
 * DOC-FOLDER-RELATIVE path (exactly as authored, e.g. `media/foo.png` — the desktop
 * stores image src relative to the doc's folder, NOT the .md file's dir), so we just
 * normalize it and hand it to assetUrl(). The host route prepends the doc folder and
 * scopes the read to it. */
function rewriteImageSrcs(html: string, assetUrl: (path: string) => string): string {
  return html.replace(/(<img[^>]+src=")([^"]+)(")/g, (_m, pre, src, post) => {
    if (/^(https?:|data:)/i.test(src)) return `${pre}${src}${post}`;
    let rel = src;
    try {
      rel = decodeURIComponent(src);
    } catch {
      /* keep the raw value if it isn't valid percent-encoding */
    }
    const resolved = normalizeRel(rel.replace(/^\/+/, ""));
    return `${pre}${assetUrl(resolved)}${post}`;
  });
}

/** Studio mode: content already loaded by the host. Scroll comes from the host wrapper. */
function SingleDoc({ content, resolveAsset }: { content: string; resolveAsset: (path: string) => string }) {
  if (!content.trim()) return <div className="page-docs-portal__state">There’s nothing here yet.</div>;
  return (
    <>
      <style>{CSS}</style>
      <article
        className="page-docs-portal__article"
        dangerouslySetInnerHTML={{ __html: rewriteImageSrcs(renderMarkdown(content), resolveAsset) }}
      />
    </>
  );
}

/** Portal mode: doc-list column + scrollable reading area. */
function MultiDoc({ resourceId, resolveAsset }: { resourceId: string; resolveAsset: (path: string) => string }) {
  const [files, setFiles] = useState<DocFile[] | null>(null);
  const [selected, setSelected] = useState<string>("");
  const [body, setBody] = useState<string>("");
  const [bodyLoading, setBodyLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pick the doc that opens by default: index.md if present, else the first.
  const primary = useMemo(() => {
    if (!files || files.length === 0) return "";
    const idx = files.find((f) => /(^|\/)index\.md$/i.test(f.relativePath));
    return (idx ?? files[0]).relativePath;
  }, [files]);

  // Load the file list once.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/portal/resource/${encodeURIComponent(resourceId)}/files`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`Could not load docs (${r.status}).`);
        return (await r.json()) as { files: DocFile[] };
      })
      .then((d) => {
        if (!cancelled) setFiles(d.files ?? []);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setFiles([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [resourceId]);

  // Default-select the primary doc once the list arrives.
  useEffect(() => {
    if (primary && !selected) setSelected(primary);
  }, [primary, selected]);

  // Load the selected doc's content.
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setBodyLoading(true);
    setError(null);
    fetch(`/api/portal/resource/${encodeURIComponent(resourceId)}/file?path=${encodeURIComponent(selected)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`Could not load this doc (${r.status}).`);
        return (await r.json()) as { content: string };
      })
      .then((d) => {
        if (!cancelled) setBody(d.content ?? "");
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setBodyLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [resourceId, selected]);

  const select = useCallback((p: string) => setSelected(p), []);

  let reading: ReactNode;
  if (bodyLoading) reading = <div className="page-docs-portal__state">Loading…</div>;
  else if (error) reading = <div className="page-docs-portal__state">{error}</div>;
  else if (!body.trim()) reading = <div className="page-docs-portal__state">There’s nothing here yet.</div>;
  else
    reading = (
      <article
        className="page-docs-portal__article"
        dangerouslySetInnerHTML={{ __html: rewriteImageSrcs(renderMarkdown(body), resolveAsset) }}
      />
    );

  if (!files) {
    return (
      <>
        <style>{CSS}</style>
        <div className="page-docs-portal__state">Loading docs…</div>
      </>
    );
  }
  if (files.length === 0) {
    return (
      <>
        <style>{CSS}</style>
        <div className="page-docs-portal__state">There’s nothing here yet.</div>
      </>
    );
  }

  return (
    <>
      <style>{CSS}</style>
      <div className="page-docs-portal">
        <nav className="page-docs-portal__list">
          <div className="page-docs-portal__list-title">Docs</div>
          {files.map((f) => (
            <button
              key={f.relativePath}
              type="button"
              onClick={() => select(f.relativePath)}
              className={
                "page-docs-portal__item" +
                (selected === f.relativePath ? " page-docs-portal__item--active" : "")
              }
            >
              {docName(f.relativePath)}
            </button>
          ))}
        </nav>
        <div className="page-docs-portal__reading">{reading}</div>
      </div>
    </>
  );
}

export default function DocsPortalView({ resourceId, content, assetUrl }: Props) {
  // Default to the rightplace-portal asset route; the studio host overrides via the
  // assetUrl prop so embedded images resolve through its own (/api/studio/...) proxy.
  const resolveAsset =
    assetUrl ??
    ((path: string) =>
      `/api/portal/resource/${encodeURIComponent(resourceId)}/asset?path=${encodeURIComponent(path)}`);
  return content !== undefined ? (
    <SingleDoc content={content} resolveAsset={resolveAsset} />
  ) : (
    <MultiDoc resourceId={resourceId} resolveAsset={resolveAsset} />
  );
}
