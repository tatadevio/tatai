import { NextRequest } from "next/server";
import { getRedis } from "@/lib/redis";
import { clientIp, rateLimit, tooLarge } from "@/lib/guard";

const SUPPORT_EMAIL = "hostwenty@gmail.com";

export async function POST(req: NextRequest) {
  const big = tooLarge(req, 32 * 1024);
  if (big) return big;
  if (!(await rateLimit(`contact:${clientIp(req) ?? "unknown"}`, 5, 3600))) {
    return Response.json({ error: "Too many messages. Please try again in an hour." }, { status: 429 });
  }

  try {
    const body = await req.json();
    const name = String(body.name ?? "").trim().slice(0, 120);
    const email = String(body.email ?? "").trim().slice(0, 200);
    const message = String(body.message ?? "").trim().slice(0, 5000);

    if (!name || !email || !message) {
      return Response.json({ error: "All fields are required" }, { status: 400 });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return Response.json({ error: "Invalid email" }, { status: 400 });
    }

    const entry = {
      id: `msg_${Date.now()}`,
      name,
      email,
      message,
      createdAt: new Date().toISOString(),
    };

    // Save to Redis so you can see it in admin later
    const redis = getRedis();
    if (redis) {
      await redis.lpush("support:messages", entry);
      await redis.ltrim("support:messages", 0, 199);
    }

    // Forward to Gmail via FormSubmit (free, no SMTP setup)
    const forward = await fetch(`https://formsubmit.co/ajax/${SUPPORT_EMAIL}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        name,
        email,
        message,
        _replyto: email,
        _subject: `tatAI Support — ${name}`,
        _template: "table",
      }),
    });

    if (!forward.ok) {
      const text = await forward.text();
      console.error("FormSubmit failed:", forward.status, text);
      // Still OK if Redis saved — we have the message
      if (!redis) {
        return Response.json({ error: "Failed to send message" }, { status: 500 });
      }
    }

    return Response.json({ success: true });
  } catch (err) {
    console.error("Contact form error:", err);
    return Response.json({ error: "Something went wrong" }, { status: 500 });
  }
}
