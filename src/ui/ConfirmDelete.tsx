import { useRef, useState, type ComponentPropsWithoutRef } from "react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

type Props = Omit<ComponentPropsWithoutRef<"button">, "onClick"> & {
  question: string;
  onConfirm: () => void;
};

export function ConfirmDelete({ question, onConfirm, children, ...props }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button {...props} ref={trigger} type="button" onClick={() => setOpen(true)}>
        {children}
      </button>
      {open && (
        <Dialog open title={question} size="sm" onClose={() => setOpen(false)}
          initialFocusRef={cancel} returnFocusRef={trigger}>
          <p className="text-sm text-muted">This action is permanent.</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button ref={cancel} type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" variant="danger" disabled={props.disabled}
              onClick={() => { setOpen(false); onConfirm(); }}>
              Confirm delete
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
