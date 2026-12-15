import { DAY, HOUR, MINUTE, SECOND } from "./time";

/** What the expiry fields hold: a preset length in ms, or one of the named choices. */
export type TtlChoice = "keep" | "never" | "custom" | "date" | `${number}`;

export interface TtlDraft { choice: TtlChoice; amount: string; unit: string; date: string }

export const TTL_PRESETS: Array<{ label: string; ms: number }> = [
  { label: "5 minutes", ms: 5 * MINUTE },
  { label: "1 hour", ms: HOUR },
  { label: "1 day", ms: DAY },
  { label: "7 days", ms: 7 * DAY },
  { label: "30 days", ms: 30 * DAY }
];

export const TTL_UNITS: Record<string, number> = { seconds: SECOND, minutes: MINUTE, hours: HOUR, days: DAY };

export function newTtlDraft(choice: TtlChoice): TtlDraft {
  return { choice, amount: "", unit: "minutes", date: "" };
}

/**
 * The time to live a draft stands for, in ms; null means never expire.
 * `current` is the expiry to keep when the choice is "keep". Throws an Error
 * with a message for the person when the draft isn't usable.
 */
export function resolveTtl(draft: TtlDraft, now: number, current?: number | null): number | null {
  if (draft.choice === "never") return null;
  if (draft.choice === "keep") {
    if (current == null) return null;
    if (current <= now) throw new Error("This key expired while you were here. Choose a new expiry to save it again.");
    return current - now;
  }
  if (draft.choice === "date") {
    const at = new Date(draft.date).getTime();
    if (!draft.date || Number.isNaN(at)) throw new Error("Pick a date and time.");
    if (at <= now) throw new Error("That time has passed. Pick one in the future.");
    return at - now;
  }
  const ms = draft.choice === "custom" ? Math.round(Number(draft.amount) * TTL_UNITS[draft.unit]) : Number(draft.choice);
  if (draft.choice === "custom" && (draft.amount.trim() === "" || !(ms >= 1))) throw new Error("Enter a number above 0.");
  if (!Number.isSafeInteger(ms) || Number.isNaN(new Date(now + ms).getTime())) throw new Error("That is too far in the future. Choose “Never expire” instead.");
  return ms;
}
