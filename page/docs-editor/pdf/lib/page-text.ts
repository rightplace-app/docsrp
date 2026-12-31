// The text of a PDF page. pdf.js 6 reads its own stream with `for await` in `getTextContent`, which the WebKit of
// macOS does not have, so that it always failed there: no text could be selected or found. A reader does the same.
import type { PDFPageProxy } from "pdfjs-dist";

type TextContent = Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;

export async function pageText(page: Pick<PDFPageProxy, "streamTextContent">): Promise<TextContent> {
  const content: TextContent = { items: [], styles: Object.create(null), lang: null };
  const reader = (page.streamTextContent() as ReadableStream<TextContent>).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return content;
    content.lang ??= value.lang;
    Object.assign(content.styles, value.styles);
    content.items.push(...value.items);
  }
}
