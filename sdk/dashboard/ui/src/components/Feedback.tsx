import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

/** What to show where there is no data yet: what it would be, and what to do next. */
export function EmptyState({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={26} />
      <strong>{title}</strong>
      {children && <div className="muted small">{children}</div>}
    </div>
  );
}

/** Grey lines that hold the place of data on its way, so the page doesn't jump. */
export function Skeleton({ lines = 3, label = "Loading…" }: { lines?: number; label?: string }) {
  return (
    <div className="skeleton" role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, index) => <span key={index} className="skeleton-line" aria-hidden="true" />)}
    </div>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/** Copies `text` and says whether that worked. With `compact`, the label only shows up after copying; give it a `name`. */
export function CopyButton({ text, label = "Copy", name, compact }: { text: string; label?: string; name?: string; compact?: boolean }) {
  const [outcome, setOutcome] = useState<"copied" | "blocked" | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    setOutcome(await copyText(text) ? "copied" : "blocked");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOutcome(null), 2_500);
  };
  return (
    <button type="button" className="ghost small-button" onClick={copy} aria-label={name && !outcome ? name : undefined} title={compact ? label : undefined}>
      <Icon name={outcome === "copied" ? "check" : "copy"} size={15} />
      <span aria-live="polite">{outcome === "copied" ? "Copied" : outcome === "blocked" ? "Couldn't copy" : compact ? "" : label}</span>
    </button>
  );
}

/** Code to copy, with a caption that says where it goes. */
export function Snippet({ title, code }: { title: string; code: string }) {
  return (
    <figure className="code">
      <figcaption>
        <span>{title}</span>
        <CopyButton text={code} name={`Copy ${title}`} />
      </figcaption>
      <pre tabIndex={0} aria-label={title}><code>{code}</code></pre>
    </figure>
  );
}
