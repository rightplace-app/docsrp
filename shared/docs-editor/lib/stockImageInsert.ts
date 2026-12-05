import type { NormalizedImage } from "@rightplace/stock-images-picker";
import type { EditorImageTarget } from "@rightplace/markdown-editor/src/lib/documentIdentity";

export type StockImageInsertResult = "inserted" | "changed" | "cancelled" | "partial";

/** Complete a stock selection only while its originating document remains current. */
export async function insertStockImage({
  target,
  image,
  isCancelled,
  download,
  fetchToTemp,
  readTemp,
  saveImage,
  attribution,
}: {
  target: EditorImageTarget;
  image: NormalizedImage;
  isCancelled: () => boolean;
  download: (image: NormalizedImage) => Promise<string>;
  fetchToTemp: (url: string) => Promise<string>;
  readTemp: (path: string) => Promise<Blob>;
  saveImage: (blob: Blob, ext: string) => Promise<string>;
  attribution: (image: NormalizedImage) => string;
}): Promise<StockImageInsertResult> {
  const stopped = (): StockImageInsertResult | null => {
    if (isCancelled()) return "cancelled";
    if (!target.isCurrent()) return "changed";
    return null;
  };
  let result = stopped();
  if (result) return result;
  const url = await download(image);
  result = stopped();
  if (result) return result;
  const tempPath = await fetchToTemp(url);
  result = stopped();
  if (result) return result;
  const blob = await readTemp(tempPath);
  result = stopped();
  if (result) return result;
  const rawExt = (image.full.split("?")[0].split(".").pop() ?? "").toLowerCase();
  const ext = /^(png|jpe?g|gif|webp|avif)$/.test(rawExt) ? rawExt : "jpg";
  const assetUrl = await saveImage(blob, ext);
  result = stopped();
  if (result) return result;
  if (!target.editor) return "changed";
  const alt = attribution(image) || image.description;
  return target.editor.chain().focus().setImage({ src: assetUrl, alt }).run() ? "inserted" : "partial";
}
