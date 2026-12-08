import { getUsage, getUser, upsertUser, type UserRecord } from "@/lib/db";
import { getCaller } from "@/lib/guard";

export async function GET(req: Request) {
  const caller = await getCaller(req);
  if (!caller || caller === "invalid") return new Response("Unauthorized", { status: 401 });

  return Response.json(await withLiveUsage(await getUser(caller.uid)));
}

/**
 * The stored `messages_today` is only a snapshot from the last message, so it
 * stays high after the window has reset. Send the live count and reset time.
 */
async function withLiveUsage(user: UserRecord | null) {
  if (!user) return user;
  if (user.plan === "pro") return { ...user, messages_today: 0, messages_limit: null, resets_at: null };
  const usage = await getUsage(user.id);
  return { ...user, messages_today: usage.used, messages_limit: usage.limit, resets_at: usage.resetAt };
}

function detectPlatform(req: Request): "android" | "ios" | "web" {
  const ua = req.headers.get("user-agent") ?? "";
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  return "web";
}

export async function POST(req: Request) {
  const caller = await getCaller(req);
  if (!caller || caller === "invalid") return new Response("Unauthorized", { status: 401 });

  // Email comes from the verified sign-in. The display name may be supplied once
  // by email sign-ups, whose token carries no name yet.
  const body = await req.json().catch(() => ({}));
  const name = caller.name || (typeof body?.name === "string" ? body.name.trim().slice(0, 120) : "");
  await upsertUser(caller.uid, caller.email, name, detectPlatform(req));
  return Response.json(await withLiveUsage(await getUser(caller.uid)));
}
