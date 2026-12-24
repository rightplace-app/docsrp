// Configure individual CSV columns without changing their physical positions.
// Choice edits save readable labels. Existing values stay in the CSV when a
// column is configured or a choice is renamed.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { ColumnDef } from "@rightplace/smart-table";
import {
  Button,
  Input,
  Switch,
  Textarea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@rightplace/ui";
import {
  AlignLeft,
  Calendar,
  Check,
  CheckSquare,
  Hash,
  List,
  ListChecks,
  Plus,
  Square,
  Type,
  X,
} from "lucide-react";
import type {
  ColumnPatch,
  ColumnSchema,
  FieldType,
  GridRow,
} from "../adapter/index.js";
import { colToLetter } from "../lib/cell-utils.js";

// ── Field type registry ─────────────────────────────────────────────────────

interface FieldTypeDef {
  type: FieldType;
  label: string;
  icon: typeof Type;
  /** SmartTable editType for the inline editor. */
  editType: "text" | "textarea" | "number" | "date" | "boolean" | "select";
  align?: "left" | "center" | "right";
  isSelect?: boolean;
}

export const FIELD_TYPES: FieldTypeDef[] = [
  { type: "text", label: "Text", icon: Type, editType: "text" },
  { type: "longText", label: "Long text", icon: AlignLeft, editType: "textarea" },
  { type: "number", label: "Number", icon: Hash, editType: "number", align: "right" },
  { type: "checkbox", label: "Checkbox", icon: CheckSquare, editType: "boolean", align: "center" },
  { type: "date", label: "Date", icon: Calendar, editType: "date" },
  { type: "singleSelect", label: "Single select", icon: List, editType: "custom", isSelect: true },
  { type: "multiSelect", label: "Multi select", icon: ListChecks, editType: "custom", isSelect: true },
];

const REGISTRY: Record<string, FieldTypeDef> = Object.fromEntries(
  FIELD_TYPES.map((d) => [d.type, d]),
);

export function fieldTypeDef(type: string): FieldTypeDef {
  return REGISTRY[type] ?? REGISTRY.text;
}

function isChecked(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes" || v === "checked";
}

// ── Choice (select option) model ─────────────────────────────────────────────

export interface Choice {
  id: string;
  label: string;
  color?: string;
}

interface SelectOptions {
  choices: Choice[];
  allowOther?: boolean;
}

export const CHOICE_COLORS = [
  "#ef4444", "#f59e0b", "#10b981", "#3b82f6",
  "#8b5cf6", "#ec4899", "#14b8a6", "#64748b",
];

function newChoiceId(): string {
  return "c" + Math.random().toString(36).slice(2, 9);
}

function parseSelectOptions(options: unknown): SelectOptions {
  const o = (options ?? {}) as { choices?: unknown; allowOther?: unknown };
  const choices: Choice[] = Array.isArray(o.choices)
    ? o.choices
        .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
        .filter((c) => typeof c.id === "string")
        .map((c) => ({
          id: String(c.id),
          label: typeof c.label === "string" ? c.label : String(c.id),
          color: typeof c.color === "string" ? c.color : undefined,
        }))
    : [];
  return { choices, allowOther: !!o.allowOther };
}

function parseIds(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function csvSelections(raw: string): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((label) => typeof label === "string")) return parsed;
  } catch {
    // An existing CSV cell may contain an ordinary string.
  }
  return [raw];
}

function choiceIndex(choices: Choice[]): Map<string, Choice> {
  const index = new Map(choices.map((choice) => [choice.id, choice]));
  for (const choice of choices) index.set(choice.label, choice);
  return index;
}

function pillStyle(color?: string): CSSProperties {
  if (!color) return {};
  return { backgroundColor: color + "33", color };
}

function Pill({ label, color }: { label: string; color?: string }) {
  return (
    <span
      className="spreadsheet-cell__pill inline-block max-w-full truncate rounded-full px-2 leading-5"
      style={pillStyle(color)}
    >
      {label}
    </span>
  );
}

// ── Column builder ───────────────────────────────────────────────────────────

