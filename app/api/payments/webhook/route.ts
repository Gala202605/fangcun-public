import { applyPaymentWebhook } from "@/lib/payments";
import { recordError } from "@/lib/telemetry";

export async function POST(request: Request) {
  const raw = await request.text();
  try {
    const result = await applyPaymentWebhook(raw, request.headers.get("x-fangcun-signature") || "");
    return Response.json(result);
  } catch (error) {
    await recordError("/api/payments/webhook", error);
    return Response.json({ message: "回调验证失败。" }, { status: 401 });
  }
}
