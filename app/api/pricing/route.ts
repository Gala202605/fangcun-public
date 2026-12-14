import { pricingPlans } from "@/lib/catalog";
import { getPaymentReadiness, getStripeOffers } from "@/lib/payments";

export async function GET() {
  const paymentStatus = getPaymentReadiness();
  let offers: Awaited<ReturnType<typeof getStripeOffers>> = [];
  let unavailable = false;
  try { if (paymentStatus.market === "global") offers = await getStripeOffers(); }
  catch { paymentStatus.ready = false; unavailable = true; }
  return Response.json({
    plans: pricingPlans,
    offers,
    paymentStatus,
    note: unavailable ? "Prices are temporarily unavailable. Please try again." : paymentStatus.market === "global" ? paymentStatus.ready && offers.length ? "Secure card checkout is available through Stripe." : "Card checkout is not open yet. Prices will be published before purchases are enabled." : paymentStatus.ready ? "微信与支付宝收银台已连接。" : "商户通道接入前不会发生真实扣款。",
  }, { status: unavailable ? 503 : 200, headers: { "cache-control": "no-store" } });
}
