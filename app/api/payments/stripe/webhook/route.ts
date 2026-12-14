import { stripeConfiguration, verifyStripeEvent } from "@/lib/stripe-payments";
import { stripePaymentService } from "@/lib/payments";

export async function POST(request: Request) {
  const config = stripeConfiguration();
  if (!config.key || !config.webhookSecret) return Response.json({ received: false }, { status: 503 });
  const raw = await request.text();
  if (raw.length > 512000) return Response.json({ received: false }, { status: 413 });
  let event;
  try { event = await verifyStripeEvent(raw, request.headers.get("stripe-signature") || "", config); }
  catch { return Response.json({ received: false }, { status: 400 }); }
  try {
    const result = await (await stripePaymentService()).webhook(event);
    return Response.json({ received: true, result });
  } catch {
    // A verified event that failed processing must be retried, not acknowledged.
    return Response.json({ received: false, retry: true }, { status: 500 });
  }
}
