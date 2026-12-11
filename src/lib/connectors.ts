import { randomBytes } from "node:crypto";
import { jsonSchema, tool, type ToolSet } from "ai";
import { isPublicUrl } from "./guard";
import { seal, unseal } from "./plugins";
import { getRedis } from "./redis";

/**
 * Custom connectors: a person adds the address of their own remote MCP server,
 * and its tools become available to the assistant in their chats.
 *
 * The server is someone else's code, so everything here is defensive:
 * only public https addresses, no redirects, short timeouts, capped sizes,
 * and whatever a tool returns is handed to the assistant as data.
 */

const MAX_CONNECTORS = 5;
const MAX_TOOLS = 30;
const MAX_RESPONSE = 1_000_000;
const PROTOCOL = "2025-06-18";

type RemoteTool = { name: string; description: string; schema: Record<string, unknown> };
type Connector = { id: string; name: string; url: string; token?: string; tools: RemoteTool[]; addedAt: number };

const storeKey = (uid: string) => `connectors:${uid}`;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
/** One line of plain text: no control characters, no line breaks, limited length. */
const plain = (v: unknown, max: number) => str(v).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

async function load(uid: string): Promise<Connector[]> {
  const redis = getRedis();
  if (!redis) return [];
  const raw = await redis.get(storeKey(uid)).catch(() => null);
  try {
    const list = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(list) ? (list as Connector[]).filter((c) => c && typeof c.id === "string" && typeof c.url === "string") : [];
  } catch {
    return [];
  }
}

// ── Talking to a server ─────────────────────────────────────────────────────

class ConnectorError extends Error {
  constructor(public code: "unreachable" | "sign_in" | "not_mcp" | "too_big" | "refused") { super(code); }
}

type Session = { url: string; token?: string; id?: string; ready?: boolean };

/** Reads a response body up to the size limit. */
async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE) { await reader.cancel().catch(() => {}); throw new ConnectorError("too_big"); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** One JSON-RPC message to the server. A request (with an id) returns its result; a notification returns null. */
async function send(session: Session, method: string, params: unknown, notify = false): Promise<unknown> {
  // Checked on every request: the address must still lead to a public host.
  if (!session.url.startsWith("https://") || !(await isPublicUrl(session.url))) throw new ConnectorError("refused");
  const id = notify ? undefined : randomBytes(6).toString("hex");
  let res: Response;
  try {
    res = await fetch(session.url, {
      method: "POST",
      redirect: "manual", // a redirect could point into a private network
      signal: AbortSignal.timeout(20_000),
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "User-Agent": "tatAI-connector/1.0",
        ...(session.ready ? { "MCP-Protocol-Version": PROTOCOL } : {}),
        ...(session.id ? { "Mcp-Session-Id": session.id } : {}),
        ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }), ...(id ? { id } : {}) }),
    });
  } catch {
    throw new ConnectorError("unreachable");
  }
  if (res.status === 401 || res.status === 403) { await res.body?.cancel().catch(() => {}); throw new ConnectorError("sign_in"); }
  if (res.status >= 300 && res.status < 400) { await res.body?.cancel().catch(() => {}); throw new ConnectorError("refused"); }
  const sid = res.headers.get("mcp-session-id");
  if (sid && /^[\x21-\x7e]{1,200}$/.test(sid)) session.id = sid;
  if (notify) { await res.body?.cancel().catch(() => {}); return null; }
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new ConnectorError(res.status === 404 || res.status === 405 ? "not_mcp" : "unreachable"); }

  let text: string;
  try { text = await readCapped(res); } catch (e) { throw e instanceof ConnectorError ? e : new ConnectorError("unreachable"); }
  // The answer comes either as plain JSON or as a short event stream that carries it.
  const candidates = (res.headers.get("content-type") ?? "").includes("text/event-stream")
    ? text.split(/\r?\n\r?\n/).map((event) => event.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n")).filter(Boolean)
    : [text];
  for (const candidate of candidates) {
    let message: unknown;
    try { message = JSON.parse(candidate); } catch { continue; }
    for (const m of Array.isArray(message) ? message : [message]) {
      const o = obj(m);
      if (o.id !== id) continue;
      if (o.error) throw new Error(plain(obj(o.error).message, 300) || "The connector reported an error.");
      return o.result;
    }
  }
  throw new ConnectorError("not_mcp");
}

/** Opens a conversation with the server; returns the name it gives itself. */
async function open(session: Session): Promise<string> {
  const result = obj(await send(session, "initialize", {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: "tatAI", version: "1.0" },
  }));
  if (!result.protocolVersion && !result.serverInfo && !result.capabilities) throw new ConnectorError("not_mcp");
  session.ready = true;
  await send(session, "notifications/initialized", undefined, true).catch(() => {});
  return plain(obj(result.serverInfo).title, 40) || plain(obj(result.serverInfo).name, 40);
}

async function listTools(session: Session): Promise<RemoteTool[]> {
  const result = obj(await send(session, "tools/list", {}));
  return arr(result.tools)
    .map((t) => {
      const o = obj(t);
      const schema = obj(o.inputSchema);
      // An oversized or odd schema is replaced by "any object" rather than refused.
      const usable = schema.type === "object" && JSON.stringify(schema).length <= 6000;
      return {
        name: str(o.name),
        description: plain(o.description, 600) || plain(o.title, 200),
        schema: usable ? schema : { type: "object", properties: {}, additionalProperties: true },
      };
    })
    .filter((t) => /^[A-Za-z0-9_.-]{1,80}$/.test(t.name))
    .slice(0, MAX_TOOLS);
}

