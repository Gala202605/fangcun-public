import { getRequestUser } from "@/lib/auth";
import { recordMetric } from "@/lib/telemetry";

const allowed = new Set(["page_view", "pricing_view", "upload_started", "analysis_accepted", "generation_requested", "checkout_started", "support_opened", "flow_step"]);

export async function POST(request: Request) {
  const user = await getRequestUser(request);
  const body = await request.json().catch(() => ({})) as { name?: string; projectId?: string; payload?: Record<string, unknown> };
  if (!body.name || !allowed.has(body.name)) return Response.json({ message: "不支持的事件。" }, { status: 400 });
  await recordMetric(body.name, { userId: user?.id, projectId: body.projectId, payload: body.payload });
  return new Response(null, { status: 204 });
}
