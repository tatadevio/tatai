import { APP_URL, PAYPAL_BASE, PLANS, getAccessToken, getFirebaseUser, type PlanBilling } from "@/lib/paypal";
import { rateLimit } from "@/lib/guard";

/**
 * One-time payment for a prepaid Pro period (1 month / 1 year, no auto-renewal).
 * Used until PayPal billing plans are configured — see create-subscription.
 */
export async function POST(req: Request) {
  // Only a signed-in person can start a payment (the payment is credited to their account),
  // and not endlessly: each call creates an order on the PayPal account.
  const user = await getFirebaseUser(req);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!(await rateLimit(`paypal-order:${user.uid}`, 20, 3600))) {
    return Response.json({ error: "rate_limited" }, { status: 429 });
  }
  try {
    let billing: PlanBilling = "monthly";
    try {
      const body = await req.json();
      if (body?.plan === "yearly") billing = "yearly";
    } catch { /* empty body = monthly */ }

    const plan = PLANS[billing];
    const token = await getAccessToken();
    if (!token) {
      return Response.json({ error: "auth_failed" }, { status: 500 });
    }

    const res = await fetch(`${PAYPAL_BASE}/v2/checkout/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [{
          amount: { currency_code: "USD", value: plan.value },
          description: plan.label,
          custom_id: billing,
        }],
        application_context: {
          brand_name: "tatAI",
          landing_page: "NO_PREFERENCE",
          user_action: "PAY_NOW",
          return_url: `${APP_URL}/upgrade?paypal=return`,
          cancel_url: `${APP_URL}/upgrade?paypal=cancel`,
        },
      }),
    });

    const order = await res.json();
    if (!order.id) {
      console.error("PayPal create-order error:", JSON.stringify(order));
      return Response.json({ error: order.message ?? "order_failed" }, { status: 400 });
    }

    const approvalUrl = order.links?.find((l: { rel: string }) => l.rel === "approve")?.href ?? null;

    return Response.json({ id: order.id, approvalUrl, plan: billing, amount: plan.value });
  } catch (err) {
    console.error("PayPal create-order exception:", err);
    return Response.json({ error: "exception" }, { status: 500 });
  }
}
