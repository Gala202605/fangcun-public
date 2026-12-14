import { getRequestUser, isAdminUser } from "@/lib/auth";
import { stripePaymentService } from "@/lib/payments";
type Context = { params: Promise<{ orderId: string }> };
export const maxDuration = 60;
export async function POST(request: Request, context: Context) {
  const user = await getRequestUser(request);
  if (!user || !isAdminUser(user)) return new Response(null, { status: 403 });
  const { orderId } = await context.params;
  const body = await request.json().catch(() => ({})) as { sessionId?: unknown };
  if (body.sessionId !== undefined && (typeof body.sessionId !== "string" || !/^cs_[a-zA-Z0-9_]{1,180}$/.test(body.sessionId))) return Response.json({ message: "Checkout Session ID 无效。" }, { status: 400 });
  try {
    const service = await stripePaymentService({ timeout: 5000, maxNetworkRetries: 0 });
    if (typeof body.sessionId === "string") await service.linkSession(orderId, body.sessionId);
    await service.reconcile(orderId);
    return Response.json({ reconciled: true });
  } catch { return Response.json({ message: "暂时无法完成对账。没有发起新的扣款或退款，请在 Stripe 核实后重试。" }, { status: 409 }); }
}
