import { useEffect, useId, useRef, useState } from "react";
import { ClickShield } from "@rightplace/ui";
import { Search } from "lucide-react";
import type { NoteEntry } from "./adapter/types.js";

export interface LinkPickerRequest {
  anchor: HTMLElement;
  search: (query: string) => Promise<NoteEntry[]>;
  choose: (target: string) => void;
}

export function DocLinkPicker({ request, dismiss }: { request: LinkPickerRequest; dismiss: () => void }) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<NoteEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const [rect] = useState(() => request.anchor.closest('[role="menu"]')?.getBoundingClientRect() ?? request.anchor.getBoundingClientRect());
  const width = Math.min(310, window.innerWidth - 16);
  const height = Math.min(338, window.innerHeight - 16);
  const left = rect.right + width + 8 <= window.innerWidth ? rect.right : Math.max(8, rect.left - width);
  const top = Math.max(8, Math.min(rect.top, window.innerHeight - height - 8));

  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const result = await request.search(query.trim());
        if (live) setRows(result);
      } catch {
        if (live) setFailed(true);
      }
    }, query ? 150 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [query, request]);

  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node) && !request.anchor.contains(e.target as Node)) dismiss();
    }
    function escape(e: KeyboardEvent) { if (e.key === "Escape") dismiss(); }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [request, dismiss]);

  const choose = (note: NoteEntry) => request.choose(note.rel.replace(/\\/g, "/").replace(/\.md$/i, ""));
  return <ClickShield>
    <div ref={root} className="fixed rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
      style={{ left, top, width, maxHeight: height, zIndex: 9999, pointerEvents: "auto", fontSize: 13 }}
      onContextMenu={e => e.preventDefault()}>
      <div className="flex items-center gap-2 border-b border-border px-3" style={{ height: 38 }}>
        <Search size={14} className="text-muted-foreground" />
        <input autoFocus role="combobox" aria-label="Search documents" aria-expanded="true" aria-controls={id}
          aria-activedescendant={rows?.[index] ? id + index : undefined}
          className="min-w-0 flex-1 bg-transparent outline-none" placeholder="Search documents…" value={query}
          onChange={e => { setRows(null); setFailed(false); setIndex(0); setQuery(e.target.value); }}
          onKeyDown={e => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing || !rows?.length) return;
            if (e.key === "Enter") { e.preventDefault(); choose(rows[index]); }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const next = (index + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
              setIndex(next);
              document.getElementById(id + next)?.scrollIntoView({ block: "nearest" });
            }
          }} />
      </div>
      <div role="listbox" id={id} aria-label="Documents" style={{ overflowY: "auto", maxHeight: height - 40, overscrollBehavior: "contain" }}>
        {!rows?.length && <div role="status" className="px-3 py-2 text-muted-foreground">
          {failed ? "Could not load documents" : rows ? "No documents found" : "Searching…"}
        </div>}
        {rows?.map((note, i) => <button key={note.rel} role="option" type="button" id={id + i}
          aria-selected={i === index} tabIndex={-1} title={note.rel}
          className={"flex w-full items-center gap-2 px-3 py-2 text-left " + (i === index ? "bg-accent text-accent-foreground" : "")}
          onMouseMove={() => setIndex(i)} onMouseDown={e => e.preventDefault()} onClick={() => choose(note)}>
          <span className="truncate flex-1">{note.name}</span>
          <span className="truncate text-xs text-muted-foreground" style={{ maxWidth: "45%" }}>{note.folder || "/"}</span>
        </button>)}
      </div>
    </div>
  </ClickShield>;
}
