// The Link to URL dialog, opened from the editor's selection context menu.

import { useId, useState } from "react";
import { Link2 } from "lucide-react";
import { Button, Input, Label, Modal } from "@rightplace/ui";

import { normalizeLinkUrl } from "../lib/link-url.js";

interface Props {
  text: string;
  initialUrl?: string;
  onConfirm: (url: string) => void;
  onClose: () => void;
}

export default function LinkUrlDialog({ text, initialUrl = "", onConfirm, onClose }: Props) {
  const [value, setValue] = useState(initialUrl);
  const [error, setError] = useState("");
  const id = useId();
  const url = normalizeLinkUrl(value);

  function submit() {
    if (!url) {
      setError("Enter an http, https or mailto address.");
      return;
    }
    onConfirm(url);
  }

  return (
    <Modal open onClose={onClose} aria-label="Link to URL"
      className="comp-docs-link-url-modal flex flex-col" maxWidth={420}>
      <Modal.Header>
        <div className="comp-docs-link-url-modal__header flex items-center gap-2.5">
          <Link2 size={18} />
          <h2 className="font-semibold tracking-tight">Link to URL</h2>
        </div>
      </Modal.Header>
      <form className="comp-docs-link-url-modal__form flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <div className="comp-docs-link-url-modal__body flex flex-col gap-2 px-5 py-4">
          <p className="comp-docs-link-url-modal__text text-muted-foreground truncate" title={text}>{text}</p>
          <Label htmlFor={id} className="comp-docs-link-url-modal__label opacity-70">URL</Label>
          <Input id={id} value={value} autoFocus placeholder="https://example.com"
            className="comp-docs-link-url-modal__input"
            aria-invalid={!!error || undefined}
            onChange={(event) => { setValue(event.target.value); setError(""); }} />
          <div role="status" className="comp-docs-link-url-modal__notice min-h-5">
            {(error || (value.trim() && !url ? "Enter an http, https or mailto address." : "")) && (
              <p className="comp-docs-link-url-modal__error m-0 text-destructive">{error || "Enter an http, https or mailto address."}</p>
            )}
          </div>
        </div>
        <Modal.Footer className="comp-docs-link-url-modal__footer flex gap-2 px-5 py-4">
          <Button type="button" variant="outline" size="lg" className="comp-docs-link-url-modal__cancel flex-1" onClick={onClose}>Cancel</Button>
          <Button type="submit" size="lg" className="comp-docs-link-url-modal__submit flex-1" disabled={!url}>Link</Button>
        </Modal.Footer>
      </form>
    </Modal>
  );
}
