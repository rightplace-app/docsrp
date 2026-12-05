import { useEffect, useRef, useState } from "react";
import { Button, Label, SettingsPanel, SettingsRow, SettingsSection } from "@rightplace/ui";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import {
  CONTENT_WIDTH_STEP_EM,
  DEFAULT_CONTENT_WIDTH_EM,
  MAX_CONTENT_WIDTH_EM,
  MIN_CONTENT_WIDTH_EM,
  loadContentWidth,
  saveContentWidth,
} from "../lib/content-width.js";
import {
  DEFAULT_MARKDOWN_TEXT_SIZE,
  MARKDOWN_TEXT_SIZE_STEP,
  MAX_MARKDOWN_TEXT_SIZE,
  MIN_MARKDOWN_TEXT_SIZE,
  saveMarkdownTextSize,
  useMarkdownTextSize,
} from "../lib/markdown-text-size.js";

export const APPEARANCE_STRINGS = {
  title: "Appearance",
  markdown: "Markdown",
  width: "Content width",
  description: "The width of the formatted note.",
  textSize: "Text size",
  reset: "Reset",
} as const;

function AppearanceSlider({ id, label, value, unit, min, max, step, defaultValue, onChange, description, last }: {
  id: string;
  label: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  onChange: (value: number) => void;
  description?: string;
  last?: boolean;
}) {
  return (
    <SettingsRow
      className="comp-docs-appearance__row flex-wrap"
      label={<Label htmlFor={id}>{label}</Label>}
      description={description}
      last={last}
    >
      <span className="comp-docs-appearance__value min-w-10 text-right tabular-nums opacity-70">{value}{unit}</span>
      <input
        id={id}
        className="comp-docs-appearance__slider min-w-0 w-28"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
      <Button
        className="comp-docs-appearance__reset shrink-0"
        variant="ghost"
        size="sm"
        disabled={value === defaultValue}
        onClick={() => onChange(defaultValue)}
        aria-label={`${APPEARANCE_STRINGS.reset} ${label.toLowerCase()}`}
      >
        {APPEARANCE_STRINGS.reset}
      </Button>
    </SettingsRow>
  );
}

export default function DocsAppearance({ ctx }: { ctx: Pick<AppletCtx, "sdk"> }) {
  const [width, setWidth] = useState(DEFAULT_CONTENT_WIDTH_EM);
  const textSize = useMarkdownTextSize(ctx);
  const [requestedSize, setRequestedSize] = useState<number | null>(null);
  const writeSize = useRef(Promise.resolve());

  useEffect(() => {
    let live = true;
    void loadContentWidth(ctx).then((value) => live && setWidth(value));
    return () => { live = false; };
  }, [ctx]);

  const changeTextSize = (value: number) => {
    setRequestedSize(value);
    writeSize.current = writeSize.current.then(() => saveMarkdownTextSize(ctx, value)).then(
      () => setRequestedSize((current) => current === value ? null : current),
      (error) => {
        setRequestedSize((current) => current === value ? null : current);
        console.warn("[docs] saving the Markdown text size failed", error);
      },
    );
  };

  return (
    <SettingsPanel className="comp-docs-appearance" title={APPEARANCE_STRINGS.title}>
      <SettingsSection title={APPEARANCE_STRINGS.markdown}>
        <AppearanceSlider
          id="docs-content-width"
          label={APPEARANCE_STRINGS.width}
          description={APPEARANCE_STRINGS.description}
          value={width}
          unit="em"
          min={MIN_CONTENT_WIDTH_EM}
          max={MAX_CONTENT_WIDTH_EM}
          step={CONTENT_WIDTH_STEP_EM}
          defaultValue={DEFAULT_CONTENT_WIDTH_EM}
          onChange={(value) => {
            setWidth(value);
            void saveContentWidth(ctx, value).catch((error) => console.warn("[docs] saving the content width failed", error));
          }}
        />
        <AppearanceSlider
          id="docs-markdown-text-size"
          label={APPEARANCE_STRINGS.textSize}
          value={requestedSize ?? textSize}
          unit="%"
          min={MIN_MARKDOWN_TEXT_SIZE}
          max={MAX_MARKDOWN_TEXT_SIZE}
          step={MARKDOWN_TEXT_SIZE_STEP}
          defaultValue={DEFAULT_MARKDOWN_TEXT_SIZE}
          onChange={changeTextSize}
          last
        />
      </SettingsSection>
    </SettingsPanel>
  );
}
