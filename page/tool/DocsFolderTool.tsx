// A folder opened in the Docs tool: its Markdown and HTML files at the left, the chosen one beside them.
// It is no Docs Resource: nothing is added to the project or written into the folder but what is typed.

import { useCallback, useEffect, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { useStatefulId } from "@rightplace/ui";
import { ChevronDown, ChevronRight, FileText, Folder } from "lucide-react";

import { callMethod } from "../host.js";
import { methodErrorText } from "../lib/method-error";
import { ChooseFolder, useToolFolder } from "./ChooseFolder.js";
import { ToolFileView } from "./DocsFileTool.js";
import { kindOfToolFile, type ToolFile } from "./tool-file.js";

interface Entry { id: string; name: string; type: string }

/** Folders, then the files this tool opens; what starts with a dot is left out. */
export function shownEntries(entries: readonly Entry[]): Entry[] {
  const rank = (entry: Entry) => (entry.type === "folder" ? 0 : 1);
  return entries
    .filter((entry) => !entry.name.startsWith(".") && (entry.type === "folder" ? entry.name !== "node_modules" : kindOfToolFile(entry.name) !== null))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export function DocsFolderTool({ ctx }: { ctx: AppletCtx }) {
  const { folder, error, choose } = useToolFolder(ctx, "docs-root");
  if (folder === undefined) return null;
  if (folder) return <OpenFolder key={folder.path} ctx={ctx} folder={folder.path} />;
  return (
    <ChooseFolder ctx={ctx} title="Open a folder of documents" note="Choose a folder with Markdown or HTML files, or drop one here. It opens in this tab only and is not added to the project." error={error} onChoose={choose} />
  );
}

function OpenFolder({ ctx, folder }: { ctx: AppletCtx; folder: string }) {
  const [path, setPath, ready] = useStatefulId<string | null>(`docs-tool:${ctx.resourceId ?? "_"}:in:${folder}`, null);
  const [file, setFile] = useState<ToolFile | null>(null);
  useEffect(() => {
    if (!ready) return;
    setFile(path ? { resourceId: ctx.resourceId ?? "", folder, path, name: path.split(/[\\/]/).pop() ?? path, own: true } : null);
  }, [ctx, folder, path, ready]);
  return (
    <div className="comp-docs-folder-tool flex h-full w-full bg-background">
      <nav aria-label="Files" className="comp-docs-folder-tool__files w-60 shrink-0 overflow-y-auto border-r border-border p-1.5">
        <Level folder={folder} at={folder} depth={0} open={path} onOpen={setPath} />
      </nav>
      <div className="comp-docs-folder-tool__page relative min-w-0 flex-1">
        {file ? <ToolFileView ctx={ctx} file={file} /> : <p className="comp-docs-folder-tool__none p-4 opacity-70">Choose a file.</p>}
      </div>
    </div>
  );
}

function Level({ folder, at, depth, open, onOpen }: { folder: string; at: string; depth: number; open: string | null; onOpen(path: string): void }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const read = useCallback(() => callMethod<Entry[]>("@rightplace/docs.listEntries", { path: at, basePath: folder, depth: 1 }).then(
    (found) => { setEntries(shownEntries(found)); setFailed(null); },
    (error) => setFailed(methodErrorText(error)),
  ), [at, folder]);
  useEffect(() => {
    void read();
    // A file made by another program or an agent shows here.
    const every = window.setInterval(() => { if (!document.hidden) void read(); }, 5000);
    return () => window.clearInterval(every);
  }, [read]);
  const indent = { paddingLeft: 8 + depth * 14 };
  if (failed && !entries) return <p role="alert" className="comp-docs-folder-tool__failed px-2 py-1" style={indent}>{failed}</p>;
  if (entries?.length === 0) return <p className="comp-docs-folder-tool__empty px-2 py-1 opacity-70" style={indent}>{depth === 0 ? "No Markdown or HTML files here." : "Empty"}</p>;
  return (
    <>
      {entries?.map((entry) => {
        const isFolder = entry.type === "folder";
        const shown = unfolded.has(entry.id);
        const Arrow = shown ? ChevronDown : ChevronRight;
        return (
          <div key={entry.id} className="comp-docs-folder-tool__item">
            <button
              type="button"
              data-rp-id={entry.id}
              data-rp-type={isFolder ? "folder" : "file"}
              data-rp-label={entry.name}
              aria-expanded={isFolder ? shown : undefined}
              aria-current={entry.id === open ? "true" : undefined}
              className={`comp-docs-folder-tool__entry flex w-full items-center gap-1.5 rounded px-2 py-1 text-left hover:bg-foreground/[0.06] ${entry.id === open ? "bg-foreground/[0.08]" : ""}`}
              style={indent}
              onClick={() => {
                if (!isFolder) return onOpen(entry.id);
                setUnfolded((before) => { const next = new Set(before); if (!next.delete(entry.id)) next.add(entry.id); return next; });
              }}
            >
              {isFolder ? <Arrow size={14} className="shrink-0 opacity-70" aria-hidden /> : <FileText size={14} className="shrink-0 opacity-70" aria-hidden />}
              {isFolder && <Folder size={14} className="shrink-0 opacity-70" aria-hidden />}
              <span className="truncate">{entry.name}</span>
            </button>
            {isFolder && shown && <Level folder={folder} at={entry.id} depth={depth + 1} open={open} onOpen={onOpen} />}
          </div>
        );
      })}
    </>
  );
}
