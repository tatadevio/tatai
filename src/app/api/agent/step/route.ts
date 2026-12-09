import OpenAI from "openai";
import { getCaller, rateLimit, tooLarge } from "@/lib/guard";

export const maxDuration = 60;

const ALLOWED_MODELS: Record<string, string> = {
  "gpt-4o-mini": "gpt-4o-mini",
  "gpt-4o": "gpt-4o",
  "o4-mini": "o4-mini",
};

/** The IDE stops a task at 28 steps; leave a little room. */
const MAX_STEPS_PER_RUN = 40;
/** Ceiling on model steps per user per hour, whatever the number of tasks. */
const STEPS_PER_HOUR = { free: 150, pro: 1500 };

type Body = {
  /** Random id the IDE generates once per task; all steps of the task carry it. */
  runId?: string;
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  model?: string;
  tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
};

export async function POST(req: Request) {
  if (!process.env.OPENAI_API_KEY) {
    return Response.json({ error: "openai_not_configured" }, { status: 500 });
  }

  const big = tooLarge(req, 8 * 1024 * 1024);
  if (big) return big;
  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body || !Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 400) {
    return Response.json({ error: "invalid_messages" }, { status: 400 });
  }
  if (body.tools && (!Array.isArray(body.tools) || body.tools.length > 64)) {
    return Response.json({ error: "invalid_tools" }, { status: 400 });
  }

  // The agent always needs a signed-in user: every step is metered against their plan.
  const caller = await getCaller(req);
  if (!caller || caller === "invalid") {
    return Response.json({ error: "login_required", code: "login_required" }, { status: 401 });
  }
  // A task is many model steps. It costs ONE message: the first step of a run is
  // counted, later steps of the same run are not. A run is capped so one message
  // cannot buy endless steps, and total steps per hour are capped per user.
  const runId = typeof body.runId === "string" && /^[\w-]{8,64}$/.test(body.runId) ? body.runId : null;
  let plan: "free" | "pro";
  try {
    const { upsertUser, incrementMessageCount, getUser } = await import("@/lib/db");
    const { getRedis } = await import("@/lib/redis");
    const redis = getRedis();

    let stepNo = 1;
    const runKey = `agentrun:${caller.uid}:${runId}`;
    if (runId && redis) {
      stepNo = await redis.incr(runKey);
      if (stepNo === 1) await redis.expire(runKey, 2 * 60 * 60);
    }

    if (stepNo === 1) {
      await upsertUser(caller.uid, caller.email, caller.name);
      const usage = await incrementMessageCount(caller.uid);
      if (!usage.allowed) {
        // The run never started: without this, sending the same run again would count as its second step and skip the limit.
        if (runId && redis) await redis.del(runKey).catch(() => {});
        return Response.json(
          { error: "upgrade_required", code: "free_limit_reached", resetAt: usage.resetAt },
          { status: 429 }
        );
      }
      plan = usage.plan;
    } else {
      if (stepNo > MAX_STEPS_PER_RUN) {
        return Response.json({ error: "run_too_long", code: "run_too_long" }, { status: 429 });
      }
      plan = (await getUser(caller.uid))?.plan === "pro" ? "pro" : "free";
    }

    if (!(await rateLimit(`agentsteps:${caller.uid}`, STEPS_PER_HOUR[plan], 3600))) {
      return Response.json({ error: "rate_limited", code: "rate_limited" }, { status: 429 });
    }
  } catch (e) {
    console.error("agent usage check failed", e);
    return Response.json({ error: "service_unavailable" }, { status: 503 });
  }

  // The reasoning model is a Pro feature; everyone else gets the standard ones.
  const requested = ALLOWED_MODELS[body.model ?? ""];
  const model = requested && (plan === "pro" || requested !== "o4-mini") ? requested : plan === "pro" ? "gpt-4o" : "gpt-4o-mini";

  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  try {
    const completion = await openai.chat.completions.create({
      model,
      messages: body.messages,
      tools: body.tools?.length ? body.tools : undefined,
      tool_choice: body.tools?.length ? "auto" : undefined,
      temperature: model.startsWith("o4") ? undefined : 0.2,
      // The agent writes whole files in one tool call, so leave room for them.
      max_completion_tokens: 16000,
    });

    const choice = completion.choices[0]?.message;
    if (!choice) {
      return Response.json({ error: "empty_completion" }, { status: 502 });
    }

    return Response.json({
      message: {
        role: "assistant",
        content: choice.content,
        tool_calls: choice.tool_calls,
      },
      usage: completion.usage,
    });
  } catch (e: unknown) {
    console.error("agent step error", e instanceof Error ? e.message : e);
    return Response.json({ error: "model_error" }, { status: 502 });
  }
}
