import type { MetadataRoute } from "next";
import { siteIndexable, siteOrigin } from "@/lib/site-config";
export default function sitemap(): MetadataRoute.Sitemap {
  if (!siteIndexable()) return [];
  const origin = siteOrigin();
  return ["", "/legal/privacy", "/legal/terms", "/legal/refund", "/legal/ai-disclaimer"].flatMap((path) => ["en", "zh"].map((locale) => ({ url: `${origin}/${locale}${path}`, alternates: { languages: { en: `${origin}/en${path}`, "zh-CN": `${origin}/zh${path}` } } })));
}
