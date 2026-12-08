import { getCaller, tooLarge } from "@/lib/guard";
import { getRedis } from "@/lib/redis";

const MAX_ITEMS = 300;
const MAX_BYTES = 700 * 1024;
const idOk = (id: unknown): id is string => typeof id === "string" && /^(site|page|image)-[0-9a-z]{4,24}$/.test(id);

async function owner(req: Request) {
  const caller = await getCaller(req);
  return caller && caller !== "invalid" ? caller.uid : null;
}

/** The signed-in user's saved creations, newest first. */
export async function GET(req: Request) {
  const uid = await owner(req);
  if (!uid) return Response.json({ error: "login_required" }, { status: 401 });
  const redis = getRedis();
  if (!redis) return Response.json({ items: [] });
  const ids = (await redis.zrange(`library:${uid}`, 0, 59, { rev: true })) as string[];
  if (!ids.length) return Response.json({ items: [] });
  const pipeline = redis.pipeline();
  for (const id of ids) pipeline.get(`library:${uid}:${id}`);
  const items = ((await pipeline.exec()) as unknown[]).filter(Boolean);
  return Response.json({ items }, { headers: { "Cache-Control": "no-store" } });
}

/** Save (or update) one creation. */
export async function POST(req: Request) {
  const big = tooLarge(req, MAX_BYTES);
  if (big) return big;
  const uid = await owner(req);
  if (!uid) return Response.json({ error: "login_required" }, { status: 401 });
  const redis = getRedis();
  if (!redis) return Response.json({ error: "storage_unavailable" }, { status: 503 });

  const body = await req.json().catch(() => null);
  if (!body || !idOk(body.id) || !["site", "page", "image"].includes(body.kind)) {
    return Response.json({ error: "invalid_item" }, { status: 400 });
  }
  // Keep only the fields the library uses, with sane sizes.
  const item: Record<string, unknown> = {
    id: body.id,
    kind: body.kind,
    title: typeof body.title === "string" ? body.title.slice(0, 120) : "Untitled",
    createdAt: Date.now(),
  };
  if (body.kind === "site" && Array.isArray(body.files)) {
    item.files = body.files
      .filter((f: unknown) => !!f && typeof (f as { path?: unknown }).path === "string" && typeof (f as { code?: unknown }).code === "string")
      .slice(0, 30)
      .map((f: { path: string; lang?: string; code: string }) => ({ path: f.path.slice(0, 120), lang: String(f.lang ?? "").slice(0, 20), code: f.code }));
  } else if (body.kind === "page" && typeof body.html === "string") {
    item.html = body.html;
  } else if (body.kind === "image" && typeof body.url === "string" && /^(\/api\/media\/image\?id=[0-9a-f]{32}|https:\/\/)/.test(body.url)) {
    item.url = body.url.slice(0, 600);
    item.prompt = typeof body.prompt === "string" ? body.prompt.slice(0, 1500) : undefined;
  } else {
    return Response.json({ error: "invalid_item" }, { status: 400 });
  }
  if (JSON.stringify(item).length > MAX_BYTES) return Response.json({ error: "too_large" }, { status: 413 });

  const index = `library:${uid}`;
  const known = await redis.zscore(index, body.id);
  if (known === null && (await redis.zcard(index)) >= MAX_ITEMS) {
    return Response.json({ error: "library_full" }, { status: 409 });
  }
  await redis.set(`library:${uid}:${body.id}`, item);
  if (known === null) await redis.zadd(index, { score: Date.now(), member: body.id });
  return Response.json({ ok: true });
}

export async function DELETE(req: Request) {
  const uid = await owner(req);
  if (!uid) return Response.json({ error: "login_required" }, { status: 401 });
  const id = new URL(req.url).searchParams.get("id");
  if (!idOk(id)) return Response.json({ error: "invalid_id" }, { status: 400 });
  const redis = getRedis();
  if (redis) {
    await redis.del(`library:${uid}:${id}`);
    await redis.zrem(`library:${uid}`, id);
  }
  return Response.json({ ok: true });
}
