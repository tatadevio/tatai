import { initializeAdminApp } from "@/lib/firebase-admin";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { token } = await req.json().catch(() => ({}));
  if (typeof token !== "string" || !/^[0-9a-f]{48}$/.test(token)) {
    return Response.json({ error: "Missing token" }, { status: 400 });
  }

  try {
    initializeAdminApp();
    const auth = getAuth();
    const db = getFirestore();

    // Verify mobile user's Firebase ID token
    let uid: string;
    try {
      uid = (await auth.verifyIdToken(authHeader.slice(7))).uid;
    } catch {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Create a Firebase custom token so the web client can sign in as this user
    const customToken = await auth.createCustomToken(uid);

    // Check-and-confirm in one transaction so a session can only be confirmed once.
    const docRef = db.collection("qr_sessions").doc(token);
    const outcome = await db.runTransaction(async (tx) => {
      const doc = await tx.get(docRef);
      if (!doc.exists) return { error: "Session not found", status: 404 };
      const data = doc.data()!;
      if (data.expiresAt < Date.now()) return { error: "QR expired", status: 410 };
      if (data.status !== "pending") return { error: "Already used", status: 409 };
      tx.update(docRef, { status: "confirmed", customToken, uid });
      return null;
    });
    if (outcome) return Response.json({ error: outcome.error }, { status: outcome.status });

    return Response.json({ success: true });
  } catch (e) {
    console.error("qr/confirm error:", e);
    return Response.json({ error: "Server error" }, { status: 500 });
  }
}
