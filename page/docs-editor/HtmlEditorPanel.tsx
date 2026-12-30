// HTML doc panel — a self-contained View/Edit surface for a single `.html`
// file in the docs tree. Rendered by DocsEditorPanel in place of the Tiptap
// markdown editor when the open file is HTML.
//
//   View  — renders the HTML and its local scripts/styles in the sandboxed
//           Core preview document, isolated from the host app. A small
//           controller script is injected into the iframe to provide
//           browser-like find-in-page + zoom over postMessage (the sandbox
//           has no same-origin access, so the host can't touch the DOM
//           directly). Keyboard shortcuts work in both the toolbar and the
//           rendered page: Cmd/Ctrl+F (find), Cmd/Ctrl +/-/0 (zoom),
//           Enter / Shift+Enter (next / prev match), Esc (close find).
//   Edit  — Monaco (CodeEditor) over the raw HTML source, with debounced
//           auto-save to disk (Monaco owns Cmd+F in this mode).
//
// Owns its own load/save for the one file; DocsEditorPanel keeps the tree,
// selection, tab-title, and dirty wiring shared via the props below.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { SegmentedToggle } from "@rightplace/ui";
import { CodeEditor } from "@rightplace/code-editor";
import { Eye, Code2, FileCode, Search, ZoomIn, ZoomOut } from "lucide-react";
import {
  DocToolbar,
  DocToolbarButton,
  DocToolbarSeparator,
  DocToolbarSpacer,
  DocToolbarTitle,
} from "./components/DocToolbar.js";
import DocFindPopup from "./components/DocFindPopup.js";
import type { OpenPanelFlush } from "./lib/open-panel-flush.js";
import { isDocsFileUnavailable } from "./lib/docs-file-unavailable.js";
import { asksForScripts } from "./lib/script-mark.js";
import { useForeign, useReadOnly } from "./lib/read-only.js";
import { blockDocumentScripts, injectViewerStyles, prepareHtmlPreview, renderHtmlPreview, resolveHtmlPreviewLink } from "./htmlPreview.js";

interface HtmlEditorPanelProps {
  /** Applet ctx — for per-file view-state persistence (View scroll position). */
  ctx: AppletCtx;
  /** Absolute path of the open HTML file. */
  filePath: string;
  /** Docs resource folder (basePath for the fs helpers). */
  folderPath: string;
  readFile: (filePath: string, folderPath: string, options?: { errorPresentation: "caller" }) => Promise<string>;
  writeFile: (filePath: string, folderPath: string, content: string) => Promise<void>;
  /** Bubble dirty state up so the tab shows the unsaved dot. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Called after a successful disk write (for cross-window sync + notify). */
  onSaved?: () => void;
  /** Open a resolved relative HTML link through the Docs navigator. */
  onOpenFile?: (filePath: string) => Promise<void>;
  /** Bumped by DocsEditorPanel when ⌘F fires — opens the find popup. */
  findNonce?: number;
  /** The file was moved or deleted: DocsEditorPanel closes it or protects the edits. */
  onUnavailable?: (filePath: string) => void;
  /** Desktop: lets leaving the document save this panel's text now, or drop it (design 6.7). */
  registerFlush?: (handle: OpenPanelFlush | null) => void;
  /** The page runs its scripts only when asked, as somebody else's does (a file from anywhere). */
  askScripts?: boolean;
  /** Docs is protecting unsaved edits of this file: no autosave may write to the old path. */
  holdSaves?: boolean;
}

type HtmlMode = "view" | "edit";

const AUTOSAVE_MS = 800;
const HOST_SOURCE = "rp-html-host";
const VIEW_SOURCE = "rp-html-view";

/** Controller injected into the sandboxed preview iframe. Handles find-in-page
 *  (custom highlight + match count) and zoom, driven by postMessage from the
 *  host toolbar, and forwards keyboard shortcuts fired inside the page back to
 *  the host. `__IID__` is replaced per-mount so split views don't cross-wire. */
