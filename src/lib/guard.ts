import { timingSafeEqual, createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getRedis } from "./redis";

/** Signed-in caller from a Firebase ID token. "invalid" = a token was sent but did not verify. */
export type Caller = { uid: string; email: string; name: string } | null | "invalid";

export async function getCaller(req: Request): Promise<Caller> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return null;
  try {
    const { getAuth } = await import("firebase-admin/auth");
    const { initializeAdminApp } = await import("@/lib/firebase-admin");
    initializeAdminApp();
    const decoded = await getAuth().verifyIdToken(authHeader.slice(7));
    return { uid: decoded.uid, email: decoded.email ?? "", name: decoded.name ?? "" };
  } catch {
    return "invalid";
  }
}

/** Client address as set by the hosting platform. x-real-ip cannot be appended to by the client. */
export function clientIp(req: Request): string | null {
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = req.headers.get("x-forwarded-for");
  return forwarded ? forwarded.split(",")[0].trim() || null : null;
}

/** Compare two secrets without leaking where they differ. */
export function safeEqual(a: string, b: string) {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Fixed-window counter in Redis. Returns false once `limit` is exceeded.
 * Fails closed: if Redis errors, the call is refused. With no Redis configured
 * at all, only local development is let through.
 */
export async function rateLimit(key: string, limit: number, windowSec: number): Promise<boolean> {
  const redis = getRedis();
  if (!redis) return process.env.NODE_ENV !== "production";
  try {
    const k = `rl:${key}`;
    const count = await redis.incr(k);
    // A counter that lost its expiry (the call after INCR failed once) would block the caller for ever.
    if (count === 1 || (count > limit && (await redis.ttl(k)) < 0)) await redis.expire(k, windowSec);
    return count <= limit;
  } catch (e) {
    console.error("Rate limit check failed:", e);
    return false;
  }
}

/** Give back one use of a limit, for an attempt that failed through no fault of the user. */
export async function refundLimit(key: string): Promise<void> {
  try {
    await getRedis()?.decr(`rl:${key}`);
  } catch { /* the allowance simply stays used */ }
}

const tooMany = () => Response.json({ error: "rate_limited" }, { status: 429 });

/**
 * Gate for routes that cost money or CPU. Signed-in users get `perUser` calls
 * per hour, guests `perGuest` per day by IP. Returns a Response to send back
 * when the call must be refused, otherwise null.
 */
export async function spendGuard(
  req: Request,
  bucket: string,
  limits: { perUser: number; perGuest: number }
): Promise<Response | null> {
  const caller = await getCaller(req);
  if (caller === "invalid") return Response.json({ error: "unauthorized" }, { status: 401 });
  if (caller) {
    return (await rateLimit(`${bucket}:u:${caller.uid}`, limits.perUser, 3600)) ? null : tooMany();
  }
  if (limits.perGuest <= 0) return Response.json({ error: "unauthorized" }, { status: 401 });
  const ip = clientIp(req);
  if (!ip) return process.env.NODE_ENV === "production" ? tooMany() : null;
  return (await rateLimit(`${bucket}:ip:${ip}`, limits.perGuest, 86400)) ? null : tooMany();
}

/**
 * Admin password check: constant-time compare, and at most 10 attempts per
 * address every 15 minutes so the password cannot be guessed online.
 */
export async function checkAdmin(req: Request, password: unknown): Promise<Response | null> {
  const unauthorized = () => new Response("Unauthorized", { status: 401 });
  if (!(await rateLimit(`admin:${clientIp(req) ?? "unknown"}`, 10, 900))) {
    return new Response("Too many attempts. Try again in 15 minutes.", { status: 429 });
  }
  const secret = (process.env.ADMIN_SECRET ?? "").trim();
  if (!secret || typeof password !== "string" || !safeEqual(password, secret)) return unauthorized();
  return null;
}

/** Reject request bodies larger than `maxBytes` before reading them. */
export function tooLarge(req: Request, maxBytes: number): Response | null {
  const len = Number(req.headers.get("content-length") ?? "0");
  return len > maxBytes ? Response.json({ error: "payload_too_large" }, { status: 413 }) : null;
}

// ── Fetching URLs that users paste (SSRF protection) ───────────────────────

function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||   // carrier-grade NAT
      (a === 169 && b === 254) ||             // link-local, cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224                                // multicast, reserved
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) {
    // IPv4-mapped address, written either dotted (::ffff:127.0.0.1) or in hex (::ffff:7f00:1).
    const rest = v6.slice(7);
    if (isIP(rest) === 4) return isPrivateAddress(rest);
    const hex = rest.split(":");
    if (hex.length !== 2) return true;
    const [hi, lo] = hex.map((h) => parseInt(h, 16));
    return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return (
    v6 === "::" || v6 === "::1" ||
    v6.startsWith("fc") || v6.startsWith("fd") || // unique local
    /^fe[89ab]/.test(v6) ||                       // link-local
    v6.startsWith("ff") ||                        // multicast
    v6.startsWith("64:ff9b:")                     // NAT64 can map to private v4
  );
}

/** True only for public http(s) URLs on the standard ports whose host resolves to public addresses. */
export async function isPublicUrl(raw: string): Promise<boolean> {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.port && url.port !== "80" && url.port !== "443") return false;
  if (url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return false;
  if (isIP(host)) return !isPrivateAddress(host);
  try {
    const addrs = await lookup(host, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateAddress(a.address));
  } catch {
    return false;
  }
}

/**
 * Fetch a page a user linked to. Every hop of a redirect chain is checked, so a
 * public URL cannot bounce the server into a private network.
 */
export async function fetchPublicPage(raw: string, opts: { timeoutMs?: number; maxBytes?: number } = {}): Promise<Response | null> {
  const { timeoutMs = 8000, maxBytes = 2_000_000 } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = raw;
    for (let hop = 0; hop < 4; hop++) {
      if (!(await isPublicUrl(current))) return null;
      const res = await fetch(current, {
        signal: controller.signal,
        redirect: "manual",
        headers: { "User-Agent": "Mozilla/5.0 (compatible; tatAI-bot/1.0)" },
      });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get("location");
        if (!next) return null;
        current = new URL(next, current).toString();
        continue;
      }
      // Read the page here, under the same timeout and up to a size cap: an endless or huge page must not fill the memory.
      const reader = res.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (reader && size < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
      }
      if (reader && size >= maxBytes) await reader.cancel().catch(() => {});
      const headers = new Headers();
      const type = res.headers.get("content-type");
      if (type) headers.set("content-type", type);
      const body = Buffer.concat(chunks).subarray(0, maxBytes);
      return new Response([204, 205, 304].includes(res.status) ? null : body, { status: res.status, headers });
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
