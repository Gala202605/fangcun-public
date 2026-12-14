import type { Metadata } from "next";
import "./globals.css";
import "./experience.css";
import { headers } from "next/headers";
import { LocaleProvider } from "@/components/LocaleProvider";
import { MeasurementProvider } from "@/components/Measurements";
import { siteIndexable, siteOrigin } from "@/lib/site-config";

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin()),
  robots: { index: siteIndexable(), follow: siteIndexable() },
  title: "方寸｜装修设计守护台",
  description: "从真实户型到可核对的空间提案，让装修小白先看懂、再决定。",
  openGraph: {
    title: "方寸｜装修设计守护台",
    description: "先把空间说清楚，再谈风格。",
    images: [{ url: "/og.png", width: 1536, height: 864 }],
  },
  twitter: {
    card: "summary_large_image",
    title: "方寸｜装修设计守护台",
    description: "先把空间说清楚，再谈风格。",
    images: ["/og.png"],
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = (await headers()).get("x-fangcun-ui-locale") === "en" ? "en" : "zh";
  return (
    <html lang={locale === "en" ? "en" : "zh-CN"}>
      <body><LocaleProvider locale={locale}><MeasurementProvider>{children}</MeasurementProvider></LocaleProvider></body>
    </html>
  );
}
