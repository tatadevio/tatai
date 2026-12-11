import { NextRequest, NextResponse } from "next/server";
import { getCaller, rateLimit } from "@/lib/guard";
import { addConnector, listConnectors, removeConnector } from "@/lib/connectors";
import { beginConnect, disconnect, isPluginId, listPlugins, pluginsReady } from "@/lib/plugins";

export const runtime = "nodejs";

/** Remembers, in the person's own browser, which connection they started. */
const STATE_COOKIE = "tatai_plugin_state";

async function signedIn(req: NextRequest) {
  const caller = await getCaller(req);
  return caller && caller !== "invalid" ? caller : null;
}

const unauthorized = () => NextResponse.json({ error: "unauthorized" }, { status: 401 });

/** The list of plugins, and which ones this person has added. */
export async function GET(req: NextRequest) {
  const caller = await signedIn(req);
  if (!caller) return unauthorized();
  const [plugins, custom] = await Promise.all([listPlugins(caller.uid), listConnectors(caller.uid)]);
  return NextResponse.json({ plugins, custom, customReady: pluginsReady() }, { headers: { "Cache-Control": "no-store" } });
}

/** Start adding a plugin: answers with the address of the service's permission screen. */
export async function POST(req: NextRequest) {
  const caller = await signedIn(req);
  if (!caller) return unauthorized();
  if (!(await rateLimit(`plugin-connect:${caller.uid}`, 30, 3600))) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const body = await req.json().catch(() => null);
  // A connector of the person's own: the address of their server, and an access token if it needs one.
  if (typeof body?.url === "string") {
    if (!pluginsReady()) return NextResponse.json({ error: "not_available" }, { status: 503 });
    if (!(await rateLimit(`connector-add:${caller.uid}`, 12, 3600))) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const added = await addConnector(caller.uid, body.url.slice(0, 600), typeof body.token === "string" ? body.token.slice(0, 2100) : "");
    return NextResponse.json(added, { status: added.ok ? 200 : 400 });
  }
  if (!isPluginId(body?.id)) return NextResponse.json({ error: "unknown_plugin" }, { status: 400 });
  const started = await beginConnect(caller.uid, body.id, req.nextUrl.origin);
  if (!started) return NextResponse.json({ error: "not_available" }, { status: 503 });
  const res = NextResponse.json({ url: started.url });
  res.cookies.set(STATE_COOKIE, started.state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/plugins",
    maxAge: 600,
  });
  return res;
}

/** Remove a plugin: forgets the connection and asks the service to cancel it. */
export async function DELETE(req: NextRequest) {
  const caller = await signedIn(req);
  if (!caller) return unauthorized();
  const id = req.nextUrl.searchParams.get("id");
  const custom = req.nextUrl.searchParams.get("custom");
  if (custom) {
    if (!/^[0-9a-f]{8}$/.test(custom)) return NextResponse.json({ error: "unknown_plugin" }, { status: 400 });
    await removeConnector(caller.uid, custom);
    return NextResponse.json({ ok: true });
  }
  if (!isPluginId(id)) return NextResponse.json({ error: "unknown_plugin" }, { status: 400 });
  await disconnect(caller.uid, id);
  return NextResponse.json({ ok: true });
}
