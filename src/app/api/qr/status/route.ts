import { initializeAdminApp } from "@/lib/firebase-admin";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("token");
  if (!token || !/^[0-9a-f]{48}$/.test(token)) return Response.json({ error: "Missing token" }, { status: 400 });

  try {
    initializeAdminApp();
    const db = getFirestore();
    const ref = db.collection("qr_sessions").doc(token);

    // The sign-in token is handed out exactly once: the same transaction that
    // returns it also erases it, so a second poll (or a replay) gets nothing.
    const result = await db.runTransaction(async (tx) => {
      const doc = await tx.get(ref);
      if (!doc.exists) return { status: "not_found" as const };
      const data = doc.data()!;
      if (data.expiresAt < Date.now()) return { status: "expired" as const };
      if (data.status === "confirmed" && data.customToken) {
        tx.update(ref, { status: "consumed", customToken: FieldValue.delete() });
        return { status: "confirmed" as const, customToken: data.customToken as string };
      }
      return { status: data.status as string };
    });

    return Response.json(result, { status: result.status === "not_found" ? 404 : 200, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("qr/status error:", e);
    return Response.json({ status: "error" }, { status: 500 });
  }
}
