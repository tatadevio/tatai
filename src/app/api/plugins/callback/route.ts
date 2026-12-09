import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/lib/guard";
import { finishConnect } from "@/lib/plugins";

export const runtime = "nodejs";

const STATE_COOKIE = "tatai_plugin_state";

/**
 * Where a service sends the person back after its permission screen.
 * The connection is finished only in the browser that started it: the state in
 * the address must match the one kept in that browser's cookie, so a link made
 * by someone else cannot attach another person's account.
 */
export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const back = (result: string) => {
    const res = NextResponse.redirect(`${origin}/plugins?${result}`);
    res.cookies.set(STATE_COOKIE, "", { path: "/api/plugins", maxAge: 0 });
    return res;
  };

  const state = req.nextUrl.searchParams.get("state") ?? "";
  const code = req.nextUrl.searchParams.get("code") ?? "";
  const expected = req.cookies.get(STATE_COOKIE)?.value ?? "";
  if (req.nextUrl.searchParams.get("error")) return back("failed=declined");
  if (!state || !code || !expected || !safeEqual(state, expected)) return back("failed=expired");

  try {
    const done = await finishConnect(state, code, origin);
    return done ? back(`added=${done.id}`) : back("failed=expired");
  } catch (e) {
    console.error("[plugins] callback error:", e instanceof Error ? e.message : e);
    return back("failed=error");
  }
}
