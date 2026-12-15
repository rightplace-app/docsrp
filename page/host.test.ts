import { describe, expect, it } from "vitest";
import { toMarkdownImageSrc } from "@rightplace/markdown-editor";
import { convertFileSrc, loadFileUrls, setDocsCtx } from "./host";

describe("convertFileSrc", () => {
  it("resolves files against the resource folder and keeps a folder's trailing slash single", async () => {
    setDocsCtx({
      sdk: {
        fileUrls: {
          base: async () => ({
            baseUrl: "rpresource://files/abc123/",
            folder: "/Users/me/Projects/Docs",
          }),
        },
      },
    } as never);
    await loadFileUrls();

    expect(convertFileSrc("/Users/me/Projects/Docs")).toBe("rpresource://files/abc123/");
    expect(convertFileSrc("/Users/me/Projects/Docs/")).toBe("rpresource://files/abc123/");
    expect(convertFileSrc("/Users/me/Projects/Docs/media/img one.png")).toBe(
      "rpresource://files/abc123/media/img%20one.png",
    );
    expect(convertFileSrc("/Users/me/Projects/Docs/media/")).toBe("rpresource://files/abc123/media/");
    expect(convertFileSrc("/elsewhere/x.png")).toBe("");
  });

  it("turns a media-library image URL back into a relative Markdown path", async () => {
    const imageUrl = convertFileSrc("/Users/me/Projects/Docs/media/img one.png");
    const folderPrefix = convertFileSrc("/Users/me/Projects/Docs/");
    expect(toMarkdownImageSrc(imageUrl, folderPrefix)).toBe("media/img%20one.png");
  });
});
