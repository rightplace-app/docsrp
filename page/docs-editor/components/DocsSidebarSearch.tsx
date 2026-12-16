import { sidebarNavigation } from "@rightplace/file-navigator";
import { useEffect, useMemo, useState, type RefObject } from "react";
import { Database, FileCode, FileSpreadsheet, FileText, FileType, FileType2, Image, Search, X } from "lucide-react";
import { IMAGE_EXTENSIONS, MEDIA_DIR, isImagePath } from "../lib/docs-media.js";
import { KIND_ICONS, KIND_ICON_CLASS, SOURCE_FILE_EXTENSIONS, docsKind, docsRelativePath, docsSidebarItemStyle, docsSidebarRowStyle, isHiddenDocsEntry } from "../lib/docs-nav.js";
import { pathDirname } from "../lib/path-utils.js";

export const DOCS_FILE_EXTENSIONS = [
  ".md", ".markdown", ".html", ".htm", ...SOURCE_FILE_EXTENSIONS,
  ...Array.from(IMAGE_EXTENSIONS, (extension) => "." + extension),
  ".pdf", ".docx", ".csv", ".rpcanvas", ".dbml", ".xlsx", ".xlsm", ".xlsb", ".xls", ".ods",
];

interface SearchEntry {
  id: string;
  name: string;
  type: string;
  children?: SearchEntry[] | null;
}

interface SearchListing {
  folderPath: string;
  revision: number;
  entries?: SearchEntry[];
}

interface SidebarSearchProps {
  folderPath: string;
  fileTreeRevision: number;
  listEntries: (args: { path: string; basePath: string; depth?: number }) => Promise<SearchEntry[]>;
  onResultClick: (filePath: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  selectedPath: string | null;
}

export interface DocsSidebarSearchResult {
  id: string;
  name: string;
  relative: string;
  directory: string;
}

function findMatches(entries: SearchEntry[], folderPath: string, needle: string) {
  const matches: Array<{ id: string; name: string; relative: string }> = [];
  function walk(nodes: SearchEntry[], isRoot: boolean) {
    for (const node of nodes) {
      const type = node.type === "folder" ? "folder" : "file";
      const kind = docsKind(node.name, type);
      if (isHiddenDocsEntry(node.name, type) || node.name === ".rightplacedoc") continue;
      if (kind === "folder") {
        if (node.children && !(isRoot && node.name === MEDIA_DIR)) walk(node.children, false);
        continue;
      }
      const name = node.name.toLowerCase();
      if (!DOCS_FILE_EXTENSIONS.some((extension) => name.endsWith(extension))) continue;
      const relative = docsRelativePath(node.id, folderPath);
      if (relative.toLowerCase().includes(needle)) matches.push({ id: node.id, name: node.name, relative });
    }
  }
  walk(entries, true);
  return matches.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })).slice(0, 500);
}

function SearchFileIcon({ name }: { name: string }) {
  const kind = docsKind(name, "file");
  if (kind !== "other") {
    const Icon = KIND_ICONS[kind];
    return <Icon size={15} className={KIND_ICON_CLASS[kind]} />;
  }
  const Icon = isImagePath(name) ? Image
    : /\.html?$/i.test(name) ? FileCode
    : /\.docx$/i.test(name) ? FileType
    : /\.pdf$/i.test(name) ? FileType2
    : /\.dbml$/i.test(name) ? Database
    : /\.(xlsx|xlsm|xlsb|xls|ods)$/i.test(name) ? FileSpreadsheet
    : FileText;
  return <Icon size={15} />;
}

