// The Docs Markdown editor: CodeMirror 6 with Live Preview (design
// docs/design/docs-applet/live-markdown-editor.md). It edits the note body text itself, draws only
// the visible lines, and so opens and edits files of several megabytes without blocking the window.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { LanguageDescription, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { Compartment, EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { drawSelection, dropCursor, EditorView, keymap } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { python } from "@codemirror/lang-python";
import { sql } from "@codemirror/lang-sql";
import { rust } from "@codemirror/lang-rust";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, useAppletStateBridge } from "@rightplace/ui";
import {
  Bold,
  CheckSquare,
  Code,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Move,
  Quote,
  Redo2,
  Replace as ReplaceIcon,
  SquareCode,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  codeBlock,
  headingLevelAt,
  insertBlock,
  liveCommands,
  type LiveCommands,
  setHeading,
  TABLE_TEMPLATE,
  toggleInline,
  toggleList,
  toggleQuote,
} from "./commands.js";
import { headingFolds } from "./headingFolds";
import { editLink, linkPopover } from "./linkPopover.js";
import { editWikiLink, wikiLinkPopover } from "./wikiLinkPopover.js";
import { livePreview, livePreviewHost, selectedImageField, setSelectedImageEffect, type LiveImageClick, type LivePreviewHost, sourceModeEffect } from "./livePreview.js";
import { countText, type LiveHeading, scanHeadings } from "./outline.js";
import {
  findCount,
  findNext,
  findPrevious,
  findQueryField,
  liveFind,
  makeQuery,
  replaceAll,
  replaceCurrent,
  setFindQuery,
} from "./search.js";
import "./live-editor.css";

/** Above this many characters `onChange` is called at most every LARGE_CHANGE_MS. */
const LARGE_DOC = 1_000_000;
const LARGE_CHANGE_MS = 250;
const OUTLINE_MS = 300;
const VIEW_SAVE_MS = 400;

export interface LiveSlashItem {
  id: string;
  label: string;
  icon?: string;
  description?: string;
  group: string;
  action: (commands: LiveCommands) => void;
}

export interface LiveLinkTarget {
  id: string;
  label: string;
  description?: string;
  target: string;
  create?: boolean;
}

export interface LiveMarkdownEditorProps {
  onChange?: (markdown: string) => void;
  onImageDrop?: (file: File) => Promise<string>;
  /** Called when an HTML5 file drop was handled by the editor, so a parallel native drop can skip duplicating it. */
  onHtmlImageDrop?: () => void;
  /** Called when the selected image's Replace action is chosen. */
  onImageReplace?: (image: LiveImageClick) => void;
  onImagePaste?: (file: File) => Promise<string>;
  onImageInsert?: () => Promise<string | null>;
  captureImageInsertionGuard?: () => () => boolean;
  resolveImageSrc?: (src: string) => string;
  /** Turns an inserted image URL back into the Markdown path (the inverse of resolveImageSrc). */
  unresolveImageSrc?: (src: string) => string;
  onStatsChange?: (stats: { wordCount: number; charCount: number }) => void;
  onContextMenu?: (event: MouseEvent) => void;
  /** Opens a Markdown link address (the host's browser helper). */
  onOpenLink?: (url: string) => void;
  getSlashCommandItems?: (query: string) => LiveSlashItem[];
  onWikiLinkClick?: (target: string, anchor?: string) => void;
  resolveWikiLink?: (target: string) => unknown | null;
  getLinkTargets?: (query: string) => LiveLinkTarget[] | Promise<LiveLinkTarget[]>;
  onCreateLinkTarget?: (target: string) => void;
  onTagClick?: (tag: string) => void;
  onHeadingsChange?: (headings: LiveHeading[]) => void;
  /** ArrowUp on the first visual line, with no selection. Return true when it moved the focus. */
  onArrowUpAtTop?: () => boolean;
  toolbarContainer?: HTMLElement | null;
  toolbarExtra?: React.ReactNode;
  /** Shown above the text inside the editor's scroll area, so it scrolls away with the document. */
  scrollHeader?: React.ReactNode;
  /** Persists `{scrollTop, anchor, head}` per document (applet state `ui:live:<stateId>`). */
  stateId?: string;
  readOnly?: boolean;
  /** Plain Markdown, no Live Preview. */
  sourceMode?: boolean;
  className?: string;
}

export interface LiveSearch {
  set(query: string, replace: string, caseSensitive: boolean): void;
  next(): void;
  prev(): void;
  replaceOne(replace: string): void;
  replaceAll(replace: string): void;
  clear(): void;
  count(): { current: number; total: number };
}

export interface LiveMarkdownEditorRef {
  view: EditorView | null;
  focus(): void;
  blur(): void;
  isEmpty(): boolean;
  getMarkdown(): string;
  /** Kept for the content cache, which stores Markdown only. */
  getHTML(): string;
  setContent(markdown: string): void;
  captureDocumentGuard(): () => boolean;
  focusAt(offset: number): void;
  lineOffset(line: number): number;
  headings(): LiveHeading[];
  insertImageAt(at: { from: number; to: number }, url: string, alt?: string): void;
  insertWikiLink(from: number, to: number, target: string, alias?: string): void;
  getCursor(): number;
  setCursor(offset: number): void;
  getSelection(): { from: number; to: number; text: string };
  setSelection(from: number, to: number): void;
  replaceSelection(text: string): void;
  searchInDoc(query: string, opts?: { regex?: boolean; caseSensitive?: boolean }): Array<{ from: number; to: number }>;
  search: LiveSearch;
  /** The agent view's extension (APP14.AgentViewBridge); kept across documents. null removes it. */
  setAgentExtension(ext: Extension | null): void;
}