const VIEW_CONTROLLER = String.raw`<script>(function(){
  var HOST="${HOST_SOURCE}", SELF="${VIEW_SOURCE}", IID="__IID__";
  var marks=[], current=-1, zoom=1;
  var st=document.createElement("style");
  st.textContent=".rp-find{background:#fde68a;color:#111;border-radius:2px;}.rp-find--current{background:#f59e0b;color:#111;}";
  (document.head||document.documentElement).appendChild(st);
  function send(type,extra){ var m={source:SELF,iid:IID,type:type}; if(extra) for(var k in extra) m[k]=extra[k]; parent.postMessage(m,"*"); }
  document.addEventListener("click",function(e){
    if(e.defaultPrevented||e.button!==0) return;
    var anchor=e.target instanceof Element&&e.target.closest("a[href]");
    if(!anchor||anchor.hasAttribute("download")) return;
    var href=anchor.getAttribute("href").trim();
    var path=href.split(/[?#]/,1)[0];
    if(!path||/^(?:[a-z][a-z0-9+.-]*:|[/\\])/i.test(path)) return;
    try{ if(!/\.html?$/i.test(decodeURIComponent(path))) return; }catch(_){ return; }
    e.preventDefault();
    send("open-local-html",{href:href});
  });
  function clear(){ for(var i=0;i<marks.length;i++){ var mk=marks[i], p=mk.parentNode; if(p){ p.replaceChild(document.createTextNode(mk.textContent),mk); p.normalize(); } } marks=[]; current=-1; }
  function report(){ send("find-result",{total:marks.length,current:marks.length?current+1:0}); }
  function highlight(q){
    clear();
    if(!q){ report(); return; }
    var needle=q.toLowerCase();
    var walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,{acceptNode:function(n){
      if(!n.nodeValue||!n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      var p=n.parentNode; if(p&&(p.nodeName==="SCRIPT"||p.nodeName==="STYLE"||p.nodeName==="MARK")) return NodeFilter.FILTER_REJECT;
      return n.nodeValue.toLowerCase().indexOf(needle)!==-1?NodeFilter.FILTER_ACCEPT:NodeFilter.FILTER_REJECT;
    }});
    var targets=[],node; while((node=walker.nextNode())) targets.push(node);
    for(var t=0;t<targets.length;t++){
      var textNode=targets[t], text=textNode.nodeValue, lower=text.toLowerCase();
      var frag=document.createDocumentFragment(), i=0, idx;
      while((idx=lower.indexOf(needle,i))!==-1){
        if(idx>i) frag.appendChild(document.createTextNode(text.slice(i,idx)));
        var mk=document.createElement("mark"); mk.className="rp-find"; mk.textContent=text.slice(idx,idx+q.length);
        frag.appendChild(mk); marks.push(mk); i=idx+q.length;
      }
      if(i<text.length) frag.appendChild(document.createTextNode(text.slice(i)));
      if(textNode.parentNode) textNode.parentNode.replaceChild(frag,textNode);
    }
    if(marks.length){ current=0; activate(); }
    report();
  }
  function activate(){ for(var i=0;i<marks.length;i++) marks[i].classList.toggle("rp-find--current",i===current); if(marks[current]) marks[current].scrollIntoView({block:"center",behavior:"smooth"}); }
  function step(dir){ if(!marks.length) return; current=(current+dir+marks.length)%marks.length; activate(); report(); }
  function applyZoom(z){ zoom=Math.max(0.25,Math.min(5,z)); document.documentElement.style.zoom=String(zoom); send("zoom",{level:Math.round(zoom*100)}); }
  window.addEventListener("message",function(e){
    var d=e.data||{}; if(d.source!==HOST) return;
    if(d.type==="find") highlight(d.query||"");
    else if(d.type==="find-step") step(d.dir);
    else if(d.type==="clear-find") clear();
    else if(d.type==="zoom") applyZoom((d.level||100)/100);
    else if(d.type==="zoom-step") applyZoom(zoom+(d.delta||0));
    else if(d.type==="zoom-reset") applyZoom(1);
    else if(d.type==="restore-scroll"){ try{ window.scrollTo(d.x||0,d.y||0); }catch(_){} }
  });
  // Report scroll position to the host (debounced) so it can persist per-file.
  // The sandbox has no same-origin access, so the host can't read scrollY
  // directly — it must come back over postMessage.
  var scrollT;
  window.addEventListener("scroll",function(){ if(scrollT) clearTimeout(scrollT); scrollT=setTimeout(function(){ send("scroll",{x:window.pageXOffset||0,y:window.pageYOffset||0}); },200); },{passive:true});
  window.addEventListener("load", function(){ send("preview-loaded"); }, {once:true});
  window.addEventListener("keydown",function(e){
    var mod=e.metaKey||e.ctrlKey;
    if(mod&&(e.key==="f"||e.key==="F")){ e.preventDefault(); send("open-find"); }
    else if(mod&&(e.key==="="||e.key==="+")){ e.preventDefault(); applyZoom(zoom+0.1); }
    else if(mod&&e.key==="-"){ e.preventDefault(); applyZoom(zoom-0.1); }
    else if(mod&&e.key==="0"){ e.preventDefault(); applyZoom(1); }
    else if(e.key==="Escape"){ send("close-find"); }
  });
})();</script>`;

