import { getRequestUser } from "@/lib/auth";
import { createCheckout } from "@/lib/payments";
import { recordError, recordMetric } from "@/lib/telemetry";
import { isPaymentProvider } from "@/lib/payment-policy";
import { validCheckoutConsent } from "@/lib/checkout-consent";

export async function POST(request: Request) {
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录再购买。" }, { status: 401 });
  const raw: unknown = await request.json().catch(() => null);
  const body = (raw && typeof raw === "object" ? raw : {}) as { projectId?: string; planCode?: string; provider?: string; idempotencyKey?: string; locale?: string; consent?: unknown };
  if (typeof body.projectId !== "string" || !body.projectId || typeof body.planCode !== "string" || !body.planCode || !isPaymentProvider(body.provider)) {
    return Response.json({ message: "请选择方案和支付方式。" }, { status: 400 });
  }
  if (!validCheckoutConsent(body.consent)) return Response.json({ code: "purchase_policies_required", message: "Review and accept the current purchase policies before continuing." }, { status: 428, headers: { "cache-control": "no-store" } });
  try {
    const checkout = await createCheckout({ userId: user.id, projectId: body.projectId, planCode: body.planCode, provider: body.provider, idempotencyKey: String(body.idempotencyKey || crypto.randomUUID()).slice(0, 100), locale: body.locale, consent: body.consent });
    await recordMetric("checkout_created", { userId: user.id, projectId: body.projectId, payload: { planCode: body.planCode, provider: body.provider } });
    return Response.json(checkout, { status: 201 });
  } catch (error) {
    await recordError("/api/orders", error, { userId: user.id, projectId: body.projectId });
    return Response.json({ message: error instanceof Error ? error.message : "无法创建支付订单。" }, { status: 503 });
  }
}