export interface TypedColumnHandlers {
  /** Inline (double-click) rename from the header. Edit / delete / insert live
   *  in the header context menu, wired separately at the page. Absent where
   *  the sheet can only be read. */
  onRenameField?: (col: number, name: string) => void;
}

/** Build SmartTable columns from the typed-column schema (already sorted by
 *  sortOrder by the backend). The leading row-index column is added by the page. */
export function buildTypedColumns(
  fields: ColumnSchema[],
  handlers: TypedColumnHandlers,
): ColumnDef<GridRow>[] {
  // Defensive de-dup: a column letter must be unique. Legacy tables damaged by
  // concurrent seeding can hold multiple fields at the same colIndex, which
  // would emit duplicate SmartTable column ids (React "same key" warning).
  // Keep the first field per letter (fields arrive sorted by sortOrder).
  const seenLetters = new Set<string>();
  const uniqueFields = fields.filter((f) => {
    const letter = colToLetter(f.colIndex);
    if (seenLetters.has(letter)) return false;
    seenLetters.add(letter);
    return true;
  });
  return uniqueFields.map((field) => {
    const def = fieldTypeDef(field.type);
    const letter = colToLetter(field.colIndex);
    const col: ColumnDef<GridRow> = {
      id: letter,
      header: field.name,
      width: field.width ?? 160,
      minWidth: 60,
      sortable: false,
      filterable: false,
      resizable: true,
      editable: true,
      editType: def.editType,
      align: def.align,
      accessorFn: (row: GridRow) => {
        const cell = row.cells[letter];
        return cell?.display ?? cell?.raw ?? "";
      },
      editAccessorFn: (row: GridRow) => {
        const cell = row.cells[letter];
        return cell?.raw ?? cell?.display ?? "";
      },
      headerCell: () => (
        <FieldHeader field={field} onRename={handlers.onRenameField} />
      ),
    };

    if (field.type === "checkbox") {
      col.cell = ({ row }) => {
        const raw = row.cells[letter]?.raw ?? "";
        if (isChecked(raw)) return <Check size={15} className="spreadsheet-cell__checkbox mx-auto opacity-80" />;
        if (["", "false", "0", "no", "unchecked"].includes(raw.trim().toLowerCase())) {
          return <Square size={15} className="spreadsheet-cell__checkbox mx-auto opacity-70" />;
        }
        return raw;
      };
      col.renderEditor = ({ value, onChange, onCommit, onCancel }) => (
        <label className="absolute inset-0 flex items-center justify-center">
          <input
            type="checkbox"
            aria-label={field.name}
            className="size-4 accent-primary"
            checked={isChecked(String(value ?? ""))}
            onChange={(event) => {
              onChange(String(event.target.checked));
              onCommit();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                onCancel();
              }
            }}
            autoFocus
          />
        </label>
      );
    } else if (def.isSelect) {
      const { choices } = parseSelectOptions(field.options);
      const byValue = choiceIndex(choices);
      const multiple = field.type === "multiSelect";
      col.cell = ({ row }) => {
        const raw = row.cells[letter]?.raw ?? "";
        if (!multiple) {
          const choice = byValue.get(raw);
          return choice ? <Pill label={choice.label} color={choice.color} /> : raw;
        }
        const values = csvSelections(raw);
        if (values.length === 0) return null;
        return (
          <span className="spreadsheet-cell__chips flex flex-wrap gap-1">
            {values.map((value, index) => {
              const choice = byValue.get(value);
              return <Pill key={index} label={choice?.label ?? value} color={choice?.color} />;
            })}
          </span>
        );
      };
      col.renderEditor = (editor) => (
        <ChoiceEditor
          choices={choices}
          byValue={byValue}
          multiple={multiple}
          raw={editor.row.cells[letter]?.raw ?? ""}
          value={String(editor.value ?? "")}
          onChange={editor.onChange}
          onCommit={editor.onCommit}
          onCancel={editor.onCancel}
        />
      );
    }
    return col;
  });
}

// ── CSV select editors ───────────────────────────────────────────────────────

const EDITOR_PANEL =
  "comp-select-editor absolute left-0 top-0 z-50 max-h-56 min-w-[180px] overflow-auto rounded-md border border-border bg-popover p-1 shadow-md";

