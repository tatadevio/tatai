import { clientIp, getCaller, rateLimit, refundLimit, tooLarge } from "@/lib/guard";
import { IMAGE_SIZES, generateImage, generateImageOpenAI, loadImage, mediaKey, recall, remember, storeImage, zaiConfigured } from "@/lib/zai";

import { PLANS } from "@/lib/plans";

export const maxDuration = 60;

// Images cost money, so each kind of visitor gets a daily allowance.
const PER_DAY = { guest: PLANS.guest.imagesPerDay, free: PLANS.free.imagesPerDay, pro: PLANS.pro.imagesPerDay };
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
  let spent = false;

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
    spent = true;

    // 1) Z.ai, when it is set up and has credit.
    let url: string | null = null;
    if (zaiConfigured()) {
      try {
        url = await generateImage(prompt, size, caller ? caller.uid : undefined);
      } catch (e) {
        console.error("Z.ai image failed, using OpenAI:", e instanceof Error ? e.message : e);
      }
    }
    // 2) OpenAI. It returns the file, so we keep it and serve it from this route.
    if (!url) {
      const file = await generateImageOpenAI(prompt, size, PLANS[tier].imageQuality);
      const id = await storeImage(file, 29 * DAY);
      url = id ? `/api/media/image?id=${id}` : `data:${file.mime};base64,${file.data.toString("base64")}`;
      // A data: link is only for this reply; do not remember it.
      if (!id) return Response.json({ url });
    }
    await remember(key, { url }, 29 * DAY);
    return Response.json({ url });
  } catch (e) {
    console.error("image generation failed:", e instanceof Error ? e.message : e);
    // Nothing was made, so the attempt does not count against the daily allowance.
    if (spent) await refundLimit(`image:${owner}`);
    return Response.json({ error: "generation_failed" }, { status: 502 });
  }
}

/** Serve an image this site generated and stored. */
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f]{32}$/.test(id)) return Response.json({ error: "missing_id" }, { status: 400 });
  try {
    const file = await loadImage(id);
    if (!file || !/^image\/(webp|png|jpeg)$/.test(file.mime)) return Response.json({ error: "not_found" }, { status: 404 });
    return new Response(new Uint8Array(file.data), {
      headers: {
        "Content-Type": file.mime,
        "Cache-Control": "public, max-age=2592000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": "inline; filename=tatai-image.webp",
      },
    });
  } catch (e) {
    console.error("image load failed:", e instanceof Error ? e.message : e);
    return Response.json({ error: "load_failed" }, { status: 500 });
  }
}
