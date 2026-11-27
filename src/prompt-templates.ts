// Docs applet — Prompt Templates config (Level 1: dynamic engine + context).
// Two SCOPES (see 2026-07-02-prompt-templates-design.md + the context-menu
// pattern skill):
//   • APPLET scope — opened from the resource-header button. Terse
//     identity + tools for the whole docs library; no single doc body.
//   • ITEM scope — opened from a doc's right-click "Get context" menu item.
//     Scoped to one doc (its path + body).
//
// Skill titles/descriptions mirror applet.json `skills[]` so chips render with
// readable labels without pulling the whole (large) manifest into the bundle.

import type { PromptTemplateDescriptor, PromptTemplateSkillRef } from "@rightplace/ui"
import libraryOverviewBody from "../prompts/library-overview.md?raw"
import findDocBody from "../prompts/find-doc.md?raw"
import searchWorkflowBody from "../prompts/search-workflow.md?raw"
import editDocBody from "../prompts/edit-open-doc.md?raw"

export const DOCS_PROMPT_SKILLS: PromptTemplateSkillRef[] = [
  { id: "search-and-navigate", title: "Search and Navigate the Docs Library", description: "Find documents by keyword, tag, or folder path." },
  { id: "create-and-edit-documents", title: "Create and Edit Documents", description: "Create new docs or update existing ones." },
]

export const DOCS_PROMPT_TOOLS: string[] = [
  "@rightplace/docs.readFile",
  "@rightplace/docs.writeFile",
  "@rightplace/docs.listEntries",
  "@rightplace/docs.searchDocs",
]

/** Applet-scope — header button. Whole-library orientation, no doc body. */
export const DOCS_APPLET_TEMPLATES: PromptTemplateDescriptor[] = [
  {
    id: "library-overview",
    title: "Library overview",
    description: "Identity + tools for the whole docs resource.",
    body: libraryOverviewBody,
    sections: [{ key: "browse", label: "Browse commands", default: true }],
    customPrompt: { label: "What do you want to do across this docs library?" },
    suggests: {
      skills: ["search-and-navigate"],
      tools: ["@rightplace/docs.listEntries", "@rightplace/docs.searchDocs"],
    },
  },
  {
    id: "find-doc",
    title: "Find a doc",
    description: "Locate a doc by title, keyword, or folder via rprp.",
    body: findDocBody,
    // One purposeful question — what the user is looking for — wired to
    // {{form.query}} as the search intent.
    fields: [
      {
        key: "query",
        type: "textarea",
        label: "Which doc do you want to find?",
        placeholder: "Title, keyword, or what it's about",
      },
    ],
    sections: [{ key: "find", label: "Find commands", default: true }],
    customPrompt: { label: "Any other detail to narrow the search?" },
    suggests: {
      skills: ["search-and-navigate"],
      tools: ["@rightplace/docs.searchDocs", "@rightplace/docs.listEntries", "@rightplace/docs.readFile"],
    },
  },
  {
    id: "search-workflow",
    title: "Find & edit a doc",
    description: "How to search, read, and write any doc via rprp.",
    body: searchWorkflowBody,
    // Two purposeful questions drive the prompt: which doc, and the change.
    // Wired to {{form.target}} / {{form.change}} in the body.
    fields: [
      {
        key: "target",
        type: "textarea",
        label: "Which doc do you want to find?",
        placeholder: "Title, keyword, or what it's about",
      },
      {
        key: "change",
        type: "textarea",
        label: "How do you want to update it?",
        placeholder: "Describe the edit",
      },
    ],
    sections: [
      { key: "find", label: "Find commands", default: true },
      { key: "edit", label: "Read & edit commands", default: true },
    ],
    customPrompt: { label: "Anything else the agent should know?" },
    suggests: {
      skills: ["search-and-navigate", "create-and-edit-documents"],
      tools: ["@rightplace/docs.readFile", "@rightplace/docs.writeFile", "@rightplace/docs.searchDocs"],
    },
  },
]

/** Item-scope — a doc's right-click "Get context". Scoped to one doc. */
export const DOCS_ITEM_TEMPLATES: PromptTemplateDescriptor[] = [
  {
    id: "edit-doc",
    title: "Edit this doc",
    description: "Locate, read, and edit the selected doc via rprp.",
    body: editDocBody,
    // Purposeful form — the chosen intent becomes the prompt's stated goal via
    // {{form.intent}}. Radio renders the choices inline as a segmented control.
    fields: [
      {
        key: "intent",
        type: "radio",
        label: "What do you want to do with this doc?",
        options: [
          { value: "Understand what this doc covers", label: "Understand" },
          { value: "Edit and update this doc", label: "Edit" },
          { value: "Summarize this doc", label: "Summarize" },
          { value: "Rewrite this doc", label: "Rewrite" },
        ],
      },
    ],
    sections: [
      { key: "workflow", label: "Workflow commands", default: true },
      // Off by default — the full doc body is heavy; the agent can read it via
      // the workflow's readFile command. User opts in when they want it inline.
      { key: "content", label: "Doc content", default: false },
      { key: "notes", label: "Tool notes", default: true },
    ],
    // The intent radio already asks "what do you want to do" — keep the custom
    // box for specifics so the two don't overlap.
    customPrompt: { label: "Anything specific about {{context.docName}} the agent should know?" },
    suggests: {
      skills: ["search-and-navigate", "create-and-edit-documents"],
      tools: ["@rightplace/docs.readFile", "@rightplace/docs.writeFile", "@rightplace/docs.listEntries", "@rightplace/docs.searchDocs"],
    },
  },
]
