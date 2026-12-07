import { getUser, setSubscriptionStatus } from "@/lib/db";
import { PAYPAL_BASE, getAccessToken, getFirebaseUser } from "@/lib/paypal";

/** Stops future renewals. Pro stays on until the period already paid for ends. */
export async function POST(req: Request) {
  const user = await getFirebaseUser(req);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  try {
    const record = await getUser(user.uid);
    const subscriptionId = record?.paypal_subscription_id;
    if (!record || !subscriptionId || record.subscription_status !== "active") {
      return Response.json({ success: false, error: "no_active_subscription" }, { status: 400 });
    }

    const token = await getAccessToken();
    if (!token) return Response.json({ error: "paypal_auth_failed" }, { status: 500 });

    const res = await fetch(`${PAYPAL_BASE}/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reason: "Cancelled by customer" }),
    });
    // 204 = cancelled now; 422 = PayPal already had it cancelled.
    if (res.status !== 204 && res.status !== 422) {
      console.error("PayPal cancel failed:", res.status, await res.text());
      return Response.json({ success: false, error: "cancel_failed" }, { status: 502 });
    }

    await setSubscriptionStatus(user.uid, subscriptionId, "cancelled");
    return Response.json({ success: true, expiresAt: record.pro_expires_at });
  } catch (err) {
    console.error("PayPal cancel-subscription exception:", err);
    return Response.json({ success: false, error: "exception" }, { status: 500 });
  }
}