const FENCE_LANGUAGES = [
  LanguageDescription.of({ name: "JavaScript", alias: ["js", "jsx", "javascript", "mjs", "cjs"], support: javascript({ jsx: true }) }),
  LanguageDescription.of({ name: "TypeScript", alias: ["ts", "tsx", "typescript"], support: javascript({ jsx: true, typescript: true }) }),
  LanguageDescription.of({ name: "JSON", alias: ["json", "jsonc"], support: json() }),
  LanguageDescription.of({ name: "CSS", alias: ["css", "scss", "less"], support: css() }),
  LanguageDescription.of({ name: "HTML", alias: ["html", "xml", "svg"], support: html() }),
  LanguageDescription.of({ name: "Python", alias: ["py", "python"], support: python() }),
  LanguageDescription.of({ name: "SQL", alias: ["sql", "sqlite", "postgres", "mysql"], support: sql() }),
  LanguageDescription.of({ name: "Rust", alias: ["rs", "rust"], support: rust() }),
];

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_EXT_RE.test(file.name);
}

function extractDroppedImageUrl(dt: DataTransfer | null): { src: string; alt: string } | null {
  if (!dt) return null;
  const html = dt.getData("text/html");
  if (html) {
    const imgMatch = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/i.exec(html);
    const src = imgMatch?.[1] ?? imgMatch?.[2];
    if (src && (/^https?:\/\//i.test(src) || src.startsWith("data:image/"))) {
      const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(imgMatch![0]);
      return { src, alt: altMatch?.[1] ?? altMatch?.[2] ?? "" };
    }
  }
  const uri = dt.getData("text/uri-list").split(/\r?\n/).find((line) => line && !line.startsWith("#"))?.trim();
  if (uri && /^https?:\/\//i.test(uri) && IMAGE_EXT_RE.test(uri.split(/[?#]/, 1)[0])) {
    return { src: uri, alt: "" };
  }
  return null;
}

/** Shift+Enter inside a list/task item inserts a continuation line indented to match the item text. */
export function insertListContinuation(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  let itemIndent: string | null = null;
  const direct = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/.exec(line.text);
  if (direct) {
    itemIndent = direct[1];
  } else {
    let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(sel.head, -1);
    while (node && node.name !== "ListItem") node = node.parent;
    if (node) {
      const firstLine = state.doc.lineAt(node.from);
      itemIndent = /^(\s*)/.exec(firstLine.text)?.[1] ?? "";
    }
  }
  if (itemIndent === null) return false;
  const insert = `\n${itemIndent}  `;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: EditorSelection.cursor(sel.from + insert.length),
    userEvent: "input",
    scrollIntoView: true,
  });
  return true;
}

/** ArrowUp leaves the editor (to the title above it) only from the first visual line. */
export function arrowUpAtTop(view: EditorView, leave: (() => boolean) | undefined): boolean {
  if (!leave) return false;
  const { main, ranges } = view.state.selection;
  if (ranges.length > 1 || !main.empty) return false;
  if (view.state.doc.lineAt(main.head).number !== 1) return false;
  // A wrapped first line: only its first visual row leaves.
  const here = view.coordsAtPos(main.head);
  const start = view.coordsAtPos(0);
  if (here && start && here.top > start.top + 1) return false;
  return leave();
}

function lineSeparatorFor(text: string): string | undefined {
  const crlf = text.split("\r\n").length - 1;
  if (!crlf) return undefined;
  const lf = text.split("\n").length - 1 - crlf;
  return crlf > lf ? "\r\n" : undefined;
}

function findInText(text: string, query: string, opts?: { regex?: boolean; caseSensitive?: boolean }) {
  const out: Array<{ from: number; to: number }> = [];
  if (!query) return out;
  let re: RegExp;
  try {
    re = new RegExp(opts?.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), opts?.caseSensitive ? "g" : "gi");
  } catch {
    return out;
  }
  for (let m; (m = re.exec(text)) && out.length < 10000;) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    out.push({ from: m.index, to: m.index + m[0].length });
  }
  return out;
}

