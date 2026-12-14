import type { MetadataRoute } from "next";
import { siteIndexable, siteOrigin } from "@/lib/site-config";
export default function robots(): MetadataRoute.Robots {
  if (!siteIndexable()) return { rules: { userAgent: "*", disallow: "/" } };
  return { rules: { userAgent: "*", allow: ["/en$", "/zh$", "/en/legal/", "/zh/legal/"], disallow: ["/api/", "/ops", "/studio", "/login", "/share/", "/en/studio", "/zh/studio", "/en/login", "/zh/login", "/en/share/", "/zh/share/"] }, sitemap: `${siteOrigin()}/sitemap.xml` };
}
