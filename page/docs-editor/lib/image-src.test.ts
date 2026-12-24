import { expect, it, vi } from "vitest";

vi.mock("../../host.js", () => ({ convertFileSrc: (path: string) => `file:${path}` }));

import { resolveImageSrc } from "./image-src";

it("loads nothing of this computer beyond the folder for a note of somebody else's Docs", () => {
  const foreign = (src: string) => resolveImageSrc(src, "/p/notes", true);
  for (const src of ["http://localhost:3000/a.png", "https://app.localhost/a.png", "http://127.1/a.png", "http://[::1]/a.png",
    "/Users/x/secret.png", "%2FUsers%2Fx%2Fsecret.png", "../secret.png", "/p/notes/../secret.png"]) {
    expect(foreign(src), src).toBe("");
  }
  expect(foreign("media/a.png")).toBe("file:/p/notes/media/a.png");
  expect(foreign("/p/notes/a.png")).toBe("file:/p/notes/a.png");
  expect(foreign("https://example.com/a.png")).toBe("https://example.com/a.png");
  expect(resolveImageSrc("http://localhost:3000/a.png", "/p/notes", false)).toBe("http://localhost:3000/a.png");
});
