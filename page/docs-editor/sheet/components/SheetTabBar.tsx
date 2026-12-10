// Sheet tab strip extracted from SpreadsheetPage.tsx. Owns its own
// rename state and the input-focus effect. Handlers come in via props.

import { createPortal } from "react-dom";
import {
  ChevronDown,
  FileUp,
  Plus,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { Sheet } from "../adapter/index.js";

export interface SheetTabBarProps {
  sheets: Sheet[];
  activeSheetId: string | null;
  dsType: "spreadsheet" | "csv";
  onSelectSheet: (id: string) => void;
  onRenameSheet: (id: string, name: string) => Promise<void> | void;
  onDeleteSheet: (id: string, name: string) => void;
  onAddSheet: () => void;
  onImportCsvFile: () => void;
  /** False for a Docs CSV file, which holds one sheet: no add button. */
  canAddSheet?: boolean;
}

export default function SheetTabBar(props: SheetTabBarProps) {
  const {
    sheets,
    activeSheetId,
    dsType,
    onSelectSheet,
    onRenameSheet,
    onDeleteSheet,
    onAddSheet,
    onImportCsvFile,
    canAddSheet = true,
  } = props;

  // Rename state, lifted out of the page.
  const [renamingSheetId, setRenamingSheetId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renamingSheetId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingSheetId]);

  const handleSheetDoubleClick = (sheetId: string, sheetName: string) => {
    setRenamingSheetId(sheetId);
    setRenameValue(sheetName);
  };

  const handleRenameSubmit = async () => {
    if (!renamingSheetId || !renameValue.trim()) {
      setRenamingSheetId(null);
      return;
    }
    await onRenameSheet(renamingSheetId, renameValue.trim());
    setRenamingSheetId(null);
  };

  const handleRenameKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void handleRenameSubmit();
    } else if (e.key === "Escape") {
      setRenamingSheetId(null);
    }
  };

  return (
    <div
      className="spreadsheet-sheet-tabs flex items-center shrink-0 border-t border-border px-1 gap-0.5 overflow-x-auto"
      style={{ height: "var(--toolbar-height)" }}
    >
      {sheets.map((sheet) => (
        <div
          key={sheet.id}
          className={`spreadsheet-sheet-tabs__tab group flex items-center gap-1 h-6 px-2.5 rounded cursor-pointer select-none shrink-0 ${
            sheet.id === activeSheetId
              ? "bg-foreground/[0.08] font-medium"
              : "hover:bg-foreground/[0.04]"
          }`}
          onClick={() => onSelectSheet(sheet.id)}
          onDoubleClick={() => handleSheetDoubleClick(sheet.id, sheet.name)}
        >
          {renamingSheetId === sheet.id ? (
            <input
              ref={renameInputRef}
              className="spreadsheet-sheet-tabs__rename-input bg-transparent outline-none w-20 border-b border-primary"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={handleRenameSubmit}
              onKeyDown={handleRenameKeyDown}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
            />
          ) : (
            <span className="spreadsheet-sheet-tabs__tab-label truncate max-w-[120px]">
              {sheet.name}
            </span>
          )}
          {sheets.length > 1 &&
            sheet.id === activeSheetId &&
            renamingSheetId !== sheet.id && (
              <button
                className="spreadsheet-sheet-tabs__tab-delete opacity-0 group-hover:opacity-70 hover:!opacity-100 flex items-center justify-center"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteSheet(sheet.id, sheet.name);
                }}
                title={`Delete ${sheet.name}`}
              >
                <X size={12} />
              </button>
            )}
        </div>
      ))}
      {!canAddSheet ? null : dsType === "csv" ? (
        <CsvAddSheetButton onAddBlank={onAddSheet} onImportFile={onImportCsvFile} />
      ) : (
        <button
          className="spreadsheet-sheet-tabs__add flex items-center justify-center size-6 rounded hover:bg-foreground/[0.06] shrink-0"
          onClick={onAddSheet}
          title="Add sheet"
        >
          <Plus size={14} className="opacity-70" />
        </button>
      )}
    </div>
  );
}

// ── CSV "+" dropdown (portalled to avoid overflow clipping) ───────────────

function CsvAddSheetButton({
  onAddBlank,
  onImportFile,
}: {
  onAddBlank: () => void;
  onImportFile: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ bottom: number; left: number } | null>(null);

  useEffect(() => {
    if (!isOpen || !btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    setPos({ bottom: window.innerHeight - rect.top + 4, left: rect.left });
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node) &&
        btnRef.current &&
        !btnRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [isOpen]);

  return (
    <div className="spreadsheet-sheet-tabs__csv-add shrink-0">
      <button
        ref={btnRef}
        className="flex items-center justify-center gap-0.5 h-6 px-1.5 rounded hover:bg-foreground/[0.06]"
        onClick={() => setIsOpen((v) => !v)}
        title="Add sheet"
      >
        <Plus size={14} className="opacity-70" />
        <ChevronDown size={10} className="opacity-70" />
      </button>
      {isOpen &&
        pos &&
        createPortal(
          <div
            ref={dropdownRef}
            className="spreadsheet-sheet-tabs__csv-add-menu fixed z-50 w-44 rounded-lg border border-border bg-card py-1 shadow-sm"
            style={{ bottom: pos.bottom, left: pos.left }}
          >
            <button
              className="spreadsheet-sheet-tabs__csv-add-blank flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-foreground/[0.05]"
              onClick={() => {
                setIsOpen(false);
                onAddBlank();
              }}
            >
              <Plus size={13} className="opacity-70" />
              New blank sheet
            </button>
            <button
              className="spreadsheet-sheet-tabs__csv-add-import flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-foreground/[0.05]"
              onClick={() => {
                setIsOpen(false);
                onImportFile();
              }}
            >
              <FileUp size={13} className="opacity-70" />
              Import CSV file
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
