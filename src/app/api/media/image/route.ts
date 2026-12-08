import { clientIp, getCaller, rateLimit, tooLarge } from "@/lib/guard";
import { IMAGE_SIZES, generateImage, mediaKey, recall, remember, zaiConfigured } from "@/lib/zai";

export const maxDuration = 60;

// Images cost money, so each kind of visitor gets a daily allowance.
const PER_DAY = { guest: 3, free: 15, pro: 150 };
const DAY = 24 * 60 * 60;

/** Create one image from a description. Asking again for the same image returns the first result. */
export async function POST(req: Request) {
  const big = tooLarge(req, 16 * 1024);
  if (big) return big;

  const caller = await getCaller(req);
  if (caller === "invalid") return Response.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim().slice(0, 1500) : "";
  if (prompt.length < 3) return Response.json({ error: "missing_prompt" }, { status: 400 });
  const size = IMAGE_SIZES.includes(body?.size) ? (body.size as string) : "1280x1280";

  const ip = clientIp(req);
  const owner = caller ? caller.uid : `ip:${ip ?? "unknown"}`;
  const key = mediaKey("image", owner, { prompt, size });

  try {
    const known = await recall<{ url: string }>(key);
    if (known?.url) return Response.json({ url: known.url, cached: true });

    let tier: keyof typeof PER_DAY = "guest";
    if (caller) {
      const { getUser } = await import("@/lib/db");
      tier = (await getUser(caller.uid))?.plan === "pro" ? "pro" : "free";
    } else if (!ip && process.env.NODE_ENV === "production") {
      return Response.json({ error: "login_required" }, { status: 401 });
    }
    if (!(await rateLimit(`image:${owner}`, PER_DAY[tier], DAY))) {
      return Response.json({ error: "limit_reached", tier, limit: PER_DAY[tier] }, { status: 429 });
    }

    let url: string | null = null;
    if (zaiConfigured()) {
      try {
        url = await generateImage(prompt, size, caller ? caller.uid : undefined);
      } catch (e) {
        // For example the provider account is out of credit. Do not leave the user with nothing.
        console.error("image provider failed, using the free generator:", e instanceof Error ? e.message : e);
      }
    }
    const fallback = !url;
    if (!url) {
      const [w, h] = size.split("x");
      url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.slice(0, 400))}?width=${w}&height=${h}&nologo=true&model=flux&seed=${Math.floor(Math.random() * 9_999_999)}`;
    }
    // Keep the good result for as long as the provider keeps the file; retry a fallback sooner.
    await remember(key, { url }, fallback ? 60 * 60 : 29 * DAY);
    return Response.json({ url, fallback });
  } catch (e) {
    console.error("image generation failed:", e instanceof Error ? e.message : e);
    return Response.json({ error: "generation_failed" }, { status: 502 });
  }
}
