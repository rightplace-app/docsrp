type StockImageMethodCaller = (
  name: string,
  params: Record<string, unknown>,
) => Promise<unknown>;

/**
 * Fetch a stock image through the Stock Images applet's normalized downloader.
 * It adds a stable image extension for providers such as Unsplash whose URLs
 * do not contain a filename suffix, keeping Canvas asset paths reloadable.
 */
export async function fetchStockImageToTemp(
  callStockImages: StockImageMethodCaller,
  url: string,
): Promise<string> {
  const tempPath = await callStockImages("@wiredwp.com/stock-images.fetchToTemp", { url });
  if (typeof tempPath !== "string" || tempPath.length === 0) {
    throw new Error("Stock image downloader returned no temp path");
  }
  return tempPath;
}
