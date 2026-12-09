import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "@/lib/redis";
import { clientIp, getCaller, rateLimit, tooLarge } from "@/lib/guard";

/**
 * Who is looking at a shared page.
 *
 * Each open tab sends a small "still here" signal every few seconds. From
 * those the page shows how many people have opened the link in total and how
 * many are reading right now. Readers are anonymous unless they are signed in,
 * and names of signed-in readers are given only to the person who shared it.
 */

const LIVE_MS = 40_000; // a reader counts as "viewing now" for 40 seconds after their last signal
const KEEP = 60 * 60 * 24 * 90;

export async function POST(req: NextRequest) {
  const refused = tooLarge(req, 2048);
  if (refused) return refused;
  if (!(await rateLimit(`shareview:${clientIp(req) ?? "unknown"}`, 1500, 3600))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const body = await req.json().catch(() => null);
  const id = typeof body?.id === "string" ? body.id : "";
  const viewer = typeof body?.viewer === "string" ? body.viewer : "";
  if (!/^[\w-]{6,40}$/.test(id) || !/^[\w-]{8,40}$/.test(viewer)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const redis = getRedis();
  if (!redis) return NextResponse.json({ error: "Storage not configured" }, { status: 503 });

  try {
    const raw = await redis.get(`share:${id}`);
    if (!raw) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const shared = (typeof raw === "string" ? JSON.parse(raw) : raw) as { owner?: string };

    const caller = await getCaller(req);
    const user = caller && caller !== "invalid" ? caller : null;
    const now = Date.now();
    const liveKey = `sharelive:${id}`;
    const seenKey = `shareseen:${id}`;
    const whoKey = `sharewho:${id}`;

    await Promise.all([
      redis.zadd(liveKey, { score: now, member: viewer }),
      redis.zremrangebyscore(liveKey, 0, now - LIVE_MS),
      redis.sadd(seenKey, viewer), // one entry per reader, so reloading does not inflate the count
      ...(user ? [redis.hset(whoKey, { [viewer]: (user.name || user.email.split("@")[0] || "Member").slice(0, 40) })] : []),
    ]);
    await Promise.all([redis.expire(liveKey, 3600), redis.expire(seenKey, KEEP), redis.expire(whoKey, KEEP)]);

    const [views, liveIds] = await Promise.all([redis.scard(seenKey), redis.zrange<string[]>(liveKey, 0, -1)]);
    const isOwner = !!user && !!shared.owner && user.uid === shared.owner;

    let who: string[] | undefined;
    let guests: number | undefined;
    if (isOwner) {
      // Names only for the person who shared the page, and never their own tab.
      const names = ((await redis.hgetall<Record<string, string>>(whoKey)) ?? {}) as Record<string, string>;
      const others = liveIds.filter((v) => v !== viewer);
      who = [...new Set(others.map((v) => names[v]).filter(Boolean))].slice(0, 12);
      guests = others.filter((v) => !names[v]).length;
    }

    return NextResponse.json({ views, live: liveIds.length, owner: isOwner, who, guests });
  } catch (e) {
    console.error("Share view error:", e);
    return NextResponse.json({ error: "unavailable" }, { status: 500 });
  }
}
