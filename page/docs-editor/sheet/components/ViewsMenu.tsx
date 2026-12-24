// Toolbar dropdown for saved views: pick / save / update / rename / delete /
// clear, and open the filter+sort editor (a Modal). Owns the per-sheet
// overlay atoms; persists through the wired saveView / deleteView path.
import { useState } from "react";
import { useAtom } from "jotai";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuCheckboxItem,
  Modal, Input, Button, useConfirm,
} from "@rightplace/ui";
import { SlidersHorizontal, ChevronDown } from "lucide-react";
import FilterSortPanel from "./FilterSortPanel.js";
import { viewConfigBySheetAtom, activeViewIdBySheetAtom, defaultViewConfig } from "../state/atoms.js";
import {
  parseViewConfig, serializeViewConfig, isEmptyView, type ViewConfig,
} from "../lib/viewConfig.js";
import type { SheetView } from "../adapter/types.js";
import { useReadOnly } from "../../lib/read-only.js";

export interface ViewsMenuProps {
  sheetId: string | null;
  views: SheetView[];
  colCount: number;
  canSave: boolean;
  turnOnFormatting?: () => void;
  saveView: (name: string, cfgJson: string, id?: string) => Promise<SheetView | undefined>;
  deleteView: (viewId: string) => Promise<void>;
}

type NameModal = { mode: "saveAs" | "rename"; value: string } | null;

export default function ViewsMenu({ sheetId, views, colCount, canSave, turnOnFormatting, saveView, deleteView }: ViewsMenuProps) {
  const confirm = useConfirm();
  const [cfgMap, setCfgMap] = useAtom(viewConfigBySheetAtom);
  const [idMap, setIdMap] = useAtom(activeViewIdBySheetAtom);
  const [draft, setDraft] = useState<ViewConfig | null>(null);
  const [nameModal, setNameModal] = useState<NameModal>(null);
  // A Viewer picks, filters and sorts; saving a view writes the sheet's layout file.
  const readOnly = useReadOnly();

  if (!sheetId) return null;

  const cfg: ViewConfig = cfgMap[sheetId] ?? defaultViewConfig();
  const activeId: string | null = idMap[sheetId] ?? null;
  const activeView = views.find((v) => v.id === activeId) ?? null;
  const label = activeView ? activeView.name : isEmptyView(cfg) ? "Views" : "Custom view";

  const setCfg = (next: ViewConfig) => setCfgMap({ ...cfgMap, [sheetId]: next });
  const setActiveId = (id: string | null) => setIdMap({ ...idMap, [sheetId]: id });

  const selectView = (v: SheetView) => { setCfg(parseViewConfig(v.configJson)); setActiveId(v.id); };
  const clear = () => { setCfg(defaultViewConfig()); setActiveId(null); };

  const submitName = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed || !nameModal) return;
    if (nameModal.mode === "saveAs") {
      const v = await saveView(trimmed, serializeViewConfig(cfg));
      if (v) setActiveId(v.id);
    } else if (activeView) {
      await saveView(trimmed, serializeViewConfig(cfg), activeView.id);
    }
    setNameModal(null);
  };

  const update = async () => {
    if (!activeView) return;
    await saveView(activeView.name, serializeViewConfig(cfg), activeView.id);
  };

  const remove = async () => {
    if (!activeView) return;
    const ok = await confirm({
      title: `Delete view "${activeView.name}"?`,
      description: "This removes the saved view. Your sheet data is unaffected.",
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    await deleteView(activeView.id);
    clear();
  };

  return (
    <div className="comp-spreadsheet-views-menu flex items-center" style={{ height: "var(--toolbar-height)" }}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="comp-spreadsheet-views-menu__trigger gap-1">
            <SlidersHorizontal />
            <span>{label}</span>
            <ChevronDown className="opacity-70" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {views.map((v) => (
            <DropdownMenuCheckboxItem
              key={v.id}
              className="comp-spreadsheet-views-menu__item"
              checked={v.id === activeId}
              onCheckedChange={() => selectView(v)}
            >
              {v.name}
            </DropdownMenuCheckboxItem>
          ))}
          {views.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={() => setDraft(cfg)}>Filter &amp; sort…</DropdownMenuItem>
          {readOnly ? null : canSave ? (
            <DropdownMenuItem onSelect={() => setNameModal({ mode: "saveAs", value: "" })}>
              Save current as…
            </DropdownMenuItem>
          ) : turnOnFormatting && (
            <DropdownMenuItem onSelect={turnOnFormatting}>Turn on formatting to save views</DropdownMenuItem>
          )}
          {activeView && !readOnly && <DropdownMenuItem onSelect={() => void update()}>Update “{activeView.name}”</DropdownMenuItem>}
          {activeView && !readOnly && (
            <DropdownMenuItem onSelect={() => setNameModal({ mode: "rename", value: activeView.name })}>
              Rename…
            </DropdownMenuItem>
          )}
          {activeView && !readOnly && <DropdownMenuItem onSelect={() => void remove()}>Delete view</DropdownMenuItem>}
          {!isEmptyView(cfg) && <DropdownMenuItem onSelect={clear}>Clear filters/sorts</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Filter & sort editor */}
      <Modal open={draft !== null} onClose={() => setDraft(null)} className="comp-spreadsheet-views-menu__panel-modal">
        <Modal.Header>Filter &amp; sort</Modal.Header>
        <Modal.Body>
          {draft && <FilterSortPanel config={draft} colCount={colCount} onChange={setDraft} />}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
          <Button size="sm" onClick={() => {
            if (draft) setCfg(draft);
            setDraft(null);
          }}>Apply</Button>
        </Modal.Footer>
      </Modal>

      {/* Save-as / rename name prompt */}
      <Modal open={nameModal !== null && !readOnly} onClose={() => setNameModal(null)} className="comp-spreadsheet-views-menu__name-modal">
        <Modal.Header>{nameModal?.mode === "rename" ? "Rename view" : "Save view"}</Modal.Header>
        <Modal.Body>
          <Input
            autoFocus
            placeholder="View name"
            value={nameModal?.value ?? ""}
            onChange={(e) => setNameModal((m) => (m ? { ...m, value: e.target.value } : m))}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); void submitName(nameModal?.value ?? ""); }
            }}
          />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" size="sm" onClick={() => setNameModal(null)}>Cancel</Button>
          <Button size="sm" onClick={() => void submitName(nameModal?.value ?? "")}>
            {nameModal?.mode === "rename" ? "Rename" : "Save"}
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}