function ChoiceEditor({
  choices,
  byValue,
  multiple,
  raw,
  value,
  onChange,
  onCommit,
  onCancel,
}: {
  choices: Choice[];
  byValue: Map<string, Choice>;
  multiple: boolean;
  raw: string;
  value: string;
  onChange: (v: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [initial] = useState(() => ({ raw, value, onChange }));
  useLayoutEffect(() => {
    // SmartTable can open a block editor with a typed character. Only a
    // choice action should replace the CSV value in this editor.
    if (initial.value !== initial.raw) initial.onChange(initial.raw);
    panel.current?.focus({ preventScroll: true });
  }, [initial]);
  const values = (multiple ? csvSelections(value) : [value])
    .map((entry) => byValue.get(entry)?.label ?? entry);
  const pick = (label: string) => {
    if (multiple) {
      const next = values.includes(label) ? values.filter((entry) => entry !== label) : [...values, label];
      onChange(JSON.stringify(next));
    } else {
      onChange(label);
      onCommit();
    }
  };
  return (
    <div
      ref={panel}
      tabIndex={-1}
      aria-label={multiple ? "Choose options" : "Choose an option"}
      className={EDITOR_PANEL}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      {choices.length === 0 && (
        <div className="px-2 py-1 opacity-70">No choices. Edit the column to add some.</div>
      )}
      {choices.map((choice) => {
        const selected = values.includes(choice.label);
        return (
          <button
            key={choice.id}
            type="button"
            aria-pressed={selected}
            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-foreground/[0.06]"
            onClick={() => pick(choice.label)}
          >
            {multiple && (selected ? <Check size={13} /> : <Square size={13} className="opacity-50" />)}
            <Pill label={choice.label} color={choice.color} />
            {!multiple && selected && <Check size={13} className="ml-auto opacity-70" />}
          </button>
        );
      })}
      {multiple ? (
        <button
          type="button"
          className="mt-1 w-full rounded bg-primary px-2 py-1 text-center text-primary-foreground"
          onClick={() => onCommit()}
        >
          Done
        </button>
      ) : value && (
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded px-2 py-1 text-left opacity-70 hover:bg-foreground/[0.06]"
          onClick={() => pick("")}
        >
          <X size={13} /> Clear
        </button>
      )}
    </div>
  );
}

// ── Field header (type icon + name; double-click to rename inline) ────────────
// Field actions (Edit / Delete / Insert left-right) live in the header's
// right-click context menu (wired at the page via SmartTable's
// `headerContextMenuExtra`) — NOT a dropdown.

function FieldHeader({
  field,
  onRename,
}: {
  field: ColumnSchema;
  onRename?: (col: number, name: string) => void;
}) {
  const def = fieldTypeDef(field.type);
  const Icon = def.icon;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(field.name);

  const commit = () => {
    const next = draft.trim();
    setEditing(false);
    if (next && next !== field.name) onRename?.(field.colIndex, next);
    else setDraft(field.name);
  };

  if (editing && onRename) {
    return (
      <Input
        className="comp-spreadsheet-field-header__rename h-6"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") {
            setDraft(field.name);
            setEditing(false);
          }
        }}
        autoFocus
      />
    );
  }

  return (
    <div
      className="comp-spreadsheet-field-header flex w-full items-center gap-1.5"
      onDoubleClick={onRename && (() => {
        setDraft(field.name);
        setEditing(true);
      })}
      title={onRename ? `${field.name} — double-click to rename, right-click for options` : field.name}
    >
      <Icon size={13} className="comp-spreadsheet-field-header__icon shrink-0 opacity-70" />
      <span className="comp-spreadsheet-field-header__name flex-1 truncate font-medium tracking-tight">
        {field.name}
      </span>
    </div>
  );
}

// ── Field config modal (name + type + choices) — opened from the header menu ──

