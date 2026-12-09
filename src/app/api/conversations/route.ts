import { NextRequest, NextResponse } from "next/server";
import { Redis } from "@upstash/redis";

const TTL = 60 * 60 * 24 * 30; // 30 days

function getRedis() {
  return new Redis({
    url: (process.env.UPSTASH_REDIS_REST_URL ?? "").trim(),
    token: (process.env.UPSTASH_REDIS_REST_TOKEN ?? "").trim(),
  });
}

async function getUserId(req: NextRequest): Promise<string | null> {
  try {
    const token = req.headers.get("Authorization")?.replace("Bearer ", "");
    if (!token) return null;
    const { initializeAdminApp } = await import("@/lib/firebase-admin");
    initializeAdminApp();
    const { getAuth } = await import("firebase-admin/auth");
    const decoded = await getAuth().verifyIdToken(token);
    return decoded.uid;
  } catch {
    return null;
  }
}

// GET — list all sessions, or load a specific one (?id=xxx)
export async function GET(req: NextRequest) {
  const uid = await getUserId(req);
  if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const id = req.nextUrl.searchParams.get("id");

  if (id) {
    const data = await getRedis().get(`conv:${uid}:${id}`);
    if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(data);
  }

  // List all session metadata
  const keys = await getRedis().smembers(`conv-index:${uid}`);
  if (!keys.length) return NextResponse.json([]);

  const pipeline = getRedis().pipeline();
  keys.forEach(k => pipeline.get(`conv-meta:${uid}:${k}`));
  const results = await pipeline.exec();

  const sessions = results
    .map((r, i) => r ? { ...(r as object), id: keys[i] } : null)
    .filter(Boolean)
    .sort((a, b) => ((b as { updatedAt?: number }).updatedAt ?? 0) - ((a as { updatedAt?: number }).updatedAt ?? 0));

  return NextResponse.json(sessions);
}

// POST — save/update a conversation
export async function POST(req: NextRequest) {
  const uid = await getUserId(req);
  if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id, title: rawTitle, messages, pinned, projectId } = await req.json();
  if (typeof id !== "string" || !/^[\w.-]{1,64}$/.test(id) || !Array.isArray(messages)) {
    return NextResponse.json({ error: "id and messages required" }, { status: 400 });
  }
  const title = typeof rawTitle === "string" ? rawTitle.slice(0, 200) : rawTitle;
  // Keep one account from filling the store: cap each chat's size and the number of chats.
  if (messages.length > 1000 || JSON.stringify(messages).length > 2_000_000) {
    return NextResponse.json({ error: "This chat is too large to save" }, { status: 413 });
  }
  if ((await getRedis().scard(`conv-index:${uid}`)) >= 2000 && !(await getRedis().sismember(`conv-index:${uid}`, id))) {
    return NextResponse.json({ error: "Chat limit reached. Delete some chats first." }, { status: 409 });
  }

  const now = Date.now();

  // Save full messages
  await getRedis().set(`conv:${uid}:${id}`, { id, title, messages, pinned, projectId, updatedAt: now }, { ex: TTL });

  // Save meta (for listing)
  await getRedis().set(`conv-meta:${uid}:${id}`, { title, pinned, projectId, updatedAt: now, messageCount: messages.length }, { ex: TTL });

  // Add to index
  await getRedis().sadd(`conv-index:${uid}`, id);
  await getRedis().expire(`conv-index:${uid}`, TTL);

  return NextResponse.json({ ok: true });
}

// PATCH — update metadata only (move to project, rename, pin)
export async function PATCH(req: NextRequest) {
  const uid = await getUserId(req);
  if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const id = typeof body?.id === "string" ? body.id : "";
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  // Only the expected kinds of value are stored, with the same length limits as when a chat is saved.
  const projectId = body.projectId === null ? null : typeof body.projectId === "string" ? body.projectId.slice(0, 80) : undefined;
  const pinned = typeof body.pinned === "boolean" ? body.pinned : undefined;
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 200) : undefined;

  const redis = getRedis();
  const existing = await redis.get<Record<string, unknown>>(`conv-meta:${uid}:${id}`);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const updated = {
    ...existing,
    ...(projectId !== undefined ? { projectId } : {}),
    ...(pinned !== undefined ? { pinned } : {}),
    ...(title !== undefined ? { title } : {}),
  };
  await redis.set(`conv-meta:${uid}:${id}`, updated, { ex: TTL });
  return NextResponse.json({ ok: true });
}

// DELETE — remove a conversation
export async function DELETE(req: NextRequest) {
  const uid = await getUserId(req);
  if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  await getRedis().del(`conv:${uid}:${id}`);
  await getRedis().del(`conv-meta:${uid}:${id}`);
  await getRedis().srem(`conv-index:${uid}`, id);

  return NextResponse.json({ ok: true });
}
