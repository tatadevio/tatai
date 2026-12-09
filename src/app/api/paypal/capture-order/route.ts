import { addPeriod, claimPayment, getUser, paymentGranted, markPaymentGranted, upgradeToPro, type Billing } from "@/lib/db";
import { PAYPAL_BASE, PLANS, getAccessToken, getFirebaseUser } from "@/lib/paypal";

async function getOrder(token: string, orderID: string) {
  const res = await fetch(`${PAYPAL_BASE}/v2/checkout/orders/${encodeURIComponent(orderID)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.json();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractPayer(data: any) {
  const unit = data?.purchase_units?.[0];
  const capture = unit?.payments?.captures?.[0];
  return {
    email: (data?.payer?.email_address ?? "") as string,
    name: [data?.payer?.name?.given_name, data?.payer?.name?.surname].filter(Boolean).join(" "),
    amount: (capture?.amount?.value ?? unit?.amount?.value ?? "") as string,
    currency: (capture?.amount?.currency_code ?? unit?.amount?.currency_code ?? "") as string,
  };
}

/** Which plan a captured amount pays for — anything else is not one of our orders. */
function billingForAmount(amount: string, currency: string): Billing | null {
  if (currency !== "USD") return null;
  if (amount === PLANS.yearly.value) return "yearly";
  if (amount === PLANS.monthly.value) return "monthly";
  return null;
}

/** Captures a one-time order and grants one prepaid Pro period. */
export async function POST(req: Request) {
  const user = await getFirebaseUser(req);
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { orderID } = await req.json().catch(() => ({}));
  if (typeof orderID !== "string" || !orderID) {
    return Response.json({ error: "missing_order" }, { status: 400 });
  }

  try {
    // One order unlocks one account: refuse an order another user already used.
    if (!(await claimPayment(orderID, user.uid))) {
      return Response.json({ success: false, error: "order_already_used" }, { status: 409 });
    }
    // Same user retrying (page refresh, double click): already granted, don't extend twice.
    if (await paymentGranted(orderID)) {
      return Response.json({ success: true });
    }

    const token = await getAccessToken();
    if (!token) return Response.json({ error: "paypal_auth_failed" }, { status: 500 });

    // Capture (or fetch if already captured)
    let data = await fetch(`${PAYPAL_BASE}/v2/checkout/orders/${encodeURIComponent(orderID)}/capture`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    }).then((r) => r.json());

    const alreadyCaptured =
      data?.name === "ORDER_ALREADY_CAPTURED" ||
      data?.details?.[0]?.issue === "ORDER_ALREADY_CAPTURED";

    if (alreadyCaptured) {
      data = await getOrder(token, orderID);
    }

    // The money itself must have arrived: an order can read COMPLETED while its capture is still pending or was declined.
    const completed = data?.purchase_units?.[0]?.payments?.captures?.[0]?.status === "COMPLETED";

    if (!completed) {
      console.error("PayPal capture failed:", JSON.stringify(data));
      return Response.json({ success: false, error: "capture_failed" }, { status: 400 });
    }

    const payer = extractPayer(data);
    const billing = billingForAmount(payer.amount, payer.currency);
    if (!billing) {
      console.error("PayPal capture with unexpected amount:", orderID, payer.amount, payer.currency);
      return Response.json({ success: false, error: "unexpected_amount" }, { status: 400 });
    }

    // Buying again while still Pro adds the new period on top of the time left.
    const existing = await getUser(user.uid);
    const currentEnd = existing?.plan === "pro" && existing.pro_expires_at ? new Date(existing.pro_expires_at) : null;
    const from = currentEnd && currentEnd.getTime() > Date.now() ? currentEnd : new Date();

    const record = await upgradeToPro(user.uid, {
      expiresAt: addPeriod(from, billing),
      billing,
      paymentId: orderID,
      email: payer.email || user.email,
      name: payer.name || user.name,
      amount: payer.amount,
      currency: payer.currency,
    });

    await markPaymentGranted(orderID, user.uid);
    return Response.json({ success: true, expiresAt: record.pro_expires_at });
  } catch (err) {
    console.error("PayPal capture exception:", err);
    return Response.json({ success: false, error: "exception" }, { status: 500 });
  }
}
