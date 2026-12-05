// applets/pdf/src/components/PdfUtilitiesMenu.tsx
//
// "PDF Utilities" dropdown for the viewer header. Replaces the old right-click
// modal launcher. A single toolbar button opens an anchored popover (portal,
// outside-click / Escape to close); the popover shows the document-level ops
// grouped (Edit / Organize / Convert), and picking one reveals a compact inline
// form. Page-level ops (delete / extract / reorder) live in the Pages widget,
// not here. Run delegates to the panel's runUtility(verb, params).

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, Input, Label } from "@rightplace/ui";
import {
  ChevronLeft,
  Crop,
  FileImage,
  FileType,
  Hash,
  ImagePlus,
  RotateCcw,
  RotateCw,
  Scissors,
  Stamp,
  Type,
  Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { PdfPlacePayload } from "./lib/placement.js";

type Runner = (verb: string, params: Record<string, unknown>) => Promise<void>;

interface Props {
  /** Absolute path of the open PDF (inputPath / in-place outputPath). */
  file: string;
  run: Runner;
  /** Rotate the open doc by a signed delta (cumulative — owned by the viewer).
   *  When omitted, the Rotate group is hidden. */
  onRotate?: (delta: number) => void;
  /** Start the visual placement editor for an image/text stamp. */
  onPlace?: (payload: PdfPlacePayload) => void;
  /** Whether placement is currently possible (false while the page is rotated). */
  canPlace?: boolean;
}

// verbs starting with "__rotate" are immediate actions (no form) handled via
// onRotate; the rest either open a form (form verbs) or run directly (converts).
const GROUPS: { group: string; items: { verb: string; label: string; icon: LucideIcon }[] }[] = [
  {
    group: "Rotate",
    items: [
      { verb: "__rotateLeft", label: "Rotate left", icon: RotateCcw },
      { verb: "__rotateRight", label: "Rotate right", icon: RotateCw },
    ],
  },
  {
    group: "Edit",
    items: [
      { verb: "addPageNumbers", label: "Add page numbers", icon: Hash },
      { verb: "addWatermark", label: "Add watermark", icon: Stamp },
      { verb: "cropPages", label: "Crop pages", icon: Crop },
      { verb: "addText", label: "Add text", icon: Type },
      { verb: "addImage", label: "Add image", icon: ImagePlus },
    ],
  },
  {
    group: "Organize",
    items: [{ verb: "split", label: "Split into ranges", icon: Scissors }],
  },
  {
    group: "Convert",
    items: [
      { verb: "__renderPages", label: "PDF → JPG", icon: FileImage },
      { verb: "__extractText", label: "PDF → Text", icon: FileType },
    ],
  },
];

const LABELS: Record<string, string> = Object.fromEntries(
  GROUPS.flatMap((g) => g.items.map((it) => [it.verb, it.label])),
);

const inputProps = {
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "off",
  spellCheck: false,
} as const;

const POPOVER_W = 264;

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

// "1-3, 5, 8-9" (1-based, inclusive) → [[0,3],[4,5],[7,9]] (0-based, end-exclusive).
function parseRanges(s: string): [number, number][] {
  const out: [number, number][] = [];
  for (const part of s.split(",").map((t) => t.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      const a = parseInt(m[1], 10);
      const b = parseInt(m[2], 10);
      if (a >= 1 && b >= a) out.push([a - 1, b]);
    } else {
      const n = parseInt(part, 10);
      if (n >= 1) out.push([n - 1, n]);
    }
  }
  return out;
}

export default function PdfUtilitiesMenu({ file, run, onRotate, onPlace, canPlace }: Props) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Form fields (ported from the old modal, document-level ops only).
  const [watermark, setWatermark] = useState("CONFIDENTIAL");
  const [pageFormat, setPageFormat] = useState("{n}");
  const [text, setText] = useState("");
  const [ranges, setRanges] = useState("1-1");
  // Add image: picked from the OS file system, staged in-memory until Add.
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const [imageName, setImageName] = useState("");
  const imageBytesRef = useRef<number[] | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setPicked(null);
    setImageName("");
    imageBytesRef.current = null;
  }, []);

  const openMenu = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      const left = Math.max(8, Math.min(r.right - POPOVER_W, window.innerWidth - POPOVER_W - 8));
      setPos({ left, top: r.bottom + 4 });
    }
    setPicked(null);
    setOpen(true);
  }, []);

  // Outside-click + Escape close (capture phase, matching ContextMenu).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const id = requestAnimationFrame(() => {
      document.addEventListener("mousedown", onDown, true);
      document.addEventListener("keydown", onKey);
    });
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  const runNow = useCallback(
    async (params: Record<string, unknown>) => {
      if (!picked) return;
      setBusy(true);
      try {
        await run(picked, { inputPath: file, outputPath: file, ...params });
        close();
      } finally {
        setBusy(false);
      }
    },
    [picked, file, run, close],
  );

  const runSplit = useCallback(async () => {
    const parsed = parseRanges(ranges);
    if (!parsed.length) return;
    setBusy(true);
    try {
      const stem = baseName(file).replace(/\.pdf$/i, "");
      await run("split", {
        inputPath: file,
        outputPattern: `${stem}-part-{i}.pdf`,
        ranges: parsed,
      });
      close();
    } finally {
      setBusy(false);
    }
  }, [ranges, file, run, close]);

  const runConvert = useCallback(async () => {
    if (!picked) return;
    setBusy(true);
    try {
      await run(picked, { inputPath: file });
      close();
    } finally {
      setBusy(false);
    }
  }, [picked, file, run, close]);

  const onImageChosen = useCallback(async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    imageBytesRef.current = Array.from(bytes);
    setImageName(f.name);
  }, []);

  // Image / text don't apply immediately — they hand off to the viewer's visual
  // placement editor (drag to position, then Apply commits + snapshots).
  const placeImage = useCallback(() => {
    if (!imageBytesRef.current) return;
    onPlace?.({ kind: "image", imageBytes: imageBytesRef.current, imageName });
    close();
  }, [imageName, onPlace, close]);

  const placeText = useCallback(
    (text: string) => {
      if (!text.trim()) return;
      onPlace?.({ kind: "text", text });
      close();
    },
    [onPlace, close],
  );

  return (
    <>
      <button
        ref={btnRef}
        className={`comp-pdf-utils-menu__trigger inline-flex items-center gap-1 h-6 px-2 rounded border ${
          open
            ? "border-primary/50 bg-primary/10 text-primary"
            : "border-border/50 opacity-70 hover:opacity-90"
        }`}
        onClick={() => (open ? close() : openMenu())}
        title="PDF Utilities"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Wrench className="size-4" />
        <span>Utilities</span>
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={popRef}
            className="comp-pdf-utils-menu__popover fixed z-[9999] rounded-lg border border-border/50 bg-popover/90 backdrop-blur-xl py-1 shadow-md shadow-black/15"
            style={{ left: pos.left, top: pos.top, width: POPOVER_W }}
          >
            {!picked ? (
              <div className="comp-pdf-utils-menu__list">
                {(onRotate ? GROUPS : GROUPS.filter((g) => g.group !== "Rotate")).map((g) => (
                  <div key={g.group} className="comp-pdf-utils-menu__group">
                    <div className="comp-pdf-utils-menu__grouptitle px-2.5 pt-1.5 pb-0.5 opacity-70">
                      {g.group}
                    </div>
                    {g.items.map((it) => {
                      const needsPlace =
                        it.verb === "addImage" || it.verb === "addText" || it.verb === "cropPages";
                      const disabled = needsPlace && canPlace === false;
                      return (
                        <button
                          key={it.verb}
                          disabled={disabled}
                          title={disabled ? "Set rotation to 0° to place / crop" : undefined}
                          className="comp-pdf-utils-menu__item flex w-full items-center gap-2 px-2.5 py-1 text-left hover:bg-foreground/5 disabled:opacity-50 disabled:pointer-events-none"
                          onClick={() => {
                            if (it.verb === "__rotateLeft") {
                              onRotate?.(-90);
                              close();
                            } else if (it.verb === "__rotateRight") {
                              onRotate?.(90);
                              close();
                            } else if (it.verb === "cropPages") {
                              onPlace?.({ kind: "crop" });
                              close();
                            } else {
                              setPicked(it.verb);
                            }
                          }}
                        >
                          <it.icon className="size-4 shrink-0 opacity-80" />
                          <span className="flex-1">{it.label}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            ) : (
              <div className="comp-pdf-utils-menu__form px-2.5 py-1.5 space-y-2">
                <button
                  className="comp-pdf-utils-menu__back inline-flex items-center gap-1 opacity-70 hover:opacity-100"
                  onClick={() => setPicked(null)}
                >
                  <ChevronLeft className="size-3.5" />
                  {LABELS[picked] ?? "Back"}
                </button>

                {picked === "addWatermark" && (
                  <>
                    <Label>Watermark text</Label>
                    <Input value={watermark} onChange={(e) => setWatermark(e.target.value)} {...inputProps} />
                    <Button className="w-full" onClick={() => runNow({ text: watermark, opacity: 0.2 })} disabled={busy}>
                      Apply
                    </Button>
                  </>
                )}
                {picked === "addPageNumbers" && (
                  <>
                    <Label>Format (use {"{n}"} for page number)</Label>
                    <Input value={pageFormat} onChange={(e) => setPageFormat(e.target.value)} {...inputProps} />
                    <Button
                      className="w-full"
                      onClick={() => runNow({ format: pageFormat, position: "bottom-center" })}
                      disabled={busy}
                    >
                      Apply
                    </Button>
                  </>
                )}
                {picked === "addText" && (
                  <>
                    <Label>Text</Label>
                    <Input value={text} onChange={(e) => setText(e.target.value)} {...inputProps} />
                    <Button className="w-full" onClick={() => placeText(text)} disabled={!text.trim()}>
                      Place text
                    </Button>
                  </>
                )}
                {picked === "addImage" && (
                  <>
                    <input
                      ref={imgInputRef}
                      type="file"
                      accept="image/png,image/jpeg"
                      className="hidden"
                      onChange={(e) => {
                        void onImageChosen(e.target.files);
                        e.target.value = "";
                      }}
                    />
                    <Button variant="outline" className="w-full" onClick={() => imgInputRef.current?.click()}>
                      {imageName ? "Choose a different image…" : "Choose image…"}
                    </Button>
                    {imageName && <div className="comp-pdf-utils-menu__imgname opacity-70 truncate">{imageName}</div>}
                    <Button className="w-full" onClick={placeImage} disabled={!imageName}>
                      Place image
                    </Button>
                  </>
                )}
                {picked === "split" && (
                  <>
                    <Label>Ranges (1-based, e.g. 1-3, 4-6)</Label>
                    <Input value={ranges} onChange={(e) => setRanges(e.target.value)} {...inputProps} />
                    <Button className="w-full" onClick={runSplit} disabled={busy}>
                      Split
                    </Button>
                  </>
                )}
                {picked === "__renderPages" && (
                  <Button className="w-full" onClick={runConvert} disabled={busy}>
                    Export every page as JPG
                  </Button>
                )}
                {picked === "__extractText" && (
                  <Button className="w-full" onClick={runConvert} disabled={busy}>
                    Extract all text → extracted.txt
                  </Button>
                )}
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
