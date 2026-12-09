import { NextResponse } from "next/server";
import { spendGuard, tooLarge } from "@/lib/guard";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // the transcription service's own limit

export async function POST(req: Request) {
  const refused = tooLarge(req, MAX_AUDIO_BYTES + 64 * 1024) ?? (await spendGuard(req, "stt", { perUser: 120, perGuest: 20 }));
  if (refused) return refused;

  // Anything that is not an uploaded recording is the caller's mistake, not a server failure.
  if (!/multipart\/form-data|application\/x-www-form-urlencoded/i.test(req.headers.get("content-type") ?? "")) {
    return NextResponse.json({ error: "No audio file" }, { status: 400 });
  }

  try {
    const formData = await req.formData();
    const audio = formData.get("audio");
    if (!(audio instanceof File)) return NextResponse.json({ error: "No audio file" }, { status: 400 });
    if (audio.size > MAX_AUDIO_BYTES) return NextResponse.json({ error: "Recording is too long" }, { status: 413 });

    const openaiForm = new FormData();
    openaiForm.append("file", audio, "audio.m4a");
    openaiForm.append("model", "whisper-1");
    openaiForm.append("response_format", "text");

    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: openaiForm,
    });

    if (!res.ok) {
      console.error("Transcription failed:", res.status, await res.text());
      return NextResponse.json({ error: "Couldn't transcribe that recording" }, { status: 502 });
    }

    return NextResponse.json({ text: (await res.text()).trim() });
  } catch (e) {
    console.error("Transcription error:", e);
    return NextResponse.json({ error: "Couldn't transcribe that recording" }, { status: 500 });
  }
}
