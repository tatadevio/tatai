import { getCaller, rateLimit, refundLimit, tooLarge } from "@/lib/guard";
import { VIDEO_SIZES, mediaKey, recall, remember, startVideo, videoResult, zaiConfigured } from "@/lib/zai";

export const maxDuration = 30;

// Each video costs real money, so videos need an account and have a small daily allowance.
const PER_DAY = { free: 1, pro: 20 };
const DAY = 24 * 60 * 60;

type Task = { id: string; status: "processing" | "done" | "failed"; url?: string; cover?: string };

async function requireUser(req: Request) {
  const caller = await getCaller(req);
  return caller && caller !== "invalid" ? caller : null;
}

/** Start a video. Returns a task to poll. The same request from the same user returns the same task. */
export async function POST(req: Request) {
  const big = tooLarge(req, 16 * 1024);
  if (big) return big;
  const user = await requireUser(req);
  if (!user) return Response.json({ error: "login_required" }, { status: 401 });
  if (!zaiConfigured()) return Response.json({ error: "not_configured" }, { status: 503 });

  const body = await req.json().catch(() => null);
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim().slice(0, 512) : "";
  if (prompt.length < 3) return Response.json({ error: "missing_prompt" }, { status: 400 });
  const size = VIDEO_SIZES.includes(body?.size) ? (body.size as string) : "1280x720";
  const duration: 5 | 10 = body?.duration === 10 ? 10 : 5;

  const key = mediaKey("video", user.uid, { prompt, size, duration });
  let counted = false;
  try {
    const known = await recall<Task>(key);
    if (known?.id && known.status !== "failed") return Response.json({ task: key.split(":").pop(), ...known });

    const { getUser } = await import("@/lib/db");
    const tier = (await getUser(user.uid))?.plan === "pro" ? "pro" : "free";
    if (!(await rateLimit(`video:${user.uid}`, PER_DAY[tier], DAY))) {
      return Response.json({ error: "limit_reached", tier, limit: PER_DAY[tier] }, { status: 429 });
    }
    counted = true;

    const id = await startVideo({ prompt, size, duration, userId: user.uid });
    const task: Task = { id, status: "processing" };
    await remember(key, task, 29 * DAY);
    return Response.json({ task: key.split(":").pop(), status: "processing" });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("video start failed:", message);
    // A video that never started does not use up the day's allowance.
    if (counted) await refundLimit(`video:${user.uid}`);
    // The video service has no credit: say it is unavailable, not that the request was wrong.
    if (/balance|recharge|resource package/i.test(message)) return Response.json({ error: "unavailable" }, { status: 503 });
    return Response.json({ error: "generation_failed" }, { status: 502 });
  }
}

/** Check on a video. `task` is the value POST returned; it only resolves for the user who started it. */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return Response.json({ error: "login_required" }, { status: 401 });
  const task = new URL(req.url).searchParams.get("task") ?? "";
  if (!/^[0-9a-f]{32}$/.test(task)) return Response.json({ error: "missing_task" }, { status: 400 });

  const key = `media:video:${user.uid}:${task}`;
  try {
    const known = await recall<Task>(key);
    if (!known?.id) return Response.json({ error: "not_found" }, { status: 404 });
    if (known.status !== "processing") return Response.json({ status: known.status, url: known.url, cover: known.cover });

    const result = await videoResult(known.id);
    if (result.status !== "processing") await remember(key, { ...known, ...result }, 29 * DAY);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("video status failed:", e instanceof Error ? e.message : e);
    return Response.json({ error: "status_failed" }, { status: 502 });
  }
}
