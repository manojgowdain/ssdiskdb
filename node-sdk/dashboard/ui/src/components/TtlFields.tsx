import { useId } from "react";
import { serverNow, toLocalInput } from "../time";
import { TTL_PRESETS, TTL_UNITS, type TtlChoice, type TtlDraft } from "../ttl";

/** Chooses when something expires. `keepLabel` adds a first choice that leaves the expiry as it is. */
export function TtlFields({ draft, onChange, keepLabel, legend = "Expires" }: {
  draft: TtlDraft;
  onChange: (draft: TtlDraft) => void;
  keepLabel?: string;
  legend?: string;
}) {
  const group = useId();
  const choices: Array<[TtlChoice, string]> = [
    ...(keepLabel ? [["keep", keepLabel] as [TtlChoice, string]] : []),
    ["never", "Never expire"],
    ...TTL_PRESETS.map(({ label, ms }) => [`${ms}`, label] as [TtlChoice, string]),
    ["custom", "Custom length"],
    ["date", "Exact date and time"]
  ];
  return (
    <fieldset className="choices">
      <legend>{legend}</legend>
      <div className="choice-row">
        {choices.map(([choice, label]) => (
          <label key={choice} className="choice">
            <input type="radio" name={group} checked={draft.choice === choice} onChange={() => onChange({ ...draft, choice })} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      {draft.choice === "custom" && (
        <div className="field-row">
          <label>Expire after
            <input inputMode="decimal" value={draft.amount} onChange={(event) => onChange({ ...draft, amount: event.target.value })} placeholder="90" />
          </label>
          <label>Unit
            <select value={draft.unit} onChange={(event) => onChange({ ...draft, unit: event.target.value })}>
              {Object.keys(TTL_UNITS).map((unit) => <option key={unit}>{unit}</option>)}
            </select>
          </label>
        </div>
      )}
      {draft.choice === "date" && (
        <label>Expire at (your local time)
          <input type="datetime-local" value={draft.date} min={toLocalInput(serverNow())} onChange={(event) => onChange({ ...draft, date: event.target.value })} />
        </label>
      )}
    </fieldset>
  );
}
