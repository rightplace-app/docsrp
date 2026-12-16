// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@rightplace/ui", () => {
  const Box = ({ children, className, maxWidth: _maxWidth, ...props }: React.ComponentProps<"div"> & { maxWidth?: number }) => <div className={className} {...props}>{children}</div>;
  const Button = ({ children, ...props }: React.ComponentProps<"button">) => <button type="button" {...props}>{children}</button>;
  const Input = (props: React.ComponentProps<"input">) => <input {...props} />;
  const Label = ({ children, ...props }: React.ComponentProps<"label">) => <label {...props}>{children}</label>;
  return {
    Modal: Object.assign(Box, { Header: Box, Body: Box, Footer: Box }),
    Button,
    Input,
    Label,
  };
});

import LinkUrlDialog from "./LinkUrlDialog";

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

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("LinkUrlDialog", () => {
  it("normalizes the entered address and confirms it", async () => {
    const onConfirm = vi.fn();
    await act(async () => {
      root.render(<LinkUrlDialog text="Docs" onConfirm={onConfirm} onClose={vi.fn()} />);
    });
    const input = container.querySelector<HTMLInputElement>(".comp-docs-link-url-modal__input")!;
    const submit = container.querySelector<HTMLButtonElement>(".comp-docs-link-url-modal__submit")!;
    expect(submit.disabled).toBe(true);
    expect(container.querySelector(".comp-docs-link-url-modal__error")).toBeNull();
    await act(async () => { setInputValue(input, "example.com/docs"); });
    expect(submit.disabled).toBe(false);
    expect(container.querySelector(".comp-docs-link-url-modal__error")).toBeNull();
    await act(async () => { submit.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("refuses an address that is not a web link only when submitted", async () => {
    const onConfirm = vi.fn();
    await act(async () => {
      root.render(<LinkUrlDialog text="Docs" onConfirm={onConfirm} onClose={vi.fn()} />);
    });
    const input = container.querySelector<HTMLInputElement>(".comp-docs-link-url-modal__input")!;
    const submit = container.querySelector<HTMLButtonElement>(".comp-docs-link-url-modal__submit")!;
    await act(async () => { setInputValue(input, "javascript:alert(1)"); });
    expect(container.querySelector(".comp-docs-link-url-modal__error")).toBeNull();
    await act(async () => { submit.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(container.querySelector(".comp-docs-link-url-modal__error")?.textContent).toContain("valid");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("prefills the current address of an existing link", async () => {
    await act(async () => {
      root.render(<LinkUrlDialog text="Docs" initialUrl="https://old.example" onConfirm={vi.fn()} onClose={vi.fn()} />);
    });
    expect(container.querySelector<HTMLInputElement>(".comp-docs-link-url-modal__input")?.value).toBe("https://old.example");
  });
});
