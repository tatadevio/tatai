import { NextRequest } from "next/server";
import { getAllPayments, getUser } from "@/lib/db";
import { checkAdmin } from "@/lib/guard";

export async function POST(req: NextRequest) {
  const { password } = await req.json().catch(() => ({}));
  const refused = await checkAdmin(req, password);
  if (refused) return refused;

  try {
    const { initializeAdminApp } = await import("@/lib/firebase-admin");
    const { getAuth } = await import("firebase-admin/auth");
    initializeAdminApp();

    const result = await getAuth().listUsers(1000);
    const users = result.users.map((u) => ({
      uid: u.uid,
      email: u.email ?? "",
      name: u.displayName ?? "",
      provider: u.providerData?.[0]?.providerId ?? "unknown",
      createdAt: u.metadata.creationTime ?? "",
      lastLogin: u.metadata.lastSignInTime ?? "",
      disabled: u.disabled,
    }));

    // Read Pro + payments from Redis
    const payments = await getAllPayments();
    const proUids = new Set<string>();
    const platformMap: Record<string, string> = {};

    for (const u of users) {
      const rec = await getUser(u.uid);
      if (rec?.plan === "pro") proUids.add(u.uid);
      if (rec?.platform) platformMap[u.uid] = rec.platform;
    }
    // Pro is whatever the user record says now — a past payment alone no longer counts.

    const enriched = users.map((u) => ({
      ...u,
      plan: proUids.has(u.uid) ? ("pro" as const) : ("free" as const),
      platform: platformMap[u.uid] ?? "web",
    }));

    return Response.json({
      users: enriched,
      proCount: proUids.size,
      payments: payments.map((p) => ({
        uid: p.uid,
        orderId: p.orderId,
        email: p.email,
        name: p.name,
        amount: p.amount,
        currency: p.currency,
        createdAt: p.createdAt,
      })),
      total: users.length,
    });
  } catch (err) {
    console.error("Admin stats error:", err);
    return Response.json({ error: "Failed to load data" }, { status: 500 });
  }
}
