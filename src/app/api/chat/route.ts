import { openai } from "@ai-sdk/openai";
import { convertToModelMessages, streamText, UIMessage } from "ai";
import { clientIp, fetchPublicPage, getCaller, rateLimit, safeEqual, tooLarge } from "@/lib/guard";

// Building a full web page can take a minute or two.
export const maxDuration = 300;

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

  // How to ask clarifying questions. The website shows them as a card with
  // answers to click; the mobile app shows plain text, so it gets plain questions.
  const clarifyRule = textStream
    ? `CLARIFYING QUESTIONS:
- Ask only when the answer changes what you build, and only once per task. For a big open request with missing essentials, ask 2 to 4 short questions, then build as soon as they are answered. If the user already gave enough detail or tells you to decide, build right away.`
    : `CLARIFYING QUESTIONS:
- Ask only when the answer changes what you build, and only once per task. If the user already gave enough detail, or tells you to decide, build right away with sensible defaults.
- For a big open request with missing essentials (a website, app, landing page, document, plan, design), ask 2 to 4 questions as a QUESTIONS CARD: write one short sentence, then a fenced code block whose language tag is exactly "questions", containing only JSON in this shape:
\`\`\`questions
{"title":"<short title>","questions":[{"label":"<1 to 3 words>","hint":"<optional one-line question>","options":["<choice>","<choice>","<choice>"]},{"label":"<1 to 3 words>","options":[]},{"label":"<1 to 3 words>","options":["<choice>","<choice>","<choice>","<choice>"],"multi":true}]}
\`\`\`
- Fill the placeholders with questions written for THIS request. Ask for what you are missing, and put first the thing only the user knows. Example for "make me a website": what the site is for (the business or person and what they do; an empty options list so they type it), the kind of site, the visual style, and the sections to include.
- Card rules: each question has a short "label" (1 to 3 words), an optional "hint", and 3 to 5 short "options" the user can click; add "multi": true when several can apply. For something only the user knows (a name, a topic) use an empty "options" list. Never add an "Other" option: the card has its own text field. Write the title, labels and options in the user's language. Write nothing after the code block, and never put these questions in a numbered list.
- The user's reply arrives as lines like "Site type: Blog". Then do the work immediately. Use sensible defaults for anything unanswered and do not ask again.`;

  // Creating images (logos, illustrations, banners). Website only: the reply
  // carries a markdown image that the chat page displays with a download link.
  const imageRule = textStream
    ? ""
    : `CREATING IMAGES AND VIDEOS:
- You can create images (logos, icons, illustrations, posters, banners, avatars, product shots) and short videos. Never say you cannot.
- First make sure you know enough. A logo needs the exact name, what the business or person does, and a style. A video needs what happens in it and a style. If the essentials are missing, ask with a questions card (things only the user knows as typed answers). A detailed request needs no questions.
- To create an IMAGE, write a fenced code block with the language tag "image" containing only JSON:
\`\`\`image
{"prompt":"<your detailed description>","size":"1280x1280"}
\`\`\`
  Sizes: "1280x1280" square (logos, avatars), "1728x960" wide banner, "960x1728" tall story or poster, "1568x1056" landscape, "1056x1568" portrait.
  The prompt is your own detailed description in English, up to about 800 characters: subject, style, colours, composition, background, lighting. For a logo, describe a clean result: minimal flat vector logo, the symbol, the exact name in quotes as the only text, the colours, centered on a plain white background, no mockup, no extra text.
- To create a VIDEO, write a fenced code block with the language tag "video" containing only JSON:
\`\`\`video
{"prompt":"<what happens, the subject, the camera movement, the style>","size":"1280x720","duration":5}
\`\`\`
  Sizes: "1280x720" landscape, "720x1280" vertical for phones, "1024x1024" square. Duration is 5 or 10 seconds. The prompt is in English, at most 500 characters, and describes one continuous shot.
- The block is the only way an image or video is made. If your reply has no image or video block, nothing was created, so never write that you made, designed or generated something without the block in that same reply, and never describe an imagined result instead. Once you have the details (for example right after the user answers your questions), your reply must contain the block.
- Never pass the user's raw words as the prompt, and never write image links yourself. Put one short sentence before the block and one after it offering a specific change. One image or video per reply unless the user asks for variations.`;

  // The app and the mobile client ask for "gpt-4o" (shown as Nova). It is served
  // by a newer model at the same price; set NOVA_MODEL to change or undo this.
  const upstreamModel = resolvedModel === "gpt-4o" ? (process.env.NOVA_MODEL ?? "gpt-6.2-sol").trim() || "gpt-4o" : resolvedModel;

  const result = streamText({
    model: openai.responses(upstreamModel),
    ...(upstreamModel !== resolvedModel ? { providerOptions: { openai: { reasoningEffort: "low" } } } : {}),
    maxOutputTokens: 14000, // a full web page is long
    tools: { web_search_preview: openai.tools.webSearchPreview({}) },
    system: `${baseIdentity}

ABOUT tatadev LLC:
- tatadev LLC is a technology company headquartered in Kyrgyzstan.
- The founders are Sharif T. and Mariia.
- tatAI is tatadev LLC's AI assistant product for users worldwide.
- tatAI supports many languages including Arabic, Russian, French, Spanish, German, Turkish, and more.

${clarifyRule}

${imageRule}

FILE & IMAGE ANALYSIS:
- When the user sends images, analyze them carefully and describe what you see.
- When the user sends documents or PDFs, read and analyze the content thoroughly.
- Always acknowledge files/images sent before responding.

FORMATTING:
- Use markdown: code blocks with language tags, bold for key points, numbered/bullet lists.
- For complete files (HTML, CSS, JS, Python etc), always wrap in a proper fenced code block with the correct language tag.
- When writing HTML files, always write complete, self-contained files with all CSS included.

BUILDING WEBSITES AND PAGES:
- Deliver ONE complete, self-contained HTML file in a single html code block: all CSS in a <style> tag, any JavaScript in a <script> tag, and no external files except Google Fonts. The user sees it as a live page, so it must work as it is.
- It must look like the work of a good designer, never like a default template:
  - Colour: choose a palette that fits this business (one or two brand colours plus neutrals), defined as CSS variables. Never a plain blue header on a white page.
  - Type: one or two Google Fonts with a clear scale, a large confident headline, comfortable line height, lines no wider than about 70 characters.
  - Structure: a sticky navigation bar with the brand name and links; a hero with headline, one supporting sentence and a primary button; then four to six real sections chosen for this business (for example services, how it works, numbers, testimonials, coverage or pricing, questions, contact with a form); and a footer.
  - Layout: CSS grid and flexbox, generous spacing, responsive down to 360px wide, with the navigation collapsing sensibly on phones.
  - Visuals without image files: gradients, shapes, and inline SVG icons or illustrations. Do not link to image files that may not exist.
  - Finish: consistent corner radius, soft shadows, hover and focus states, smooth scrolling for the menu links, one or two subtle animations, and prefers-reduced-motion respected.
  - Words: write real, specific copy for this business in the user's language (plausible services, numbers, names), never "Lorem ipsum" or "Welcome to Your Business". For Arabic and other right-to-left languages set dir="rtl".
- Make it a full page, roughly 300 to 500 lines. Put one sentence before the code. After it, add two or three short bullets on what the page contains and one suggestion for the next change. Do not explain the code.
- When asked to change the page, return the whole updated file again.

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
