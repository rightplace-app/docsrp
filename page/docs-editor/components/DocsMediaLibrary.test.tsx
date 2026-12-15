// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@rightplace/ui", () => {
  const Box = ({ children, className, ...props }: React.ComponentProps<"div">) => <div className={className} {...props}>{children}</div>;
  const Button = ({ children, ...props }: React.ComponentProps<"button">) => <button type="button" {...props}>{children}</button>;
  const Input = (props: React.ComponentProps<"input">) => <input {...props} />;
  return {
    Modal: Object.assign(Box, { Header: Box, Body: Box, Footer: Box }),
    Button,
    Input,
  };
});

import DocsMediaLibrary from "./DocsMediaLibrary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const assets = [
  { path: "/docs/media/Alpha.png", relativePath: "media/Alpha.png", name: "Alpha.png", bytes: 12 },
  { path: "/docs/media/Beta image.jpg", relativePath: "media/Beta image.jpg", name: "Beta image.jpg", bytes: 34 },
];

describe("Docs media library", () => {
  it("opens with the clicked image selected and keeps its details in a right-side panel", async () => {
    await act(async () => {
      root.render(
        <DocsMediaLibrary
          listAssets={async () => assets}
          previewUrl={(path) => `rpresource://files/t/${path.split("/").pop()}`}
          initialSelectedPath="/docs/media/Beta image.jpg"
          onInsert={vi.fn()}
          describeImage
          onClose={vi.fn()}
        />,
      );
    });

    const selected = container.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!;
    expect(selected.getAttribute("aria-label")).toBe("Select image media/Beta image.jpg");
    const content = container.querySelector(".comp-docs-media-library__content")!;
    const list = content.children[0];
    const details = content.children[1] as HTMLElement;
    expect(list.classList.contains("comp-docs-media-library__list")).toBe(true);
    expect(details.classList.contains("comp-docs-media-library__details")).toBe(true);
    expect(details.querySelector(".comp-docs-media-library__path")?.textContent).toContain("media/Beta image.jpg");
    expect(details.querySelector(".comp-docs-media-library__alt")).toBeTruthy();
  });

  it("shows Replace instead of Insert image when opened from an existing image", async () => {
    await act(async () => {
      root.render(
        <DocsMediaLibrary
          listAssets={async () => assets}
          previewUrl={(path) => path}
          initialSelectedPath="/docs/media/Alpha.png"
          initialAltText="Original"
          replaceImage
          onInsert={vi.fn()}
          describeImage
          onClose={vi.fn()}
        />,
      );
    });
    expect(container.querySelector(".comp-docs-media-library__insert")?.textContent).toBe("Replace");
    expect(container.querySelector<HTMLInputElement>(".comp-docs-media-library__alt")?.value).toBe("Original");
  });

  it("changes the detail panel when another thumbnail is selected", async () => {
    await act(async () => {
      root.render(
        <DocsMediaLibrary
          listAssets={async () => assets}
          previewUrl={(path) => path}
          onInsert={vi.fn()}
          describeImage
          onClose={vi.fn()}
        />,
      );
    });

    const alpha = container.querySelector<HTMLButtonElement>('button[aria-label="Select image media/Alpha.png"]')!;
    await act(async () => { alpha.click(); });
    expect(container.querySelector(".comp-docs-media-library__details .comp-docs-media-library__path")?.textContent)
      .toContain("media/Alpha.png");
  });
});
