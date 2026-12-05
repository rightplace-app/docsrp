import { useEffect, useState } from "react";
import { FolderOpen, Image, RefreshCw, Upload } from "lucide-react";
import { Button, Input, Modal } from "@rightplace/ui";
import type { DocsMediaAsset } from "../lib/docs-media.js";
import "./docs-media-library.css";

interface Props {
  listAssets: (signal: AbortSignal) => Promise<DocsMediaAsset[]>;
  previewUrl: (path: string) => string;
  onImport?: () => Promise<boolean>;
  onInsert?: (asset: DocsMediaAsset, alt: string) => Promise<void>;
  describeImage?: boolean;
  onReveal?: (path: string) => Promise<void>;
  onClose: () => void;
}

export default function DocsMediaLibrary({ listAssets, previewUrl, onImport, onInsert, describeImage, onReveal, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [altText, setAltText] = useState("");
  const [assets, setAssets] = useState<DocsMediaAsset[]>([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [operation, setOperation] = useState<"import" | "insert" | "reveal" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const filter = query.trim().toLowerCase();
  const visible = filter ? assets.filter(({ relativePath }) => relativePath.toLowerCase().includes(filter)) : assets;
  const selected = visible.find(({ path }) => path === selectedPath);

  useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setError(null);
    void listAssets(request.signal)
      .then((items) => { if (!request.signal.aborted) setAssets(items); })
      .catch(() => { if (!request.signal.aborted) setError("Could not load images. Refresh to try again."); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [listAssets, revision]);

  const refresh = () => setRevision((value) => value + 1);
  const operate = async (kind: NonNullable<typeof operation>, run: () => Promise<unknown>) => {
    if (operation) return;
    setOperation(kind);
    setError(null);
    try {
      await run();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not complete the image action.");
    } finally {
      setOperation(null);
    }
  };

  return (
    <Modal open onClose={onClose} aria-label="Media library" size="lg" height="min(70dvh, 620px)"
      className="comp-docs-media-library flex flex-col overflow-hidden">
      <Modal.Header className="comp-docs-media-library__header shrink-0">Media library</Modal.Header>
      <Modal.Body className="comp-docs-media-library__body flex min-h-0 flex-1 flex-col">
        <div className="comp-docs-media-library__toolbar flex shrink-0 flex-wrap items-center gap-2">
          <Input className="comp-docs-media-library__search min-w-36 flex-1" aria-label="Search images"
            placeholder="Search images" value={query} onChange={(event) => setQuery(event.target.value)} />
          {onImport && (
            <Button className="comp-docs-media-library__import" type="button" variant="outline" size="sm"
              disabled={operation !== null} onClick={() => void operate("import", async () => {
                if (await onImport()) {
                  setQuery("");
                  refresh();
                }
              })}>
              <Upload size={14} aria-hidden="true" />
              {operation === "import" ? "Adding images…" : "Add images"}
            </Button>
          )}
          <Button className="comp-docs-media-library__refresh" type="button" variant="ghost" size="icon"
            aria-label="Refresh images" title="Refresh images" disabled={loading || operation !== null} onClick={refresh}>
            <RefreshCw size={14} aria-hidden="true" />
          </Button>
        </div>
        {error && <p role="alert" className="comp-docs-media-library__error shrink-0 text-destructive">{error}</p>}
        {loading && <p role="status" className="comp-docs-media-library__status shrink-0 opacity-70">Loading images…</p>}
        {!loading && !error && visible.length === 0 && (
          <p role="status" className="comp-docs-media-library__status shrink-0 opacity-70">
            {filter ? "No images match your search." : "No images in this Docs library."}
          </p>
        )}
        <div className="comp-docs-media-library__list min-h-0 flex-1 overflow-auto" aria-label="Images">
          {visible.map((asset) => (
            <button key={asset.path} type="button" aria-pressed={asset.path === selectedPath}
              aria-label={`Select image ${asset.relativePath}`} title={asset.relativePath}
              className="comp-docs-media-library__asset min-w-0 self-start overflow-hidden rounded-md border border-border/60 text-left hover:bg-foreground/[0.05] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => { setSelectedPath(asset.path); setAltText(""); }}>
              <div className="comp-docs-media-library__thumbnail relative aspect-[3/2]">
                <Image className="comp-docs-media-library__placeholder absolute inset-0 m-auto opacity-70" size={20} aria-hidden="true" />
                <img className="comp-docs-media-library__image relative h-full w-full object-contain" alt=""
                  src={previewUrl(asset.path)} loading="lazy" decoding="async"
                  onError={(event) => { event.currentTarget.style.visibility = "hidden"; }}
                  onLoad={(event) => { event.currentTarget.style.visibility = "visible"; }} />
              </div>
              <div className="comp-docs-media-library__filename truncate px-2 py-1.5">{asset.name}</div>
            </button>
          ))}
        </div>
      </Modal.Body>
      <Modal.Footer className="comp-docs-media-library__footer flex shrink-0 flex-wrap items-end border-t border-border/40 pt-3">
        <div className="comp-docs-media-library__details min-w-56 flex-1">
          {selected && (
            <>
              <p className="comp-docs-media-library__path mb-1 break-all opacity-70">{selected.relativePath}{selected.bytes === undefined ? "" : ` · ${selected.bytes.toLocaleString()} bytes`}</p>
            {describeImage && <Input className="comp-docs-media-library__alt" aria-label="Image description"
              placeholder="Image description (optional)" value={altText} onChange={(event) => setAltText(event.target.value)} />}
            </>
          )}
        </div>
        {onReveal && selected && (
          <Button className="comp-docs-media-library__reveal" type="button" variant="ghost" size="sm"
            disabled={operation !== null} onClick={() => void operate("reveal", () => onReveal(selected.path))}>
            <FolderOpen size={14} aria-hidden="true" /> Show in folder
          </Button>
        )}
        <Button className="comp-docs-media-library__cancel" type="button" variant="outline" size="sm" onClick={onClose}>
          Close
        </Button>
        {onInsert && <Button className="comp-docs-media-library__insert" type="button" size="sm" disabled={!selected || operation !== null}
          onClick={() => selected && void operate("insert", () => onInsert(selected, altText.trim()))}>
          Insert image
        </Button>}
      </Modal.Footer>
    </Modal>
  );
}
