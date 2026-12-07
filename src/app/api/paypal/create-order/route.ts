import { APP_URL, PAYPAL_BASE, PLANS, getAccessToken, type PlanBilling } from "@/lib/paypal";

/**
 * One-time payment for a prepaid Pro period (1 month / 1 year, no auto-renewal).
 * Used until PayPal billing plans are configured — see create-subscription.
 */
export async function POST(req: Request) {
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