export const LiveMarkdownEditor = forwardRef<LiveMarkdownEditorRef, LiveMarkdownEditorProps>(function LiveMarkdownEditor(props, ref) {
  const { toolbarContainer, toolbarExtra, scrollHeader, stateId, readOnly = false, sourceMode = false, className } = props;
  const [scrollHeaderHost, setScrollHeaderHost] = useState<HTMLElement | null>(null);
  const [selectedImage, setSelectedImage] = useState<LiveImageClick | null>(null);
  const [imageToolbarPos, setImageToolbarPos] = useState<{ left: number; top: number } | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const hostRef = useRef<LivePreviewHost>({});
  hostRef.current = {
    resolveImageSrc: props.resolveImageSrc,
    resolveWikiLink: props.resolveWikiLink,
    onWikiLinkClick: props.onWikiLinkClick,
    onTagClick: props.onTagClick,
    openLink: (url) => {
      const open = propsRef.current.onOpenLink;
      if (open) open(url);
      else window.open(url, "_blank", "noopener");
    },
  };
  const parentRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const generationRef = useRef(0);
  const loadingRef = useRef(false);
  const changeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outlineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const headingsRef = useRef<LiveHeading[]>([]);
  const [headingLevel, setHeadingLevel] = useState(0);
  const editableCompartment = useRef(new Compartment()).current;
  const separatorCompartment = useRef(new Compartment()).current;
  const agentCompartment = useRef(new Compartment()).current;
  const agentExtensionRef = useRef<Extension | null>(null);
  const bridge = useAppletStateBridge();
  const bridgeRef = useRef(bridge);
  bridgeRef.current = bridge;
  const stateIdRef = useRef(stateId);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const sourceModeRef = useRef(sourceMode);
  sourceModeRef.current = sourceMode;
  const viewSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const emitChange = useCallback((view: EditorView) => {
    const onChange = propsRef.current.onChange;
    if (!onChange) return;
    if (view.state.doc.length <= LARGE_DOC) {
      onChange(view.state.sliceDoc());
      return;
    }
    if (changeTimerRef.current) return;
    changeTimerRef.current = setTimeout(() => {
      changeTimerRef.current = null;
      if (viewRef.current === view) propsRef.current.onChange?.(view.state.sliceDoc());
    }, LARGE_CHANGE_MS);
  }, []);

  /** A pending throttled change is delivered now (before a save or a document switch). */
  const flushChange = useCallback(() => {
    if (!changeTimerRef.current) return;
    clearTimeout(changeTimerRef.current);
    changeTimerRef.current = null;
    const view = viewRef.current;
    if (view) propsRef.current.onChange?.(view.state.sliceDoc());
  }, []);

  const runOutline = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    headingsRef.current = scanHeadings(view.state.doc);
    propsRef.current.onHeadingsChange?.(headingsRef.current);
    propsRef.current.onStatsChange?.(countText(view.state.doc));
  }, []);

  const scheduleOutline = useCallback((delay = OUTLINE_MS) => {
    if (outlineTimerRef.current) clearTimeout(outlineTimerRef.current);
    outlineTimerRef.current = setTimeout(() => {
      outlineTimerRef.current = null;
      runOutline();
    }, delay);
  }, [runOutline]);

  const viewSnapshot = useCallback(() => {
    const view = viewRef.current;
    if (!view) return null;
    const { anchor, head } = view.state.selection.main;
    return JSON.stringify({ scrollTop: view.scrollDOM.scrollTop, anchor, head });
  }, []);

  const saveViewState = useCallback((id: string | undefined = stateIdRef.current) => {
    const value = viewSnapshot();
    if (!id || !value || !bridgeRef.current) return;
    void bridgeRef.current.set(`ui:live:${id}`, value).catch(() => {});
  }, [viewSnapshot]);

  const scheduleViewSave = useCallback(() => {
    if (viewSaveTimerRef.current) clearTimeout(viewSaveTimerRef.current);
    viewSaveTimerRef.current = setTimeout(() => {
      viewSaveTimerRef.current = null;
      saveViewState();
    }, VIEW_SAVE_MS);
  }, [saveViewState]);

  const restoreViewState = useCallback((generation: number) => {
    const id = stateIdRef.current;
    const b = bridgeRef.current;
    if (!id || !b) return;
    void b.get(`ui:live:${id}`).then((raw) => {
      const view = viewRef.current;
      if (!raw || !view || generationRef.current !== generation) return;
      try {
        const saved = JSON.parse(raw) as { scrollTop?: number; anchor?: number; head?: number };
        const len = view.state.doc.length;
        const anchor = Math.min(len, Math.max(0, saved.anchor ?? 0));
        const head = Math.min(len, Math.max(0, saved.head ?? anchor));
        view.dispatch({ selection: EditorSelection.single(anchor, head) });
        requestAnimationFrame(() => {
          if (viewRef.current === view && generationRef.current === generation && typeof saved.scrollTop === "number") {
            view.scrollDOM.scrollTop = saved.scrollTop;
          }
        });
      } catch {
        /* a broken record is ignored */
      }
    }).catch(() => {});
  }, []);

  const toMarkdownSrc = useCallback((url: string) => propsRef.current.unresolveImageSrc?.(url) ?? url, []);

  const insertImageFile = useCallback(async (view: EditorView, file: File, save: (file: File) => Promise<string>) => {
    const guard = propsRef.current.captureImageInsertionGuard?.();
    const generation = generationRef.current;
    const at = view.state.selection.main;
    const url = await save(file);
    if (!url || viewRef.current !== view || generationRef.current !== generation || (guard && !guard())) return;
    insertImage(view, { from: Math.min(at.from, view.state.doc.length), to: Math.min(at.to, view.state.doc.length) }, toMarkdownSrc(url), "");
  }, [toMarkdownSrc]);

  const slashSource = useCallback((context: CompletionContext): CompletionResult | null => {
    const get = propsRef.current.getSlashCommandItems;
    if (!get) return null;
    const match = context.matchBefore(/(?:^|\s)\/[\w-]*$/);
    if (!match) return null;
    const slash = match.text.lastIndexOf("/");
    const from = match.from + slash;
    const query = match.text.slice(slash + 1);
    const items = get(query);
    if (!items.length) return null;
    return {
      from,
      filter: false,
      options: items.map((item): Completion => ({
        label: item.label,
        detail: item.icon,
        info: item.description,
        section: item.group,
        apply: (view, _completion, applyFrom, applyTo) => {
          view.dispatch({ changes: { from: applyFrom, to: applyTo, insert: "" } });
          item.action(liveCommands(view));
        },
      })),
    };
  }, []);

  const linkSource = useCallback(async (context: CompletionContext): Promise<CompletionResult | null> => {
    const get = propsRef.current.getLinkTargets;
    if (!get) return null;
    const match = context.matchBefore(/\[\[[^\]\n|#]*$/);
    if (!match) return null;
    const query = match.text.slice(2);
    const items = await get(query);
    if (!items.length) return null;
    // A closing `]]` already typed after the cursor is reused.
    const after = context.state.sliceDoc(context.pos, context.pos + 2);
    return {
      from: match.from,
      to: after === "]]" ? context.pos + 2 : context.pos,
      filter: false,
      options: items.map((item): Completion => ({
        label: item.label,
        detail: item.description,
        section: item.create ? "New" : "Notes",
        apply: (view, _completion, applyFrom, applyTo) => {
          const insert = `[[${item.target}]]`;
          view.dispatch({
            changes: { from: applyFrom, to: applyTo, insert },
            selection: EditorSelection.cursor(applyFrom + insert.length),
          });
          if (item.create) propsRef.current.onCreateLinkTarget?.(item.target);
        },
      })),
    };
  }, []);

  // Created once; documents are swapped with setState.
  const extensionsRef = useRef<Extension[] | null>(null);
  if (!extensionsRef.current) {
    extensionsRef.current = [
      history(),
      drawSelection(),
      dropCursor(),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ autocorrect: "off", autocapitalize: "off", spellcheck: "false", "aria-label": "Document" }),
      markdown({ base: markdownLanguage, codeLanguages: FENCE_LANGUAGES, addKeymap: true, pasteURLAsLink: false }),
      syntaxHighlighting(classHighlighter),
      livePreviewHost.of(hostRef),
      livePreview(),
      linkPopover(),
      wikiLinkPopover(),
      headingFolds(),
      liveFind(),
      autocompletion({ override: [slashSource, linkSource], icons: false, activateOnTyping: true }),
      keymap.of([
        { key: "Mod-b", run: (view) => toggleInline(view, "**") },
        { key: "Mod-i", run: (view) => toggleInline(view, "*") },
        { key: "Mod-Shift-x", run: (view) => toggleInline(view, "~~") },
        { key: "Mod-e", run: (view) => toggleInline(view, "`") },
        { key: "Mod-Shift-h", run: (view) => toggleInline(view, "==") },
        { key: "Mod-k", run: (view) => editWikiLink(view) || editLink(view) },
        ...completionKeymap,
        { key: "ArrowUp", run: (view) => arrowUpAtTop(view, propsRef.current.onArrowUpAtTop) },
        { key: "Shift-Enter", run: (view) => insertListContinuation(view) },
        ...historyKeymap,
        indentWithTab,
        ...defaultKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        const nextImage = update.state.field(selectedImageField, false) ?? null;
        setSelectedImage((previous) => previous === nextImage ? previous : nextImage);
        if (update.docChanged && !loadingRef.current) {
          emitChange(update.view);
          scheduleOutline(update.state.doc.length > LARGE_DOC ? 1000 : OUTLINE_MS);
        }
        if (update.selectionSet || update.docChanged) {
          setHeadingLevel(headingLevelAt(update.state));
          if (!loadingRef.current) scheduleViewSave();
        }
      }),
      EditorView.domEventHandlers({
        scroll: () => { scheduleViewSave(); return false; },
        paste: (event, view) => {
          const save = propsRef.current.onImagePaste;
          const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith("image/"));
          if (!save || !files.length) return false;
          event.preventDefault();
          for (const file of files) void insertImageFile(view, file, save);
          return true;
        },
        dragover: (event) => {
          const types = event.dataTransfer?.types;
          if (!types) return false;
          if (types.includes("Files") || types.includes("text/uri-list") || types.includes("text/html")) {
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
            return true;
          }
          return false;
        },
        drop: (event, view) => {
          if (view.state.readOnly) return false;
          const files = Array.from(event.dataTransfer?.files ?? []);
          const images = files.filter(isImageFile);
          if (images.length) {
            event.preventDefault();
            const save = propsRef.current.onImageDrop;
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.doc.length;
            view.dispatch({ selection: EditorSelection.cursor(pos) });
            propsRef.current.onHtmlImageDrop?.();
            if (save) for (const file of images) void insertImageFile(view, file, save);
            return true;
          }
          if (files.length) {
            event.preventDefault();
            return true;
          }
          const remote = extractDroppedImageUrl(event.dataTransfer);
          if (remote) {
            event.preventDefault();
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.doc.length;
            insertImage(view, { from: pos, to: pos }, toMarkdownSrc(remote.src), remote.alt);
            return true;
          }
          return false;
        },
        contextmenu: (event) => {
          if (!propsRef.current.onContextMenu) return false;
          propsRef.current.onContextMenu(event);
          return event.defaultPrevented;
        },
      }),
    ];
  }

  const createState = useCallback((doc: string, separator?: string) => EditorState.create({
    doc,
    extensions: [
      ...extensionsRef.current!,
      editableCompartment.of([EditorState.readOnly.of(readOnlyRef.current), EditorView.editable.of(!readOnlyRef.current)]),
      separatorCompartment.of(separator ? EditorState.lineSeparator.of(separator) : []),
      agentCompartment.of(agentExtensionRef.current ?? []),
    ],
  }), [editableCompartment, separatorCompartment, agentCompartment]);

  useLayoutEffect(() => {
    const parent = parentRef.current;
    if (!parent) return;
    const view = new EditorView({ state: createState(""), parent });
    viewRef.current = view;
    // The scroll header sits in CodeMirror's scroller before the content. CodeMirror listens on
    // its content element only, so the header's own input and keys stay its own.
    const headerHost = document.createElement("div");
    headerHost.className = "comp-docs-live-editor__scroll-header";
    view.scrollDOM.insertBefore(headerHost, view.contentDOM);
    setScrollHeaderHost(headerHost);
    // A classic (non-overlay) scrollbar narrows the column on one side; the stylesheet pads the
    // other side by the same width so the body stays centred under the title.
    let scrollbar = -1;
    const measureScrollbar = () => {
      // offsetWidth - clientWidth is the scrollbar alone (padding is in both).
      const next = Math.max(0, view.scrollDOM.offsetWidth - view.scrollDOM.clientWidth);
      if (next === scrollbar) return;
      scrollbar = next;
      parent.style.setProperty("--rp-live-scrollbar", `${next}px`);
    };
    const scrollbarObserver = new ResizeObserver(measureScrollbar);
    scrollbarObserver.observe(view.scrollDOM);
    scrollbarObserver.observe(view.contentDOM);
    measureScrollbar();
    // Allow dropping image files onto the empty scroll area below/around .cm-content too.
    const onScrollDragOver = (event: DragEvent) => {
      if (view.contentDOM.contains(event.target as Node)) return;
      const types = event.dataTransfer?.types;
      if (!types) return;
      if (types.includes("Files") || types.includes("text/uri-list") || types.includes("text/html")) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      }
    };
    const onScrollDrop = (event: DragEvent) => {
      if (view.state.readOnly || view.contentDOM.contains(event.target as Node)) return;
      const files = Array.from(event.dataTransfer?.files ?? []);
      const images = files.filter(isImageFile);
      if (images.length) {
        event.preventDefault();
        const save = propsRef.current.onImageDrop;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.doc.length;
        view.dispatch({ selection: EditorSelection.cursor(pos) });
        propsRef.current.onHtmlImageDrop?.();
        if (save) for (const file of images) void insertImageFile(view, file, save);
        return;
      }
      const remote = extractDroppedImageUrl(event.dataTransfer);
      if (remote) {
        event.preventDefault();
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.doc.length;
        insertImage(view, { from: pos, to: pos }, toMarkdownSrc(remote.src), remote.alt);
      }
    };
    view.scrollDOM.addEventListener("dragover", onScrollDragOver);
    view.scrollDOM.addEventListener("drop", onScrollDrop);
    if (sourceModeRef.current) view.dispatch({ effects: sourceModeEffect.of(true) });
    return () => {
      view.scrollDOM.removeEventListener("dragover", onScrollDragOver);
      view.scrollDOM.removeEventListener("drop", onScrollDrop);
      saveViewState();
      if (changeTimerRef.current) flushChange();
      if (outlineTimerRef.current) clearTimeout(outlineTimerRef.current);
      if (viewSaveTimerRef.current) clearTimeout(viewSaveTimerRef.current);
      viewRef.current = null;
      scrollbarObserver.disconnect();
      headerHost.remove();
      view.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: editableCompartment.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
    });
  }, [readOnly, editableCompartment]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: sourceModeEffect.of(sourceMode) });
  }, [sourceMode]);

  // The previous document's view state is written to its own key before the next one is shown.
  useEffect(() => {
    const previous = stateIdRef.current;
    if (previous !== stateId) saveViewState(previous);
    stateIdRef.current = stateId;
  }, [stateId, saveViewState]);

  useImperativeHandle(ref, (): LiveMarkdownEditorRef => {
    const view = () => viewRef.current;
    const select = (from: number, to: number, center = false) => {
      const v = view();
      if (!v) return;
      const len = v.state.doc.length;
      const a = Math.max(0, Math.min(len, from));
      const b = Math.max(0, Math.min(len, to));
      v.dispatch({ selection: EditorSelection.single(a, b), effects: EditorView.scrollIntoView(b, { y: center ? "center" : "nearest" }) });
    };
    return {
      get view() { return viewRef.current; },
      focus: () => view()?.focus(),
      blur: () => view()?.contentDOM.blur(),
      isEmpty: () => (view()?.state.doc.length ?? 0) === 0,
      getMarkdown: () => {
        flushChange();
        return view()?.state.sliceDoc() ?? "";
      },
      getHTML: () => "",
      setContent: (markdown: string) => {
        const v = view();
        if (!v) return;
        if (changeTimerRef.current) {
          clearTimeout(changeTimerRef.current);
          changeTimerRef.current = null;
        }
        generationRef.current += 1;
        const generation = generationRef.current;
        loadingRef.current = true;
        try {
          v.setState(createState(markdown, lineSeparatorFor(markdown)));
          if (sourceModeRef.current) v.dispatch({ effects: sourceModeEffect.of(true) });
        } finally {
          loadingRef.current = false;
        }
        v.scrollDOM.scrollTop = 0;
        runOutline();
        restoreViewState(generation);
      },
      captureDocumentGuard: () => {
        const generation = generationRef.current;
        return () => generationRef.current === generation && viewRef.current !== null;
      },
      focusAt: (offset: number) => {
        select(offset, offset, true);
        view()?.focus();
      },
      lineOffset: (line: number) => {
        const v = view();
        if (!v) return 0;
        const n = Math.max(1, Math.min(v.state.doc.lines, Math.floor(line)));
        return v.state.doc.line(n).from;
      },
      headings: () => headingsRef.current,
      insertImageAt: (at, url, alt = "") => {
        const v = view();
        if (v) insertImage(v, at, toMarkdownSrc(url), alt);
      },
      insertWikiLink: (from, to, target, alias) => {
        const v = view();
        if (!v) return;
        const insert = alias && alias !== target ? `[[${target}|${alias}]]` : `[[${target}]]`;
        v.dispatch({ changes: { from, to, insert }, selection: EditorSelection.cursor(from + insert.length), userEvent: "input" });
        v.focus();
      },
      getCursor: () => view()?.state.selection.main.head ?? 0,
      setCursor: (offset: number) => select(offset, offset),
      getSelection: () => {
        const v = view();
        if (!v) return { from: 0, to: 0, text: "" };
        const { from, to } = v.state.selection.main;
        return { from, to, text: v.state.sliceDoc(from, to) };
      },
      setSelection: (from: number, to: number) => select(from, to),
      replaceSelection: (text: string) => {
        const v = view();
        if (!v) return;
        v.dispatch(v.state.replaceSelection(text));
      },
      searchInDoc: (query, opts) => findInText(view()?.state.doc.toString() ?? "", query, opts),
      search: {
        set: (query, replace, caseSensitive) => {
          const v = view();
          if (!v) return;
          const spec = makeQuery({ query, replace, caseSensitive });
          v.dispatch({ effects: setFindQuery.of(query ? spec : null) });
          if (query) {
            // Select the first match at or after the cursor, as a find box does while typing.
            const from = v.state.selection.main.from;
            const hit = spec.getCursor(v.state, from).next();
            const first = hit.done ? spec.getCursor(v.state).next() : hit;
            if (!first.done) {
              v.dispatch({
                selection: EditorSelection.single(first.value.from, first.value.to),
                effects: EditorView.scrollIntoView(first.value.from, { y: "center" }),
              });
            }
          }
        },
        next: () => { const v = view(); if (v) findNext(v); },
        prev: () => { const v = view(); if (v) findPrevious(v); },
        replaceOne: (replace) => { const v = view(); if (v) replaceCurrent(v, replace); },
        replaceAll: (replace) => { const v = view(); if (v) replaceAll(v, replace); },
        clear: () => {
          const v = view();
          if (v && v.state.field(findQueryField, false)) v.dispatch({ effects: setFindQuery.of(null) });
        },
        count: () => {
          const v = view();
          return v ? findCount(v.state) : { current: 0, total: 0 };
        },
      },
      setAgentExtension: (ext) => {
        agentExtensionRef.current = ext;
        view()?.dispatch({ effects: agentCompartment.reconfigure(ext ?? []) });
      },
    };
  }, [createState, flushChange, restoreViewState, runOutline, toMarkdownSrc, agentCompartment]);

  const run = (command: (view: EditorView) => unknown) => () => {
    const view = viewRef.current;
    if (view && !readOnly) command(view);
  };

  useEffect(() => {
    if (!selectedImage || readOnly) {
      setImageToolbarPos(null);
      return;
    }
    const view = viewRef.current;
    if (!view) return;
    let frame = 0;
    const place = () => {
      const element = view.contentDOM.querySelector<HTMLElement>(".cm-rp-image--selected");
      if (!element) {
        setImageToolbarPos(null);
        return;
      }
      const rect = element.getBoundingClientRect();
      setImageToolbarPos({ left: Math.max(4, rect.left + 6), top: Math.max(4, rect.top + 6) });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    place();
    view.scrollDOM.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      view.scrollDOM.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [selectedImage, readOnly]);

  const deleteSelectedImage = (image: LiveImageClick) => {
    const view = viewRef.current;
    if (!view || view.state.readOnly) return;
    deleteImageMarkdown(view, image);
    view.focus();
  };

  const beginImageDrag = (event: React.PointerEvent<HTMLButtonElement>, image: LiveImageClick) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const view = viewRef.current;
    if (!view || view.state.readOnly) return;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let ghost: HTMLDivElement | null = null;
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      ghost?.remove();
      ghost = null;
      document.body.style.cursor = "";
    };
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      if (!active && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 4) return;
      if (!active) {
        active = true;
        document.body.style.cursor = "grabbing";
        ghost = document.createElement("div");
        ghost.className = "comp-docs-live-image-drag-ghost";
        ghost.textContent = image.alt || "Move image";
        document.body.appendChild(ghost);
      }
      if (ghost) ghost.style.transform = `translate(${moveEvent.clientX + 12}px, ${moveEvent.clientY + 12}px)`;
      moveEvent.preventDefault();
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      if (active) {
        const target = view.posAtCoords({ x: upEvent.clientX, y: upEvent.clientY });
        if (target !== null) moveImageMarkdown(view, image, target);
      }
      cleanup();
    };
    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return;
      cleanup();
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
  };

  const toolbar = (
    <div className="comp-docs-live-toolbar scrollbar-none flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-1" style={{ height: "var(--toolbar-height)" }}>
      <HeadingMenu level={headingLevel} onPick={(level) => { const v = viewRef.current; if (v && !readOnly) setHeading(v, level); }} />
      <ToolbarButton title="Bold (⌘B)" onClick={run((v) => toggleInline(v, "**"))}><Bold size={14} /></ToolbarButton>
      <ToolbarButton title="Italic (⌘I)" onClick={run((v) => toggleInline(v, "*"))}><Italic size={14} /></ToolbarButton>
      <ToolbarButton title="Strikethrough" onClick={run((v) => toggleInline(v, "~~"))}><Strikethrough size={14} /></ToolbarButton>
      <ToolbarButton title="Highlight" onClick={run((v) => toggleInline(v, "=="))}><Highlighter size={14} /></ToolbarButton>
      <ToolbarButton title="Inline code (⌘E)" onClick={run((v) => toggleInline(v, "`"))}><Code size={14} /></ToolbarButton>
      <ToolbarButton title="Link (⌘K)" onClick={run((v) => editWikiLink(v) || editLink(v))}><Link2 size={14} /></ToolbarButton>
      <span className="comp-docs-live-toolbar__separator mx-1 h-4 w-px shrink-0 bg-border" />
      <ToolbarButton title="Bullet list" onClick={run((v) => toggleList(v, "bullet"))}><List size={14} /></ToolbarButton>
      <ToolbarButton title="Numbered list" onClick={run((v) => toggleList(v, "numbered"))}><ListOrdered size={14} /></ToolbarButton>
      <ToolbarButton title="Task list" onClick={run((v) => toggleList(v, "task"))}><CheckSquare size={14} /></ToolbarButton>
      <ToolbarButton title="Quote" onClick={run((v) => toggleQuote(v))}><Quote size={14} /></ToolbarButton>
      <ToolbarButton title="Code block" onClick={run((v) => codeBlock(v))}><SquareCode size={14} /></ToolbarButton>
      <ToolbarButton title="Table" onClick={run((v) => insertBlock(v, TABLE_TEMPLATE, 2))}><TableIcon size={14} /></ToolbarButton>
      {props.onImageInsert && (
        <ToolbarButton title="Image" onClick={() => {
          const view = viewRef.current;
          const pick = propsRef.current.onImageInsert;
          if (!view || !pick || readOnly) return;
          const guard = propsRef.current.captureImageInsertionGuard?.();
          const generation = generationRef.current;
          const at = view.state.selection.main;
          void pick().then((url) => {
            if (!url || viewRef.current !== view || generationRef.current !== generation || (guard && !guard())) return;
            insertImage(view, { from: Math.min(at.from, view.state.doc.length), to: Math.min(at.to, view.state.doc.length) }, toMarkdownSrc(url), "");
          });
        }}><ImageIcon size={14} /></ToolbarButton>
      )}
      <ToolbarButton title="Divider" onClick={run((v) => insertBlock(v, "---\n", 4))}><Minus size={14} /></ToolbarButton>
      <span className="comp-docs-live-toolbar__separator mx-1 h-4 w-px shrink-0 bg-border" />
      <ToolbarButton title="Undo (⌘Z)" onClick={run((v) => undo(v))}><Undo2 size={14} /></ToolbarButton>
      <ToolbarButton title="Redo (⇧⌘Z)" onClick={run((v) => redo(v))}><Redo2 size={14} /></ToolbarButton>
      <span className="flex-1" />
      {toolbarExtra}
    </div>
  );

  return (
    <div className={`comp-docs-live-editor markdown-editor flex min-h-0 flex-col ${className ?? ""}`}>
      {toolbarContainer ? createPortal(toolbar, toolbarContainer) : toolbar}
      <div ref={parentRef} className="comp-docs-live-editor__body markdown-editor-content min-h-0 flex-1" />
      {selectedImage && imageToolbarPos && !readOnly && (
        <div
          className="comp-docs-live-image-toolbar fixed z-[60] flex items-center gap-0.5 rounded-md border border-border bg-card/95 p-0.5 shadow-md"
          style={{ left: imageToolbarPos.left, top: imageToolbarPos.top }}
          role="toolbar"
          aria-label="Image actions"
          onMouseDown={(event) => event.preventDefault()}
        >
          <button type="button" className="comp-docs-live-image-toolbar__button comp-docs-live-image-toolbar__move flex h-6 w-6 cursor-grab items-center justify-center rounded opacity-80 hover:bg-foreground/[0.08] hover:opacity-100"
            title="Drag to move image" aria-label="Drag to move image"
            onPointerDown={(event) => beginImageDrag(event, selectedImage)}>
            <Move size={14} aria-hidden="true" />
          </button>
          <button type="button" className="comp-docs-live-image-toolbar__button comp-docs-live-image-toolbar__delete flex h-6 w-6 items-center justify-center rounded opacity-80 hover:bg-foreground/[0.08] hover:opacity-100"
            title="Delete image" aria-label="Delete image" onClick={() => deleteSelectedImage(selectedImage)}>
            <Trash2 size={14} aria-hidden="true" />
          </button>
          <button type="button" className="comp-docs-live-image-toolbar__button comp-docs-live-image-toolbar__replace flex h-6 w-6 items-center justify-center rounded opacity-80 hover:bg-foreground/[0.08] hover:opacity-100"
            title="Replace image" aria-label="Replace image"
            onClick={() => propsRef.current.onImageReplace?.(selectedImage)}>
            <ReplaceIcon size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      {scrollHeaderHost && scrollHeader ? createPortal(scrollHeader, scrollHeaderHost) : null}
    </div>
  );
});

