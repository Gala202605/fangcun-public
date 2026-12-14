import { getAuthReadiness, getRequestUser } from "@/lib/auth";

export async function GET(request: Request) {
  const readiness = getAuthReadiness();
  return Response.json({ ...readiness, authenticated: Boolean(await getRequestUser(request)) });
}
