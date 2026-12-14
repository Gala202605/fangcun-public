import Stripe from "stripe";
import { ensureSchema, getBindings } from "@/db";
import { runtimePlatform } from "@/lib/runtime";
import { StripePayments, stripeConfiguration } from "@/lib/stripe-payments";
import { PaymentReconciliation, paymentReconciliationReady } from "@/lib/payment-reconciliation";

export const maxDuration = 60;
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32 || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response(null, { status: 401 });
  if (runtimePlatform !== "vercel" || !paymentReconciliationReady()) return Response.json({ message: "Payment reconciliation is not enabled." }, { status: 503 });
  await ensureSchema();
  const db = getBindings().db, config = stripeConfiguration();
  // Read-only calls only. Keep timeout/retries bounded inside this invocation.
  const service = new StripePayments(db, new Stripe(config.key, { timeout: 5000, maxNetworkRetries: 0 }), config);
  try { return Response.json(await new PaymentReconciliation(db, service).runOne(), { headers: { "cache-control": "no-store" } }); }
  catch { return Response.json({ message: "Reconciliation will resume after the saved lease expires." }, { status: 503 }); }
}
