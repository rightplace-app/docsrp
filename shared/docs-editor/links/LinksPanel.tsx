// The Links panel (Obsidian design Step 3): for the Markdown note open in Docs, the notes that link to it
// (backlinks), the links it contains (outgoing, resolved or not) and the notes that mention its name
// without linking (unlinked mentions, read when that section is opened). Copied from the PDF pages
// widget's wiring: it reads the open note over the bridged atoms and calls the Docs methods through
// the host. The "Link" action of an unlinked mention is not here: it needs the safe rewrite of Step 1c.

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, FileText } from "lucide-react";
import { useBridgedAtom, useBridgedAtomSetter } from "@rightplace/applet-sdk/v2";
import {
  DOCS_GOTO_KEY,
  DOCS_OPEN_FILE_KEY,
  type DocsGoto,
  type DocsOpenFile,
} from "../lib/linksWidgetBridge.js";
import { callDocs } from "./docs-call.js";

export const LINKS_STRINGS = {
  title: "Links",
  noNote: "Open a Markdown note to see its links.",
  backlinks: "Linked mentions",
  outgoing: "Outgoing links",
  unlinked: "Unlinked mentions",
  noBacklinks: "No notes link here yet.",
  noOutgoing: "This note has no links.",
  noUnlinked: "No other note mentions this name.",
  notCreated: "not created yet",
  loading: "Loading…",
  failed: "The links could not be read.",
} as const;

interface BacklinkRow { sourceFile: string; name: string; target: string; anchor: string | null; line: number; embed: boolean }
interface OutgoingRow { target: string; anchor: string | null; line: number; embed: boolean; resolved: boolean; rel: string | null }
interface NoteLinks { note: { rel: string; name: string } | null; outgoing: OutgoingRow[]; backlinks: BacklinkRow[] }
interface Mention { sourceFile: string; line: number; snippet: string }

const stemOf = (rel: string) => (rel.split(/[\\/]/).pop() ?? rel).replace(/\.md$/i, "");

