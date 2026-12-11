import { getRedis } from "./redis";
import { PLANS } from "./plans";

export type Plan = "free" | "pro";

export interface UserRecord {
  id: string;
  clerk_id: string;
  email: string;
  name: string;
  plan: Plan;
  platform?: "web" | "android" | "ios";
  messages_today: number;
  messages_total: number;
  last_reset: string;
  created_at: string;
  paypal_order_id?: string;
  /** ISO date Pro access is paid until. Missing on legacy one-time upgrades (never expire). */
  pro_expires_at?: string;
  billing?: Billing;
  paypal_subscription_id?: string;
  /** active = renews automatically; cancelled/suspended = Pro ends at pro_expires_at. */
  subscription_status?: SubscriptionStatus;
}

export type Billing = "monthly" | "yearly";
export type SubscriptionStatus = "active" | "cancelled" | "suspended";

/** Renewal payments can land a little after the period ends; keep Pro on meanwhile. */
const RENEWAL_GRACE_MS = 48 * 60 * 60 * 1000;

export function isProActive(user: Pick<UserRecord, "plan" | "pro_expires_at" | "subscription_status">, now = Date.now()) {
  if (user.plan !== "pro") return false;
  if (!user.pro_expires_at) return true; // legacy upgrade without an end date
  const grace = user.subscription_status === "active" ? RENEWAL_GRACE_MS : 0;
  return new Date(user.pro_expires_at).getTime() + grace > now;
}

/** One billing period after `from`. */
export function addPeriod(from: Date, billing: Billing) {
  const d = new Date(from);
  if (billing === "yearly") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d;
}

export interface PaymentRecord {
  uid: string;
  orderId: string;
  email?: string;
  name?: string;
  amount?: string;
  currency?: string;
  createdAt: string;
}

export const FREE_LIMIT = PLANS.free.messages!.limit;
const WINDOW_MS = PLANS.free.messages!.windowSec * 1000;

function userKey(uid: string) {
  return `user:${uid}`;
}

export async function upsertUser(clerkId: string, email: string, name: string, platform?: string) {
  const redis = getRedis();
  if (!redis) return null;

  const existing = await getUser(clerkId);
  if (existing) {
    const updated: UserRecord = {
      ...existing,
      email: email || existing.email,
      name: name || existing.name,
      ...(platform ? { platform: platform as UserRecord["platform"] } : {}),
    };
    await redis.set(userKey(clerkId), updated);
    return updated;
  }

  const record: UserRecord = {
    id: clerkId,
    clerk_id: clerkId,
    email,
    name,
    plan: "free",
    platform: (platform as UserRecord["platform"]) ?? "web",
    messages_today: 0,
    messages_total: 0,
    last_reset: new Date().toISOString(),
    created_at: new Date().toISOString(),
  };
  await redis.set(userKey(clerkId), record);
  await redis.sadd("users:index", clerkId);
  return record;
}

export async function getUser(clerkId: string): Promise<UserRecord | null> {
  const redis = getRedis();
  if (!redis) return null;
  const data = await redis.get<UserRecord>(userKey(clerkId));
  if (!data) return null;
  if (data.plan === "pro" && !isProActive(data)) {
    // Paid period is over: drop back to Free and start a fresh message window.
    const downgraded: UserRecord = { ...data, plan: "free", messages_today: 0, last_reset: new Date().toISOString() };
    await redis.set(userKey(clerkId), downgraded);
    return downgraded;
  }
  return data;
}

export async function getAllUsers(): Promise<UserRecord[]> {
  const redis = getRedis();
  if (!redis) return [];
  const uids = await redis.smembers("users:index");
  if (!uids.length) return [];
  const pipeline = redis.pipeline();
  for (const uid of uids) pipeline.get(userKey(uid));
  const results = await pipeline.exec();
  return ((results as (UserRecord | null)[]).filter(Boolean) as UserRecord[]).map((u) =>
    u.plan === "pro" && !isProActive(u) ? { ...u, plan: "free" as Plan } : u
  );
}

function windowKey(uid: string) {
  return `msgwin:${uid}`;
}

