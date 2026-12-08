import { createHash } from "node:crypto";
import { getRedis } from "./redis";

/** Z.ai (GLM-Image, CogVideoX-3). Server only: the key never reaches the browser. */
const ZAI_BASE = "https://api.z.ai/api/paas/v4";

export function zaiConfigured() {
  return !!(process.env.ZAI_API_KEY ?? "").trim();
}

async function zai(path: string, init?: RequestInit) {
  const key = (process.env.ZAI_API_KEY ?? "").trim();
  if (!key) throw new Error("zai_not_configured");
  const res = await fetch(`${ZAI_BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "Accept-Language": "en-US,en", Authorization: `Bearer ${key}`, ...(init?.headers ?? {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data?.error?.message || data?.message || `zai_http_${res.status}`;
    throw new Error(String(message));
  }
  return data;
}

export const IMAGE_SIZES = ["1280x1280", "1568x1056", "1056x1568", "1472x1088", "1088x1472", "1728x960", "960x1728"] as const;
export const VIDEO_SIZES = ["1280x720", "720x1280", "1024x1024", "1920x1080", "1080x1920"] as const;

/** One image from a text description. Takes about 20 seconds. The link lasts 30 days. */
export async function generateImage(prompt: string, size: string, userId?: string): Promise<string> {
  const data = await zai("/images/generations", {
    method: "POST",
    body: JSON.stringify({ model: "glm-image", prompt, size, ...(userId ? { user_id: userId } : {}) }),
  });
  const url = data?.data?.[0]?.url;
  if (typeof url !== "string") throw new Error("no_image_returned");
  return url;
}

/** Start a video. Returns a task id; the video is ready a minute or more later. */
export async function startVideo(input: { prompt: string; size: string; duration: 5 | 10; userId?: string }): Promise<string> {
  const data = await zai("/videos/generations", {
    method: "POST",
    body: JSON.stringify({
      model: "cogvideox-3",
      prompt: input.prompt,
      quality: "speed",
      with_audio: true,
      size: input.size,
      fps: 30,
      duration: input.duration,
      ...(input.userId ? { user_id: input.userId } : {}),
    }),
  });
  if (typeof data?.id !== "string") throw new Error("no_task_returned");
  return data.id;
}

export async function videoResult(id: string): Promise<{ status: "processing" | "done" | "failed"; url?: string; cover?: string }> {
  const data = await zai(`/async-result/${encodeURIComponent(id)}`);
  if (data?.task_status === "SUCCESS") {
    const v = data?.video_result?.[0];
    return typeof v?.url === "string" ? { status: "done", url: v.url, cover: v.cover_image_url } : { status: "failed" };
  }
  return { status: data?.task_status === "FAIL" ? "failed" : "processing" };
}

// ── Remembering results, so the same request is never paid for twice ───────

/** Stable id for "this owner asked for exactly this". */
export function mediaKey(kind: "image" | "video", owner: string, parts: unknown) {
  const hash = createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
  return `media:${kind}:${owner}:${hash}`;
}

export async function recall<T>(key: string): Promise<T | null> {
  const redis = getRedis();
  if (!redis) return null;
  return (await redis.get<T>(key)) ?? null;
}

export async function remember(key: string, value: unknown, ttlSeconds: number) {
  const redis = getRedis();
  if (!redis) return;
  await redis.set(key, value, { ex: ttlSeconds });
}

// ── OpenAI images: the dependable path when Z.ai is unavailable ────────────

/** Image models to try, in order. Set OPENAI_IMAGE_MODEL to put another one first. */
const OPENAI_IMAGE_MODELS = [
  ...(process.env.OPENAI_IMAGE_MODEL ? [process.env.OPENAI_IMAGE_MODEL.trim()] : []),
  "gpt-image-2.6-flare",
  "gpt-image-2",
];

/** Map a requested size onto the three shapes the OpenAI image models offer. */
function openAiSize(size: string): "1024x1024" | "1536x1024" | "1024x1536" {
  const [w, h] = size.split("x").map(Number);
  if (!w || !h || Math.abs(w - h) < 64) return "1024x1024";
  return w > h ? "1536x1024" : "1024x1536";
}

/**
 * Create an image with OpenAI and return the file itself (these models do not
 * give a lasting link). `quality` trades cost for detail: low is about a cent.
 */
export async function generateImageOpenAI(
  prompt: string,
  size: string,
  quality: "low" | "medium",
  models: string[] = OPENAI_IMAGE_MODELS,
): Promise<{ data: Buffer; mime: string }> {
  const key = (process.env.OPENAI_API_KEY ?? "").trim();
  if (!key) throw new Error("openai_not_configured");
  const model = models[0];
  const res = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, prompt, size: openAiSize(size), quality, output_format: "webp", output_compression: 85, n: 1 }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = String(body?.error?.message || `openai_http_${res.status}`);
    // Model names change over time: if this one is gone, try the next.
    if (/does not exist|not found|invalid model/i.test(message) && models.length > 1) {
      return generateImageOpenAI(prompt, size, quality, models.slice(1));
    }
    throw new Error(message);
  }
  const b64 = body?.data?.[0]?.b64_json;
  if (typeof b64 !== "string") throw new Error("no_image_returned");
  return { data: Buffer.from(b64, "base64"), mime: "image/webp" };
}

/** Keep a generated file so the chat can show it again later. Returns its id, or null if it could not be stored. */
export async function storeImage(file: { data: Buffer; mime: string }, ttlSeconds: number): Promise<string | null> {
  const redis = getRedis();
  if (!redis) return null;
  const id = createHash("sha256").update(file.data).digest("hex").slice(0, 32);
  try {
    await redis.set(`genimg:${id}`, `${file.mime};${file.data.toString("base64")}`, { ex: ttlSeconds });
    return id;
  } catch (e) {
    console.error("could not store generated image:", e instanceof Error ? e.message : e);
    return null;
  }
}

export async function loadImage(id: string): Promise<{ data: Buffer; mime: string } | null> {
  const redis = getRedis();
  if (!redis) return null;
  const raw = await redis.get<string>(`genimg:${id}`);
  if (typeof raw !== "string") return null;
  const cut = raw.indexOf(";");
  if (cut < 0) return null;
  return { mime: raw.slice(0, cut), data: Buffer.from(raw.slice(cut + 1), "base64") };
}
