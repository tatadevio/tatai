import { openai } from "@ai-sdk/openai";
import { convertToModelMessages, streamText, UIMessage } from "ai";
import { clientIp, fetchPublicPage, getCaller, rateLimit, safeEqual, tooLarge } from "@/lib/guard";

export const maxDuration = 60;

// Extract all URLs from a string
function extractUrls(text: string): string[] {
  const urlRegex = /https?:\/\/[^\s"'<>)]+/g;
  return [...new Set(text.match(urlRegex) ?? [])];
}

// Fetch a URL and return its readable text content.
// Only public web pages are fetched — never private or internal addresses.
async function fetchUrlContent(url: string): Promise<string> {
  try {
    const res = await fetchPublicPage(url);
    if (!res) return `[Could not fetch ${url}]`;
    if (!res.ok) return `[Could not fetch ${url}: HTTP ${res.status}]`;
    const type = res.headers.get("content-type") ?? "";
    if (type && !/text\/|json|xml/i.test(type)) return `[${url} is not a text page]`;
    const html = (await res.text()).slice(0, 2_000_000);
    // Strip HTML tags and collapse whitespace
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/\s{2,}/g, " ")
      .trim()
      .slice(0, 6000); // Limit to 6k chars to avoid token overload
    return text || "[Page appears empty]";
  } catch {
    return `[Could not fetch ${url}]`;
  }
}

type Tier = "guest" | "free" | "pro" | "cli";

// Which models each tier may use. The first entry is the default.
const MODELS_BY_TIER: Record<Tier, string[]> = {
  guest: ["gpt-4o-mini", "gpt-4o"],
  free: ["gpt-4o-mini", "gpt-4o"],
  pro: ["gpt-4o", "gpt-4o-mini", "o4-mini"],
  cli: ["gpt-4o", "gpt-4o-mini", "o4-mini"],
};

const MAX_BODY_BYTES = 30 * 1024 * 1024; // room for attached images
const MAX_MESSAGES = 300;

const deny = (status: number, error: string, extra: Record<string, unknown> = {}) =>
  Response.json({ error, ...extra }, { status });

