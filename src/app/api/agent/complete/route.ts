import OpenAI from "openai";
import { getCaller, rateLimit, tooLarge } from "@/lib/guard";
import { buildCompletionMessages, cleanCompletion, MAX_PREFIX_CHARS, MAX_SUFFIX_CHARS } from "@/lib/complete";

export const maxDuration = 20;

// Completions fire as people type, so they have their own hourly allowance
// instead of using up chat messages.
const PER_HOUR = { free: 200, pro: 1500 };

/** Inline code completion for the desktop IDE: text before and after the caret in, text to insert out. */
export async function POST(req: Request) {
  if (!process.env.OPENAI_API_KEY) return Response.json({ error: "not_configured" }, { status: 500 });

  const big = tooLarge(req, 64 * 1024);
  if (big) return big;

  const caller = await getCaller(req);
  if (!caller || caller === "invalid") {
    return Response.json({ error: "login_required", code: "login_required" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body.prefix !== "string" || typeof body.suffix !== "string") {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const prefix = body.prefix.slice(-MAX_PREFIX_CHARS);
  const suffix = body.suffix.slice(0, MAX_SUFFIX_CHARS);
  if (prefix.trim().length < 3) return Response.json({ completion: "" });
  const language = typeof body.language === "string" && /^[\w+#.-]{1,30}$/.test(body.language) ? body.language : undefined;
  const path = typeof body.path === "string" ? body.path.replace(/[^\w./ -]/g, "").slice(0, 200) : undefined;

  let plan: "free" | "pro" = "free";
  try {
    const { getUser } = await import("@/lib/db");
    plan = (await getUser(caller.uid))?.plan === "pro" ? "pro" : "free";
  } catch { /* treat as free */ }
  if (!(await rateLimit(`complete:${caller.uid}`, PER_HOUR[plan], 3600))) {
    return Response.json({ error: "rate_limited", code: plan === "pro" ? "rate_limited" : "free_limit_reached" }, { status: 429 });
  }

  try {
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const res = await openai.chat.completions.create(
      {
        model: "gpt-4o-mini",
        messages: buildCompletionMessages({ prefix, suffix, language, path }),
        temperature: 0,
        max_tokens: 200,
      },
      { signal: req.signal, timeout: 15000 }
    );
    const raw = res.choices[0]?.message?.content ?? "";
    return Response.json({ completion: cleanCompletion(raw, prefix, suffix) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    console.error("completion error", e instanceof Error ? e.message : e);
    return Response.json({ error: "model_error" }, { status: 502 });
  }
}
