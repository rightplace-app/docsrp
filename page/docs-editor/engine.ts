import type {
  AppletCtx,
  PreparedEngineContext,
} from "@rightplace/applet-sdk/v2";
import * as markdownEditor from "@rightplace/markdown-editor";
import HtmlEditorPanel from "./HtmlEditorPanel";
import PdfDocPanel from "./pdf/PdfDocPanel";
import DbmlDocPanel from "./dbml/DbmlDocPanel";
import DocxDocPanel from "./docx/DocxDocPanel";
import ExcelDocPanel from "./excel/ExcelDocPanel";

export interface PreparedDocsUiEngine {
  version: 1;
  markdown: {
    version: 1;
    MarkdownEditor: typeof markdownEditor.MarkdownEditor;
    markdownToHtml: typeof markdownEditor.markdownToHtml;
    htmlToMarkdown: typeof markdownEditor.htmlToMarkdown;
    normalizeHtml: typeof markdownEditor.normalizeHtml;
  };
  renderers: {
    HtmlEditorPanel: typeof HtmlEditorPanel;
    PdfDocPanel: typeof PdfDocPanel;
    DbmlDocPanel: typeof DbmlDocPanel;
    DocxDocPanel: typeof DocxDocPanel;
    ExcelDocPanel: typeof ExcelDocPanel;
  };
}

export interface PrepareDocsUiEngineOptions {
  signal: AbortSignal;
}

type PrepareMarkdownEditorEngine = (options: {
  signal?: AbortSignal;
}) => Promise<PreparedDocsUiEngine["markdown"]>;

const prepareMarkdownEditorEngine = Reflect.get(
  markdownEditor,
  "prepareMarkdownEditorEngine",
) as PrepareMarkdownEditorEngine | undefined;

export function hasDocsUiWarmup(): boolean {
  return typeof prepareMarkdownEditorEngine === "function";
}

export async function prepareDocsUiEngine({
  signal,
}: PrepareDocsUiEngineOptions): Promise<PreparedDocsUiEngine> {
  if (typeof prepareMarkdownEditorEngine !== "function") {
    throw new Error("DOCS_WARMUP_UNAVAILABLE");
  }
  if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");

  const markdown = await prepareMarkdownEditorEngine({ signal });
  if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
  if (
    markdown?.version !== 1 ||
    markdown.MarkdownEditor !== markdownEditor.MarkdownEditor ||
    typeof markdown.markdownToHtml !== "function" ||
    typeof markdown.htmlToMarkdown !== "function" ||
    typeof markdown.normalizeHtml !== "function"
  ) {
    throw new Error("DOCS_WARMUP_INVALID_ENGINE");
  }

  return {
    version: 1,
    markdown,
    renderers: {
      HtmlEditorPanel,
      PdfDocPanel,
      DbmlDocPanel,
      DocxDocPanel,
      ExcelDocPanel,
    },
  };
}

export function getPreparedDocsUiEngine(
  ctx: Pick<AppletCtx, "preparedEngine">,
): PreparedDocsUiEngine | undefined {
  const prepared = ctx.preparedEngine as PreparedEngineContext<PreparedDocsUiEngine> | undefined;
  if (prepared?.version !== 1 || prepared.kind !== "docs-ui-core") return undefined;
  const value = prepared.value;
  if (
    !value ||
    value.version !== 1 ||
    value.markdown?.version !== 1 ||
    value.markdown.MarkdownEditor !== markdownEditor.MarkdownEditor ||
    value.markdown.markdownToHtml !== markdownEditor.markdownToHtml ||
    value.markdown.htmlToMarkdown !== markdownEditor.htmlToMarkdown ||
    value.markdown.normalizeHtml !== markdownEditor.normalizeHtml ||
    value.renderers?.HtmlEditorPanel !== HtmlEditorPanel ||
    value.renderers?.PdfDocPanel !== PdfDocPanel ||
    value.renderers?.DbmlDocPanel !== DbmlDocPanel ||
    value.renderers?.DocxDocPanel !== DocxDocPanel ||
    value.renderers?.ExcelDocPanel !== ExcelDocPanel
  ) {
    return undefined;
  }
  return value;
}
