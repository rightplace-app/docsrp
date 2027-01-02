import { useEffect, useState } from "react";
import { FindableCodeEditor } from "./find/FindableCodeEditor.js";
import { DocToolbar, DocToolbarTitle } from "./components/DocToolbar.js";
import { KIND_ICONS, KIND_ICON_CLASS, type SourceFileLanguage } from "./lib/docs-nav.js";
import { pathBasename } from "./lib/path-utils.js";

interface SourceFilePanelProps {
  filePath: string;
  folderPath: string;
  language: SourceFileLanguage;
  readFile: (path: string, basePath: string, errorPresentation: { errorPresentation: "caller" }) => Promise<string>;
}

export default function SourceFilePanel({ filePath, folderPath, language, readFile }: SourceFilePanelProps) {
  const [content, setContent] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const Icon = KIND_ICONS[language];

  useEffect(() => {
    let cancelled = false;
    setContent(null);
    setUnavailable(false);
    void readFile(filePath, folderPath, { errorPresentation: "caller" }).then(
      (source) => { if (!cancelled) setContent(source); },
      () => { if (!cancelled) setUnavailable(true); },
    );
    return () => { cancelled = true; };
  }, [filePath, folderPath, readFile]);

  return (
    <div className="comp-docs-source-file flex h-full min-h-0 flex-col">
      <DocToolbar>
        <DocToolbarTitle
          icon={<Icon size={16} className={KIND_ICON_CLASS[language]} />}
          name={pathBasename(filePath)}
          fullPath={filePath}
        />
      </DocToolbar>
      <div className="comp-docs-source-file__body min-h-0 flex-1">
        {unavailable ? (
          <p role="alert" className="comp-docs-source-file__error p-3">Could not read this file.</p>
        ) : content === null ? (
          <p role="status" className="comp-docs-source-file__loading p-3">Loading…</p>
        ) : (
          <FindableCodeEditor value={content} language={language} readOnly minimap={false} hideStatusBar />
        )}
      </div>
    </div>
  );
}
