import type { Billing } from "./db";
import { getCaller } from "./guard";

export const PAYPAL_BASE = process.env.PAYPAL_MODE === "live"
  ? "https://api-m.paypal.com"
  : "https://api-m.sandbox.paypal.com";

export const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://www.tatai.cloud").trim();

export const PLANS = {
  monthly: { value: "9.99", label: "tatAI Pro — Monthly", period: "month" },
  yearly:  { value: "79.99", label: "tatAI Pro — Yearly",  period: "year"  },
} as const;

export type PlanBilling = Billing;

/** PayPal billing-plan ids, created once with scripts/paypal-setup.mjs. */
export function planIds(): Record<Billing, string> {
  return {
    monthly: (process.env.PAYPAL_PLAN_ID_MONTHLY ?? "").trim(),
    yearly: (process.env.PAYPAL_PLAN_ID_YEARLY ?? "").trim(),
  };
}

/** Auto-renewing subscriptions are used once both plan ids are configured. */
export function subscriptionsEnabled() {
  const ids = planIds();
  return !!(ids.monthly && ids.yearly);
}

export function billingForPlanId(planId: string | undefined): Billing | null {
  const ids = planIds();
  if (planId && planId === ids.monthly) return "monthly";
  if (planId && planId === ids.yearly) return "yearly";
  return null;
}

export async function getAccessToken(): Promise<string | null> {
  const clientId = (process.env.PAYPAL_CLIENT_ID ?? "").trim();
  const secret = (process.env.PAYPAL_CLIENT_SECRET ?? "").trim();
  if (!clientId || !secret) {
    console.error("PayPal credentials not configured");
    return null;
  }
  const res = await fetch(`${PAYPAL_BASE}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`,
    },
    body: "grant_type=client_credentials",
  });
  const data = await res.json();
  if (!data.access_token) console.error("PayPal token error:", JSON.stringify(data));
  return (data.access_token as string | undefined) ?? null;
}

export interface PayPalSubscription {
  id?: string;
  status?: string;
  plan_id?: string;
  custom_id?: string;
  subscriber?: { email_address?: string; name?: { given_name?: string; surname?: string } };
  billing_info?: { next_billing_time?: string };
}

export async function getSubscription(token: string, id: string): Promise<PayPalSubscription> {
  const res = await fetch(`${PAYPAL_BASE}/v1/billing/subscriptions/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.json();
}

/**
 * Ask PayPal whether a webhook request really came from PayPal.
 * Fails closed: without PAYPAL_WEBHOOK_ID nothing is trusted.
 */
export async function verifyWebhook(headers: Headers, rawBody: string): Promise<boolean> {
  const webhookId = (process.env.PAYPAL_WEBHOOK_ID ?? "").trim();
  if (!webhookId) {
    console.error("PAYPAL_WEBHOOK_ID not set — rejecting webhook");
    return false;
  }
  const required = ["paypal-auth-algo", "paypal-cert-url", "paypal-transmission-id", "paypal-transmission-sig", "paypal-transmission-time"];
  if (required.some((h) => !headers.get(h))) return false;

  const token = await getAccessToken();
  if (!token) return false;

  // webhook_event must be the exact bytes PayPal sent, so splice the raw body in.
  const envelope = JSON.stringify({
    auth_algo: headers.get("paypal-auth-algo"),
    cert_url: headers.get("paypal-cert-url"),
    transmission_id: headers.get("paypal-transmission-id"),
    transmission_sig: headers.get("paypal-transmission-sig"),
    transmission_time: headers.get("paypal-transmission-time"),
    webhook_id: webhookId,
  });
  const body = `${envelope.slice(0, -1)},"webhook_event":${rawBody}}`;

  const res = await fetch(`${PAYPAL_BASE}/v1/notifications/verify-webhook-signature`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body,
  });
  const data = await res.json().catch(() => null);
  return data?.verification_status === "SUCCESS";
}

/** Firebase uid + profile from a Bearer token, or null. */
export async function getFirebaseUser(req: Request): Promise<{ uid: string; email: string; name: string } | null> {
  const caller = await getCaller(req);
  return caller && caller !== "invalid" ? caller : null;
}
