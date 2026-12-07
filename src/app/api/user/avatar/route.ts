import { NextRequest, NextResponse } from "next/server";
import { getRedis } from "@/lib/redis";

export const runtime = "nodejs";
export const maxDuration = 30;

async function getUid(req: NextRequest): Promise<string | null> {
  try {
    const token = req.headers.get("Authorization")?.replace("Bearer ", "");
    if (!token) return null;
    const { initializeAdminApp } = await import("@/lib/firebase-admin");
    initializeAdminApp();
    const { getAuth } = await import("firebase-admin/auth");
    const decoded = await getAuth().verifyIdToken(token);
    return decoded.uid;
  } catch { return null; }
}

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

function sniffImage(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (["GIF87a", "GIF89a"].includes(buf.subarray(0, 6).toString("latin1"))) return "image/gif";
  return null;
}

// POST — upload avatar (multipart), store as base64 in Redis
export async function POST(req: NextRequest) {
  const uid = await getUid(req);
  if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const form = await req.formData();
  const file = form.get("avatar") as File | null;
  if (!file) return NextResponse.json({ error: "No file" }, { status: 400 });

  // Limit to 2 MB
  if (file.size > 2 * 1024 * 1024)
    return NextResponse.json({ error: "Image too large (max 2 MB)" }, { status: 413 });

  const buffer = Buffer.from(await file.arrayBuffer());
  // Decide the type from the file's own bytes, never from what the client claims.
  const mime = sniffImage(buffer);
  if (!mime) return NextResponse.json({ error: "Use a PNG, JPEG, WebP or GIF image" }, { status: 415 });
  const b64 = buffer.toString("base64");
  const dataUrl = `data:${mime};base64,${b64}`;

  const redis = getRedis();
  if (!redis) return NextResponse.json({ error: "Storage not configured" }, { status: 503 });

  await redis.set(`avatar:${uid}`, dataUrl, { ex: 60 * 60 * 24 * 365 }); // 1 year

  const url = `/api/user/avatar?uid=${uid}`;
  return NextResponse.json({ url });
}

// GET — serve avatar by UID
export async function GET(req: NextRequest) {
  const uid = req.nextUrl.searchParams.get("uid");
  if (!uid || !/^[\w-]{1,128}$/.test(uid)) return NextResponse.json({ error: "Missing uid" }, { status: 400 });

  const redis = getRedis();
  if (!redis) return NextResponse.json({ error: "Not configured" }, { status: 503 });

  const dataUrl = await redis.get<string>(`avatar:${uid}`);
  if (!dataUrl) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Parse data URL and serve as image
  const match = (dataUrl as string).match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return NextResponse.json({ error: "Invalid data" }, { status: 500 });

  const [, mimeType, b64] = match;
  const imgBuffer = Buffer.from(b64, "base64");
  // Older uploads were stored with whatever type the client sent: re-check before serving.
  if (!IMAGE_TYPES.includes(mimeType) || sniffImage(imgBuffer) !== mimeType) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return new NextResponse(imgBuffer, {
    headers: {
      "Content-Type": mimeType,
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": "inline; filename=avatar",
    },
  });
}
