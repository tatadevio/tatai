import OpenAI from "openai";
import { getCaller, tooLarge } from "@/lib/guard";

export const maxDuration = 60;

const ALLOWED_MODELS: Record<string, string> = {
  "gpt-4o-mini": "gpt-4o-mini",
  "gpt-4o": "gpt-4o",
  "o4-mini": "o4-mini",
};

type Body = {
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
  let plan: "free" | "pro";
  try {
    const { upsertUser, incrementMessageCount } = await import("@/lib/db");
    await upsertUser(caller.uid, caller.email, caller.name || caller.email);
    const usage = await incrementMessageCount(caller.uid);
    if (!usage.allowed) {
      return Response.json(
        { error: "upgrade_required", code: "free_limit_reached", resetAt: usage.resetAt },
        { status: 429 }
      );
    }
    plan = usage.plan;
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
      model,
    });
  } catch (e: unknown) {
    console.error("agent step error", e instanceof Error ? e.message : e);
    return Response.json({ error: "model_error" }, { status: 502 });
  }
}
