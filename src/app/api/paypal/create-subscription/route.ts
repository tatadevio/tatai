import { APP_URL, PAYPAL_BASE, getAccessToken, getFirebaseUser, planIds, subscriptionsEnabled, type PlanBilling } from "@/lib/paypal";

export async function POST(req: Request) {
  const user = await getFirebaseUser(req);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!subscriptionsEnabled()) return Response.json({ error: "subscriptions_not_configured" }, { status: 503 });

  let billing: PlanBilling = "monthly";
  try {
    const body = await req.json();
    if (body?.plan === "yearly") billing = "yearly";
  } catch { /* empty body = monthly */ }

  try {
    const token = await getAccessToken();
    if (!token) return Response.json({ error: "auth_failed" }, { status: 500 });

    const res = await fetch(`${PAYPAL_BASE}/v1/billing/subscriptions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        plan_id: planIds()[billing],
        custom_id: user.uid, // ties every later webhook for this subscription to the account
        application_context: {
          brand_name: "tatAI",
          shipping_preference: "NO_SHIPPING",
          user_action: "SUBSCRIBE_NOW",
          return_url: `${APP_URL}/upgrade?paypal=subscribed`,
          cancel_url: `${APP_URL}/upgrade?paypal=cancel`,
        },
      }),
    });
    const sub = await res.json();
    if (!sub.id) {
      console.error("PayPal create-subscription error:", JSON.stringify(sub));
      return Response.json({ error: sub.message ?? "subscription_failed" }, { status: 400 });
    }
    return Response.json({ id: sub.id, plan: billing });
  } catch (err) {
    console.error("PayPal create-subscription exception:", err);
    return Response.json({ error: "exception" }, { status: 500 });
  }
}