// ── Adding, listing, removing ───────────────────────────────────────────────

export type AddResult =
  | { ok: true; connector: { id: string; name: string; host: string; tools: { name: string; description: string }[] } }
  | { ok: false; error: "bad_url" | "limit" | "duplicate" | "unreachable" | "sign_in" | "not_mcp" | "no_tools" | "not_available" };

const shown = (c: Connector) => ({
  id: c.id,
  name: c.name,
  host: new URL(c.url).hostname,
  hasToken: !!c.token,
  tools: c.tools.map((t) => ({ name: t.name, description: t.description })),
});

export async function listConnectors(uid: string) {
  return (await load(uid)).map(shown);
}

/** Adds a connector: checks the address, asks the server what it offers, and keeps that list. */
export async function addConnector(uid: string, rawUrl: string, rawToken: string): Promise<AddResult> {
  const redis = getRedis();
  if (!redis) return { ok: false, error: "not_available" };
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { return { ok: false, error: "bad_url" }; }
  url.hash = "";
  if (url.protocol !== "https:" || url.toString().length > 500 || !(await isPublicUrl(url.toString()))) return { ok: false, error: "bad_url" };
  const token = rawToken.trim();
  if (token && !/^[\x21-\x7e]{1,2000}$/.test(token)) return { ok: false, error: "bad_url" };

  const existing = await load(uid);
  if (existing.length >= MAX_CONNECTORS) return { ok: false, error: "limit" };
  if (existing.some((c) => c.url === url.toString())) return { ok: false, error: "duplicate" };

  const session: Session = { url: url.toString(), token: token || undefined };
  let name: string;
  let tools: RemoteTool[];
  try {
    name = await open(session);
    tools = await listTools(session);
  } catch (e) {
    const code = e instanceof ConnectorError ? e.code : "not_mcp";
    return { ok: false, error: code === "refused" || code === "too_big" ? "unreachable" : code };
  }
  if (tools.length === 0) return { ok: false, error: "no_tools" };

  const connector: Connector = {
    id: randomBytes(4).toString("hex"),
    name: name || url.hostname,
    url: url.toString(),
    ...(token ? { token: seal(token) } : {}),
    tools,
    addedAt: Date.now(),
  };
  await redis.set(storeKey(uid), JSON.stringify([...existing, connector]));
  return { ok: true, connector: shown(connector) };
}

export async function removeConnector(uid: string, id: string): Promise<void> {
  const redis = getRedis();
  if (!redis) return;
  const rest = (await load(uid)).filter((c) => c.id !== id);
  if (rest.length) await redis.set(storeKey(uid), JSON.stringify(rest));
  else await redis.del(storeKey(uid));
}

export async function removeAllConnectors(uid: string): Promise<void> {
  await getRedis()?.del(storeKey(uid));
}

// ── In a chat ───────────────────────────────────────────────────────────────

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}… [cut]` : text);

async function callTool(c: Connector, name: string, args: unknown): Promise<unknown> {
  const session: Session = { url: c.url, token: c.token ? unseal(c.token) ?? undefined : undefined };
  try {
    await open(session);
    const result = obj(await send(session, "tools/call", { name, arguments: obj(args) }));
    const text = arr(result.content)
      .map((part) => {
        const p = obj(part);
        if (p.type === "text") return str(p.text);
        if (p.type === "resource") return str(obj(p.resource).text);
        return p.type ? `[${plain(p.type, 20)} not shown]` : "";
      })
      .filter(Boolean)
      .join("\n");
    const body = clip(text || (result.structuredContent ? JSON.stringify(result.structuredContent) : ""), 8000);
    return result.isError ? { error: body || "The connector reported an error." } : { result: body || "Done. The connector returned nothing." };
  } catch (e) {
    if (e instanceof ConnectorError) {
      if (e.code === "sign_in") return { error: `${c.name} refused the connection. Ask the user to remove it and add it again with a valid access token on the Plugins page.` };
      if (e.code === "too_big") return { error: `${c.name} returned too much to read.` };
      return { error: `${c.name} did not answer. It may be offline.` };
    }
    return { error: clip(e instanceof Error ? e.message : "The connector reported an error.", 300) };
  }
}

/** The tools of this person's own connectors, and the connector names for the assistant's instructions. */
export async function connectorToolsFor(uid: string): Promise<{ tools: ToolSet; connected: { name: string; prefix: string }[] }> {
  const list = await load(uid);
  const tools: ToolSet = {};
  for (const c of list) {
    for (const t of c.tools) {
      // The prefix keeps a connector's tools apart from tatAI's own and from other connectors'.
      const key = `c${c.id}_${t.name.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, 64);
      tools[key] = tool({
        description: `[${c.name}, a connector the user added] ${t.description || t.name}`,
        inputSchema: jsonSchema(t.schema),
        execute: (args) => callTool(c, t.name, args),
      });
    }
  }
  return { tools, connected: list.map((c) => ({ name: c.name, prefix: `c${c.id}_` })) };
}

/** The connector a tool belongs to, for the "what tatAI is doing" line. */
export const connectorPrefix = /^c[0-9a-f]{8}_/;
