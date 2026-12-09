import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "@/lib/redis";
import { getCaller, spendGuard, tooLarge } from "@/lib/guard";

const MAX_MESSAGES = 200;
const MAX_CHARS = 400_000;

export async function POST(req: NextRequest) {
  const refused = tooLarge(req, 1024 * 1024) ?? (await spendGuard(req, "share", { perUser: 30, perGuest: 5 }));
  if (refused) return refused;

  try {
    const body = await req.json();

    // One document (a reply or a long message) shared as a page of its own.
    if (typeof body?.document === "string") {
      const content = body.document.trim();
      if (content.length < 20) return NextResponse.json({ error: "Nothing to share" }, { status: 400 });
      if (content.length > MAX_CHARS) return NextResponse.json({ error: "This text is too long to share" }, { status: 413 });
      const heading = content.match(/^#{1,2}\s+(.+)$/m)?.[1];
      const firstLine = content.split("\n").find((l: string) => l.trim())?.replace(/^[#>*\-\s]+/, "") ?? "";
      const docTitle = (heading ?? firstLine).replace(/[*_`]/g, "").trim().slice(0, 120) || "Shared page";
      const store = getRedis();
      if (!store) return NextResponse.json({ error: "Storage not configured" }, { status: 503 });
      const docId = randomBytes(12).toString("base64url");
      // The signed-in person who shares a page can later see who is reading it.
      const caller = await getCaller(req);
      const owner = caller && caller !== "invalid" ? caller.uid : "";
      await store.set(`share:${docId}`, JSON.stringify({ kind: "doc", content, title: docTitle, createdAt: Date.now(), ...(owner ? { owner } : {}) }), { ex: 60 * 60 * 24 * 90 }); // 90 days
      return NextResponse.json({ id: docId, url: `/share/${docId}`, title: docTitle });
    }

    if (!Array.isArray(body?.messages) || body.messages.length === 0 || body.messages.length > MAX_MESSAGES) {
      return NextResponse.json({ error: "No messages" }, { status: 400 });
    }
    // Keep only plain role + text; nothing else from the client is stored or shown.
    const messages = body.messages
      .filter((m: unknown): m is { role: string; content: string } =>
        !!m && typeof m === "object" &&
        ((m as { role?: unknown }).role === "user" || (m as { role?: unknown }).role === "assistant") &&
        typeof (m as { content?: unknown }).content === "string")
      .map((m: { role: string; content: string }) => ({ role: m.role, content: m.content }));
    const chars = messages.reduce((n: number, m: { content: string }) => n + m.content.length, 0);
    if (messages.length === 0) return NextResponse.json({ error: "No messages" }, { status: 400 });
    if (chars > MAX_CHARS) {
      return NextResponse.json({ error: "This chat is too long to share" }, { status: 413 });
    }
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 120) : "Shared Chat";

    const redis = getRedis();
    if (!redis) return NextResponse.json({ error: "Storage not configured" }, { status: 503 });

    const id = randomBytes(12).toString("base64url"); // unguessable link
    await redis.set(`share:${id}`, JSON.stringify({ messages, title }), { ex: 60 * 60 * 24 * 30 }); // 30 days

    return NextResponse.json({ id, url: `/share/${id}` });
  } catch (e) {
    console.error("Share create error:", e);
    return NextResponse.json({ error: "Couldn't create the share link" }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (!id || !/^[\w-]{6,40}$/.test(id)) return NextResponse.json({ error: "Missing id" }, { status: 400 });

  try {
    const redis = getRedis();
    if (!redis) return NextResponse.json({ error: "Storage not configured" }, { status: 503 });

    const data = await redis.get(`share:${id}`);
    if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const shared = (typeof data === "string" ? JSON.parse(data) : data) as Record<string, unknown>;
    delete shared.owner; // who shared it is not part of the page
    return NextResponse.json(shared);
  } catch (e) {
    console.error("Share read error:", e);
    return NextResponse.json({ error: "Couldn't load this shared chat" }, { status: 500 });
  }
}
