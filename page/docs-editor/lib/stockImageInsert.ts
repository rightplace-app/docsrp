import type { NormalizedImage } from "@rightplace/stock-images-picker";
import type { LiveEditorImageTarget as EditorImageTarget } from "@rightplace/markdown-editor";

export type StockImageInsertResult = "inserted" | "changed" | "cancelled" | "partial";

/** Complete a stock selection only while its originating document remains current. */
export async function insertStockImage({
  target,
  image,
  isCancelled,
  download,
  fetchToTemp,
  importImage,
  attribution,
}: {
  target: EditorImageTarget;
  image: NormalizedImage;
  isCancelled: () => boolean;
  download: (image: NormalizedImage) => Promise<string>;
  fetchToTemp: (url: string) => Promise<string>;
  /** Copies the temp file into the Docs media folder and returns the URL the page shows it by. */
  importImage: (path: string) => Promise<string>;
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
  const assetUrl = await importImage(tempPath);
  result = stopped();
  if (result) return result;
  if (!target.editor) return "changed";
  const alt = attribution(image) || image.description;
  return target.editor.insertImage(assetUrl, alt) ? "inserted" : "partial";
}
