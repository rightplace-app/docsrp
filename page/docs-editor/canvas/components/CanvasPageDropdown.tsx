import { useState, useRef, useEffect } from "react";
import { ChevronDown, Plus, GripVertical, Trash2, Pencil } from "lucide-react";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Modal } from "@rightplace/ui";
import type { CanvasPage } from "./canvas-types.js";
import { useReadOnly } from "../../lib/read-only.js";

interface CanvasPageDropdownProps {
  pages: CanvasPage[];
  activePageId: string;
  onSwitchPage: (pageId: string) => void;
  onAddPage: () => void;
  onRenamePage: (pageId: string, name: string) => void;
  onDeletePage: (pageId: string) => void;
  onReorderPages: (pages: CanvasPage[]) => void;
}

function SortablePageRow({
  page,
  isActive,
  canDelete,
  onSelect,
  onRename,
  onDelete,
}: {
  page: CanvasPage;
  isActive: boolean;
  canDelete: boolean;
  onSelect: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const readOnly = useReadOnly();
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(page.name);
  const inputRef = useRef<HTMLInputElement>(null);

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: page.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.7 : 1,
  };

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const commitRename = () => {
    const trimmed = editValue.trim();
    if (trimmed && trimmed !== page.name) onRename(trimmed);
    else setEditValue(page.name);
    setEditing(false);
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`comp-canvas-page-row flex items-center gap-1 px-1.5 py-1 rounded cursor-pointer ${
        isActive ? "bg-accent" : "hover:bg-accent/50"
      }`}
    >
      {!readOnly && (
        <button
          className="comp-canvas-page-row__grip shrink-0 cursor-grab opacity-70 hover:opacity-100"
          {...attributes}
          {...listeners}
        >
          <GripVertical size={14} />
        </button>
      )}

      {editing && !readOnly ? (
        <form
          className="flex items-center gap-1 flex-1 min-w-0"
          onSubmit={(e) => { e.preventDefault(); commitRename(); }}
        >
          <input
            ref={inputRef}
            className="flex-1 min-w-0 bg-transparent border border-border rounded px-1 py-0.5 outline-none"
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setEditValue(page.name);
                setEditing(false);
              }
            }}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
        </form>
      ) : (
        <span
          className="comp-canvas-page-row__name flex-1 min-w-0 truncate"
          onClick={onSelect}
        >
          {page.name}
        </span>
      )}

      {!editing && !readOnly && (
        <button
          className="comp-canvas-page-row__rename shrink-0 opacity-70 hover:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            setEditValue(page.name);
            setEditing(true);
          }}
        >
          <Pencil size={12} />
        </button>
      )}

      {canDelete && !editing && !readOnly && (
        <button
          className="comp-canvas-page-row__delete shrink-0 opacity-70 hover:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          <Trash2 size={13} />
        </button>
      )}
    </div>
  );
}

export default function CanvasPageDropdown({
  pages,
  activePageId,
  onSwitchPage,
  onAddPage,
  onRenamePage,
  onDeletePage,
  onReorderPages,
}: CanvasPageDropdownProps) {
  const readOnly = useReadOnly();
  const [open, setOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const sorted = [...pages].sort((a, b) => a.order - b.order);
  const activePage = pages.find((p) => p.id === activePageId);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const handleDragEnd = (event: any) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = sorted.findIndex((p) => p.id === active.id);
    const newIndex = sorted.findIndex((p) => p.id === over.id);
    const reordered = arrayMove(sorted, oldIndex, newIndex).map((p, i) => ({
      ...p,
      order: i,
    }));
    onReorderPages(reordered);
  };

  const deletePageToDelete = deleteTarget
    ? pages.find((p) => p.id === deleteTarget)
    : null;

  return (
    <div ref={dropdownRef} className="comp-canvas-page-dropdown relative">
      <button
        className="comp-canvas-page-dropdown__trigger flex items-center gap-1.5 px-2.5 py-1 rounded bg-[var(--color-surface-low)] border border-[var(--color-border-outline)] hover:bg-[var(--color-surface-mid)]"
        onClick={() => setOpen(!open)}
      >
        <span className="truncate max-w-[140px]">{activePage?.name ?? "Page"}</span>
        <ChevronDown size={14} className={open ? "rotate-180" : ""} />
      </button>

      {open && (
        <div className="comp-canvas-page-dropdown__menu absolute top-full right-0 mt-1 w-[220px] bg-[var(--color-surface-low)] border border-[var(--color-border-outline)] rounded-lg shadow-lg p-1 z-50">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={sorted.map((p) => p.id)}
              strategy={verticalListSortingStrategy}
            >
              {sorted.map((page) => (
                <SortablePageRow
                  key={page.id}
                  page={page}
                  isActive={page.id === activePageId}
                  canDelete={pages.length > 1}
                  onSelect={() => {
                    onSwitchPage(page.id);
                    setOpen(false);
                  }}
                  onRename={(name) => onRenamePage(page.id, name)}
                  onDelete={() => setDeleteTarget(page.id)}
                />
              ))}
            </SortableContext>
          </DndContext>

          {!readOnly && (
            <div className="border-t border-[var(--color-border-outline)] mt-1 pt-1">
              <button
                className="comp-canvas-page-dropdown__add flex items-center gap-1.5 w-full px-1.5 py-1 rounded opacity-70 hover:opacity-100 hover:bg-accent/50"
                onClick={() => {
                  onAddPage();
                }}
              >
                <Plus size={14} />
                <span>Add page</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Delete confirmation modal */}
      <Modal
        open={!!deleteTarget && !readOnly}
        onClose={() => setDeleteTarget(null)}
        maxWidth={340}
      >
        <Modal.Header>Delete Page</Modal.Header>
        <Modal.Body>
          <p>
            Delete <strong>{deletePageToDelete?.name}</strong>? This cannot be undone.
          </p>
        </Modal.Body>
        <Modal.Footer>
          <button
            className="px-3 py-1.5 rounded bg-muted hover:bg-muted/80"
            onClick={() => setDeleteTarget(null)}
          >
            Cancel
          </button>
          <button
            className="px-3 py-1.5 rounded bg-destructive text-destructive-foreground hover:bg-destructive/80"
            onClick={() => {
              if (deleteTarget) onDeletePage(deleteTarget);
              setDeleteTarget(null);
            }}
          >
            Delete
          </button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}
