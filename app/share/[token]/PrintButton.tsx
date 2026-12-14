"use client";
import { useLocale } from "@/components/LocaleProvider";

export function PrintButton() {
  const { t } = useLocale();
  return <button className="report-print" onClick={() => window.print()}>{t("打印 / 另存为 PDF")}</button>;
}
