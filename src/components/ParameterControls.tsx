import type { ReactNode } from 'react';

interface SliderFieldProps {
  label: string;
  symbol?: string;
  value: number;
  minimum: number;
  maximum: number;
  step: number;
  unit?: string;
  onChange: (value: number) => void;
}

export function SliderField({ label, symbol, value, minimum, maximum, step, unit = '', onChange }: SliderFieldProps) {
  const update = (raw: string) => onChange(Math.min(maximum, Math.max(minimum, Number(raw))));
  return (
    <label className="field">
      <span className="field-label">
        <span>{label}{symbol && <code>{symbol}</code>}</span>
        <span className="field-value">{value.toFixed(step < 1 ? 2 : 0)} {unit}</span>
      </span>
      <span className="slider-row">
        <input type="range" min={minimum} max={maximum} step={step} value={value} onChange={(event) => update(event.target.value)} />
        <input className="number-input" type="number" min={minimum} max={maximum} step={step} value={value} onChange={(event) => update(event.target.value)} />
      </span>
    </label>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="control-section"><h2>{title}</h2>{children}</section>;
}

export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="toggle-row">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}
