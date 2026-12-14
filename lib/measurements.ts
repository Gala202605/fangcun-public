export type MeasurementSystem = "metric" | "imperial";
export type MeasurementKind = "area" | "metres" | "millimetres" | "planMillimetres";
const METRES_PER_FOOT = 0.3048;
const MM_PER_INCH = 25.4;
const M2_PER_SQFT = 0.09290304;
function numeric(text: string): number | null {
  const fraction = text.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);
  if (fraction) {
    const numerator = Number(fraction[2]), denominator = Number(fraction[3]);
    return denominator > 0 && denominator <= 128 && numerator < denominator ? Number(fraction[1] || 0) + numerator / denominator : null;
  }
  return /^(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)$/.test(text) ? Number(text.replaceAll(",", "")) : null;
}

export function measurementUnit(kind: MeasurementKind, system: MeasurementSystem) {
  return system === "imperial" ? kind === "area" ? "sq ft" : kind === "millimetres" ? "in" : "ft" : kind === "area" ? "m²" : kind === "metres" ? "m" : "mm";
}

export function measurementInput(value: string | number, kind: MeasurementKind, system: MeasurementSystem) {
  if (value === "" || !Number.isFinite(Number(value))) return "";
  const metric = Number(value);
  const display = system === "metric" ? metric : kind === "area" ? metric / M2_PER_SQFT : kind === "metres" ? metric / METRES_PER_FOOT : kind === "planMillimetres" ? metric / (METRES_PER_FOOT * 1000) : metric / MM_PER_INCH;
  return String(Number(display.toFixed(system === "metric" ? 6 : 4)));
}

// Fully consume the value. Never turn e.g. "2,75" into 275 or silently ignore
// an unrecognized suffix. Stored values stay m², m or mm in both languages.
export function parseMeasurement(text: string, kind: MeasurementKind, system: MeasurementSystem, min = 0, max = Infinity): string | null {
  const fractions: Record<string, string> = { "½": "1/2", "¼": "1/4", "¾": "3/4", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8" };
  const input = text.toLowerCase().replace(/[½¼¾⅛⅜⅝⅞]/g, (value) => ` ${fractions[value]}`).trim();
  if (!input) return null;
  let metric: number;
  const feet = input.match(/^(\d+(?:\.\d+)?)\s*(?:ft|'|′)\s*(?:([\d. /]+)\s*(?:in|"|″))?$/);
  if (kind !== "area" && feet) {
    const inches = numeric((feet[2] || "0").trim());
    if (inches === null || inches >= 12) return null;
    const metres = Number(feet[1]) * METRES_PER_FOOT + inches * MM_PER_INCH / 1000;
    metric = kind === "metres" ? metres : metres * 1000;
  } else {
    const match = input.match(/^(.+?)\s*(m²|m2|sq\s*ft|ft²|mm|m|in|"|″)?$/);
    if (!match) return null;
    const number = numeric(match[1].trim()), suffix = (match[2] || "").replace(/\s+/g, "");
    if (number === null) return null;
    if (kind === "area") {
      if (suffix && !["m²", "m2", "sqft", "ft²"].includes(suffix)) return null;
      metric = ["sqft", "ft²"].includes(suffix) || (!suffix && system === "imperial") ? number * M2_PER_SQFT : number;
    } else {
      if (["m²", "m2", "sqft", "ft²"].includes(suffix)) return null;
      const native = kind === "metres" ? "m" : "mm";
      const unit = suffix || (system === "metric" ? native : kind === "millimetres" ? "in" : "ft");
      const metres = unit === "m" ? number : unit === "mm" ? number / 1000 : unit === "ft" ? number * METRES_PER_FOOT : number * MM_PER_INCH / 1000;
      metric = kind === "metres" ? metres : metres * 1000;
    }
  }
  if (!Number.isFinite(metric) || metric < min - 1e-8 || metric > max + 1e-8) return null;
  return String(Number(metric.toFixed(6)));
}

export function formatMeasurement(value: string | number, kind: MeasurementKind, system: MeasurementSystem) {
  const input = measurementInput(value, kind, system);
  return input === "" ? "—" : `${Number(Number(input).toFixed(2))} ${measurementUnit(kind, system)}`;
}
