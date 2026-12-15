import { useId, useState } from "react";
import { ConfirmDialog } from "../components/Modal";
import { Notice } from "../components/Notice";
import { ACCENTS, DENSITIES, PAGE_SIZES, REFRESH_CHOICES, THEMES, usePreferences, WINDOW_CHOICES } from "../preferences";
import { MINUTE, SECOND } from "../time";

const NAMES: Record<string, string> = {
  system: "Same as my computer", light: "Light", dark: "Dark",
  green: "Green", blue: "Blue", plum: "Plum", clay: "Clay",
  comfortable: "Comfortable", compact: "Compact"
};

function inWords(ms: number): string {
  if (ms < MINUTE) return `${ms / SECOND} seconds`;
  return ms === MINUTE ? "1 minute" : `${ms / MINUTE} minutes`;
}

function Choices<T extends string>({ legend, hint, options, value, onChange, swatches }: {
  legend: string;
  hint?: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  swatches?: boolean;
}) {
  const group = useId();
  return (
    <fieldset className="choices">
      <legend>{legend}</legend>
      <div className="choice-row">
        {options.map((option) => (
          <label key={option} className="choice">
            <input type="radio" name={group} checked={value === option} onChange={() => onChange(option)} />
            <span>{swatches && <span className={`swatch ${option}`} aria-hidden="true" />}{NAMES[option]}</span>
          </label>
        ))}
      </div>
      {hint && <p className="muted small hint">{hint}</p>}
    </fieldset>
  );
}

function NumberChoice({ label, options, value, format, onChange }: {
  label: string;
  options: number[];
  value: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
}) {
  return (
    <label>{label}
      <select value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {options.map((option) => <option key={option} value={option}>{format(option)}</option>)}
      </select>
    </label>
  );
}

export function Settings() {
  const { preferences, update, reset, stored } = usePreferences();
  const [resetting, setResetting] = useState(false);
  return (
    <div className="overview settings">
      <Notice kind="info">{!stored && "This browser doesn't let the page store anything, so your choices last until you close it."}</Notice>
      <section className="panel stack" aria-label="Appearance">
        <h2>Appearance</h2>
        <Choices legend="Theme" options={THEMES} value={preferences.theme} onChange={(theme) => update({ theme })} />
        <Choices legend="Accent colour" swatches options={ACCENTS} value={preferences.accent} onChange={(accent) => update({ accent })} />
        <Choices legend="Density" hint="Compact fits more rows on the screen." options={DENSITIES} value={preferences.density} onChange={(density) => update({ density })} />
      </section>
      <section className="panel stack" aria-label="Data">
        <h2>Data</h2>
        <div className="field-row">
          <NumberChoice label="Refresh the Overview every" options={REFRESH_CHOICES} value={preferences.refreshMs} format={inWords} onChange={(refreshMs) => update({ refreshMs })} />
          <NumberChoice label="Throughput chart shows the last" options={WINDOW_CHOICES} value={preferences.windowMs} format={inWords} onChange={(windowMs) => update({ windowMs })} />
          <NumberChoice label="Rows per page on Keys" options={PAGE_SIZES} value={preferences.pageSize} format={String} onChange={(pageSize) => update({ pageSize })} />
        </div>
        <p className="muted small hint">The chart only collects while the Overview is open, and starts again when you reload the page.</p>
      </section>
      <section className="panel stack" aria-label="Overview widgets">
        <h2>Overview widgets</h2>
        <p className="readable">To hide, move or resize widgets, open the <a href="#/overview">Overview</a> and choose “Edit layout”.</p>
      </section>
      <div className="toolbar">
        <span className="muted small">Saved in this browser, for your account only.</span>
        <span className="spacer" />
        <button type="button" className="ghost" onClick={() => setResetting(true)}>Reset everything</button>
      </div>
      {resetting && (
        <ConfirmDialog title="Reset your settings" confirmLabel="Reset" onClose={() => setResetting(false)} onConfirm={reset}
          message={<p>Appearance, refresh and the Overview layout go back to how they were at the start. Your data is not touched.</p>} />
      )}
    </div>
  );
}
