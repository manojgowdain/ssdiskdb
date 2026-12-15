import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

interface ModalProps {
  title: string;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  wide?: boolean;
}

const FOCUSABLE = "a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), [tabindex='0']";

/** An in-page dialog (no native confirm/prompt, which block the page). */
export function Modal({ title, children, onClose, footer, wide }: ModalProps) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);

  // Once per dialog: take the focus, keep Tab inside, and give the focus back afterwards.
  useEffect(() => {
    const opener = document.activeElement;
    const focusable = () => [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") return close.current();
      if (event.key !== "Tab") return;
      const items = focusable();
      const [first, last] = [items[0], items.at(-1)];
      const inside = panel.current?.contains(document.activeElement);
      if (!first || !last) event.preventDefault();
      else if (event.shiftKey && (!inside || document.activeElement === first)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (!inside || document.activeElement === last)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    (panel.current?.querySelector<HTMLElement>("input, textarea, select, button") ?? panel.current)?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={wide ? "modal wide" : "modal"} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={panel}>
        <h2 id={titleId}>{title}</h2>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

/** The state of a form that saves: run() keeps the dialog usable and shows the error when saving fails. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await work(); } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); } finally { setBusy(false); }
  };
  return { busy, error, run };
}

interface ConfirmProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** When set, the user must type this text before confirming. */
  typeToConfirm?: string;
  /** When set, the dialog asks for a password and passes it to onConfirm. */
  passwordLabel?: string;
  onConfirm: (password: string) => Promise<void> | void;
  onClose: () => void;
}

export function ConfirmDialog({ title, message, confirmLabel, danger, typeToConfirm, passwordLabel, onConfirm, onClose }: ConfirmProps) {
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = (!typeToConfirm || typed === typeToConfirm) && (!passwordLabel || password.length > 0);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(password);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <div>{message}</div>
        {typeToConfirm && (
          <label>
            Type <code>{typeToConfirm}</code> to confirm
            <input value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" />
          </label>
        )}
        {passwordLabel && (
          <label>
            {passwordLabel}
            <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" />
          </label>
        )}
        {error && <p className="notice error" role="alert">{error}</p>}
        <div className="modal-footer">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className={danger ? "danger" : undefined} disabled={!ready || busy}>{busy ? "Working…" : confirmLabel}</button>
        </div>
      </form>
    </Modal>
  );
}
