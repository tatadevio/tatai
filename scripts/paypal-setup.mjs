#!/usr/bin/env node
/**
 * One-time PayPal setup for tatAI Pro subscriptions.
 *
 *   node --env-file=.env.local scripts/paypal-setup.mjs
 *
 * Creates, in the PayPal account behind PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET
 * (live or sandbox, per PAYPAL_MODE):
 *   1. a product  "tatAI Pro"
 *   2. two billing plans: $9.99 / month and $79.99 / year
 *   3. a webhook pointing at <app url>/api/paypal/webhook
 * and prints the env vars to add to .env.local and to Vercel.
 *
 * Run it once per environment. Running it again creates a second product and plans.
 */
const MODE = process.env.PAYPAL_MODE === "live" ? "live" : "sandbox";
const BASE = MODE === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://www.tatai.cloud").trim().replace(/\/$/, "");
const WEBHOOK_URL = `${APP_URL}/api/paypal/webhook`;
const EVENTS = [
  "BILLING.SUBSCRIPTION.ACTIVATED",
  "BILLING.SUBSCRIPTION.RE-ACTIVATED",
  "BILLING.SUBSCRIPTION.CANCELLED",
  "BILLING.SUBSCRIPTION.SUSPENDED",
  "BILLING.SUBSCRIPTION.EXPIRED",
  "PAYMENT.SALE.COMPLETED",
  "PAYMENT.CAPTURE.COMPLETED",
];

const clientId = (process.env.PAYPAL_CLIENT_ID ?? "").trim();
const secret = (process.env.PAYPAL_CLIENT_SECRET ?? "").trim();
if (!clientId || !secret) {
  console.error("PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET are not set.");
  process.exit(1);
}

async function api(token, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function fail(step, r) {
  console.error(`${step} failed (${r.status}):`, JSON.stringify(r.data, null, 2));
  process.exit(1);
}

const tokenRes = await fetch(`${BASE}/v1/oauth2/token`, {
  method: "POST",
  headers: {
    "Content-Type": "application/x-www-form-urlencoded",
    Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`,
  },
  body: "grant_type=client_credentials",
});
const token = (await tokenRes.json()).access_token;
if (!token) {
  console.error("Could not sign in to PayPal — check the client id and secret.");
  process.exit(1);
}

console.log(`PayPal mode: ${MODE}`);

const product = await api(token, "POST", "/v1/catalogs/products", {
  name: "tatAI Pro",
  description: "Unlimited access to the tatAI assistant",
  type: "SERVICE",
  category: "SOFTWARE",
  home_url: APP_URL,
});
if (!product.ok) fail("Create product", product);
console.log(`Product: ${product.data.id}`);

async function createPlan(name, interval, price) {
  const plan = await api(token, "POST", "/v1/billing/plans", {
    product_id: product.data.id,
    name,
    status: "ACTIVE",
    billing_cycles: [{
      frequency: { interval_unit: interval, interval_count: 1 },
      tenure_type: "REGULAR",
      sequence: 1,
      total_cycles: 0, // renews until cancelled
      pricing_scheme: { fixed_price: { value: price, currency_code: "USD" } },
    }],
    payment_preferences: {
      auto_bill_outstanding: true,
      payment_failure_threshold: 2,
    },
  });
  if (!plan.ok) fail(`Create plan "${name}"`, plan);
  return plan.data.id;
}

const monthly = await createPlan("tatAI Pro — Monthly", "MONTH", "9.99");
const yearly = await createPlan("tatAI Pro — Yearly", "YEAR", "79.99");

let webhookId = "";
const eventTypes = EVENTS.map((name) => ({ name }));
const hook = await api(token, "POST", "/v1/notifications/webhooks", { url: WEBHOOK_URL, event_types: eventTypes });
if (hook.ok) {
  webhookId = hook.data.id;
} else if (JSON.stringify(hook.data).includes("WEBHOOK_URL_ALREADY_EXISTS")) {
  // A webhook for this URL exists already: reuse it and make sure it sends the events we need.
  const list = await api(token, "GET", "/v1/notifications/webhooks");
  const existing = (list.data.webhooks ?? []).find((w) => w.url === WEBHOOK_URL);
  if (!existing) fail("Find existing webhook", list);
  webhookId = existing.id;
  const patch = await api(token, "PATCH", `/v1/notifications/webhooks/${webhookId}`, [
    { op: "replace", path: "/event_types", value: eventTypes },
  ]);
  if (!patch.ok) fail("Update existing webhook events", patch);
  console.log("Reused the existing webhook and updated its events.");
} else {
  fail("Create webhook", hook);
}

console.log(`
Done. Add these to .env.local and to the Vercel project's environment variables, then redeploy:

PAYPAL_PLAN_ID_MONTHLY=${monthly}
PAYPAL_PLAN_ID_YEARLY=${yearly}
PAYPAL_WEBHOOK_ID=${webhookId}
`);