export function FieldConfigModal({
  field,
  onSave,
  onClose,
}: {
  field: ColumnSchema;
  onSave: (patch: ColumnPatch) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(field.name);
  const [type, setType] = useState<FieldType>(fieldTypeDef(field.type).type);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Choice[]>(
    () => parseSelectOptions(field.options).choices,
  );
  const isSelect = type === "singleSelect" || type === "multiSelect";

  const save = async () => {
    setError(null);
    setSaving(true);
    const patch: ColumnPatch = {
      name: name.trim() || field.name,
      type,
      options: isSelect ? { choices } : {},
    };
    try {
      await onSave(patch);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="comp-field-config-modal fixed inset-0 z-[100] flex items-center justify-center">
      <div
        className="comp-field-config-modal__backdrop absolute inset-0 bg-black/40"
        onClick={saving ? undefined : onClose}
      />
      <div role="dialog" aria-modal="true" aria-label="Edit column" className="comp-field-config-modal__card relative w-80 space-y-3 rounded-lg border border-border bg-background p-4 text-left font-normal shadow-xl">
        <div className="comp-field-config-modal__title font-semibold tracking-tight">
          Edit column
        </div>
        <Input
          aria-label="Column name"
          disabled={saving}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
        <Select disabled={saving} value={type} onValueChange={(v) => setType(v as FieldType)}>
          <SelectTrigger aria-label="Column type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FIELD_TYPES.map((d) => (
              <SelectItem key={d.type} value={d.type}>
                {d.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isSelect && <fieldset disabled={saving}><ChoicesEditor choices={choices} onChange={setChoices} /></fieldset>}
        {error && <div role="alert" className="text-sm text-destructive">{error}</div>}
        <div className="flex gap-2 pt-1">
          <Button variant="outline" size="sm" className="flex-1" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" className="flex-1" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function ChoicesEditor({
  choices,
  onChange,
}: {
  choices: Choice[];
  onChange: (next: Choice[]) => void;
}) {
  const update = (id: string, patch: Partial<Choice>) =>
    onChange(choices.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const remove = (id: string) => onChange(choices.filter((c) => c.id !== id));
  const add = () =>
    onChange([
      ...choices,
      {
        id: newChoiceId(),
        label: "",
        color: CHOICE_COLORS[choices.length % CHOICE_COLORS.length],
      },
    ]);

  return (
    <div className="comp-choices-editor space-y-2">
      <div className="opacity-70">Choices</div>
      {choices.map((c) => (
        <div key={c.id} className="flex items-center gap-1.5">
          <div className="flex shrink-0 gap-0.5">
            {CHOICE_COLORS.map((col) => (
              <button
                key={col}
                type="button"
                aria-label={`color ${col}`}
                className="size-3.5 rounded-full"
                style={{
                  backgroundColor: col,
                  outline: c.color === col ? "2px solid var(--ring)" : "none",
                  outlineOffset: "1px",
                }}
                onClick={() => update(c.id, { color: col })}
              />
            ))}
          </div>
          <Input
            className="h-7"
            placeholder="Label"
            value={c.label}
            onChange={(e) => update(c.id, { label: e.target.value })}
          />
          <button
            type="button"
            aria-label="Remove choice"
            className="shrink-0 opacity-70 hover:opacity-100"
            onClick={() => remove(c.id)}
          >
            <X size={14} />
          </button>
        </div>
      ))}
      <Button variant="outline" size="sm" className="gap-1.5" onClick={add}>
        <Plus size={13} />
        Add choice
      </Button>
    </div>
  );
}

// ── Add-field control (name + type picker) ────────────────────────────────────

export function AddFieldControl({
  onAddField,
  disabled,
}: {
  onAddField: (def: { name: string; type: FieldType }) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<FieldType>("text");

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onAddField({ name: trimmed, type });
    setName("");
    setType("text");
    setOpen(false);
  };

  return (
    <div className="comp-add-field relative inline-block">
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        className="comp-add-field__trigger gap-1.5"
        onClick={() => setOpen((o) => !o)}
      >
        <Plus size={14} />
        Add field
      </Button>
      {open && (
        <>
          <div
            className="comp-add-field__backdrop fixed inset-0 z-40"
            onClick={() => setOpen(false)}
          />
          <div className="comp-add-field__panel absolute left-0 z-50 mt-1 w-64 space-y-3 rounded-md border border-border bg-popover p-3 shadow-md">
            <Input
              placeholder="Field name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
                else if (e.key === "Escape") setOpen(false);
              }}
              autoFocus
            />
            <Select value={type} onValueChange={(v) => setType(v as FieldType)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FIELD_TYPES.map((d) => (
                  <SelectItem key={d.type} value={d.type}>
                    {d.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              className="w-full"
              onClick={submit}
              disabled={!name.trim()}
            >
              Add field
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// ── Record detail (expand row → per-field vertical form) ──────────────────────

/** Inline expandable record editor rendered by SmartTable's `renderDetailPanel`.
 *  Each field gets a type-appropriate control; edits write through `onEditCell`
 *  (col_index, raw) — the same path grid edits use. */
export function RecordDetailPanel({
  fields,
  row,
  onEditCell,
}: {
  fields: ColumnSchema[];
  row: GridRow;
  onEditCell: (colIndex: number, raw: string) => void;
}) {
  return (
    <div className="comp-record-detail space-y-3 p-3">
      {fields.map((field) => (
        <DetailField key={field.id} field={field} row={row} onEditCell={onEditCell} />
      ))}
    </div>
  );
}

function DetailField({
  field,
  row,
  onEditCell,
}: {
  field: ColumnSchema;
  row: GridRow;
  onEditCell: (colIndex: number, raw: string) => void;
}) {
  const def = fieldTypeDef(field.type);
  const Icon = def.icon;
  const letter = colToLetter(field.colIndex);
  const raw = row.cells[letter]?.raw ?? "";
  const commit = (v: string) => onEditCell(field.colIndex, v);

  return (
    <div className="comp-record-detail__field space-y-1">
      <label className="comp-record-detail__label flex items-center gap-1.5 opacity-70">
        <Icon size={12} className="shrink-0" />
        {field.name}
      </label>
      <DetailControl field={field} raw={raw} commit={commit} />
    </div>
  );
}

function DetailControl({
  field,
  raw,
  commit,
}: {
  field: ColumnSchema;
  raw: string;
  commit: (v: string) => void;
}) {
  const [draft, setDraft] = useState(raw);
  // Resync when the underlying value changes from elsewhere (grid edit, undo).
  useEffect(() => setDraft(raw), [raw]);

  switch (field.type) {
    case "longText":
      return (
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => draft !== raw && commit(draft)}
          rows={3}
        />
      );
    case "number":
      return (
        <Input
          type="number"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => draft !== raw && commit(draft)}
        />
      );
    case "date":
      return (
        <Input
          type="date"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            commit(e.target.value);
          }}
        />
      );
    case "checkbox":
      return (
        <div>
          <Switch
            checked={isChecked(raw)}
            onCheckedChange={(v) => commit(v ? "true" : "false")}
          />
        </div>
      );
    case "singleSelect": {
      const { choices } = parseSelectOptions(field.options);
      return (
        <div className="flex flex-wrap gap-1.5">
          {choices.map((c) => {
            const active = raw === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => commit(active ? "" : c.id)}
                style={active ? pillStyle(c.color) : undefined}
                className={
                  "rounded-full border px-2 leading-6 " +
                  (active ? "border-transparent" : "border-border opacity-70 hover:opacity-100")
                }
              >
                {c.label}
              </button>
            );
          })}
          {choices.length === 0 && <span className="opacity-70">No choices</span>}
        </div>
      );
    }
    case "multiSelect": {
      const { choices } = parseSelectOptions(field.options);
      const ids = parseIds(raw);
      return (
        <div className="flex flex-wrap gap-1.5">
          {choices.map((c) => {
            const active = ids.includes(c.id);
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  const next = active ? ids.filter((x) => x !== c.id) : [...ids, c.id];
                  commit(JSON.stringify(next));
                }}
                style={active ? pillStyle(c.color) : undefined}
                className={
                  "rounded-full border px-2 leading-6 " +
                  (active ? "border-transparent" : "border-border opacity-70 hover:opacity-100")
                }
              >
                {c.label}
              </button>
            );
          })}
          {choices.length === 0 && <span className="opacity-70">No choices</span>}
        </div>
      );
    }
    default:
      return (
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => draft !== raw && commit(draft)}
        />
      );
  }
}