function markdownImageSrc(src: string): string {
  return /[\s()<>]/.test(src) ? `<${src.replace(/>/g, "%3E")}>` : src;
}

function insertImage(view: EditorView, at: { from: number; to: number }, url: string, alt: string): void {
  const line = view.state.doc.lineAt(at.from);
  const before = at.from === line.from ? "" : "\n";
  const nextChar = view.state.sliceDoc(at.to, at.to + 1);
  const after = nextChar === "" || nextChar === "\n" ? "" : "\n";
  const insert = `${before}![${alt}](${markdownImageSrc(url)})${after}`;
  view.dispatch({
    changes: { from: at.from, to: at.to, insert },
    selection: EditorSelection.cursor(at.from + insert.length),
    scrollIntoView: true,
    userEvent: "input.image",
  });
  view.focus();
}

function removeRangeForImage(view: EditorView, image: LiveImageClick): { from: number; to: number } {
  const doc = view.state.doc;
  const line = doc.lineAt(image.from);
  let from = image.from;
  let to = image.to;
  if (line.from === image.from && line.to === image.to) {
    if (line.number < doc.lines) to = doc.line(line.number + 1).from;
    else if (line.number > 1) from = doc.line(line.number - 1).to;
  }
  return { from, to };
}

export function deleteImageMarkdown(view: EditorView, image: LiveImageClick): boolean {
  if (view.state.readOnly) return false;
  const { from, to } = removeRangeForImage(view, image);
  if (from >= to) return false;
  view.dispatch({
    changes: { from, to, insert: "" },
    effects: setSelectedImageEffect.of(null),
    userEvent: "delete.image",
  });
  return true;
}

