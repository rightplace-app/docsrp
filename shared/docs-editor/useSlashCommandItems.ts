import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";

function callDocs<T>(verb: string, params: Record<string, unknown>): Promise<T> {
  return invoke<T>("cmd_method_invoke_devtool", { name: `@rightplace/docs.${verb}`, resourceId: "", paneId: null, params });
}

export function useSlashCommandItems(
  folderPath: string | undefined,
  onWikiLinkCreate?: (selection?: string) => Promise<{ target: string; resourceId?: string } | null>,
  /** The host editor has `[[` autocomplete: the item types `[[` and the suggestions take over. */
  suggestLinks = false,
) {
  return useCallback((query: string) => {
    const q = query.toLowerCase();
    const items: Array<{
      id: string;
      label: string;
      icon?: string;
      group: string;
      action: (e: any) => void;
    }> = [];

    // Format group
    items.push(
      ...["₁", "₂", "₃", "₄", "₅", "₆"].map((subscript, index) => {
        const level = index + 1;
        return {
          id: `h${level}`,
          label: `Heading ${level}`,
          icon: `H${subscript}`,
          group: "Format",
          action: (editor: any) => editor.chain().focus().toggleHeading({ level }).run(),
        };
      }),
      { id: "bullet", label: "Bullet List", icon: "•", group: "Format", action: (e: any) => e.chain().focus().toggleBulletList().run() },
      { id: "numbered", label: "Numbered List", icon: "1.", group: "Format", action: (e: any) => e.chain().focus().toggleOrderedList().run() },
      { id: "task", label: "Task List", icon: "☑", group: "Format", action: (e: any) => e.chain().focus().toggleTaskList().run() },
      { id: "quote", label: "Blockquote", icon: "❝", group: "Format", action: (e: any) => e.chain().focus().toggleBlockquote().run() },
      { id: "code", label: "Code Block", icon: "<>", group: "Format", action: (e: any) => e.chain().focus().toggleCodeBlock().run() },
      { id: "hr", label: "Horizontal Rule", icon: "—", group: "Format", action: (e: any) => e.chain().focus().setHorizontalRule().run() },
      { id: "table", label: "Table", icon: "⊞", group: "Format", action: (e: any) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    );

    // Insert group — callouts
    const calloutIcons: Record<string, string> = { info: "ℹ", tip: "💡", warning: "⚠", danger: "⚡", note: "✏", success: "✓" };
    for (const type of ["info", "tip", "warning", "danger", "note", "success"]) {
      items.push({
        id: `callout-${type}`,
        label: `${type.charAt(0).toUpperCase() + type.slice(1)} Callout`,
        icon: calloutIcons[type],
        group: "Insert",
        action: (e: any) => {
          e.chain().focus().insertContent({
            type: "callout",
            attrs: { type, title: "", collapsible: false, collapsed: false },
            content: [{ type: "paragraph" }],
          }).run();
        },
      });
    }

    // Link group
    if (suggestLinks) {
      items.push({
        id: "wiki-link",
        label: "Link to doc...",
        icon: "↗",
        group: "Link",
        action: (e: any) => {
          e.chain().focus().insertContent("[[").run();
        },
      });
    } else if (onWikiLinkCreate) {
      items.push({
        id: "wiki-link",
        label: "Link to doc...",
        icon: "↗",
        group: "Link",
        action: async (e: any) => {
          const result = await onWikiLinkCreate();
          if (result) {
            e.chain().focus().insertContent({
              type: "wikiLink",
              attrs: { target: result.target, resourceId: result.resourceId || "" },
            }).run();
          }
        },
      });
    }

    // Template group
    if (folderPath) {
      items.push({
        id: "template",
        label: "Insert template...",
        icon: "📄",
        group: "Template",
        action: async (e: any) => {
          try {
            const templates = await callDocs<Array<{ name: string; fileName: string }>>("listTemplates", { folderPath });
            if (templates.length === 0) return;
            const templateName = templates[0]?.fileName;
            if (!templateName) return;
            const content = await callDocs<string>("getTemplate", { folderPath, templateName });
            if (content) {
              e.chain().focus().insertContent(content).run();
            }
          } catch { /* template commands may not be available */ }
        },
      });
    }

    // Filter by query
    if (q) {
      return items.filter((item) => item.label.toLowerCase().includes(q));
    }
    return items;
  }, [folderPath, onWikiLinkCreate]);
}
