import { NextRequest } from "next/server";
import { deleteUserData } from "@/lib/db";
import { checkAdmin } from "@/lib/guard";

export async function POST(req: NextRequest) {
  const { password, uid, uids } = await req.json().catch(() => ({}));
  const refused = await checkAdmin(req, password);
  if (refused) return refused;

  const targetUids = Array.from(
    new Set(
      (Array.isArray(uids) ? uids : [uid])
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean)
    )
  );

  if (targetUids.length === 0) return new Response("Missing uid", { status: 400 });

  try {
    const { initializeAdminApp } = await import("@/lib/firebase-admin");
    const { getAuth } = await import("firebase-admin/auth");
    initializeAdminApp();

    const auth = getAuth();
    const deletedUids: string[] = [];

    if (targetUids.length === 1) {
      await auth.deleteUser(targetUids[0]);
      deletedUids.push(targetUids[0]);
    } else {
      const result = await auth.deleteUsers(targetUids);
      const failedIndexes = new Set(result.errors.map((error) => error.index));
      targetUids.forEach((targetUid, index) => {
        if (!failedIndexes.has(index)) deletedUids.push(targetUid);
      });
      if (result.failureCount > 0) {
        console.error("bulk delete-user failures:", result.errors);
      }
    }

    // Remove their stored chats, projects, avatar and plan record too.
    await Promise.all(deletedUids.map((u) => deleteUserData(u)));

    // Also remove from Supabase
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (deletedUids.length > 0 && supabaseUrl && supabaseKey && !supabaseUrl.includes("your_")) {
      const { createClient } = await import("@supabase/supabase-js");
      const db = createClient(supabaseUrl, supabaseKey);
      await db.from("users").delete().in("clerk_id", deletedUids);
    }

    return Response.json({ ok: true, deletedUids, requested: targetUids.length });
  } catch (err) {
    console.error("delete-user error:", err);
    return Response.json({ error: "Failed to delete user" }, { status: 500 });
  }
}
