import { NextRequest, NextResponse } from "next/server";
import { requestLocale, siteMarket } from "@/lib/site-config";

export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const locale = requestLocale(request.nextUrl.pathname, request.cookies.get("fangcun-locale")?.value, siteMarket());
  headers.set("x-fangcun-ui-locale", locale);
  return NextResponse.next({ request: { headers } });
}
export const config = { matcher: ["/((?!api|_next|__debug|favicon|.*\\..*).*)"] };
