export const maxDuration = 30;

/** Meter one desktop Max agent run against the user's tatAI plan/limits. */
export async function POST(req: Request) {
  const authHeader = req.headers.get("Authorization");
  const firebaseConfigured = !!process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  const redisConfigured = !!(
    process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
  );

  if (!firebaseConfigured || !redisConfigured) {
    return Response.json({ ok: true, metered: false });
  }

  if (!authHeader?.startsWith("Bearer ")) {
    return Response.json(
      { error: "login_required", code: "login_required" },
      { status: 401 }
    );
  }

  try {
    const idToken = authHeader.slice(7);
    const { getAuth } = await import("firebase-admin/auth");
    const { initializeAdminApp } = await import("@/lib/firebase-admin");
    initializeAdminApp();
    const decoded = await getAuth().verifyIdToken(idToken);
    const { upsertUser, incrementMessageCount } = await import("@/lib/db");
    await upsertUser(
      decoded.uid,
      decoded.email ?? "",
      decoded.name ?? decoded.email ?? ""
    );
    const { allowed, resetAt } = await incrementMessageCount(decoded.uid);
    if (!allowed) {
      return Response.json(
        { error: "upgrade_required", code: "free_limit_reached", resetAt },
        { status: 429 }
      );
    }
    return Response.json({ ok: true, metered: true });
  } catch (e) {
    console.error("agent meter failed", e);
    return Response.json({ error: "auth_failed", code: "auth_failed" }, { status: 401 });
  }
}