function Row({
  id,
  label,
  type,
  sourceId,
  dim,
  onClick,
  children,
}: {
  id: string;
  label: string;
  type: string;
  sourceId?: string;
  dim?: boolean;
  onClick: () => void;
  children?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`comp-docs-links__row flex w-full min-w-0 items-start gap-1.5 rounded px-1.5 py-1 text-left hover:bg-foreground/[0.06] ${dim ? "opacity-70" : ""}`}
      data-rp-id={id}
      data-rp-type={type}
      data-rp-label={label}
      data-rp-source={sourceId}
    >
      <FileText size={12} className="mt-[3px] shrink-0 opacity-70" />
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

function Section({ title, count, open, onToggle, children }: { title: string; count?: number; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <section className="comp-docs-links__section flex flex-col gap-0.5">
      <button type="button" onClick={onToggle} aria-expanded={open} className="comp-docs-links__section-toggle flex items-center gap-1 px-1 py-0.5 font-medium">
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span>{title}</span>
        {count !== undefined && <span className="opacity-70">{count}</span>}
      </button>
      {open && <div className="comp-docs-links__section-body flex flex-col">{children}</div>}
    </section>
  );
}

export default function LinksPanel({ resourceId, projectId }: { resourceId?: string; projectId?: string }) {
  const [open] = useBridgedAtom<DocsOpenFile | null>(DOCS_OPEN_FILE_KEY, null);
  const [folderPath] = useBridgedAtom<string | null>("folder.path", null);
  const goto = useBridgedAtomSetter<DocsGoto>(DOCS_GOTO_KEY);
  const [links, setLinks] = useState<NoteLinks | null>(null);
  const [error, setError] = useState(false);
  const [showBack, setShowBack] = useState(true);
  const [showOut, setShowOut] = useState(true);
  const [showUnlinked, setShowUnlinked] = useState(false);
  const [mentions, setMentions] = useState<Mention[] | null>(null);

  const rel = open?.rel ?? null;
  const rev = open?.rev ?? 0;

  useEffect(() => {
    setLinks(null);
    setMentions(null);
    setError(false);
    if (!rel || !resourceId || !projectId || !folderPath) return;
    let live = true;
    callDocs<NoteLinks>("getNoteLinks", resourceId, { projectId, folderPath, fileName: rel })
      .then((answer) => live && setLinks(answer))
      .catch(() => live && setError(true));
    return () => {
      live = false;
    };
  }, [rel, rev, resourceId, projectId, folderPath]);

  // Unlinked mentions scan every note (the engine has no index for them), so they are read only when the section is open.
  useEffect(() => {
    if (!showUnlinked || !rel || !resourceId || !projectId || !folderPath) return;
    let live = true;
    callDocs<Mention[]>("getUnlinkedMentions", resourceId, { projectId, folderPath, fileName: stemOf(rel) })
      .then((answer) => live && setMentions(answer))
      .catch(() => live && setMentions([]));
    return () => {
      live = false;
    };
  }, [showUnlinked, rel, rev, resourceId, projectId, folderPath]);

  const open_ = useCallback((target: string, line?: number) => goto({ rel: target, line, ts: Date.now() }), [goto]);
  const create_ = useCallback((target: string) => goto({ rel: "", create: target, ts: Date.now() }), [goto]);

  if (!rel) return <div className="comp-docs-links comp-docs-links--empty p-3 opacity-70">{LINKS_STRINGS.noNote}</div>;

  const backlinks = links?.backlinks ?? [];
  const outgoing = links?.outgoing ?? [];
  return (
    <div className="comp-docs-links flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2">
      {error && <div className="comp-docs-links__error opacity-70">{LINKS_STRINGS.failed}</div>}
      {!links && !error && <div className="comp-docs-links__loading opacity-70">{LINKS_STRINGS.loading}</div>}
      {links && (
        <>
          <Section title={LINKS_STRINGS.backlinks} count={backlinks.length} open={showBack} onToggle={() => setShowBack((v) => !v)}>
            {backlinks.length === 0 && <div className="comp-docs-links__empty px-1.5 opacity-70">{LINKS_STRINGS.noBacklinks}</div>}
            {backlinks.map((b) => (
              <Row key={`${b.sourceFile}:${b.line}:${b.target}`} id={`${b.sourceFile}:${b.line}`} label={b.name} type="docs.link" sourceId={resourceId} onClick={() => open_(b.sourceFile, b.line)}>
                <span className="comp-docs-links__name block truncate">{b.name}</span>
                <span className="comp-docs-links__snippet block truncate opacity-70">{`${b.embed ? "!" : ""}[[${b.target}${b.anchor ? `#${b.anchor}` : ""}]] · ${b.line}`}</span>
              </Row>
            ))}
          </Section>
          <Section title={LINKS_STRINGS.outgoing} count={outgoing.length} open={showOut} onToggle={() => setShowOut((v) => !v)}>
            {outgoing.length === 0 && <div className="comp-docs-links__empty px-1.5 opacity-70">{LINKS_STRINGS.noOutgoing}</div>}
            {outgoing.map((o) => (
              <Row
                key={`${o.line}:${o.target}:${o.anchor ?? ""}:${o.embed}`}
                id={`${rel}:${o.line}:${o.target}`}
                label={o.target}
                type="docs.link"
                sourceId={resourceId}
                dim={!o.resolved}
                onClick={() => (o.resolved && o.rel ? open_(o.rel) : create_(o.target))}
              >
                <span className="comp-docs-links__name block truncate">{`${o.embed ? "!" : ""}${o.target}${o.anchor ? `#${o.anchor}` : ""}`}</span>
                {!o.resolved && <span className="comp-docs-links__hint block opacity-70">{LINKS_STRINGS.notCreated}</span>}
              </Row>
            ))}
          </Section>
          <Section title={LINKS_STRINGS.unlinked} count={mentions?.length} open={showUnlinked} onToggle={() => setShowUnlinked((v) => !v)}>
            {mentions === null && <div className="comp-docs-links__loading px-1.5 opacity-70">{LINKS_STRINGS.loading}</div>}
            {mentions?.length === 0 && <div className="comp-docs-links__empty px-1.5 opacity-70">{LINKS_STRINGS.noUnlinked}</div>}
            {mentions?.map((m) => (
              <Row key={`${m.sourceFile}:${m.line}`} id={`${m.sourceFile}:${m.line}`} label={stemOf(m.sourceFile)} type="docs.link" sourceId={resourceId} onClick={() => open_(m.sourceFile, m.line)}>
                <span className="comp-docs-links__name block truncate">{stemOf(m.sourceFile)}</span>
                <span className="comp-docs-links__snippet block truncate opacity-70">{m.snippet}</span>
              </Row>
            ))}
          </Section>
        </>
      )}
    </div>
  );
}
