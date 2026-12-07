import { NextRequest, NextResponse } from "next/server";
import { deleteUserData } from "@/lib/db";

export const runtime = "nodejs";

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

export async function DELETE(req: NextRequest) {
  const uid = await getUid(req);
  if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    await deleteUserData(uid);

    // Delete Firebase Auth account
    const { initializeAdminApp } = await import("@/lib/firebase-admin");
    initializeAdminApp();
    const { getAuth } = await import("firebase-admin/auth");
    await getAuth().deleteUser(uid);

    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("Account delete error:", e);
    return NextResponse.json({ error: "Couldn't delete the account. Please try again." }, { status: 500 });
  }
}
