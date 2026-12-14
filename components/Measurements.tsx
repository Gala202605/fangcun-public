"use client";

import { createContext, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocale } from "./LocaleProvider";
import { formatMeasurement, measurementInput, measurementUnit, parseMeasurement, type MeasurementKind, type MeasurementSystem } from "@/lib/measurements";

const KEY = "fangcun-measurement-system";
const EVENT = "fangcun:measurements";
let memory: MeasurementSystem | null = null;
function snapshot(): MeasurementSystem { if (memory) return memory; try { const value = localStorage.getItem(KEY); return value === "imperial" ? "imperial" : "metric"; } catch { return "metric"; } }
function subscribe(callback: () => void) { const storage = () => { memory = null; callback(); }; window.addEventListener(EVENT, callback); window.addEventListener("storage", storage); return () => { window.removeEventListener(EVENT, callback); window.removeEventListener("storage", storage); }; }
const MeasurementContext = createContext<MeasurementSystem>("metric");
export function MeasurementProvider({ children }: { children: ReactNode }) {
  const system = useSyncExternalStore(subscribe, snapshot, (): MeasurementSystem => "metric");
  return <MeasurementContext.Provider value={system}>{children}</MeasurementContext.Provider>;
}
export function useMeasurements() {
  const system = useContext(MeasurementContext);
  return { system, unit: (kind: MeasurementKind) => measurementUnit(kind, system), format: (value: string | number, kind: MeasurementKind) => formatMeasurement(value, kind, system) };
}
export function MeasurementSwitch({ disabled }: { disabled?: boolean }) {
  const { system } = useMeasurements(), { locale } = useLocale();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const corrected = () => setNotice("");
    window.addEventListener("fangcun:measurement-corrected", corrected);
    return () => window.removeEventListener("fangcun:measurement-corrected", corrected);
  }, []);
  return <div className="measurement-switch"><label><span>{locale === "en" ? "Measurements" : "尺寸单位"}</span><select disabled={disabled} value={system} onChange={(event) => {
    const next = event.target.value as MeasurementSystem;
    if (!window.dispatchEvent(new Event("fangcun:before-unit-change", { cancelable: true }))) { setNotice(locale === "en" ? "Check the highlighted measurement before switching units." : "请先修正标记的尺寸，再切换单位。"); return; }
    memory = next; try { localStorage.setItem(KEY, next); } catch { /* session-only preference */ }
    window.dispatchEvent(new Event(EVENT)); setNotice("");
  }}><option value="metric">{locale === "en" ? "Metric · m / mm" : "公制 · 米 / 毫米"}</option><option value="imperial">{locale === "en" ? "Imperial · ft / in" : "英制 · 英尺 / 英寸"}</option></select></label>{notice && <small role="alert">{notice}</small>}</div>;
}

type Props = { kind: MeasurementKind; label: string; name?: string; value?: string | number; defaultValue?: string | number; min?: number; max?: number; required?: boolean; disabled?: boolean; onChange?: (metric: string) => void; onCommit?: (metric: string) => void };
export function MeasurementInput({ kind, label, name, value, defaultValue = "", min = 0, max = Infinity, required = false, disabled, onChange, onCommit }: Props) {
  const { system, unit } = useMeasurements(), { locale } = useLocale();
  const [local, setLocal] = useState(String(defaultValue));
  const [draft, setDraft] = useState<string | null>(null);
  const [edited, setEdited] = useState(false);
  const input = useRef<HTMLInputElement>(null), errorId = useId();
  const metric = value ?? local;
  const invalid = draft !== null && edited && parseMeasurement(draft, kind, system, min, max) === null;
  const range = `${formatMeasurement(min, kind, system)} – ${Number.isFinite(max) ? formatMeasurement(max, kind, system) : "∞"}`;
  const message = locale === "en" ? `Enter a measurement between ${range}.` : `请输入 ${range} 范围内的尺寸。`;
  useEffect(() => {
    const beforeSwitch = (event: Event) => { if (invalid) { event.preventDefault(); input.current?.reportValidity(); } };
    window.addEventListener("fangcun:before-unit-change", beforeSwitch);
    return () => window.removeEventListener("fangcun:before-unit-change", beforeSwitch);
  }, [invalid]);
  useEffect(() => {
    const form = input.current?.form;
    const reset = () => { setLocal(String(defaultValue)); setDraft(null); setEdited(false); input.current?.setCustomValidity(""); };
    form?.addEventListener("reset", reset); return () => form?.removeEventListener("reset", reset);
  }, [defaultValue]);
  return <span className="measurement-input">
    <input ref={input} type="text" inputMode={system === "imperial" ? "text" : "decimal"} maxLength={64} aria-label={`${label} (${unit(kind)})`} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined} required={required} disabled={disabled} value={draft ?? measurementInput(metric, kind, system)} placeholder={`${label} · ${unit(kind)}`} onFocus={() => { if (draft === null) { setDraft(measurementInput(metric, kind, system)); setEdited(false); } }} onChange={(event) => {
      const next = event.target.value, parsed = parseMeasurement(next, kind, system, min, max);
      setDraft(next); setEdited(true); event.currentTarget.setCustomValidity(parsed === null ? message : "");
      if (parsed !== null) { setLocal(parsed); onChange?.(parsed); window.dispatchEvent(new Event("fangcun:measurement-corrected")); }
    }} onBlur={() => {
      if (!edited) { setDraft(null); return; }
      const parsed = parseMeasurement(draft || "", kind, system, min, max);
      if (parsed === null) return;
      setDraft(null); setEdited(false); onCommit?.(parsed);
    }} />
    {name && <input type="hidden" name={name} value={metric} disabled={disabled} />}
    {invalid && <small id={errorId} role="alert">{message}</small>}
  </span>;
}
