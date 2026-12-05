import { useEffect, useState } from "react";
import { createCtxStorage, type AppletCtx } from "@rightplace/applet-sdk/v2";

export const MARKDOWN_TEXT_SIZE_KEY = "docs:markdown-text-size";
const TEXT_SIZE_CHANGED = "rp:docs-markdown-text-size-changed";
export const DEFAULT_MARKDOWN_TEXT_SIZE = 120;
export const MIN_MARKDOWN_TEXT_SIZE = 85;
export const MAX_MARKDOWN_TEXT_SIZE = 150;
export const MARKDOWN_TEXT_SIZE_STEP = 5;

function clampSize(value: number) {
  if (!Number.isFinite(value)) return DEFAULT_MARKDOWN_TEXT_SIZE;
  const rounded = Math.round(value / MARKDOWN_TEXT_SIZE_STEP) * MARKDOWN_TEXT_SIZE_STEP;
  return Math.max(MIN_MARKDOWN_TEXT_SIZE, Math.min(MAX_MARKDOWN_TEXT_SIZE, rounded));
}

export function useMarkdownTextSize(ctx: Pick<AppletCtx, "sdk">) {
  const [size, setSize] = useState(DEFAULT_MARKDOWN_TEXT_SIZE);
  useEffect(() => {
    let current = true;
    let updated = false;
    const onChange = (event: Event) => {
      updated = true;
      setSize(clampSize((event as CustomEvent<number>).detail));
    };
    window.addEventListener(TEXT_SIZE_CHANGED, onChange);
    void createCtxStorage(ctx as AppletCtx, {}).get(MARKDOWN_TEXT_SIZE_KEY).then((value) => {
      if (current && !updated) setSize(clampSize(value ? Number(value) : DEFAULT_MARKDOWN_TEXT_SIZE));
    }).catch(() => {});
    return () => {
      current = false;
      window.removeEventListener(TEXT_SIZE_CHANGED, onChange);
    };
  }, [ctx]);
  return size;
}

export async function saveMarkdownTextSize(ctx: Pick<AppletCtx, "sdk">, value: number) {
  const size = clampSize(value);
  await createCtxStorage(ctx as AppletCtx, {}).set(MARKDOWN_TEXT_SIZE_KEY, String(size));
  window.dispatchEvent(new CustomEvent(TEXT_SIZE_CHANGED, { detail: size }));
}
