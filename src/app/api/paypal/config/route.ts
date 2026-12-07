import { subscriptionsEnabled } from "@/lib/paypal";

/** Tells the checkout UI whether to sell an auto-renewing subscription or a prepaid period. */
export async function GET() {
  return Response.json({ subscriptions: subscriptionsEnabled() });
}
