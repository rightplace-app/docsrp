// applets/pdf/src/components/ConfirmDialog.tsx
//
// Small confirm dialog for destructive actions (delete PDF, remove folder,
// delete page). Standard @rightplace/ui Modal usage.

import { Modal, Button } from "@rightplace/ui";

export interface ConfirmState {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void | Promise<void>;
}

interface Props {
  state: ConfirmState | null;
  onClose: () => void;
}

export default function ConfirmDialog({ state, onClose }: Props) {
  return (
    <Modal open={state !== null} onClose={onClose} maxWidth={420}>
      <Modal.Header>{state?.title ?? ""}</Modal.Header>
      <Modal.Body>
        <p className="comp-pdf-confirm__message opacity-80">{state?.message}</p>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          onClick={() => {
            void state?.onConfirm();
            onClose();
          }}
        >
          {state?.confirmLabel ?? "Delete"}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
