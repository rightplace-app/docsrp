import { describe, expect, it, vi } from "vitest";
import { injectViewerStyles, prepareHtmlPreview, renderHtmlPreview, resolveHtmlPreviewLink, VIEWER_SCROLLBAR_CSS } from "./htmlPreview";
import { previewFileUrls } from "./lib/preview-images";
import { pathJoin, pathSeparator } from "./lib/path-utils";

describe("HTML viewer styles", () => {
  it("injects a visible scrollbar theme before an existing head", () => {
    const result = injectViewerStyles("<html><head></head><body>Doc</body></html>");

    expect(result).toContain('data-rightplace-html-viewer="scrollbar"');
    expect(result.indexOf("data-rightplace-html-viewer")).toBeLessThan(result.indexOf("</head>"));
    expect(result).toContain(VIEWER_SCROLLBAR_CSS);
  });

  it("still styles fragments without a head or body", () => {
    expect(injectViewerStyles("<p>Doc</p>")).toMatch(
      /<p>Doc<\/p><style data-rightplace-html-viewer="scrollbar">/,
    );
  });
});

describe("relative HTML preview links", () => {
  const source = "/library/Docs/guides/index.html";
  const folder = "/library/Docs";

  it.each([
    ["a.html", "/library/Docs/guides/a.html"],
    ["bar/foo.html", "/library/Docs/guides/bar/foo.html"],
    ["../other%20guide.HTM?view=full#summary", "/library/Docs/other guide.HTM"],
  ])("opens %s from the current document's folder", (href, target) => {
    expect(resolveHtmlPreviewLink(href, source, folder)).toBe(target);
  });

  it.each([
    "#heading",
    "picture.png",
    "https://example.test/a.html",
    "//example.test/a.html",
    "/library/Docs/a.html",
    "../../outside.html",
    "%2e%2e/%2E%2E/outside.html",
    "../..%20/outside.html",
    "sub%2Fescape/a.html",
    "sub%5Cescape/a.html",
    "broken%escape.html",
  ])("declines %s as a local preview target", (href) => {
    expect(resolveHtmlPreviewLink(href, source, folder)).toBeNull();
  });
});


it("reads local JS and CSS without crossing the resource or requesting app routes", async () => {
  const base = pathSeparator === "/" ? "/docs" : "C:\\docs";
  const page = pathJoin(base, "site", "index.html");
  const read = vi.fn(async (path: string) => {
    if (path.endsWith("missing.js")) throw new Error("missing file");
    return path.endsWith(".js") ? 'window.marker = "</script><script>literal";' : "body { color: red; }";
  });
  const file = await prepareHtmlPreview(
    '<!doctype html><html lang="ko"><head><link rel="stylesheet" href="../main.css"></head>'
      + '<body><script defer src="./asset.js?v=1"></script><script async src="asset.js"></script>'
      + '<script src="missing.js"></script><script src="../../outside.js"></script>'
      + '<script src="/app.js"></script><script>window.inline = true;</script>'
      + '<a href="next.html">Next</a></body></html>',
    page, base, read,
  );
  expect(read.mock.calls.flat()).toEqual([
    pathJoin(base, "main.css"), pathJoin(base, "site", "asset.js"), pathJoin(base, "site", "missing.js"),
  ]);
  expect(file.html).toMatch(/^<!DOCTYPE html><html lang="ko">/);
  expect(file.html).toContain('href="next.html"');
  expect(file.html).not.toMatch(/outside\.js|missing\.js|src="\/app\.js"/);
  expect(file.missing).toBe(true);

  const shell = renderHtmlPreview(file.html, file.assets);
  expect(shell.match(/<\/script>/g)).toHaveLength(1);
  const write = vi.fn();
  const createObjectURL = vi.fn().mockReturnValueOnce("blob:null/one").mockReturnValueOnce("blob:null/two");
  const source = shell.slice(shell.indexOf("<script>") + 8, shell.lastIndexOf("</script>"));
  new Function("document", "URL", "setTimeout", source)(
    { open: vi.fn(), write, close: vi.fn() }, { createObjectURL }, (run: () => void) => run(),
  );
  expect(write.mock.calls[0]?.[0]).toContain('data:text/css;charset=utf-8,body');
  expect(write.mock.calls[0]?.[0]).toContain('defer="" src="blob:null/one"');
  expect(write.mock.calls[0]?.[0]).toContain('async="" src="blob:null/two"');
  expect(write.mock.calls[0]?.[0]).toContain("<script>window.inline = true;</script>");
  expect(createObjectURL).toHaveBeenCalledTimes(2);
});

