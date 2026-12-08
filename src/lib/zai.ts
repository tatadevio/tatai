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