export async function incrementMessageCount(clerkId: string): Promise<{ allowed: boolean; remaining: number; resetAt?: number; plan: Plan }> {
  const user = await getUser(clerkId);
  if (!user) return { allowed: false, remaining: 0, plan: "free" };
  const redis = getRedis();
  if (!redis) return { allowed: false, remaining: 0, plan: user.plan };

  if (user.plan === "pro") {
    await redis.set(userKey(clerkId), { ...user, messages_total: (user.messages_total ?? 0) + 1 });
    return { allowed: true, remaining: 9999, plan: "pro" };
  }

  // The window count lives in its own key and is bumped with INCR, which is atomic:
  // a burst of parallel requests can no longer all read "under the limit".
  const key = windowKey(clerkId);
  const count = await redis.incr(key);
  if (count === 1) await redis.pexpire(key, WINDOW_MS);
  let ttl = await redis.pttl(key);
  if (ttl < 0) { await redis.pexpire(key, WINDOW_MS); ttl = WINDOW_MS; } // key lost its expiry

  if (count > FREE_LIMIT) {
    return { allowed: false, remaining: 0, resetAt: Date.now() + ttl, plan: "free" };
  }

  // Mirror onto the user record for the admin views (not used for enforcement).
  await redis.set(userKey(clerkId), {
    ...user,
    messages_total: (user.messages_total ?? 0) + 1,
    messages_today: count,
    last_reset: new Date(Date.now() + ttl - WINDOW_MS).toISOString(),
  });

  return { allowed: true, remaining: FREE_LIMIT - count, plan: "free" };
}

/** Messages used in the current free window, and when the window resets. Read-only. */
export async function getUsage(clerkId: string): Promise<{ used: number; limit: number; resetAt: number | null }> {
  const redis = getRedis();
  if (!redis) return { used: 0, limit: FREE_LIMIT, resetAt: null };
  const key = windowKey(clerkId);
  const [count, ttl] = await Promise.all([redis.get<number>(key), redis.pttl(key)]);
  const used = Math.min(Number(count ?? 0), FREE_LIMIT);
  return { used, limit: FREE_LIMIT, resetAt: used > 0 && ttl > 0 ? Date.now() + ttl : null };
}

/**
 * Reserve a PayPal order / subscription id for one user so the same payment
 * cannot unlock Pro on a second account. Returns false if someone else owns it.
 */
export async function claimPayment(paymentId: string, clerkId: string) {
  const redis = getRedis();
  if (!redis) throw new Error("Redis not configured");
  const fresh = await redis.hsetnx("payments:claimed", paymentId, clerkId);
  if (fresh) return true;
  const owner = await redis.hget<string>("payments:claimed", paymentId);
  return owner === clerkId;
}

/** True once a payment id has been recorded, i.e. its Pro time was already granted. */
export async function paymentRecorded(paymentId: string) {
  const redis = getRedis();
  if (!redis) throw new Error("Redis not configured");
  return (await redis.hexists("payments:by-order", paymentId)) === 1;
}

/**
 * True once this payment's Pro time was given to an account. The webhook also
 * records every captured order (with no user), so a bare record is not proof.
 */
export async function paymentGranted(paymentId: string) {
  const redis = getRedis();
  if (!redis) throw new Error("Redis not configured");
  if ((await redis.hexists("payments:granted", paymentId)) === 1) return true;
  const record = await redis.hget<PaymentRecord>("payments:by-order", paymentId);
  return !!record?.uid && record.uid !== "unknown";
}

export async function markPaymentGranted(paymentId: string, uid: string) {
  await getRedis()?.hsetnx("payments:granted", paymentId, uid);
}

export interface ProGrant {
  /** Pro is paid until this date. */
  expiresAt: Date;
  billing: Billing;
  /** PayPal order id (one-time) or sale id (subscription payment), used to record the payment once. */
  paymentId?: string;
  subscriptionId?: string;
  email?: string;
  name?: string;
  amount?: string;
  currency?: string;
}

/** Turn Pro on (or extend it) until grant.expiresAt. Never shortens a period already paid for. */
export async function upgradeToPro(clerkId: string, grant: ProGrant) {
  const redis = getRedis();
  if (!redis) throw new Error("Redis not configured");

  const existing = await redis.get<UserRecord>(userKey(clerkId));
  const base: UserRecord = existing ?? {
    id: clerkId,
    clerk_id: clerkId,
    email: grant.email ?? "",
    name: grant.name ?? "",
    plan: "free",
    platform: "web",
    messages_today: 0,
    messages_total: 0,
    last_reset: new Date().toISOString(),
    created_at: new Date().toISOString(),
  };

  const currentEnd = base.plan === "pro" && base.pro_expires_at ? new Date(base.pro_expires_at).getTime() : 0;
  const record: UserRecord = {
    ...base,
    plan: "pro",
    billing: grant.billing,
    pro_expires_at: new Date(Math.max(currentEnd, grant.expiresAt.getTime())).toISOString(),
    ...(grant.paymentId ? { paypal_order_id: grant.paymentId } : {}),
  };
  if (grant.subscriptionId) {
    record.paypal_subscription_id = grant.subscriptionId;
    record.subscription_status = "active";
  } else if (!record.paypal_subscription_id) {
    delete record.subscription_status;
  }

  await redis.set(userKey(clerkId), record);
  await redis.sadd("users:index", clerkId);

  if (grant.paymentId && grant.amount) {
    await recordPaymentOnly({
      uid: clerkId,
      orderId: grant.paymentId,
      email: grant.email ?? record.email,
      name: grant.name ?? record.name,
      amount: grant.amount,
      currency: grant.currency ?? "USD",
      createdAt: new Date().toISOString(),
    });
  }
  return record;
}

