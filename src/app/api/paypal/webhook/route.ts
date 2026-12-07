import { addPeriod, recordPaymentOnly, setSubscriptionStatus, upgradeToPro } from "@/lib/db";
import { billingForPlanId, getAccessToken, getSubscription, verifyWebhook, type PayPalSubscription } from "@/lib/paypal";

export const runtime = "nodejs";

/**
 * PayPal webhook — keeps Pro in step with the subscription without the browser:
 * renewals extend Pro, cancellations/suspensions stop the renewal.
 *
 * Every request is verified with PayPal (PAYPAL_WEBHOOK_ID) before anything is
 * trusted; unverified requests change nothing.
 *
 * Setup: `node --env-file=.env.local scripts/paypal-setup.mjs`, or by hand in the
 * PayPal Developer Dashboard → App → Webhooks →
 * URL: https://www.tatai.cloud/api/paypal/webhook
 * Events: BILLING.SUBSCRIPTION.ACTIVATED, BILLING.SUBSCRIPTION.RE-ACTIVATED,
 *         BILLING.SUBSCRIPTION.CANCELLED, BILLING.SUBSCRIPTION.SUSPENDED,
 *         BILLING.SUBSCRIPTION.EXPIRED, PAYMENT.SALE.COMPLETED, PAYMENT.CAPTURE.COMPLETED
 */
export async function POST(req: Request) {
  const rawBody = await req.text();

  if (!(await verifyWebhook(req.headers, rawBody))) {
    return Response.json({ error: "invalid_signature" }, { status: 401 });
  }

  try {
    const event = JSON.parse(rawBody);
    const eventType = (event?.event_type ?? "unknown") as string;
    const resource = event?.resource ?? {};

    switch (eventType) {
      case "BILLING.SUBSCRIPTION.ACTIVATED":
      case "BILLING.SUBSCRIPTION.RE-ACTIVATED":
        await grantFromSubscription(resource as PayPalSubscription);
        break;

      case "PAYMENT.SALE.COMPLETED": {
        // A subscription payment (first one or a renewal).
        const subscriptionId = resource.billing_agreement_id as string | undefined;
        if (!subscriptionId) break;
        const token = await getAccessToken();
        if (!token) throw new Error("paypal_auth_failed");
        const sub = await getSubscription(token, subscriptionId);
        await grantFromSubscription(sub, {
          paymentId: resource.id as string | undefined,
          amount: resource.amount?.total as string | undefined,
          currency: resource.amount?.currency as string | undefined,
        });
        break;
      }

      case "BILLING.SUBSCRIPTION.CANCELLED":
      case "BILLING.SUBSCRIPTION.SUSPENDED":
      case "BILLING.SUBSCRIPTION.EXPIRED": {
        const uid = resource.custom_id as string | undefined;
        if (uid && resource.id) {
          await setSubscriptionStatus(uid, resource.id, eventType.endsWith("CANCELLED") ? "cancelled" : "suspended");
        }
        break;
      }

      case "PAYMENT.CAPTURE.COMPLETED": {
        // One-time order. Pro is granted by /api/paypal/capture-order (which knows the
        // signed-in user); here we only make sure the payment shows up in the admin list.
        const orderId = resource.supplementary_data?.related_ids?.order_id || resource.id;
        if (orderId) {
          await recordPaymentOnly({
            uid: "unknown",
            orderId,
            name: "PayPal customer",
            amount: resource.amount?.value ?? "",
            currency: resource.amount?.currency_code ?? "USD",
            createdAt: resource.create_time ?? new Date().toISOString(),
          });
        }
        break;
      }

      default:
        return Response.json({ ok: true, ignored: eventType });
    }

    console.log("PayPal webhook handled:", eventType, resource.id ?? "");
    return Response.json({ ok: true });
  } catch (err) {
    console.error("PayPal webhook error:", err);
    // 500 makes PayPal retry the delivery later.
    return Response.json({ error: "webhook_failed" }, { status: 500 });
  }
}

async function grantFromSubscription(
  sub: PayPalSubscription,
  payment?: { paymentId?: string; amount?: string; currency?: string }
) {
  const uid = sub.custom_id;
  const billing = billingForPlanId(sub.plan_id);
  if (!uid || !sub.id || !billing) {
    console.error("PayPal webhook: subscription is not one of ours:", sub.id, sub.plan_id);
    return;
  }
  if (sub.status !== "ACTIVE") return;

  const next = sub.billing_info?.next_billing_time;
  await upgradeToPro(uid, {
    expiresAt: next ? new Date(next) : addPeriod(new Date(), billing),
    billing,
    subscriptionId: sub.id,
    email: sub.subscriber?.email_address,
    name: [sub.subscriber?.name?.given_name, sub.subscriber?.name?.surname].filter(Boolean).join(" ") || undefined,
    ...payment,
  });
}
