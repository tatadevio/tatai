import { NextResponse } from "next/server";
import { spendGuard, tooLarge } from "@/lib/guard";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(req: Request) {
  const refused = tooLarge(req, 64 * 1024) ?? (await spendGuard(req, "tts", { perUser: 120, perGuest: 20 }));
  if (refused) return refused;

  try {
    const { text } = await req.json();
    if (typeof text !== "string" || !text.trim()) return NextResponse.json({ error: "No text" }, { status: 400 });

    const res = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "tts-1",
        input: text.slice(0, 4096),
        voice: "alloy",
        response_format: "mp3",
      }),
    });

    if (!res.ok) {
      console.error("TTS failed:", res.status, await res.text());
      return NextResponse.json({ error: "Speech is unavailable right now" }, { status: 502 });
    }

    return new NextResponse(await res.arrayBuffer(), {
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" },
    });
  } catch (e) {
    console.error("TTS error:", e);
    return NextResponse.json({ error: "Speech is unavailable right now" }, { status: 500 });
  }
}