/** Record that a subscription stopped renewing. Pro stays on until pro_expires_at. */
export async function setSubscriptionStatus(clerkId: string, subscriptionId: string, status: SubscriptionStatus) {
  const redis = getRedis();
  if (!redis) throw new Error("Redis not configured");
  const user = await redis.get<UserRecord>(userKey(clerkId));
  if (!user || user.paypal_subscription_id !== subscriptionId) return null;
  const updated: UserRecord = { ...user, subscription_status: status };
  await redis.set(userKey(clerkId), updated);
  return updated;
}

export async function getAllPayments(): Promise<PaymentRecord[]> {
  const redis = getRedis();
  if (!redis) return [];

  const orderIds = await redis.zrange("payments:timeline", 0, -1, { rev: true });
  if (!orderIds.length) return [];

  const map = await redis.hgetall<Record<string, PaymentRecord>>("payments:by-order");
  if (!map) return [];

  return orderIds
    .map((id) => {
      const raw = map[id as string];
      if (!raw) return null;
      // Upstash may already deserialize JSON objects
      return typeof raw === "string" ? (JSON.parse(raw) as PaymentRecord) : (raw as PaymentRecord);
    })
    .filter(Boolean) as PaymentRecord[];
}

export async function recordPaymentOnly(payment: PaymentRecord) {
  const redis = getRedis();
  if (!redis) return;
  // First writer wins, so a webhook copy never replaces the record that names the user.
  const fresh = await redis.hsetnx("payments:by-order", payment.orderId, payment);
  if (!fresh) return;
  await redis.zadd("payments:timeline", {
    score: new Date(payment.createdAt).getTime() || Date.now(),
    member: payment.orderId,
  });
}

/** Remove everything stored for a user: chats, projects, avatar, usage and plan record. */
export async function deleteUserData(uid: string) {
  const redis = getRedis();
  if (!redis) return;
  // Stop what would outlive the account: a running subscription, and access to connected services.
  try {
    const user = await redis.get<UserRecord>(userKey(uid));
    if (user?.paypal_subscription_id && user.subscription_status === "active") {
      const { getAccessToken, PAYPAL_BASE } = await import("@/lib/paypal");
      const token = await getAccessToken();
      if (token) {
        const res = await fetch(`${PAYPAL_BASE}/v1/billing/subscriptions/${encodeURIComponent(user.paypal_subscription_id)}/cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ reason: "Account deleted" }),
        });
        if (res.status !== 204 && res.status !== 422) console.error("PayPal cancel on account delete failed:", uid, res.status);
      }
    }
  } catch (e) {
    console.error("PayPal cancel on account delete failed:", uid, e);
  }
  try {
    const { disconnect, PLUGIN_IDS } = await import("@/lib/plugins");
    await Promise.all(PLUGIN_IDS.map((id) => disconnect(uid, id).catch(() => {})));
    await (await import("@/lib/connectors")).removeAllConnectors(uid);
  } catch (e) {
    console.error("Plugin disconnect on account delete failed:", uid, e);
  }
  const convIds = await redis.smembers(`conv-index:${uid}`);
  const libraryIds = (await redis.zrange(`library:${uid}`, 0, -1)) as string[];
  const pipeline = redis.pipeline();
  for (const id of libraryIds) pipeline.del(`library:${uid}:${id}`);
  pipeline.del(`library:${uid}`);
  for (const id of convIds) {
    pipeline.del(`conv:${uid}:${id}`);
    pipeline.del(`conv-meta:${uid}:${id}`);
  }
  pipeline.del(`conv-index:${uid}`);
  pipeline.del(`avatar:${uid}`);
  pipeline.del(`projects:${uid}`);
  pipeline.del(windowKey(uid));
  pipeline.del(userKey(uid));
  pipeline.srem("users:index", uid);
  await pipeline.exec();
}
