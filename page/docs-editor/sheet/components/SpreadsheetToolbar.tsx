// Toolbar extracted from SpreadsheetPage.tsx. Owns its own popover open/close
// state and the outside-click dismissal effect; styling/format/border/save
// handlers come in via props. Border style/width/color atoms are read directly
// (toolbar renders inside SpreadsheetViewProviderShell so the scoped store is
// available via plain useAtom).

import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Plus,
  Undo2,
  Redo2,
  Download,
  Upload,
  Rows3,
  Columns3,
  X,
  ChevronDown,
  ChevronRight,
  Bold,
  Italic,
  Strikethrough,
  Type,
  PaintBucket,
  Check,
  Calendar,
  Save,
} from "lucide-react";
import { Button, ColorPresetPicker } from "@rightplace/ui";
import { useAtom } from "jotai";
import {
  borderStyleAtom,
  borderWidthAtom,
  borderColorAtom,
} from "../state/atoms.js";
import type { CellStyle, NumberFormat } from "../lib/use-spreadsheet.js";
import { DATE_FORMAT_PRESETS, DATETIME_FORMAT_PRESETS } from "../lib/formatPresets.js";
import { useReadOnly } from "../../lib/read-only.js";

// ── Color palette (Google Sheets-style) ──────────────────────────────────

export const COLOR_PALETTE = [
  "#000000",
  "#434343",
  "#666666",
  "#999999",
  "#b7b7b7",
  "#cccccc",
  "#d9d9d9",
  "#efefef",
  "#f3f3f3",
  "#ffffff",
  "#980000",
  "#ff0000",
  "#ff9900",
  "#ffff00",
  "#00ff00",
  "#00ffff",
  "#4a86e8",
  "#0000ff",
  "#9900ff",
  "#ff00ff",
  "#e6b8af",
  "#f4cccc",
  "#fce5cd",
  "#fff2cc",
  "#d9ead3",
  "#d0e0e3",
  "#c9daf8",
  "#cfe2f3",
  "#d9d2e9",
  "#ead1dc",
  "#dd7e6b",
  "#ea9999",
  "#f9cb9c",
  "#ffe599",
  "#b6d7a8",
  "#a2c4c9",
  "#a4c2f4",
  "#9fc5e8",
  "#b4a7d6",
  "#d5a6bd",
  "#cc4125",
  "#e06666",
  "#f6b26b",
  "#ffd966",
  "#93c47d",
  "#76a5af",
  "#6d9eeb",
  "#6fa8dc",
  "#8e7cc3",
  "#c27ba0",
  "#a61c00",
  "#cc0000",
  "#e69138",
  "#f1c232",
  "#6aa84f",
  "#45818e",
  "#3c78d8",
  "#3d85c6",
  "#674ea7",
  "#a64d79",
];

// ── Border preset type ────────────────────────────────────────────────────

export type BorderPreset =
  | "all"
  | "outer"
  | "inner"
  | "none"
  | "top"
  | "bottom"
  | "left"
  | "right";

// ── Border icons (16x16 inline SVGs) ─────────────────────────────────────

function BorderAllIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
    >
      <rect x="1.5" y="1.5" width="13" height="13" />
      <line x1="8" y1="1.5" x2="8" y2="14.5" />
      <line x1="1.5" y1="8" x2="14.5" y2="8" />
    </svg>
  );
}

function BorderOuterIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
    >
      <rect x="1.5" y="1.5" width="13" height="13" />
    </svg>
  );
}

function BorderInnerIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
    >
      <rect
        x="1.5"
        y="1.5"
        width="13"
        height="13"
        strokeWidth="0.5"
        strokeDasharray="2 1"
        opacity="0.3"
      />
      <line x1="8" y1="1.5" x2="8" y2="14.5" strokeWidth="1.2" />
      <line x1="1.5" y1="8" x2="14.5" y2="8" strokeWidth="1.2" />
    </svg>
  );
}

function BorderClearIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="0.8"
      strokeDasharray="2 2"
      opacity="0.5"
    >
      <rect x="1.5" y="1.5" width="13" height="13" />
    </svg>
  );
}

function BorderTopIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
    >
      <rect
        x="1.5"
        y="1.5"
        width="13"
        height="13"
        strokeWidth="0.5"
        strokeDasharray="2 1"
        opacity="0.3"
      />
      <line x1="1.5" y1="1.5" x2="14.5" y2="1.5" strokeWidth="2" />
    </svg>
  );
}

function BorderBottomIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
    >
      <rect
        x="1.5"
        y="1.5"
        width="13"
        height="13"
        strokeWidth="0.5"
        strokeDasharray="2 1"
        opacity="0.3"
      />
      <line x1="1.5" y1="14.5" x2="14.5" y2="14.5" strokeWidth="2" />
    </svg>
  );
}

function BorderLeftIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
    >
      <rect
        x="1.5"
        y="1.5"
        width="13"
        height="13"
        strokeWidth="0.5"
        strokeDasharray="2 1"
        opacity="0.3"
      />
      <line x1="1.5" y1="1.5" x2="1.5" y2="14.5" strokeWidth="2" />
    </svg>
  );
}

function BorderRightIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
    >
      <rect
        x="1.5"
        y="1.5"
        width="13"
        height="13"
        strokeWidth="0.5"
        strokeDasharray="2 1"
        opacity="0.3"
      />
      <line x1="14.5" y1="1.5" x2="14.5" y2="14.5" strokeWidth="2" />
    </svg>
  );
}

function BorderButtonIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
    >
      <rect x="1.5" y="1.5" width="13" height="13" />
      <line x1="8" y1="1.5" x2="8" y2="14.5" />
      <line x1="1.5" y1="8" x2="14.5" y2="8" />
    </svg>
  );
}

// ── Props ─────────────────────────────────────────────────────────────────

export interface SpreadsheetToolbarProps {
  // Data source type — controls which sections render
  dsType: "spreadsheet" | "csv";

  // Saved-views control rendered at the toolbar's left edge (optional).
  viewsSlot?: ReactNode;

  // Style / format state (read from parent)
  activeStyle: CellStyle;
  activeNumberFormat: NumberFormat;
  activeDateFormat?: string;
  isDirty: boolean;
  autoSave: boolean;
  pendingStyleCount: number;
  capabilities: {
    formulas: boolean;
    cellStyles: boolean;
    undo: boolean;
    redo: boolean;
    views: boolean;
    multiSheet: boolean;
  };

  // Action handlers (called by toolbar buttons)
  onAddRow: () => void;
  onAddCol: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  /** Docs CSV sheets with formatting off: shown where the formatting tools
   *  would be ("Turn on formatting"). */
  turnOnFormatting?: { label: string; hint: string; onClick: () => void };
  onImportCsv: () => void;
  onExportCsv: () => void;
  onRevertStyles: () => void;

  // Style handlers
  onToggleStyle: (key: "bold" | "italic" | "strikethrough") => void;
  onApplyStyle: (patch: Partial<CellStyle>) => void;
  onApplyBorders: (preset: BorderPreset) => void;
  onDecreaseDecimals: () => void;
  onIncreaseDecimals: () => void;
  onToggleSeparator: () => void;
  onSetDateFormat: (fmt: string | undefined) => void;
}

// ── Component ─────────────────────────────────────────────────────────────