describe("HTML project images", () => {
  const base = pathSeparator === "/" ? "/docs" : "C:\\docs";
  const page = pathJoin(base, "site", "pages", "index.html");
  const urlOf = (path: string) => "asset://localhost/" + encodeURIComponent(path);
  const fileUrl = async (path: string) => urlOf(path);
  const target = urlOf(pathJoin(base, "site", "media", "my logo.webp"));

  it("maps image candidates and CSS from their own files, keeping inline and remote images", async () => {
    const read = vi.fn(async () => '/* url(ignore.png) */ .a{background:url("../media/my logo.webp")}');
    const preview = await prepareHtmlPreview(
      '<link rel="stylesheet" href="../css/main.css"><style>.b{background:url(../media/my%20logo.webp)}</style>' +
      '<picture><source srcset="data:image/png;base64,AA== 1x, ../media/my%20logo.webp 2x">' +
      '<img src="../media/my%20logo.webp?v=1" srcset="./a.jpg 1x, ./b.png 2x"></picture>' +
      '<div style="background:url(./icon.svg#star)"></div><img src="https://example.org/test.jpg">' +
      '<img src="data:image/webp;base64,AA=="><a href="next.html">next</a>', page, base, read, fileUrl);
    expect(read).toHaveBeenCalledWith(pathJoin(base, "site", "css", "main.css"));
    expect(preview.assets[0].source).toContain('url("' + target + '")');
    expect(preview.assets[0].source).toContain("/* url(ignore.png) */");
    expect(preview.html).toContain('src="' + target + '"');
    expect(preview.html).toContain('url("' + target + '")');
    expect(preview.html).toContain("data:image/png;base64,AA== 1x, " + target + " 2x");
    expect(preview.html).toContain(urlOf(pathJoin(base, "site", "pages", "icon.svg")) + "#star");
    expect(preview.html).toContain(urlOf(pathJoin(base, "site", "pages", "a.jpg")) + " 1x");
    expect(preview.html).toContain('src="https://example.org/test.jpg"');
    expect(preview.html).toContain('src="data:image/webp;base64,AA=="');
    expect(preview.html).toContain('href="next.html"');
  });

  it("never makes a file URL outside the resource or for a non-image", async () => {
    const url = vi.fn(fileUrl);
    const preview = await prepareHtmlPreview(
      '<img src="../../../escape.png"><img src="/private/a.png"><img src="broken%.jpg">' +
      '<img srcset="../../../out.webp 1x, note.md 2x"><style>b{background:url(../../../x.svg)}</style>' +
      '<p>Still readable</p>', page, base, vi.fn(), url);
    expect(url).not.toHaveBeenCalled();
    expect(preview.html).not.toContain("escape.png");
    expect(preview.html).toContain("Still readable");
  });
});

it("hands each local picture to the preview as data, read once, and reports one that cannot be read", async () => {
  const base = pathSeparator === "/" ? "/docs" : "C:\\docs";
  const page = pathJoin(base, "index.html");
  const read = vi.fn(async (path: string) => {
    if (path.endsWith("gone.png")) throw new Error("missing file");
    return "data:image/png;base64,QUJD";
  });
  const preview = await prepareHtmlPreview(
    '<img src="red.png"><img src="./red.png?v=2"><img src="gone.png"><p style="background:url(red.png)">x</p>',
    page, base, vi.fn(), read,
  );
  expect(read.mock.calls.flat().sort()).toEqual([pathJoin(base, "gone.png"), pathJoin(base, "red.png")]);
  expect(preview.html.match(/src="data:image\/png;base64,QUJD"/g)).toHaveLength(2);
  expect(preview.html.split("data:image/png;base64,QUJD")).toHaveLength(4);
  expect(preview.html).toContain('src="data:,"');
  expect(preview.html).not.toContain("__rp_docs_asset_");
  expect(preview.missing).toBe(true);
});


it("refreshes a replaced image on reopen and shares one URL within the same view", () => {
  const convert = (path: string) => "asset://localhost/" + encodeURIComponent(path);
  const first = previewFileUrls(convert);
  expect(first("/docs/logo.webp")).toBe(first("/docs/logo.webp"));
  expect(first("/docs/logo.webp")).not.toBe(previewFileUrls(convert)("/docs/logo.webp"));
});
