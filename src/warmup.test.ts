// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

const services = vi.hoisted(() => ({
  MarkdownEditor: () => null,
  markdownToHtml: vi.fn(),
  htmlToMarkdown: vi.fn(),
  normalizeHtml: vi.fn(),
  HtmlEditorPanel: () => null,
  PdfDocPanel: () => null,
  DbmlDocPanel: () => null,
  DocxDocPanel: () => null,
  ExcelDocPanel: () => null,
}));

vi.mock("@rightplace/markdown-editor", () => ({
  MarkdownEditor: services.MarkdownEditor,
  markdownToHtml: services.markdownToHtml,
  htmlToMarkdown: services.htmlToMarkdown,
  normalizeHtml: services.normalizeHtml,
  prepareMarkdownEditorEngine: async () => ({
    version: 1,
    MarkdownEditor: services.MarkdownEditor,
    markdownToHtml: services.markdownToHtml,
    htmlToMarkdown: services.htmlToMarkdown,
    normalizeHtml: services.normalizeHtml,
  }),
}));
vi.mock("@shared/docs-editor/HtmlEditorPanel", () => ({ default: services.HtmlEditorPanel }));
vi.mock("@shared/docs-editor/pdf/PdfDocPanel", () => ({ default: services.PdfDocPanel }));
vi.mock("@shared/docs-editor/dbml/DbmlDocPanel", () => ({ default: services.DbmlDocPanel }));
vi.mock("@shared/docs-editor/docx/DocxDocPanel", () => ({ default: services.DocxDocPanel }));
vi.mock("@shared/docs-editor/excel/ExcelDocPanel", () => ({ default: services.ExcelDocPanel }));

import { getPreparedDocsUiEngine, hasDocsUiWarmup } from "@shared/docs-editor/engine";
import { warmup } from "./warmup";

describe("Docs Applet UI warmup", () => {
  it("prepares shared renderer services and admits only the matching engine", async () => {
    expect(hasDocsUiWarmup()).toBe(true);
    expect(warmup).toMatchObject({ version: 1, kind: "docs-ui-core" });

    const prepared = await warmup!.prepare({ signal: new AbortController().signal });
    expect(prepared.value.version).toBe(1);
    expect(prepared.value.markdown.MarkdownEditor).toBeDefined();
    expect(prepared.value.renderers).toMatchObject({
      HtmlEditorPanel: expect.any(Function),
      PdfDocPanel: expect.any(Function),
      DbmlDocPanel: expect.any(Function),
      DocxDocPanel: expect.any(Function),
      ExcelDocPanel: expect.any(Function),
    });
    expect(getPreparedDocsUiEngine({
      preparedEngine: { version: 1, kind: "docs-ui-core", value: prepared.value },
    })).toBe(prepared.value);
    expect(getPreparedDocsUiEngine({
      preparedEngine: { version: 1, kind: "spreadsheet-ui-core", value: prepared.value },
    })).toBeUndefined();
  });

  it("rejects cancelled preparation without publishing an engine", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(warmup!.prepare({ signal: controller.signal })).rejects.toThrow("cancelled");
  });
});
