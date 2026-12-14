import type { Locale } from "./i18n";
import { formatMeasurement, type MeasurementKind, type MeasurementSystem } from "./measurements";

export function reportMeasurement(value: string | number, kind: MeasurementKind, system: MeasurementSystem, locale: Locale) {
  if (String(value).trim() === "" || !Number.isFinite(Number(value)) || Number(value) <= 0) return locale === "en" ? "Not confirmed" : "待确认";
  return formatMeasurement(value, kind, system);
}

const views: Record<string, string> = {
  "共享空间主视角": "Shared space — main", "共享空间反向视角": "Shared space — reverse", "共享空间侧视角": "Shared space — side",
  "餐厅主视角": "Dining room — main", "厨房主视角": "Kitchen — main", "卫生间主视角": "Bathroom — main", "卧室主视角": "Bedroom — main", "卧室次视角": "Bedroom alternate view",
  "电视墙正面": "TV wall", "阳台回望": "View from balcony", "主视角": "Main view", "辅助视角": "Alternate view", "侧视角": "Side view", "反向视角": "Reverse view", "入口视角": "Entry view", "全景": "Overview",
};

/** Only translate the system-owned suffix, never a room name or a filename. */
export function reportViewLabel(angle: string, locale: Locale) {
  if (locale === "zh") return angle;
  const edit = angle.endsWith(" · 局部修改"), base = edit ? angle.slice(0, -" · 局部修改".length) : angle;
  const view = Object.keys(views).find((candidate) => base.endsWith(` · ${candidate}`));
  const label = view ? `${base.slice(0, -(view.length))}${views[view]}` : base;
  return `${label}${edit ? " · Detail edit" : ""}`;
}