export function useDocsSidebarSearch({
  folderPath, fileTreeRevision, listEntries, onResultClick, inputRef, selectedPath,
}: SidebarSearchProps) {
  const [query, setQuery] = useState("");
  const [listing, setListing] = useState<SearchListing | null>(null);
  const needle = query.trim().toLowerCase();
  const searching = needle.length > 0;
  const current = listing?.folderPath === folderPath && listing.revision === fileTreeRevision ? listing : null;
  const hits = useMemo(
    () => needle && current?.entries ? findMatches(current.entries, folderPath, needle) : [],
    [current?.entries, folderPath, needle],
  );

  useEffect(() => {
    if (!searching || current) return;
    let cancelled = false;
    void listEntries({ path: folderPath, basePath: folderPath, depth: 64 }).then(
      (entries) => { if (!cancelled) setListing({ folderPath, revision: fileTreeRevision, entries }); },
      (error: unknown) => {
        if (cancelled) return;
        setListing({ folderPath, revision: fileTreeRevision });
        console.error("[docs] file search list failed:", error);
      },
    );
    return () => { cancelled = true; };
  }, [searching, current, folderPath, fileTreeRevision, listEntries]);

  const applyQuery = (next: string) => {
    setQuery(next);
    if (current && !current.entries) setListing(null);
  };
  const clear = () => applyQuery("");
  const results = useMemo<DocsSidebarSearchResult[] | null>(
    () => searching
      ? hits.map(({ id, name, relative }) => {
        const directory = pathDirname(relative);
        return { id, name, relative, directory: directory === "." ? "Docs" : directory };
      })
      : null,
    [searching, hits],
  );
  const toolbar = (
    <div className={"comp-docs-file-search__bar shrink-0 " + sidebarNavigation.search}>
      <Search className="comp-docs-file-search__icon shrink-0 text-muted-foreground" size={12} aria-hidden />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(event) => {
          applyQuery(event.target.value);
        }}
        placeholder="Search files"
        aria-label="Search files"
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.stopPropagation();
            clear();
          } else if (event.key === "Enter" && hits[0]) {
            event.preventDefault();
            onResultClick(hits[0].id);
          }
        }}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        className={"comp-docs-file-search__input " + sidebarNavigation.searchInput}
      />
      {query && (
        <button
          type="button"
          onClick={() => { clear(); inputRef.current?.focus(); }}
          aria-label="Clear search"
          title="Clear search"
          className={"comp-docs-file-search__clear " + sidebarNavigation.searchClear}
        >
          <X size={10} />
        </button>
      )}
    </div>
  );

  const alternateBody = searching ? (
    <div className="comp-docs-file-search__results">
      <div className={"comp-docs-nav__section nav-group-title " + sidebarNavigation.row} role="status">
        {!current ? "Searching…" : !current.entries ? "Could not search files" : hits.length === 0
          ? "No results" : hits.length + (hits.length === 1 ? " result" : " results")}
      </div>
      {current && !current.entries && (
        <button type="button" className={"comp-docs-nav__shortcut hover:bg-foreground/5 " + sidebarNavigation.row}
          onClick={() => { setListing(null); }}>
          Try again
        </button>
      )}
      {hits.map(({ id, name, relative }) => {
        const match = name.toLowerCase().indexOf(needle);
        const directory = pathDirname(relative);
        return (
          <button
            key={id}
            type="button"
            onClick={() => onResultClick(id)}
            title={relative}
            className={"comp-docs-nav__shortcut comp-docs-file-search__result w-full text-left hover:bg-foreground/5 aria-[current=true]:bg-foreground/10 [&>svg]:shrink-0 " + sidebarNavigation.row}
            style={docsSidebarRowStyle}
            aria-current={selectedPath === id ? "true" : undefined}
            data-rp-id={id}
            data-rp-type="docs.file"
            data-rp-label={name}
          >
            <SearchFileIcon name={name} />
            <span className="comp-docs-file-search__description grid min-w-0">
              <span className="comp-docs-file-search__result-name truncate text-sm" style={docsSidebarItemStyle}>
                {match < 0 ? name : (
                  <>
                    {name.slice(0, match)}
                    <mark className="rounded-sm bg-primary/20 text-foreground">{name.slice(match, match + needle.length)}</mark>
                    {name.slice(match + needle.length)}
                  </>
                )}
              </span>
              <span className="comp-docs-file-search__result-path truncate text-xs text-muted-foreground">{directory === "." ? "Docs" : directory}</span>
            </span>
          </button>
        );
      })}
    </div>
  ) : null;
  return { toolbar, alternateBody, clear, query, setQuery: applyQuery, results };
}