export function moveImageMarkdown(view: EditorView, image: LiveImageClick, dropPos: number): boolean {
  if (view.state.readOnly) return false;
  const doc = view.state.doc;
  if (dropPos < 0 || dropPos > doc.length) return false;
  if (dropPos >= image.from && dropPos <= image.to) return false;
  const targetLine = doc.lineAt(dropPos);
  if (targetLine.from <= image.to && targetLine.to >= image.from) return false;
  const raw = doc.sliceString(image.from, image.to);
  const insertAt = targetLine.length === 0
    ? targetLine.from
    : dropPos - targetLine.from < targetLine.length / 2 ? targetLine.from : targetLine.to;
  const beforeChar = insertAt > 0 ? doc.sliceString(insertAt - 1, insertAt) : "";
  const afterChar = insertAt < doc.length ? doc.sliceString(insertAt, insertAt + 1) : "";
  const insert = (beforeChar === "" || beforeChar === "\n" ? "" : "\n") + raw
    + (afterChar === "" || afterChar === "\n" ? "" : "\n");
  const removal = removeRangeForImage(view, image);
  if (insertAt >= removal.from && insertAt <= removal.to) return false;
  const changes = insertAt < removal.from
    ? [{ from: insertAt, insert }, { from: removal.from, to: removal.to, insert: "" }]
    : [{ from: removal.from, to: removal.to, insert: "" }, { from: insertAt, insert }];
  view.dispatch({
    changes,
    effects: setSelectedImageEffect.of(null),
    userEvent: "move.image",
  });
  return true;
}

