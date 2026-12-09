// Wires the Docs editor to ctx.agent (agent view contract, APP14.AgentViewBridge).
// Registers the Docs view actions, keeps block ids current, and reports the
// person's edits, selection and file switches as change events.

import { useEffect, useRef, type RefObject } from "react";
import { markdownToHtml } from "@rightplace/markdown-editor";
// Namespace imports: on an older host these modules lack the Collaboration UI
// (APP16.CollaborationPresence) and the agent's marks are simply not drawn.
import * as MarkdownEditorPkg from "@rightplace/markdown-editor";
import * as RPUI from "@rightplace/ui";
import type { AgentStatus, AppletAgent } from "@rightplace/applet-sdk/v2";
import { createBlockIdTracker } from "./blockIds";
import { AGENT_META, createDocsRegistration, type DocsEditorLike } from "./docsAgent";

const DEBOUNCE_MS = 300;
const ATTACH_POLL_MS = 250;

interface TransactionLike {
  docChanged: boolean;
  selectionSet?: boolean;
  steps: { getMap(): { forEach(fn: (oldStart: number, oldEnd: number, newStart: number, newEnd: number) => void): void } }[];
  mapping: { slice(from: number): { map(pos: number, assoc?: number): number }; mapResult(pos: number): { pos: number; deleted: boolean } };
  getMeta(key: string): unknown;
}

type LiveEditor = DocsEditorLike & {
  registerPlugin?(plugin: unknown): unknown;
  unregisterPlugin?(key: unknown): unknown;
  on(event: "transaction", fn: (p: { transaction: TransactionLike }) => void): void;
  off(event: "transaction", fn: (p: { transaction: TransactionLike }) => void): void;
  isDestroyed?: boolean;
};

export interface UseDocsAgentOptions {
  agent: AppletAgent | undefined;
  /** `editor` is the TipTap editor the block actions use; the live Markdown editor has none, so
   *  the block actions report that no editor is attached (port pending). */
  editorRef: RefObject<{ editor?: unknown; getMarkdown(): string } | null>;
  getFilePath(): string | null;
  openFile(path: string): Promise<void>;
  getStatus(): AgentStatus;
}

export function useDocsAgent(options: UseDocsAgentOptions): void {
  const opts = useRef(options);
  opts.current = options;
  const { agent } = options;

  useEffect(() => {
    if (!agent) return;
    const tracker = createBlockIdTracker();
    const live = (): LiveEditor | null => {
      const e = opts.current.editorRef.current?.editor as unknown as LiveEditor | null;
      return e && !e.isDestroyed ? e : null;
    };
    const unregister = agent.register(
      createDocsRegistration({
        getEditor: live,
        tracker,
        toHtml: markdownToHtml,
        getMarkdown: () => opts.current.editorRef.current?.getMarkdown() ?? "",
        getFile: () => ({ path: opts.current.getFilePath() }),
        openFile: (p) => opts.current.openFile(p),
        getStatus: () => opts.current.getStatus(),
        agent,
      }),
    );

    // Collaboration UI: the agent's caret, selection and highlights are drawn
    // in the editor from the room the host's agent bridge writes.
    const collab = (RPUI as { collaboration?: typeof RPUI.collaboration }).collaboration;
    const pkg = MarkdownEditorPkg as Partial<typeof MarkdownEditorPkg>;
    const room = collab && agent.roomKey ? collab.room(agent.roomKey) : null;
    const makePlugin = () =>
      room && pkg.createPresencePlugin
        ? pkg.createPresencePlugin(room, {
            resolveBlock: (id) => tracker.rangeOf(id),
            colorVar: collab!.colorVar,
            ensureStyles: collab!.ensureCollabStyles,
            idleAfterMs: collab!.IDLE_AFTER_MS,
          })
        : null;
    let pluginOn: LiveEditor | null = null;
    const detachPresence = () => {
      if (pluginOn && !pluginOn.isDestroyed && pkg.presencePluginKey) pluginOn.unregisterPlugin?.(pkg.presencePluginKey);
      pluginOn = null;
    };
    const attachPresence = (e: LiveEditor) => {
      detachPresence();
      const plugin = makePlugin();
      if (!plugin || !e.registerPlugin) return;
      e.registerPlugin(plugin);
      pluginOn = e;
    };

    let attached: LiveEditor | null = null;
    let lastPath: string | null = null;
    const editedIds = new Set<string>();
    let editTimer: ReturnType<typeof setTimeout> | null = null;
    let selectionTimer: ReturnType<typeof setTimeout> | null = null;

    const flushEdits = () => {
      editTimer = null;
      if (!editedIds.size) return;
      const ids = [...editedIds];
      editedIds.clear();
      agent.emit({ kind: "doc.edited", actor: "human", summary: `${ids.length} block(s) edited`, ids });
    };

    const onTransaction = ({ transaction: tr }: { transaction: TransactionLike }) => {
      const e = attached;
      if (!e) return;
      const path = opts.current.getFilePath();
      if (path !== lastPath) {
        lastPath = path;
        tracker.reset(e.state.doc);
        // Marks name positions in the previous file.
        agent.presence.clear();
        agent.emit({ kind: "doc.file.opened", actor: "human", summary: path ?? "(none)" });
        return;
      }
      if (tr.docChanged) {
        tracker.apply(tr.mapping, e.state.doc);
        if (!tr.getMeta(AGENT_META) && !tr.getMeta("preventUpdate")) {
          tr.steps.forEach((step, i) => {
            const rest = tr.mapping.slice(i + 1);
            step.getMap().forEach((_os, _oe, ns, ne) => {
              for (const p of [rest.map(ns), rest.map(ne, -1)]) {
                const id = tracker.idAt(p);
                if (id) editedIds.add(id);
              }
            });
          });
          if (editTimer) clearTimeout(editTimer);
          editTimer = setTimeout(flushEdits, DEBOUNCE_MS);
        }
      }
      if (tr.selectionSet && !tr.getMeta(AGENT_META)) {
        if (selectionTimer) clearTimeout(selectionTimer);
        selectionTimer = setTimeout(() => {
          selectionTimer = null;
          const cur = attached;
          if (!cur) return;
          const { from, to } = cur.state.selection;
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

    // The editor instance appears after mount and can be replaced; follow it.
    const attach = () => {
      const e = live();
      if (e === attached) return;
      attached?.off("transaction", onTransaction);
      attached = e;
      if (!e) {
        detachPresence();
        return;
      }
      lastPath = opts.current.getFilePath();
      tracker.reset(e.state.doc);
      e.on("transaction", onTransaction);
      attachPresence(e);
    };
    attach();
    const poll = setInterval(attach, ATTACH_POLL_MS);

    return () => {
      clearInterval(poll);
      attached?.off("transaction", onTransaction);
      attached = null;
      detachPresence();
      if (editTimer) clearTimeout(editTimer);
      if (selectionTimer) clearTimeout(selectionTimer);
      unregister();
      agent.presence.clear();
    };
  }, [agent]);
}
