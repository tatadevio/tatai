import { addPeriod, claimPayment, upgradeToPro } from "@/lib/db";
import { billingForPlanId, getAccessToken, getFirebaseUser, getSubscription } from "@/lib/paypal";

/** Called by the browser right after the buyer approves a subscription. */
export async function POST(req: Request) {
  const user = await getFirebaseUser(req);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { subscriptionID } = await req.json().catch(() => ({}));
  if (typeof subscriptionID !== "string" || !subscriptionID) {
    return Response.json({ error: "missing_subscription" }, { status: 400 });
  }

  try {
    const token = await getAccessToken();
    if (!token) return Response.json({ error: "paypal_auth_failed" }, { status: 500 });

    const sub = await getSubscription(token, subscriptionID);
    const billing = billingForPlanId(sub.plan_id);
    const paid = sub.status === "ACTIVE" || sub.status === "APPROVED";

    // Must be one of our plans, paid, and created for this very account.
    if (!billing || !paid || sub.custom_id !== user.uid) {
      console.error("PayPal subscription rejected:", subscriptionID, sub.status, sub.plan_id);
      return Response.json({ success: false, error: "subscription_not_valid" }, { status: 400 });
    }
    if (!(await claimPayment(subscriptionID, user.uid))) {
      return Response.json({ success: false, error: "subscription_already_used" }, { status: 409 });
    }

    const next = sub.billing_info?.next_billing_time;
    const record = await upgradeToPro(user.uid, {
      expiresAt: next ? new Date(next) : addPeriod(new Date(), billing),
      billing,
      subscriptionId: subscriptionID,
      email: sub.subscriber?.email_address || user.email,
      name: [sub.subscriber?.name?.given_name, sub.subscriber?.name?.surname].filter(Boolean).join(" ") || user.name,
    });

    return Response.json({ success: true, expiresAt: record.pro_expires_at });
  } catch (err) {
    console.error("PayPal activate-subscription exception:", err);
    return Response.json({ success: false, error: "exception" }, { status: 500 });
  }
}
