// New file dialog for Docs. Design (owner-approved 2026-11-25):
// docs/superpowers/specs/2026-11-25-docs-new-file-modal-mockup.html, with the
// owner's corrections of 2026-11-25: three kinds (no Folder; folders keep the
// existing inline create) and the Add Resource form layout
// (docs/design/frontend/add-resource-form-conventions.md: header with icon,
// inline error banner, two flex-1 size="lg" footer buttons).
// One fixed size in every state: the kind tiles, the name field, one option
// slot and one notice slot keep their heights; only their content changes.

import { useId, useRef, useState } from "react";
import { FilePlus, Info } from "lucide-react";
import { Button, Input, Label, Modal, Switch } from "@rightplace/ui";

import { KIND_ICONS, KIND_ICON_CLASS } from "../lib/docs-nav.js";
import { FileNameError, checkEntryName, collisionKey, nameKind } from "../lib/file-name.js";
import "./new-document-dialog.css";

const extensions = { Markdown: ".md", CSV: ".csv", Canvas: ".rpcanvas" } as const;
export type DocumentKind = keyof typeof extensions;

const KINDS: { kind: DocumentKind; label: string; icon: keyof typeof KIND_ICONS; noun: string }[] = [
  { kind: "Markdown", label: "Markdown", icon: "markdown", noun: "document" },
  { kind: "CSV", label: "Sheet", icon: "sheet", noun: "sheet" },
  { kind: "Canvas", label: "Canvas", icon: "canvas", noun: "canvas" },
];

/** "Keep formatting" (owner, 2026-11-25): on = the new sheet gets its layout
 *  file (`<name>.csv.layout.json`) at creation; off = it can be turned on later
 *  with "Turn on formatting". */
const SHOW_KEEP_FORMATTING = true;

/** Modal size: never changes with the chosen kind or a notice. Width is the
 *  Add Resource form's standard 420; the height fits the header, the body's
 *  fixed slots and the size="lg" footer. */
const MODAL_WIDTH = 420;
const MODAL_HEIGHT = 400;

/** The entry name for a typed name: the kind's extension is added (the
 *  extension is hidden in Docs). */
export function documentName(input: string, kind: DocumentKind): string {
  const value = input.trim();
  const extension = extensions[kind];
  const name = value.toLowerCase().endsWith(extension) ? value.slice(0, -extension.length) + extension : value + extension;
  // The one Docs file-name rule (lib/file-name.ts), also applied by the engine.
  const problem = value ? checkEntryName(name, nameKind(name, false)) : ({ code: "empty" } as const);
  if (problem) throw new FileNameError(problem, "title");
  return name;
}

interface Props {
  /** Names already in the target folder (with extensions), for the
   *  same-name notice. A folder whose children are not loaded may miss some;
   *  creation still refuses an existing name. */
  existingNames: string[];
  onCreate: (name: string, kind: DocumentKind, saveLayout: boolean) => Promise<void>;
  onClose: () => void;
}

export default function NewDocumentDialog({ existingNames, onCreate, onClose }: Props) {
  const [kind, setKind] = useState<DocumentKind>("Markdown");
  const [name, setName] = useState("");
  const [layout, setLayout] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const id = useId();
  const current = KINDS.find((entry) => entry.kind === kind) ?? KINDS[0];
  const NameIcon = KIND_ICONS[current.icon];

  let filename = "";
  let nameError = "";
  if (name.trim()) {
    try { filename = documentName(name, kind); }
    catch (cause) { nameError = (cause as Error).message; }
  }
  const taken = !!filename && existingNames.some((existing) => collisionKey(existing) === collisionKey(filename));
  const notice = error || nameError || (taken ? `A ${current.noun} named ${name.trim()} already exists.` : "");

  async function submit() {
    if (!filename || taken || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await onCreate(filename, kind, kind === "CSV" && SHOW_KEEP_FORMATTING && layout);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={() => { if (!submitting.current) onClose(); }} aria-label="New file"
      className="comp-docs-new-file-modal flex flex-col" maxWidth={MODAL_WIDTH} height={MODAL_HEIGHT}>
      <Modal.Header>
        <div className="comp-docs-new-file-modal__header flex items-center gap-2.5">
          <FilePlus size={18} />
          <h2 className="font-semibold tracking-tight">New file</h2>
        </div>
      </Modal.Header>
      <form className="comp-docs-new-file-modal__form flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <div className="comp-docs-new-file-modal__body flex-1 px-5 py-5">
          <div role="radiogroup" aria-label="Kind" className="comp-docs-new-file-modal__kinds">
            {KINDS.map((entry) => {
              const Icon = KIND_ICONS[entry.icon];
              const selected = entry.kind === kind;
              return (
                <button key={entry.kind} type="button" role="radio" aria-checked={selected} disabled={busy}
                  className={`comp-docs-new-file-modal__kind${selected ? " comp-docs-new-file-modal__kind--selected" : ""}`}
                  data-rp-id={entry.kind} data-rp-type="docs.new-file-kind" data-rp-label={entry.label}
                  onClick={() => { setKind(entry.kind); setError(""); }}>
                  <Icon size={22} className={`comp-docs-new-file-modal__kind-icon ${KIND_ICON_CLASS[entry.icon] ?? ""}`} />
                  <span className="comp-docs-new-file-modal__kind-label">{entry.label}</span>
                </button>
              );
            })}
          </div>
          <div className="comp-docs-new-file-modal__field flex flex-col gap-1.5">
            <Label htmlFor={id} className="comp-docs-new-file-modal__label opacity-70">Name</Label>
            <div className="comp-docs-new-file-modal__name relative">
              <NameIcon size={16} className={`comp-docs-new-file-modal__name-icon ${KIND_ICON_CLASS[current.icon] ?? ""}`} />
              <Input id={id} value={name} disabled={busy} autoFocus placeholder="Untitled" className="comp-docs-new-file-modal__name-input"
                onChange={(event) => { setName(event.target.value); setError(""); }} />
            </div>
          </div>
          <div className="comp-docs-new-file-modal__option">
            {kind === "CSV" && SHOW_KEEP_FORMATTING && (
              <>
                <span className="comp-docs-new-file-modal__option-label flex items-center gap-1.5">
                  <Label htmlFor={id + "-layout"}>Keep formatting</Label>
                  <span className="comp-docs-new-file-modal__info inline-flex opacity-70"
                    title="Adds a small file next to this sheet to remember styles. Without it the sheet is a plain CSV.">
                    <Info size={16} aria-label="About keep formatting" />
                  </span>
                </span>
                <Switch id={id + "-layout"} checked={layout} onCheckedChange={setLayout} disabled={busy} />
              </>
            )}
          </div>
          <div role="status" className="comp-docs-new-file-modal__notice">
            {notice && (
              <p className="comp-docs-new-file-modal__error truncate rounded-md bg-destructive/10 px-3 py-2 text-destructive">{notice}</p>
            )}
          </div>
        </div>
        <div className="comp-docs-new-file-modal__footer flex gap-2 px-5 py-4">
          <Button type="button" variant="outline" size="lg" disabled={busy} onClick={onClose} className="flex-1">Cancel</Button>
          <Button type="submit" size="lg" disabled={busy || !filename || taken} className="flex-1">{busy ? "Creating..." : "Create"}</Button>
        </div>
      </form>
    </Modal>
  );
}
