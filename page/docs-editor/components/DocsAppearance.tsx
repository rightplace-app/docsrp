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
import {
  DATA_BACKGROUND_DARK,
  DATA_BACKGROUND_LIGHT,
  saveDataBackground,
  useDataBackground,
  type DataBackground,
} from "../lib/data-background.js";

export const APPEARANCE_STRINGS = {
  title: "Appearance",
  markdown: "Markdown",
  width: "Content width",
  description: "The width of the formatted note.",
  textSize: "Text size",
  reset: "Reset",
  background: "Data background",
  backgroundDescription: "The background behind an open note or file.",
  backgroundMode: "Light / dark mode",
  backgroundModeHint: "White in light mode, black in dark mode",
  backgroundTheme: "Theme background",
  backgroundThemeHint: "The background colour of the current theme",
} as const;

/** A miniature note on the given background: a title bar and a few text lines. */
function PreviewNote({ background, foreground }: { background: string; foreground: string }) {
  return (
    <div
      className="comp-docs-appearance__preview-note flex h-full flex-1 flex-col gap-1.5 p-3"
      style={{ background, color: foreground }}
      aria-hidden="true"
    >
      <div className="comp-docs-appearance__preview-title h-2 w-1/2 rounded-sm" style={{ background: foreground, opacity: 0.85 }} />
      <div className="comp-docs-appearance__preview-line h-1.5 w-full rounded-sm" style={{ background: foreground, opacity: 0.7 }} />
      <div className="comp-docs-appearance__preview-line h-1.5 w-5/6 rounded-sm" style={{ background: foreground, opacity: 0.7 }} />
      <div className="comp-docs-appearance__preview-line h-1.5 w-2/3 rounded-sm" style={{ background: foreground, opacity: 0.7 }} />
    </div>
  );
}

function BackgroundCard({ value, selected, label, hint, onSelect, children }: {
  value: DataBackground;
  selected: boolean;
  label: string;
  hint: string;
  onSelect: (value: DataBackground) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-value={value}
      onClick={() => onSelect(value)}
      className={`comp-docs-appearance__background-card${selected ? " comp-docs-appearance__background-card--selected" : ""} flex w-44 flex-col overflow-hidden rounded-lg border-2 text-left ${selected ? "border-primary" : "border-border hover:border-foreground/30"}`}
    >
      <div className="comp-docs-appearance__background-preview flex h-20 w-full border-b border-border">{children}</div>
      <div className="comp-docs-appearance__background-text flex flex-col gap-0.5 px-2.5 py-2">
        <span className="comp-docs-appearance__background-label font-medium">{label}</span>
        <span className="comp-docs-appearance__background-hint opacity-70">{hint}</span>
      </div>
    </button>
  );
}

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
  const storedBackground = useDataBackground(ctx);
  const [requestedBackground, setRequestedBackground] = useState<DataBackground | null>(null);
  const background = requestedBackground ?? storedBackground;

  const changeBackground = (value: DataBackground) => {
    setRequestedBackground(value);
    void saveDataBackground(ctx, value).then(
      () => setRequestedBackground((current) => current === value ? null : current),
      (error) => {
        setRequestedBackground((current) => current === value ? null : current);
        console.warn("[docs] saving the data background failed", error);
      },
    );
  };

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
      <SettingsSection title={APPEARANCE_STRINGS.background}>
        <SettingsRow
          className="comp-docs-appearance__row comp-docs-appearance__background flex-wrap"
          label={<Label>{APPEARANCE_STRINGS.background}</Label>}
          description={APPEARANCE_STRINGS.backgroundDescription}
          last
        >
          <div className="comp-docs-appearance__background-options flex flex-wrap gap-3" role="radiogroup" aria-label={APPEARANCE_STRINGS.background}>
            <BackgroundCard
              value="mode"
              selected={background === "mode"}
              label={APPEARANCE_STRINGS.backgroundMode}
              hint={APPEARANCE_STRINGS.backgroundModeHint}
              onSelect={changeBackground}
            >
              <PreviewNote background={DATA_BACKGROUND_LIGHT} foreground="#1f1f1f" />
              <PreviewNote background={DATA_BACKGROUND_DARK} foreground="#e6e6e6" />
            </BackgroundCard>
            <BackgroundCard
              value="theme"
              selected={background === "theme"}
              label={APPEARANCE_STRINGS.backgroundTheme}
              hint={APPEARANCE_STRINGS.backgroundThemeHint}
              onSelect={changeBackground}
            >
              <PreviewNote background="var(--background)" foreground="var(--foreground)" />
            </BackgroundCard>
          </div>
        </SettingsRow>
      </SettingsSection>
    </SettingsPanel>
  );
}
