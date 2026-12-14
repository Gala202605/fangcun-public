"use client";

import { useLocale } from "./LocaleProvider";
import { useMeasurements } from "./Measurements";
import { reportMeasurement } from "@/lib/report-presentation";

export function ReportSummary({ area, height, width, style }: { area: string; height: string; width: string; style: string }) {
  const { locale, t } = useLocale(), { system } = useMeasurements();
  return <section className="report-summary">
    {([["建筑面积", area, "area"], ["层高", height, "metres"], ["客餐厅净宽", width, "metres"]] as const).map(([label, value, kind]) =>
      <article key={label}><span>{t(label)}</span><strong>{reportMeasurement(value, kind, system, locale)}</strong></article>)}
    <article><span>{t("设计方向")}</span><strong>{t(style)}</strong></article>
  </section>;
}

type Room = { id: string; name: string; products: { id: string; name: string; widthMm: number; depthMm: number; heightMm: number }[] };
export function ReportRooms({ rooms }: { rooms: Room[] }) {
  const { locale, t } = useLocale(), { system } = useMeasurements();
  return <div className="report-room-list">{rooms.map((room) => <article key={room.id}>
    <strong translate="no">{room.name}</strong>
    {room.products.length ? <ul className="report-products">{room.products.map((product) => <li key={product.id}>
      <span translate="no">{product.name}</span>
      <small>{[product.widthMm, product.depthMm, product.heightMm].map((value) => reportMeasurement(value, "millimetres", system, locale)).join(" × ")}</small>
    </li>)}</ul> : <span>{t("暂未放入指定家电")}</span>}
    {room.products.length > 0 && <small className="report-dimension-order">{locale === "en" ? "Dimensions: width × depth × height" : "尺寸顺序：宽 × 深 × 高"}</small>}
  </article>)}</div>;
}
