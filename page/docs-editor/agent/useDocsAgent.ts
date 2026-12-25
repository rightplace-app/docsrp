// Wires the live Markdown editor to ctx.agent (agent view contract, APP14.AgentViewBridge).
// Registers the Docs view actions, keeps block ids current, draws the agent's
// marks (Collaboration UI, APP16.CollaborationPresence), and reports the
// person's edits, selection and file switches as change events.

import { useEffect, useRef, type RefObject } from "react";
// Namespace import: on an older host the Collaboration UI is missing and the
// agent's marks are simply not drawn.
import * as RPUI from "@rightplace/ui";
import type { Extension } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { AgentStatus, AppletAgent } from "@rightplace/applet-sdk/v2";
import { createBlockIdTracker } from "./blockIds";
import { agentEdit, createDocsRegistration } from "./docsAgent";
import { presenceExtension } from "./presence";

const DEBOUNCE_MS = 300;
const ATTACH_POLL_MS = 250;

/** What the hook needs of the live editor's ref. */
export interface AgentEditorRef {
  view: EditorView | null;
  getMarkdown(): string;
  /** Installs an extension that stays across documents (null removes it). */
  setAgentExtension?(ext: Extension | null): void;
}

export interface UseDocsAgentOptions {
  agent: AppletAgent | undefined;
  editorRef: RefObject<AgentEditorRef | null>;
  getFilePath(): string | null;
  openFile(path: string): Promise<void>;
  getStatus(): AgentStatus;
  /** One more extension for the live editor, the same object for the life of the page. */
  extension?: Extension;
}

export function useDocsAgent(options: UseDocsAgentOptions): void {
  const opts = useRef(options);
  opts.current = options;
  const { agent } = options;

  useEffect(() => {
    if (!agent) return;
    const tracker = createBlockIdTracker();
    let view: EditorView | null = null;
    const unregister = agent.register(
      createDocsRegistration({
        getView: () => view,
        tracker,
        getMarkdown: () => opts.current.editorRef.current?.getMarkdown() ?? "",
        getFile: () => ({ path: opts.current.getFilePath() }),
        openFile: (p) => opts.current.openFile(p),
        getStatus: () => opts.current.getStatus(),
        agent,
      }),
    );

    let lastPath: string | null = opts.current.getFilePath();
    const edited: number[] = [];
    let editTimer: ReturnType<typeof setTimeout> | null = null;
    let selectionTimer: ReturnType<typeof setTimeout> | null = null;

    const fileCheck = () => {
      const path = opts.current.getFilePath();
      if (path === lastPath) return false;
      lastPath = path;
      if (editTimer) clearTimeout(editTimer);
      editTimer = null;
      edited.length = 0;
      // Marks name positions in the previous file.
      agent.presence.clear();
      agent.emit({ kind: "doc.file.opened", actor: "human", summary: path ?? "(none)" });
      return true;
    };

    const flushEdits = () => {
      editTimer = null;
      if (!edited.length) return;
      const ids = new Set<string>();
      for (const p of edited) {
        const id = tracker.idAt(p);
        if (id) ids.add(id);
      }
      edited.length = 0;
      if (!ids.size) return;
      agent.emit({ kind: "doc.edited", actor: "human", summary: `${ids.size} block(s) edited`, ids: [...ids] });
    };

    const onUpdate = (u: ViewUpdate) => {
      if (u.docChanged) tracker.apply(u.changes, u.state.doc);
      if (fileCheck()) return;
      const byAgent = u.transactions.some((tr) => tr.annotation(agentEdit));
      if (u.docChanged && !byAgent) {
        // Keep the edited places current with this change, then add its own.
        for (let i = 0; i < edited.length; i++) edited[i] = u.changes.mapPos(edited[i], -1);
        u.changes.iterChangedRanges((_fA, _tA, fromB, toB) => {
          if (edited.length < 200) edited.push(fromB, toB);
        });
        if (editTimer) clearTimeout(editTimer);
        editTimer = setTimeout(flushEdits, DEBOUNCE_MS);
      }
      if (u.selectionSet && !byAgent) {
        if (selectionTimer) clearTimeout(selectionTimer);
        selectionTimer = setTimeout(() => {
          selectionTimer = null;
          const v = view;
          if (!v) return;
          const { from, to } = v.state.selection.main;
          const id = tracker.idAt(from);
          agent.emit({
            kind: "doc.selection",
            actor: "human",
            summary: from === to ? `cursor in ${id ?? "?"}` : `selected ${to - from} chars in ${id ?? "?"}`,
            ids: id ? [id] : undefined,
          });
        }, DEBOUNCE_MS);
      }
    };

    // Constructed again for every document the editor shows (setState).
    const bridge = ViewPlugin.define((v) => {
      view = v;
      tracker.reset(v.state.doc);
      fileCheck();
      return {
        update: onUpdate,
        destroy() {
          if (view === v) view = null;
        },
      };
    });

    const collab = (RPUI as { collaboration?: typeof RPUI.collaboration }).collaboration;
    const room = collab && agent.roomKey ? collab.room(agent.roomKey) : null;
    const extension: Extension = [
      bridge,
      room
        ? presenceExtension(room, {
            resolveBlock: (id) => tracker.rangeOf(id),
            colorVar: collab!.colorVar,
            ensureStyles: collab!.ensureCollabStyles,
            idleAfterMs: collab!.IDLE_AFTER_MS,
          })
        : [],
      opts.current.extension ?? [],
    ];

    // The editor mounts after this page and can be replaced; follow its view.
    // (The ref object itself is rebuilt on every render.)
    let installedView: EditorView | null = null;
    const install = () => {
      const ref = opts.current.editorRef.current;
      if (!ref?.setAgentExtension || !ref.view || ref.view === installedView) return;
      ref.setAgentExtension(extension);
      installedView = ref.view;
    };
    install();
    const poll = setInterval(install, ATTACH_POLL_MS);

    return () => {
      clearInterval(poll);
      opts.current.editorRef.current?.setAgentExtension?.(null);
      installedView = null;
      view = null;
      if (editTimer) clearTimeout(editTimer);
      if (selectionTimer) clearTimeout(selectionTimer);
      unregister();
      agent.presence.clear();
    };
  }, [agent]);
}