function injectController(html: string, iid: string): string {
  const controller = VIEW_CONTROLLER.replace("__IID__", iid);
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${controller}</body>`);
  return html + controller;
}

export default function HtmlEditorPanel({
  ctx,
  filePath,
  folderPath,
  readFile,
  writeFile,
  onDirtyChange,
  onSaved,
  onOpenFile,
  findNonce,
  onUnavailable,
  holdSaves = false,
  registerFlush,
  askScripts = false,
}: HtmlEditorPanelProps) {
  const [mode, setMode] = useState<HtmlMode>("view");
  // A Viewer reads the source where others edit it.
  const readOnly = useReadOnly();
  // Somebody else's page runs no script of its own until asked, for this opening of the file.
  const [html, setHtml] = useState("");
  const asks = askScripts || asksForScripts(html);
  const foreign = useForeign() || asks;
  const [scriptsAllowed, setScriptsAllowed] = useState(false);
  const scripts = !foreign || scriptsAllowed;
  const [loaded, setLoaded] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const holdSavesRef = useRef(holdSaves);
  holdSavesRef.current = holdSaves;
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;
  // DocsEditorPanel keeps this panel mounted when the open file is renamed outside the editor
  // (design portable-names-and-outside-renames.md 6.1): saves and the unmount flush go to the
  // current path, and the file is not read again.
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  const [preview, setPreview] = useState<{ html: string; missing: boolean; version: number } | null>(null);
  const previewVersion = useRef(0);


  // Browser-style find + zoom state (View mode only).
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findResult, setFindResult] = useState<{ current: number; total: number }>({ current: 0, total: 0 });
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  const [zoom, setZoom] = useState(100);

  const savedRef = useRef("");
  const htmlRef = useRef("");
  htmlRef.current = html;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const instanceIdRef = useRef<string>(Math.random().toString(36).slice(2));
  const fileName = useMemo(() => filePath.split(/[\\/]/).pop() || filePath, [filePath]);

  // Per-file View scroll persistence (keyed by path, like the PDF/CSV panels).
  // The sandbox can't be read directly, so the injected controller reports its
  // scroll over postMessage and we replay it on load.
  const viewKey = `html:view:${filePath}`;
  const scrollRef = useRef<{ x: number; y: number } | null>(null);
  const iframeLoadedRef = useRef(false);
  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const post = useCallback((msg: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage({ source: HOST_SOURCE, ...msg }, "*");
  }, []);

  // Replay the saved scroll into the iframe once both the persisted value has
  // loaded AND the iframe content is ready (either can win the race).
  const restoreScroll = useCallback(() => {
    if (!iframeLoadedRef.current || !scrollRef.current) return;
    post({ type: "restore-scroll", x: scrollRef.current.x, y: scrollRef.current.y });
  }, [post]);

  // Load the persisted scroll for this file on mount.
  useEffect(() => {
    const vs = ctx.sdk?.viewState;
    if (!vs) return;
    let cancelled = false;
    void vs
      .get<{ x?: number; y?: number }>(viewKey)
      .then((s) => {
        if (cancelled || !s) return;
        scrollRef.current = { x: s.x ?? 0, y: s.y ?? 0 };
        restoreScroll();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (scrollSaveTimerRef.current) clearTimeout(scrollSaveTimerRef.current);
    };
  }, [ctx, viewKey, restoreScroll]);

  // Load content on mount. DocsEditorPanel keys this component by its open session, so a switch
  // remounts fresh; a followed rename changes filePath without a reload.
  useEffect(() => {
    let cancelled = false;
    const path = filePathRef.current;
    setLoaded(false);
    setUnreadable(false);
    readFile(path, folderPath, { errorPresentation: "caller" })
      .then((content) => {
        if (cancelled) return;
        savedRef.current = content;
        setHtml(content);
        setLoaded(true);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        // Never show an empty document: editing it would write to the old path.
        setUnreadable(true);
        if (isDocsFileUnavailable(error)) onUnavailableRef.current?.(path);
      });
    return () => { cancelled = true; };
  }, [folderPath, readFile]);

  const flush = useCallback(
    async (content: string) => {
      try {
        await writeFile(filePathRef.current, folderPath, content);
        savedRef.current = content;
        onDirtyChange?.(false);
        onSaved?.();
      } catch {
        /* write failed — keep dirty, user can retry */
      }
    },
    [folderPath, writeFile, onDirtyChange, onSaved],
  );

  const handleChange = useCallback(
    (value: string | undefined) => {
      if (value === undefined) return;
      setHtml(value);
      const dirty = value !== savedRef.current;
      onDirtyChange?.(dirty);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (dirty && !holdSavesRef.current) {
        saveTimerRef.current = setTimeout(() => { void flush(value); }, AUTOSAVE_MS);
      }
    },
    [flush, onDirtyChange],
  );

  useEffect(() => {
    if (holdSaves && saveTimerRef.current) clearTimeout(saveTimerRef.current);
  }, [holdSaves]);

  // Leaving the document saves the pending text first and waits for it (design 6.7).
  const discardedRef = useRef(false);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  useEffect(() => {
    if (!registerFlush) return;
    registerFlush({
      async flushNow() {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        const content = htmlRef.current;
        if (content === savedRef.current) return true;
        try {
          await writeFile(filePathRef.current, folderPath, content);
        } catch {
          return false;
        }
        savedRef.current = content;
        onDirtyChangeRef.current?.(htmlRef.current !== content);
        onSavedRef.current?.();
        return true;
      },
      discard() {
        discardedRef.current = true;
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
      },
    });
    return () => registerFlush(null);
  }, [registerFlush, folderPath, writeFile]);

  // Last resort on unmount (tab or window closed without leaving the document first); the save is
  // guarded, so it never recreates a renamed or removed file. Not after Discard.
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (!discardedRef.current && htmlRef.current !== savedRef.current) {
        void writeFile(filePathRef.current, folderPath, htmlRef.current).then(() => onSaved?.(), () => {});
      }
    };
    // filePath/folderPath/writeFile are stable per keyed mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindResult({ current: 0, total: 0 });
    post({ type: "clear-find" });
  }, [post]);

  const openFind = useCallback(() => {
    setFindOpen(true);
    setFindFocusNonce((n) => n + 1);
  }, []);

  // ⌘F routed down from DocsEditorPanel (it owns the window keydown + the
  // macOS `menu-find` re-emit for every doc type).
  const lastFindNonce = useRef(findNonce);
  useEffect(() => {
    if (findNonce !== undefined && findNonce !== lastFindNonce.current) {
      lastFindNonce.current = findNonce;
      if (mode === "view") openFind();
    }
  }, [findNonce, mode, openFind]);

  // Register before a new sandboxed frame can ask for its document.
  useLayoutEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return;
      if (e.data?.type === "rp-html-preview:ready" && preview) {
        iframeRef.current.contentWindow?.postMessage({ type: "rp-html-preview:render", html: preview.html }, "*");
        return;
      }
      const d = e.data as { source?: string; iid?: string; type?: string; total?: number; current?: number; level?: number; x?: number; y?: number; href?: unknown } | null;
      if (!d || d.source !== VIEW_SOURCE || d.iid !== instanceIdRef.current) return;
      if (d.type === "preview-loaded") {
        iframeLoadedRef.current = true;
        if (zoom !== 100) post({ type: "zoom", level: zoom });
        if (findOpen && findQuery) post({ type: "find", query: findQuery });
        restoreScroll();
      } else if (d.type === "open-local-html" && typeof d.href === "string") {
        const nextPath = resolveHtmlPreviewLink(d.href, filePath, folderPath);
        if (nextPath && nextPath !== filePath) void onOpenFile?.(nextPath).catch(() => {});
      } else if (d.type === "find-result") setFindResult({ current: d.current ?? 0, total: d.total ?? 0 });
      else if (d.type === "zoom") setZoom(d.level ?? 100);
      else if (d.type === "open-find") openFind();
      else if (d.type === "close-find") closeFind();
      else if (d.type === "scroll") {
        scrollRef.current = { x: d.x ?? 0, y: d.y ?? 0 };
        const vs = ctx.sdk?.viewState;
        if (!vs) return;
        if (scrollSaveTimerRef.current) clearTimeout(scrollSaveTimerRef.current);
        scrollSaveTimerRef.current = setTimeout(() => {
          void vs.set(viewKey, scrollRef.current).catch(() => {});
        }, 300);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [closeFind, openFind, ctx, viewKey, filePath, folderPath, onOpenFile, preview, zoom, findOpen, findQuery, post, restoreScroll]);

  // Push the current query into the iframe whenever it changes / find opens.
  useEffect(() => {
    if (mode !== "view" || !findOpen) return;
    post({ type: "find", query: findQuery });
  }, [findQuery, findOpen, mode, post]);

  // Host-side keyboard shortcuts (zoom + Esc; ⌘F is owned by DocsEditorPanel,
  // which routes it here via `findNonce` — the injected controller still
  // forwards shortcuts fired INSIDE the sandboxed page).
  useEffect(() => {
    if (mode !== "view") return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        post({ type: "zoom-step", delta: 0.1 });
      } else if (mod && e.key === "-") {
        e.preventDefault();
        post({ type: "zoom-step", delta: -0.1 });
      } else if (mod && e.key === "0") {
        e.preventDefault();
        post({ type: "zoom-reset" });
      } else if (e.key === "Escape" && findOpen) {
        e.preventDefault();
        closeFind();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, findOpen, post, closeFind]);

  // Iframe drag-through. While a press started on a PARENT element is held
  // (e.g. dragging the file-tree resize handle, which lives in the host DOM to
  // the left), the sandboxed iframe — a separate document — would otherwise
  // swallow the mousemove/mouseup once the cursor crosses over it and freeze the
  // drag. Making the iframe `pointer-events: none` for the duration of the press
  // lets those events pass through to the host's document-level drag listeners.
  // Presses that START inside the iframe never fire a parent `mousedown`, so the
  // page's own interactivity is unaffected.
  useEffect(() => {
    if (mode !== "view") return;
    const disable = () => {
      if (iframeRef.current) iframeRef.current.style.pointerEvents = "none";
    };
    const enable = () => {
      if (iframeRef.current) iframeRef.current.style.pointerEvents = "";
    };
    window.addEventListener("mousedown", disable, true);
    window.addEventListener("mouseup", enable, true);
    return () => {
      window.removeEventListener("mousedown", disable, true);
      window.removeEventListener("mouseup", enable, true);
      enable();
    };
  }, [mode]);

  useEffect(() => {
    if (mode !== "view" || !loaded) return;
    let current = true;
    void prepareHtmlPreview(html, filePath, folderPath, (path) =>
      readFile(path, folderPath, { errorPresentation: "caller" }),
      undefined,
      { scripts },
    ).then(({ html: prepared, assets, missing }) => {
      if (!current) return;
      iframeLoadedRef.current = false;
      setPreview({
        html: renderHtmlPreview(
          scripts
            ? injectController(injectViewerStyles(prepared), instanceIdRef.current)
            : blockDocumentScripts(injectViewerStyles(prepared), VIEW_CONTROLLER.replace("__IID__", instanceIdRef.current)),
          assets,
        ),
        missing,
        version: ++previewVersion.current,
      });
    });
    return () => { current = false; };
  }, [mode, loaded, html, filePath, folderPath, readFile, scripts]);

  return (
    <div className="comp-html-editor flex flex-col h-full min-h-0">
      <DocToolbar className="comp-html-editor__toolbar">
        <DocToolbarTitle
          icon={<FileCode className="comp-html-editor__header-icon h-4 w-4 shrink-0 text-sky-500" />}
          name={fileName}
          fullPath={filePath}
        />

        <DocToolbarSpacer />

        <SegmentedToggle
          size="sm"
          value={mode}
          onChange={(v) => setMode(v as HtmlMode)}
          options={[
            {
              value: "view",
              label: (
                <span className="comp-html-editor__tab inline-flex items-center gap-1">
                  <Eye size={12} /> View
                </span>
              ),
            },
            {
              value: "edit",
              label: (
                <span className="comp-html-editor__tab inline-flex items-center gap-1">
                  <Code2 size={12} /> {readOnly ? "Source" : "Edit"}
                </span>
              ),
            },
          ]}
        />

        {mode === "view" && (
          <div className="comp-html-editor__actions flex items-center gap-0.5">
            <DocToolbarButton
              active={findOpen}
              onClick={() => (findOpen ? closeFind() : openFind())}
              title="Find in page (⌘F)"
            >
              <Search size={14} />
            </DocToolbarButton>
            <DocToolbarSeparator />
            <DocToolbarButton onClick={() => post({ type: "zoom-step", delta: -0.1 })} title="Zoom out (⌘-)">
              <ZoomOut size={14} />
            </DocToolbarButton>
            <button
              type="button"
              onClick={() => post({ type: "zoom-reset" })}
              className="comp-html-editor__zoom-level min-w-[42px] h-7 px-1 rounded tabular-nums opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]"
              title="Reset zoom (⌘0)"
            >
              {zoom}%
            </button>
            <DocToolbarButton onClick={() => post({ type: "zoom-step", delta: 0.1 })} title="Zoom in (⌘+)">
              <ZoomIn size={14} />
            </DocToolbarButton>
          </div>
        )}
      </DocToolbar>

      {mode === "view" && !scripts && (
        <div role="status" className="comp-html-editor__scripts-off flex items-center gap-2 border-b border-header-border px-3 py-1">
          <span className="flex-1 opacity-70">{asks ? "Scripts in this page are off until you run them." : "Scripts in this page are off, because somebody else can change it."}</span>
          <button type="button" className="comp-html-editor__run-scripts rounded px-2 hover:bg-foreground/[0.06]" onClick={() => setScriptsAllowed(true)}>
            Run scripts
          </button>
        </div>
      )}

      <div className="comp-html-editor__body relative flex-1 min-h-0">
        {mode === "view" && findOpen && (
          <DocFindPopup
            className="absolute top-2 right-3 z-10"
            query={findQuery}
            onQueryChange={setFindQuery}
            matches={findResult}
            onNext={() => post({ type: "find-step", dir: 1 })}
            onPrev={() => post({ type: "find-step", dir: -1 })}
            focusNonce={findFocusNonce}
            onClose={closeFind}
            placeholder="Find in page"
          />
        )}

        {unreadable ? (
          <p role="alert" className="comp-html-editor__error p-3">Could not read this file.</p>
        ) : !loaded ? null : mode === "view" ? (
          preview && <>
            {preview.missing && <p role="status" className="comp-html-editor__missing px-3 py-2">Some preview files could not be loaded.</p>}
            <iframe
              key={preview.version}
              ref={iframeRef}
              className="comp-html-editor__view w-full h-full border-0 bg-white"
              sandbox="allow-scripts"
              src="/_rp-html-preview.html"
              title="HTML preview"
            />
          </>
        ) : (
          <CodeEditor
            value={html}
            language="html"
            readOnly={readOnly}
            wordWrap="on"
            lineNumbers="on"
            minimap={false}
            fontSize={12.5}
            tabSize={2}
            onChange={handleChange}
          />
        )}
      </div>
    </div>
  );
}