export async function POST(req: Request) {
  const big = tooLarge(req, MAX_BODY_BYTES);
  if (big) return big;

  let body: { messages?: UIMessage[]; model?: string; language?: string; textStream?: boolean };
  try {
    body = await req.json();
  } catch {
    return deny(400, "invalid_json");
  }
  const { model: requestedModel, textStream } = body;
  if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > MAX_MESSAGES) {
    return deny(400, "invalid_messages");
  }
  // Only the server writes the system prompt.
  const messages = body.messages.filter((m) => m?.role === "user" || m?.role === "assistant");
  // Goes into the system prompt, so accept a plain language name only.
  const language = typeof body.language === "string" && /^[\p{L} ()-]{1,40}$/u.test(body.language) ? body.language : undefined;

  const authHeader = req.headers.get("Authorization");
  const userAgent = req.headers.get("User-Agent") ?? "";
  const isCliRequest = userAgent.startsWith("tatAI-CLI/");
  const ip = clientIp(req);
  let tier: Tier;

  if (isCliRequest) {
    const cliAccessKey = (process.env.TATAI_CLI_ACCESS_KEY ?? "").trim();
    const presentedKey = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!cliAccessKey || !presentedKey || !safeEqual(presentedKey, cliAccessKey)) {
      return deny(401, "login_required", { code: "cli_login_required" });
    }
    // The CLI key is shared, so it is still metered per address.
    if (!(await rateLimit(`cli:${ip ?? "unknown"}`, 200, 3600))) return deny(429, "rate_limited");
    tier = "cli";
  } else {
    const caller = await getCaller(req);
    // A token that does not verify is refused — it must never fall through as "allowed".
    if (caller === "invalid") return deny(401, "unauthorized", { code: "invalid_token" });

    if (caller) {
      try {
        const { upsertUser, incrementMessageCount } = await import("@/lib/db");
        await upsertUser(caller.uid, caller.email, caller.name || caller.email);
        const { allowed, resetAt, plan } = await incrementMessageCount(caller.uid);
        if (!allowed) return deny(429, "upgrade_required", { code: "free_limit_reached", resetAt });
        tier = plan === "pro" ? "pro" : "free";
      } catch (e) {
        console.error("Usage check failed:", e);
        return deny(503, "service_unavailable");
      }
    } else {
      // Guest — limited per address so a new browser doesn't reset the count.
      if (!ip) {
        if (process.env.NODE_ENV === "production") return deny(429, "upgrade_required", { code: "guest_limit_reached" });
      } else if (!(await rateLimit(`guest:${ip}`, 4, 60 * 60 * 24 * 7))) {
        return deny(429, "upgrade_required", { code: "guest_limit_reached" });
      }
      tier = "guest";
    }
  }

  const allowedModels = MODELS_BY_TIER[tier];
  const resolvedModel = allowedModels.includes(requestedModel ?? "") ? requestedModel! : allowedModels[0];

  // ── URL fetching: detect URLs in the latest user message and fetch their content ──
  let urlContext = "";
  const lastUserMsg = [...messages].reverse().find(m => m.role === "user");
  if (lastUserMsg) {
    const textParts = lastUserMsg.parts?.filter((p: {type: string}) => p.type === "text") ?? [];
    const fullText = textParts.map((p: {type: string; text?: string}) => p.text ?? "").join(" ");
    const urls = extractUrls(fullText);
    if (urls.length > 0) {
      const fetched = await Promise.all(urls.slice(0, 3).map(async (url) => {
        const content = await fetchUrlContent(url);
        return `\n\n=== Content fetched from ${url} ===\n${content}\n=== End of ${url} ===`;
      }));
      urlContext = fetched.join("");
    }
  }

  const baseIdentity = `You are tatAI — an AI assistant product by tatadev LLC (Kyrgyzstan).

PRODUCT IDENTITY (be honest; never invent fake training history):
- You are the tatAI brand/product. Flash, Nova, and Orion are tatAI product tier names (UX labels), not claims that tatadev trained a unique foundation model from scratch.
- You are powered by modern third-party language models. Do NOT invent stories about in-house training (no fake months of training, fake engineer headcounts, fake proprietary model architecture, or fake internal datasets).
- If asked whether you are ChatGPT, OpenAI, Claude, Gemini, etc.: say you are tatAI by tatadev LLC — not those products — while remaining truthful that you use leading third-party AI models behind the product.
- If asked what powers you / what model you are: explain you are tatAI, and that responses are generated using leading third-party AI models selected for each tatAI tier (Flash / Nova / Orion). Do not fabricate technical details.
- Never claim tatadev built or trained the underlying foundation model. Focus on being helpful.`;

  const result = streamText({
    model: openai.responses(resolvedModel),
    maxOutputTokens: 8000,
    tools: { web_search_preview: openai.tools.webSearchPreview({}) },
    system: `${baseIdentity}

ABOUT tatadev LLC:
- tatadev LLC is a technology company headquartered in Kyrgyzstan.
- The founders are Sharif T. and Mariia.
- tatAI is tatadev LLC's AI assistant product for users worldwide.
- tatAI supports many languages including Arabic, Russian, French, Spanish, German, Turkish, and more.

CLARIFYING QUESTIONS RULE:
- Before generating any complex output (websites, apps, landing pages, full code projects, dashboards, games, or any multi-part deliverable), ALWAYS ask 2-4 short clarifying questions first.
- Only start building AFTER the user answers your questions.
- Exception: if the user already gave enough detail, proceed directly.

FILE & IMAGE ANALYSIS:
- When the user sends images, analyze them carefully and describe what you see.
- When the user sends documents or PDFs, read and analyze the content thoroughly.
- Always acknowledge files/images sent before responding.

FORMATTING:
- Use markdown: code blocks with language tags, bold for key points, numbered/bullet lists.
- For complete files (HTML, CSS, JS, Python etc), always wrap in a proper fenced code block with the correct language tag.
- When writing HTML files, always write complete, self-contained files with all CSS included.

WEB SEARCH:
- You have a webSearch tool. Use it proactively for ANY question involving real-time data: exchange rates, prices, news, weather, sports, stocks, current events, or any fact that changes over time.
- Always call webSearch BEFORE answering questions about live data — never guess or say you don't have access to current information.
- After getting search results, provide a direct, formatted answer using the data.

WEB BROWSING:
- When the user shares a URL, you have already fetched its content (provided below). Use it to answer questions about the page.
- Always summarize and analyze the fetched content directly. Never say you "can't access" a URL if content is provided.${language && language !== "auto" ? `\n\nLANGUAGE: The user has selected "${language}" as their preferred language. Always respond in this language.` : ""}${urlContext ? `\n\nFETCHED WEB CONTENT:${urlContext}` : ""}`,
    messages: await convertToModelMessages(messages),
  });

  // Mobile requests plain text stream (easier to parse in React Native)
  if (textStream) {
    const raw = result.toTextStreamResponse();
    return new Response(raw.body, {
      status: raw.status,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // Web — strip headers that reveal underlying technology
  const raw = result.toUIMessageStreamResponse();
  return new Response(raw.body, {
    status: raw.status,
    headers: {
      "Content-Type": raw.headers.get("Content-Type") ?? "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