function ToolbarButton({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      className="comp-docs-live-toolbar__button flex h-7 w-7 shrink-0 items-center justify-center rounded opacity-70 hover:bg-foreground/[0.06] hover:opacity-100"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const LEVEL_LABELS = ["Paragraph", "Heading 1", "Heading 2", "Heading 3", "Heading 4", "Heading 5", "Heading 6"];

function HeadingMenu({ level, onPick }: { level: number; onPick: (level: number) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="comp-docs-live-toolbar__heading-trigger flex h-7 min-w-[6.5rem] shrink-0 items-center justify-between gap-1 rounded px-2 opacity-70 hover:bg-foreground/[0.06] hover:opacity-100"
          onMouseDown={(event) => event.preventDefault()}
        >
          <span>{LEVEL_LABELS[level]}</span>
          <span aria-hidden="true">▾</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" collisionPadding={8} onCloseAutoFocus={(event) => event.preventDefault()}>
        {LEVEL_LABELS.map((label, index) => (
          <DropdownMenuItem
            key={label}
            className={`comp-docs-live-toolbar__heading-item comp-docs-live-toolbar__heading-item--h${index}${index === level ? " comp-docs-live-toolbar__heading-item--active" : ""}`}
            onSelect={() => onPick(index)}
          >
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default LiveMarkdownEditor;
