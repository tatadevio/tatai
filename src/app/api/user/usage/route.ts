import { FREE_LIMIT, getUsage, getUser } from "@/lib/db";
import { getCaller } from "@/lib/guard";
import { getRedis } from "@/lib/redis";
import { PLANS } from "@/lib/plans";

export const runtime = "nodejs";

// The same caps the save routes enforce.
const MAX_CHATS = 2000;
const MAX_LIBRARY = 300;
const MAX_PROJECTS = 200;
const WINDOW_HOURS = PLANS.free.messages!.windowSec / 3600;
const CHAT_DAYS = 30;

async function owner(req: Request) {
  const caller = await getCaller(req);
  return caller && caller !== "invalid" ? caller.uid : null;
}

/** Message allowance and stored data for the signed-in user. */
export async function GET(req: Request) {
  const uid = await owner(req);
  if (!uid) return Response.json({ error: "login_required" }, { status: 401 });

  const redis = getRedis();
  const user = await getUser(uid);
  const pro = user?.plan === "pro";
  const usage = pro ? null : await getUsage(uid);

  const chats = { count: 0, bytes: 0 };
  const library = { count: 0, bytes: 0 };
  let projects = 0;
  let avatarBytes = 0;
  const images = { used: 0, limit: PLANS[pro ? "pro" : "free"].imagesPerDay, resetAt: null as number | null };

  if (redis) {
    // The image allowance is the same counter the image route spends from.
    const [imageCount, imageTtl] = await Promise.all([redis.get<number>(`rl:image:${uid}`), redis.pttl(`rl:image:${uid}`)]);
    images.used = Math.min(Number(imageCount ?? 0), images.limit);
    images.resetAt = images.used > 0 && imageTtl > 0 ? Date.now() + imageTtl : null;

    const [chatIds, libraryIds, avatarLen, projectList] = await Promise.all([
      redis.smembers(`conv-index:${uid}`),
      redis.zrange(`library:${uid}`, 0, -1) as Promise<string[]>,
      redis.strlen(`avatar:${uid}`),
      redis.get<unknown[]>(`projects:${uid}`),
    ]);
    avatarBytes = Number(avatarLen) || 0;
    projects = Array.isArray(projectList) ? projectList.length : 0;

    if (chatIds.length || libraryIds.length) {
      const pipeline = redis.pipeline();
      for (const id of chatIds) pipeline.strlen(`conv:${uid}:${id}`);
      for (const id of libraryIds) pipeline.strlen(`library:${uid}:${id}`);
      const sizes = ((await pipeline.exec()) as unknown[]).map((n) => Number(n) || 0);

      // Chats expire after 30 days but their ids stay listed; drop those so the count is honest.
      const gone: string[] = [];
      chatIds.forEach((id, i) => {
        if (sizes[i] > 0) { chats.count++; chats.bytes += sizes[i]; }
        else gone.push(id);
      });
      if (gone.length) {
        const cleanup = redis.pipeline();
        for (let i = 0; i < gone.length; i += 500) cleanup.srem(`conv-index:${uid}`, ...gone.slice(i, i + 500));
        for (const id of gone) cleanup.del(`conv-meta:${uid}:${id}`);
        await cleanup.exec().catch(() => {});
      }
      libraryIds.forEach((_, i) => {
        const size = sizes[chatIds.length + i];
        if (size > 0) { library.count++; library.bytes += size; }
      });
    }
  }

  return Response.json(
    {
      plan: pro ? "pro" : "free",
      billing: pro ? user?.billing ?? null : null,
      proExpiresAt: pro ? user?.pro_expires_at ?? null : null,
      renews: pro && user?.subscription_status === "active",
      messages: {
        used: usage?.used ?? 0,
        limit: pro ? null : usage?.limit ?? FREE_LIMIT,
        resetAt: usage?.resetAt ?? null,
        windowHours: WINDOW_HOURS,
        total: user?.messages_total ?? 0,
      },
      images,
      models: PLANS[pro ? "pro" : "free"].models,
      storage: {
        chats: { ...chats, limit: MAX_CHATS, keptDays: CHAT_DAYS },
        library: { ...library, limit: MAX_LIBRARY },
        projects: { count: projects, limit: MAX_PROJECTS },
        avatarBytes,
        totalBytes: chats.bytes + library.bytes + avatarBytes,
      },
      memberSince: user?.created_at ?? null,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/** Free up space: ?what=chats removes every saved chat, ?what=library every saved creation. */
export async function DELETE(req: Request) {
  const uid = await owner(req);
  if (!uid) return Response.json({ error: "login_required" }, { status: 401 });
  const what = new URL(req.url).searchParams.get("what");
  if (what !== "chats" && what !== "library") return Response.json({ error: "invalid_target" }, { status: 400 });
  const redis = getRedis();
  if (!redis) return Response.json({ error: "storage_unavailable" }, { status: 503 });

  const pipeline = redis.pipeline();
  if (what === "chats") {
    const ids = await redis.smembers(`conv-index:${uid}`);
    for (const id of ids) {
      pipeline.del(`conv:${uid}:${id}`);
      pipeline.del(`conv-meta:${uid}:${id}`);
    }
    pipeline.del(`conv-index:${uid}`);
  } else {
    const ids = (await redis.zrange(`library:${uid}`, 0, -1)) as string[];
    for (const id of ids) pipeline.del(`library:${uid}:${id}`);
    pipeline.del(`library:${uid}`);
  }
  await pipeline.exec();
  return Response.json({ ok: true });
}
