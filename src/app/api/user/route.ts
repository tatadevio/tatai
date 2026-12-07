import { getUser, upsertUser } from "@/lib/db";
import { getCaller } from "@/lib/guard";

export async function GET(req: Request) {
  const caller = await getCaller(req);
  if (!caller || caller === "invalid") return new Response("Unauthorized", { status: 401 });

  const user = await getUser(caller.uid);
  return Response.json(user);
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
  const user = await getUser(caller.uid);
  return Response.json(user);
}
