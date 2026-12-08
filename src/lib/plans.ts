/**
 * The one place that says what each plan gets. The chat, image and usage
 * routes enforce these numbers, and the Upgrade and Settings pages show them,
 * so what is promised and what is enforced cannot drift apart.
 *
 * No server-only imports here: pages import this file too.
 */

export type PlanId = "guest" | "free" | "pro";
export type ModelId = "brain" | "max";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

export const MODELS: Record<ModelId, { id: ModelId; name: string; short: string; tagline: string; detail: string; pro: boolean }> = {
  brain: {
    id: "brain",
    name: "tatAI Brain",
    short: "Brain",
    tagline: "Fast and capable, for everyday work",
    detail: "Writing, code, websites, images, files and web search.",
    pro: false,
  },
  max: {
    id: "max",
    name: "tatAI Max",
    short: "Max",
    tagline: "Thinks longer on hard problems",
    detail: "Deeper reasoning for maths, complex code, analysis and planning.",
    pro: true,
  },
};
export const MODEL_IDS = Object.keys(MODELS) as ModelId[];
export const DEFAULT_MODEL: ModelId = "brain";

export const PLANS: Record<PlanId, {
  name: string;
  /** Chat messages per window; null means no limit. */
  messages: { limit: number; windowSec: number } | null;
  imagesPerDay: number;
  /** Image quality requested from the generator. */
  imageQuality: "low" | "medium";
  models: ModelId[];
}> = {
  guest: { name: "Guest", messages: { limit: 4, windowSec: 7 * DAY }, imagesPerDay: 2, imageQuality: "low", models: ["brain"] },
  free: { name: "Free", messages: { limit: 10, windowSec: 5 * HOUR }, imagesPerDay: 8, imageQuality: "low", models: ["brain"] },
  pro: { name: "Pro", messages: null, imagesPerDay: 100, imageQuality: "medium", models: ["brain", "max"] },
};

export const canUseModel = (plan: PlanId, model: ModelId) => PLANS[plan].models.includes(model);

/** "5 hours", "7 days" */
export function windowLabel(sec: number) {
  if (sec % DAY === 0) return `${sec / DAY} day${sec === DAY ? "" : "s"}`;
  return `${sec / HOUR} hour${sec === HOUR ? "" : "s"}`;
}
