# Welcome to RightPlace Docs

This is your project's documentation space — a local-first wiki for specs, notes, runbooks, and anything your team needs to stay aligned. Everything is stored as plain markdown files in your project folder.

## Getting Started

Right-click the file tree on the left to create new files and folders. Every file you create is automatically saved as `.md` so it renders as rich text here and stays readable anywhere else.

1. **Create a file** — Right-click in the file tree and select "New File". Give it a name and start writing.
2. **Organize with folders** — Group related docs into folders (e.g. `architecture/`, `guides/`, `meeting-notes/`).
3. **Save your work** — Press **Cmd+S** (or Ctrl+S) to save the current file back to disk.

## Formatting Guide

Use the toolbar or type markdown directly — both work. Here's what's available:

### Text Styles

- **Bold text** for emphasis
- *Italic text* for softer emphasis
- `inline code` for variable names, commands, or file paths
- ==Highlighted text== for calling attention to something

### Headings

Use H1 for page titles, H2 for major sections, H3 for subsections. The toolbar has buttons for all three.

### Lists

Bullet lists for unordered items:

- First item
- Second item
  - Nested item
  - Another nested item
- Third item

Numbered lists for sequential steps:

1. Open the project
2. Navigate to the docs section
3. Start writing

### Task Lists

Track progress with checkboxes:

- [x] Set up the docs folder
- [x] Read through this guide
- [ ] Create your first custom doc
- [ ] Add a folder for your architecture notes
- [ ] Write down your project's key decisions

### Code Blocks

Wrap code in fenced blocks with language hints for syntax highlighting:

```javascript
const project = await loadProject(id);
console.log(project.name);
```

```sql
SELECT * FROM resources WHERE project_id = ?;
```

### Blockquotes

> Use blockquotes for callouts, important notes, or quoting external sources. They stand out visually and help break up long documents.

### Horizontal Rules

Use a horizontal rule to separate distinct sections:

---

## Tips

- **One doc per topic** — Keep docs focused. A short, clear doc is better than a long, sprawling one.
- **Use folders** — Even a simple structure like `guides/` and `references/` helps as docs grow.
- **Link between docs** — Reference other files by name so readers can navigate your knowledge base.
- **Review regularly** — Outdated docs are worse than no docs. Update or archive as things change.

## What's Next

Delete this file or edit it to match your project. This is your space — make it yours.