export default function SpreadsheetToolbar(props: SpreadsheetToolbarProps) {
  const {
    dsType,
    viewsSlot,
    activeStyle,
    activeNumberFormat,
    activeDateFormat,
    isDirty,
    autoSave,
    pendingStyleCount,
    capabilities,
    onAddRow,
    onAddCol,
    onUndo,
    onRedo,
    onSave,
    turnOnFormatting,
    onImportCsv,
    onExportCsv,
    onRevertStyles,
    onToggleStyle,
    onApplyStyle,
    onApplyBorders,
    onDecreaseDecimals,
    onIncreaseDecimals,
    onToggleSeparator,
    onSetDateFormat,
  } = props;
  // A Viewer's toolbar holds the views and the export.
  const readOnly = useReadOnly();

  // Border style/width/color live in scoped atoms — toolbar is always
  // rendered inside SpreadsheetViewProviderShell so these resolve to the
  // per-resource store.
  const [borderStyle, setBorderStyle] = useAtom(borderStyleAtom);
  const [borderWidth, setBorderWidth] = useAtom(borderWidthAtom);
  const [borderColor, setBorderColor] = useAtom(borderColorAtom);

  // Popover open/close state — local to the toolbar.
  const [textColorOpen, setTextColorOpen] = useState(false);
  const [bgColorOpen, setBgColorOpen] = useState(false);
  const [borderMenuOpen, setBorderMenuOpen] = useState(false);
  const [borderSubMenu, setBorderSubMenu] = useState<"style" | "width" | "color" | null>(null);
  const [dateMenuOpen, setDateMenuOpen] = useState(false);

  const textColorBtnRef = useRef<HTMLButtonElement>(null);
  const bgColorBtnRef = useRef<HTMLButtonElement>(null);
  const textColorPopRef = useRef<HTMLDivElement>(null);
  const bgColorPopRef = useRef<HTMLDivElement>(null);
  const borderBtnRef = useRef<HTMLButtonElement>(null);
  const borderPopRef = useRef<HTMLDivElement>(null);
  const dateBtnRef = useRef<HTMLButtonElement>(null);
  const datePopRef = useRef<HTMLDivElement>(null);

  // Outside-click dismissal — ported verbatim from SpreadsheetPage.tsx.
  useEffect(() => {
    if (!textColorOpen && !bgColorOpen && !borderMenuOpen && !dateMenuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (
        textColorOpen &&
        textColorPopRef.current &&
        !textColorPopRef.current.contains(e.target as Node) &&
        textColorBtnRef.current &&
        !textColorBtnRef.current.contains(e.target as Node)
      ) {
        setTextColorOpen(false);
      }
      if (
        bgColorOpen &&
        bgColorPopRef.current &&
        !bgColorPopRef.current.contains(e.target as Node) &&
        bgColorBtnRef.current &&
        !bgColorBtnRef.current.contains(e.target as Node)
      ) {
        setBgColorOpen(false);
      }
      if (
        borderMenuOpen &&
        borderPopRef.current &&
        !borderPopRef.current.contains(e.target as Node) &&
        borderBtnRef.current &&
        !borderBtnRef.current.contains(e.target as Node)
      ) {
        setBorderMenuOpen(false);
        setBorderSubMenu(null);
      }
      if (
        dateMenuOpen &&
        datePopRef.current &&
        !datePopRef.current.contains(e.target as Node) &&
        dateBtnRef.current &&
        !dateBtnRef.current.contains(e.target as Node)
      ) {
        setDateMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [textColorOpen, bgColorOpen, borderMenuOpen, dateMenuOpen]);

  return (
    <div className="spreadsheet-toolbar flex items-center gap-1 shrink-0 border-b border-border px-2" style={{ height: 'var(--toolbar-height)' }}>
      {viewsSlot && (
        <>
          {viewsSlot}
          <div className="spreadsheet-toolbar__separator w-px h-4 bg-border mx-1" />
        </>
      )}
      {!readOnly && (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--add-row h-7 px-2 gap-1"
            onClick={onAddRow}
            title="Add row"
          >
            <Plus size={12} />
            <Rows3 size={14} />
            <span>Row</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--add-col h-7 px-2 gap-1"
            onClick={onAddCol}
            title="Add column"
          >
            <Plus size={12} />
            <Columns3 size={14} />
            <span>Col</span>
          </Button>
        </>
      )}

      {capabilities.undo && !readOnly && (
        <>
          <div className="spreadsheet-toolbar__separator w-px h-4 bg-border mx-1" />
          <Button
            variant="ghost"
            size="sm"
            className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--undo h-7 px-2 gap-1"
            onClick={onUndo}
            title="Undo"
          >
            <Undo2 size={14} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--redo h-7 px-2 gap-1"
            onClick={onRedo}
            title="Redo"
          >
            <Redo2 size={14} />
          </Button>
        </>
      )}

      {/* Docs CSV sheet with formatting off: the action that turns it on, in
          the place of the formatting tools. */}
      {dsType !== "spreadsheet" && !capabilities.cellStyles && turnOnFormatting && !readOnly && (
        <>
          <div className="spreadsheet-toolbar__separator w-px h-4 bg-border mx-1" />
          <Button
            variant="ghost"
            size="sm"
            className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--turn-on-formatting h-7 px-2"
            onClick={turnOnFormatting.onClick}
            title={turnOnFormatting.hint}
          >
            {turnOnFormatting.label}
          </Button>
        </>
      )}

      {/* Cell formatting — spreadsheet only (CSV has no style support);
          Docs CSV sheets show it only when formatting is on (cellStyles). */}
      {(dsType === "spreadsheet" || capabilities.cellStyles) && !readOnly && (
        <>
          <div className="spreadsheet-toolbar__separator w-px h-4 bg-border mx-1" />

          <Button
            variant="ghost"
            size="sm"
            className={`spreadsheet-toolbar__btn spreadsheet-toolbar__btn--bold h-7 w-7 px-0 ${activeStyle.bold ? "bg-foreground/10" : ""}`}
            onClick={() => onToggleStyle("bold")}
            title="Bold"
          >
            <Bold size={14} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={`spreadsheet-toolbar__btn spreadsheet-toolbar__btn--italic h-7 w-7 px-0 ${activeStyle.italic ? "bg-foreground/10" : ""}`}
            onClick={() => onToggleStyle("italic")}
            title="Italic"
          >
            <Italic size={14} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={`spreadsheet-toolbar__btn spreadsheet-toolbar__btn--strikethrough h-7 w-7 px-0 ${activeStyle.strikethrough ? "bg-foreground/10" : ""}`}
            onClick={() => onToggleStyle("strikethrough")}
            title="Strikethrough"
          >
            <Strikethrough size={14} />
          </Button>

          <div className="spreadsheet-toolbar__separator w-px h-4 bg-border mx-1" />

          {/* Text color */}
          <div className="spreadsheet-toolbar__color-group relative">
            <Button
              ref={textColorBtnRef}
              variant="ghost"
              size="sm"
              className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--text-color h-7 px-1.5 gap-0.5"
              onClick={() => {
                setTextColorOpen((v) => !v);
                setBgColorOpen(false);
              }}
              title="Text color"
            >
              <Type size={14} />
              <div
                className="spreadsheet-toolbar__color-indicator w-4 h-1 rounded-sm"
                style={{
                  backgroundColor: activeStyle.textColor || "currentColor",
                }}
              />
            </Button>
            {textColorOpen && (
              <StyleColorPopover
                ref={textColorPopRef}
                btnRef={textColorBtnRef}
                colors={COLOR_PALETTE}
                value={activeStyle.textColor || ""}
                onChange={(hex) => {
                  onApplyStyle({ textColor: hex || undefined });
                  setTextColorOpen(false);
                }}
                onClear={() => {
                  onApplyStyle({ textColor: undefined });
                  setTextColorOpen(false);
                }}
              />
            )}
          </div>

          {/* Background color */}
          <div className="spreadsheet-toolbar__color-group relative">
            <Button
              ref={bgColorBtnRef}
              variant="ghost"
              size="sm"
              className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--bg-color h-7 px-1.5 gap-0.5"
              onClick={() => {
                setBgColorOpen((v) => !v);
                setTextColorOpen(false);
              }}
              title="Background color"
            >
              <PaintBucket size={14} />
              <div
                className="spreadsheet-toolbar__color-indicator w-4 h-1 rounded-sm"
                style={{
                  backgroundColor: activeStyle.bgColor || "transparent",
                  border: activeStyle.bgColor
                    ? "none"
                    : "1px solid currentColor",
                  opacity: activeStyle.bgColor ? 1 : 0.3,
                }}
              />
            </Button>
            {bgColorOpen && (
              <StyleColorPopover
                ref={bgColorPopRef}
                btnRef={bgColorBtnRef}
                colors={COLOR_PALETTE}
                value={activeStyle.bgColor || ""}
                onChange={(hex) => {
                  onApplyStyle({ bgColor: hex || undefined });
                  setBgColorOpen(false);
                }}
                onClear={() => {
                  onApplyStyle({ bgColor: undefined });
                  setBgColorOpen(false);
                }}
              />
            )}
          </div>

          {/* Border menu — plain popover (no Radix overhead) */}
          <div className="spreadsheet-toolbar__border-group relative">
            <Button
              ref={borderBtnRef}
              variant="ghost"
              size="sm"
              className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--border h-7 px-1.5 gap-0.5"
              title="Borders"
              onClick={() => { setBorderMenuOpen((v) => !v); setBorderSubMenu(null); }}
            >
              <BorderButtonIcon />
              <ChevronDown size={10} className="opacity-70" />
            </Button>
            {borderMenuOpen && (
              <div
                ref={borderPopRef}
                className="spreadsheet-toolbar__border-menu absolute top-full left-0 mt-1 z-50 w-48 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
                onMouseLeave={() => setBorderSubMenu(null)}
              >
                {([
                  ["all", BorderAllIcon, "All borders"],
                  ["outer", BorderOuterIcon, "Outer borders"],
                  ["inner", BorderInnerIcon, "Inner borders"],
                  ["none", BorderClearIcon, "Clear borders"],
                ] as const).map(([preset, Icon, label]) => (
                  <button
                    key={preset}
                    className="spreadsheet-toolbar__border-item flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none hover:bg-accent hover:text-accent-foreground"
                    onClick={() => { onApplyBorders(preset); setBorderMenuOpen(false); }}
                    onMouseEnter={() => setBorderSubMenu(null)}
                  >
                    <Icon className="shrink-0" /> {label}
                  </button>
                ))}
                <div className="-mx-1 my-1 h-px bg-muted" />
                {([
                  ["top", BorderTopIcon, "Top border"],
                  ["bottom", BorderBottomIcon, "Bottom border"],
                  ["left", BorderLeftIcon, "Left border"],
                  ["right", BorderRightIcon, "Right border"],
                ] as const).map(([preset, Icon, label]) => (
                  <button
                    key={preset}
                    className="spreadsheet-toolbar__border-item flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none hover:bg-accent hover:text-accent-foreground"
                    onClick={() => { onApplyBorders(preset); setBorderMenuOpen(false); }}
                    onMouseEnter={() => setBorderSubMenu(null)}
                  >
                    <Icon className="shrink-0" /> {label}
                  </button>
                ))}
                <div className="-mx-1 my-1 h-px bg-muted" />
                {/* Border style */}
                <button
                  className="spreadsheet-toolbar__border-item flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none hover:bg-accent hover:text-accent-foreground"
                  onMouseEnter={() => setBorderSubMenu("style")}
                >
                  <span className="inline-block w-4 h-0 border-t" style={{ borderTopStyle: borderStyle, borderTopWidth: 2 }} />
                  Border style
                  <ChevronRight size={14} className="ml-auto opacity-70" />
                </button>
                {/* Border width */}
                <button
                  className="spreadsheet-toolbar__border-item flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none hover:bg-accent hover:text-accent-foreground"
                  onMouseEnter={() => setBorderSubMenu("width")}
                >
                  <span className="inline-block w-4 h-0 border-t border-foreground" style={{ borderTopWidth: borderWidth }} />
                  Border width
                  <ChevronRight size={14} className="ml-auto opacity-70" />
                </button>
                {/* Border color */}
                <button
                  className="spreadsheet-toolbar__border-item flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none hover:bg-accent hover:text-accent-foreground"
                  onMouseEnter={() => setBorderSubMenu("color")}
                >
                  <span className="inline-block w-4 h-3 rounded-sm border border-border" style={{ backgroundColor: borderColor }} />
                  Border color
                  <ChevronRight size={14} className="ml-auto opacity-70" />
                </button>
                {/* Sub-panels */}
                {borderSubMenu === "style" && (
                  <div className="spreadsheet-toolbar__border-sub absolute left-full top-0 ml-1 z-50 min-w-[8rem] rounded-md border border-border bg-popover p-1 shadow-md">
                    {([
                      ["solid", "Solid"],
                      ["dashed", "Dashed"],
                      ["dotted", "Dotted"],
                    ] as const).map(([s, label]) => (
                      <button
                        key={s}
                        className="spreadsheet-toolbar__border-style-item flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none hover:bg-accent hover:text-accent-foreground"
                        onClick={() => { setBorderStyle(s); setBorderSubMenu(null); }}
                      >
                        <span className="inline-block w-8 h-0 border-t-2 border-foreground" style={{ borderTopStyle: s }} />
                        {label}
                        {borderStyle === s && <Check size={14} className="ml-auto opacity-70" />}
                      </button>
                    ))}
                  </div>
                )}
                {borderSubMenu === "width" && (
                  <div className="spreadsheet-toolbar__border-sub absolute left-full top-0 ml-1 z-50 min-w-[8rem] rounded-md border border-border bg-popover p-1 shadow-md">
                    {([
                      [0.5, "Thin"],
                      [1, "Medium"],
                      [1.5, "Thick"],
                    ] as const).map(([w, label]) => (
                      <button
                        key={w}
                        className="spreadsheet-toolbar__border-width-item flex w-full cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none hover:bg-accent hover:text-accent-foreground"
                        onClick={() => { setBorderWidth(w); setBorderSubMenu(null); }}
                      >
                        <span className="inline-block w-8 h-0 border-t border-foreground" style={{ borderTopWidth: w }} />
                        {label}
                        {borderWidth === w && <Check size={14} className="ml-auto opacity-70" />}
                      </button>
                    ))}
                  </div>
                )}
                {borderSubMenu === "color" && (
                  <div className="spreadsheet-toolbar__border-sub absolute left-full top-0 ml-1 z-50 rounded-md border border-border bg-popover p-3 shadow-md">
                    <ColorPresetPicker
                      colors={COLOR_PALETTE}
                      value={borderColor}
                      onChange={(hex) => { setBorderColor(hex); setBorderSubMenu(null); }}
                      columns={10}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="spreadsheet-toolbar__separator w-px h-4 bg-border mx-1" />

          {/* Number formatting */}
          <Button
            variant="ghost"
            size="sm"
            className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--dec-decimals h-7 px-1.5"
            onClick={onDecreaseDecimals}
            title="Decrease decimal places"
          >
            <span className="spreadsheet-toolbar__btn-label">
              .0←
            </span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--inc-decimals h-7 px-1.5"
            onClick={onIncreaseDecimals}
            title="Increase decimal places"
          >
            <span className="spreadsheet-toolbar__btn-label">
              .00→
            </span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={`spreadsheet-toolbar__btn spreadsheet-toolbar__btn--separator h-7 px-1.5 ${activeNumberFormat.separator ? "bg-foreground/10" : ""}`}
            onClick={onToggleSeparator}
            title="Toggle thousands separator"
          >
            <span className="spreadsheet-toolbar__btn-label">
              1,000
            </span>
          </Button>

          {/* Date format menu — plain popover (no Radix overhead) */}
          <div className="spreadsheet-toolbar__date-group relative">
            <Button
              ref={dateBtnRef}
              variant="ghost"
              size="sm"
              className={`spreadsheet-toolbar__btn spreadsheet-toolbar__btn--date-format h-7 px-1.5 gap-0.5 ${activeDateFormat ? "bg-foreground/10" : ""}`}
              title="Date format"
              onClick={() => setDateMenuOpen((v) => !v)}
            >
              <Calendar size={14} />
              <ChevronDown size={10} className="opacity-70" />
            </Button>
            {dateMenuOpen && (
              <div
                ref={datePopRef}
                className="spreadsheet-toolbar__date-format-menu absolute top-full left-0 mt-1 w-72 bg-popover border border-border rounded-md shadow-md py-1 z-50"
              >
                {DATE_FORMAT_PRESETS.map((p) => (
                  <button
                    key={p.key}
                    className="spreadsheet-toolbar__date-format-item flex items-center gap-2 w-full px-3 py-1.5 text-left hover:bg-accent"
                    onClick={() => { onSetDateFormat(p.key); setDateMenuOpen(false); }}
                  >
                    <span className="spreadsheet-toolbar__date-format-example flex-1">
                      {p.example}
                    </span>
                    <span className="spreadsheet-toolbar__date-format-key opacity-70">
                      {p.key}
                    </span>
                    {activeDateFormat === p.key && (
                      <Check size={14} className="ml-1 opacity-70" />
                    )}
                  </button>
                ))}
                <div className="spreadsheet-toolbar__date-format-separator h-px bg-border my-1" />
                {DATETIME_FORMAT_PRESETS.map((p) => (
                  <button
                    key={p.key}
                    className="spreadsheet-toolbar__date-format-item flex items-center gap-2 w-full px-3 py-1.5 text-left hover:bg-accent"
                    onClick={() => { onSetDateFormat(p.key); setDateMenuOpen(false); }}
                  >
                    <span className="spreadsheet-toolbar__date-format-example flex-1">
                      {p.example}
                    </span>
                    <span className="spreadsheet-toolbar__date-format-key opacity-70">
                      {p.key}
                    </span>
                    {activeDateFormat === p.key && (
                      <Check size={14} className="ml-1 opacity-70" />
                    )}
                  </button>
                ))}
                <div className="spreadsheet-toolbar__date-format-separator h-px bg-border my-1" />
                <button
                  className="spreadsheet-toolbar__date-format-item flex items-center gap-2 w-full px-3 py-1.5 text-left hover:bg-accent"
                  onClick={() => { onSetDateFormat(undefined); setDateMenuOpen(false); }}
                >
                  <X size={14} className="opacity-70" />
                  Clear format
                </button>
              </div>
            )}
          </div>

          <div className="spreadsheet-toolbar__separator w-px h-4 bg-border mx-1" />
        </>
      )}

      {capabilities.formulas && !readOnly && (
        <Button
          variant="ghost"
          size="sm"
          className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--import h-7 px-2 gap-1"
          onClick={onImportCsv}
          title="Import CSV into sheet"
        >
          <Download size={14} />
          <span>Import</span>
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--export h-7 px-2 gap-1"
        onClick={onExportCsv}
        title="Export CSV"
      >
        <Upload size={14} />
        <span>Export</span>
      </Button>

      {/* Spacer */}
      <div className="flex-1" />

      {/* Revert styles — only when auto-save OFF and style changes pending */}
      {!autoSave && pendingStyleCount > 0 && !readOnly && (
        <Button
          variant="ghost"
          size="sm"
          className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--revert h-7 px-2 gap-1"
          onClick={onRevertStyles}
          title="Revert style changes"
        >
          <Undo2 size={14} />
          <span>Revert Styles</span>
        </Button>
      )}
      {/* Save button — only when auto-save OFF and dirty */}
      {!autoSave && isDirty && !readOnly && (
        <Button
          size="sm"
          className="spreadsheet-toolbar__btn spreadsheet-toolbar__btn--save h-6 px-3 gap-1 bg-green-500 hover:bg-green-600 text-white"
          onClick={onSave}
          title="Save (Cmd+S)"
        >
          <Save size={14} />
          <span>Save</span>
        </Button>
      )}
    </div>
  );
}

// ── StyleColorPopover (moved from SpreadsheetPage.tsx) ───────────────────
// Color picker popover for cell text/background color.

export const StyleColorPopover = forwardRef<
  HTMLDivElement,
  {
    btnRef: React.RefObject<HTMLButtonElement | null>;
    colors: string[];
    value: string;
    onChange: (hex: string) => void;
    onClear: () => void;
  }
>(function StyleColorPopover(
  { btnRef, colors, value, onChange, onClear },
  ref,
) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    setPos({ top: rect.bottom + 4, left: rect.left });
  }, [btnRef]);

  if (!pos) return null;

  return createPortal(
    <div
      ref={ref}
      className="spreadsheet-toolbar__color-popover fixed z-50 rounded-lg border border-border bg-card p-3 shadow-md"
      style={{ top: pos.top, left: pos.left }}
    >
      <button
        className="spreadsheet-toolbar__color-clear flex w-full items-center gap-2 px-2 py-1 mb-2 rounded hover:bg-foreground/[0.05]"
        onClick={onClear}
      >
        <X size={12} className="opacity-70" />
        No color
      </button>
      <ColorPresetPicker
        colors={colors}
        value={value}
        onChange={onChange}
        columns={10}
      />
    </div>,
    document.body,
  );
});
