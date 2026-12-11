import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { getRedis } from "./redis";

/**
 * Plugins: a person connects their own account at another service, and the
 * assistant can then read from it while answering. Each plugin is an OAuth
 * connection plus a few read-only tools.
 *
 * A plugin is offered only once its app credentials are configured:
 *   PLUGIN_GMAIL_CLIENT_ID / PLUGIN_GMAIL_CLIENT_SECRET
 *   PLUGIN_VERCEL_CLIENT_ID / PLUGIN_VERCEL_CLIENT_SECRET
 *   PLUGIN_FIGMA_CLIENT_ID / PLUGIN_FIGMA_CLIENT_SECRET
 */

export type PluginId = "gmail" | "vercel" | "figma";

type Provider = {
  id: PluginId;
  name: string;
  /** One line under the name in the list. */
  summary: string;
  /** What the assistant is allowed to do, shown before connecting. */
  can: string[];
  env: string;
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  /** Extra query parameters for the authorize request. */
  extra?: Record<string, string>;
  pkce: boolean;
  /** How the app proves itself at the token endpoint. */
  clientAuth: "body" | "basic";
  /** Who the connected account is, for display. */
  account: (accessToken: string) => Promise<string>;
  revoke?: (accessToken: string, client: { id: string; secret: string }) => Promise<void>;
};

async function getJson(url: string, accessToken: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: unknown }> {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json", ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  let data: unknown = null;
  try { data = await res.json(); } catch { /* empty or not JSON */ }
  return { ok: res.ok, status: res.status, data };
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const PROVIDERS: Record<PluginId, Provider> = {
  gmail: {
    id: "gmail",
    name: "Gmail",
    summary: "Find and read your email",
    can: ["Search your inbox", "Read the messages you ask about"],
    env: "GMAIL",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/gmail.readonly",
    extra: { access_type: "offline", prompt: "consent", include_granted_scopes: "false" },
    pkce: true,
    clientAuth: "body",
    account: async (t) => str(obj((await getJson("https://gmail.googleapis.com/gmail/v1/users/me/profile", t)).data).emailAddress),
    revoke: async (t) => {
      await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: t }),
        signal: AbortSignal.timeout(10_000),
      });
    },
  },
  vercel: {
    id: "vercel",
    name: "Vercel",
    summary: "Check your projects and deployments",
    can: ["List your projects", "See recent deployments and whether they succeeded", "Read a deployment's build log"],
    env: "VERCEL",
    authorizeUrl: "https://vercel.com/oauth/authorize",
    tokenUrl: "https://api.vercel.com/login/oauth/token",
    scope: "openid email profile offline_access",
    pkce: true,
    clientAuth: "body",
    account: async (t) => {
      const user = obj(obj((await getJson("https://api.vercel.com/v2/user", t)).data).user);
      return str(user.email) || str(user.username);
    },
    revoke: async (t, client) => {
      await fetch("https://api.vercel.com/login/oauth/token/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: t, client_id: client.id, client_secret: client.secret }),
        signal: AbortSignal.timeout(10_000),
      });
    },
  },
  figma: {
    id: "figma",
    name: "Figma",
    summary: "Read your design files and comments",
    can: ["Read the pages, frames and text of a file you link", "Read the comments on a file"],
    env: "FIGMA",
    authorizeUrl: "https://www.figma.com/oauth",
    tokenUrl: "https://api.figma.com/v1/oauth/token",
    scope: "current_user:read file_content:read file_metadata:read file_comments:read",
    pkce: false,
    clientAuth: "basic",
    account: async (t) => {
      const me = obj((await getJson("https://api.figma.com/v1/me", t)).data);
      return str(me.email) || str(me.handle);
    },
  },
};

export const PLUGIN_IDS = Object.keys(PROVIDERS) as PluginId[];
export const isPluginId = (v: unknown): v is PluginId => typeof v === "string" && v in PROVIDERS;

function clientOf(id: PluginId): { id: string; secret: string } | null {
  const env = PROVIDERS[id].env;
  const clientId = (process.env[`PLUGIN_${env}_CLIENT_ID`] ?? "").trim();
  const secret = (process.env[`PLUGIN_${env}_CLIENT_SECRET`] ?? "").trim();
  return clientId && secret ? { id: clientId, secret } : null;
}

// ── Keeping tokens ──────────────────────────────────────────────────────────
// Tokens are encrypted before they are stored, so the database alone is not
// enough to use anyone's account.

function key(): Buffer | null {
  const secret = (process.env.PLUGINS_SECRET ?? process.env.ADMIN_SECRET ?? "").trim();
  if (secret.length < 16) return null;
  return createHash("sha256").update(`tatai-plugins:${secret}`).digest();
}

export function seal(text: string): string {
  const k = key();
  if (!k) throw new Error("plugins_not_configured");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function unseal(sealed: string): string | null {
  const k = key();
  if (!k) return null;
  try {
    const raw = Buffer.from(sealed, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", k, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

type Stored = { access: string; refresh?: string; expiresAt?: number; account: string; connectedAt: number };

const storeKey = (uid: string, id: PluginId) => `plugin:${uid}:${id}`;

function parse(raw: unknown): Stored | null {
  if (!raw) return null;
  try {
    const v = typeof raw === "string" ? JSON.parse(raw) : raw;
    return v && typeof v.access === "string" ? (v as Stored) : null;
  } catch {
    return null;
  }
}

export function pluginsReady(): boolean {
  return !!getRedis() && !!key();
}

/** What the Plugins page shows: every plugin, whether it can be added, and whether it is. */
export async function listPlugins(uid: string) {
  const redis = getRedis();
  const stored = redis ? await Promise.all(PLUGIN_IDS.map((id) => redis.get(storeKey(uid, id)).then(parse).catch(() => null))) : [];
  return PLUGIN_IDS.map((id, i) => {
    const p = PROVIDERS[id];
    const s = stored[i] ?? null;
    return {
      id,
      name: p.name,
      summary: p.summary,
      can: p.can,
      available: pluginsReady() && !!clientOf(id),
      connected: !!s,
      account: s?.account ?? "",
    };
  });
}

// ── Connecting ──────────────────────────────────────────────────────────────

/** Where the service sends the person back to. Must match what is registered with each service. */
export function redirectUri(requestOrigin: string): string {
  const origin = process.env.NODE_ENV === "production" ? "https://www.tatai.cloud" : requestOrigin;
  return `${origin}/api/plugins/callback`;
}

/** Starts a connection: returns the address to send the person to, and the state to remember in their browser. */
export async function beginConnect(uid: string, id: PluginId, requestOrigin: string): Promise<{ url: string; state: string } | null> {
  const redis = getRedis();
  const client = clientOf(id);
  if (!redis || !client || !key()) return null;
  const p = PROVIDERS[id];
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  await redis.set(`pluginstate:${state}`, JSON.stringify({ uid, id, verifier }), { ex: 600 });
  const params = new URLSearchParams({
    client_id: client.id,
    redirect_uri: redirectUri(requestOrigin),
    response_type: "code",
    scope: p.scope,
    state,
    ...(p.extra ?? {}),
    ...(p.pkce ? { code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" } : {}),
  });
  return { url: `${p.authorizeUrl}?${params.toString()}`, state };
}

async function tokenRequest(id: PluginId, fields: Record<string, string>): Promise<Record<string, unknown> | null> {
  const client = clientOf(id);
  if (!client) return null;
  const p = PROVIDERS[id];
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  const body = new URLSearchParams(fields);
  if (p.clientAuth === "basic") headers.Authorization = `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString("base64")}`;
  else { body.set("client_id", client.id); body.set("client_secret", client.secret); }
  try {
    const res = await fetch(p.tokenUrl, { method: "POST", headers, body, signal: AbortSignal.timeout(20_000) });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || typeof data.access_token !== "string") {
      console.error(`[plugins] ${id} token request failed:`, res.status, obj(data).error ?? "");
      return null;
    }
    return data as Record<string, unknown>;
  } catch (e) {
    console.error(`[plugins] ${id} token request error:`, e instanceof Error ? e.message : e);
    return null;
  }
}

const expiry = (data: Record<string, unknown>) => (typeof data.expires_in === "number" ? Date.now() + data.expires_in * 1000 : undefined);

/** Finishes a connection when the service sends the person back. Returns the plugin that was connected. */
export async function finishConnect(state: string, code: string, requestOrigin: string): Promise<{ id: PluginId } | null> {
  const redis = getRedis();
  if (!redis) return null;
  const pending = await redis.getdel(`pluginstate:${state}`);
  const p = typeof pending === "string" ? (() => { try { return JSON.parse(pending); } catch { return null; } })() : pending;
  const { uid, id, verifier } = obj(p) as { uid?: string; id?: string; verifier?: string };
  if (!uid || !isPluginId(id) || !verifier) return null;
  const data = await tokenRequest(id, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(requestOrigin),
    ...(PROVIDERS[id].pkce ? { code_verifier: verifier } : {}),
  });
  if (!data) return null;
  const access = str(data.access_token);
  const account = await PROVIDERS[id].account(access).catch(() => "");
  const stored: Stored = {
    access: seal(access),
    ...(str(data.refresh_token) ? { refresh: seal(str(data.refresh_token)) } : {}),
    ...(expiry(data) ? { expiresAt: expiry(data) } : {}),
    account,
    connectedAt: Date.now(),
  };
  await redis.set(storeKey(uid, id), JSON.stringify(stored));
  return { id };
}

export async function disconnect(uid: string, id: PluginId): Promise<void> {
  const redis = getRedis();
  if (!redis) return;
  const stored = parse(await redis.get(storeKey(uid, id)).catch(() => null));
  await redis.del(storeKey(uid, id));
  const access = stored ? unseal(stored.access) : null;
  const client = clientOf(id);
  if (access && client) await PROVIDERS[id].revoke?.(access, client).catch(() => {});
}

/** A usable access token for this person's connection, refreshed when it has run out. */
async function accessToken(uid: string, id: PluginId): Promise<string | null> {
  const redis = getRedis();
  if (!redis) return null;
  const stored = parse(await redis.get(storeKey(uid, id)).catch(() => null));
  if (!stored) return null;
  const fresh = !stored.expiresAt || stored.expiresAt - Date.now() > 60_000;
  if (fresh) return unseal(stored.access);
  const refresh = stored.refresh ? unseal(stored.refresh) : null;
  if (!refresh) return null;
  const data = await tokenRequest(id, { grant_type: "refresh_token", refresh_token: refresh });
  if (!data) return null;
  const next: Stored = {
    ...stored,
    access: seal(str(data.access_token)),
    // Some services hand out a new refresh token each time; keep the old one otherwise.
    ...(str(data.refresh_token) ? { refresh: seal(str(data.refresh_token)) } : {}),
    expiresAt: expiry(data),
  };
  await redis.set(storeKey(uid, id), JSON.stringify(next));
  return str(data.access_token);
}

// ── What the assistant can do with a connection ─────────────────────────────

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}… [cut]` : text);

/** Runs one request for a tool and turns every failure into a short message the assistant can relay. */
async function call(uid: string, id: PluginId, url: string): Promise<{ data: unknown } | { error: string }> {
  const token = await accessToken(uid, id);
  const name = PROVIDERS[id].name;
  if (!token) return { error: `The ${name} connection has expired. Ask the user to remove and add ${name} again on the Plugins page.` };
  try {
    const res = await getJson(url, token);
    if (res.status === 401) return { error: `${name} refused the connection. Ask the user to remove and add ${name} again on the Plugins page.` };
    if (res.status === 403) return { error: `${name} did not allow this. The connection may not have permission for it.` };
    if (res.status === 404) return { error: `${name} could not find that item. Check the link or id.` };
    if (res.status === 429) return { error: `${name} is limiting requests right now. Try again in a minute.` };
    if (!res.ok) return { error: `${name} returned an error (${res.status}).` };
    return { data: res.data };
  } catch {
    return { error: `${name} did not answer in time.` };
  }
}

const header = (headers: unknown, name: string) =>
  str(obj(arr(headers).find((h) => str(obj(h).name).toLowerCase() === name)).value);

/** The readable text of an email: the plain part if there is one, otherwise the HTML with its tags removed. */
function mailText(payload: unknown): string {
  const plain: string[] = [];
  const html: string[] = [];
  const walk = (part: unknown) => {
    const p = obj(part);
    const data = str(obj(p.body).data);
    if (data) {
      const text = Buffer.from(data, "base64url").toString("utf8");
      if (p.mimeType === "text/plain") plain.push(text);
      else if (p.mimeType === "text/html") html.push(text);
    }
    arr(p.parts).forEach(walk);
  };
  walk(payload);
  if (plain.length) return plain.join("\n").trim();
  return html.join("\n").replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s{2,}/g, " ").trim();
}

function gmailTools(uid: string): ToolSet {
  const api = "https://gmail.googleapis.com/gmail/v1/users/me";
  return {
    gmail_search: tool({
      description: "Search the user's Gmail. Returns sender, subject, date and a short preview for each match. Use Gmail search syntax, for example: from:anna newer_than:7d, is:unread, subject:invoice.",
      inputSchema: z.object({
        query: z.string().describe("Gmail search query. Empty for the newest messages."),
        max: z.number().int().min(1).max(10).default(5),
      }),
      execute: async ({ query, max }) => {
        const list = await call(uid, "gmail", `${api}/messages?maxResults=${max}&q=${encodeURIComponent(query)}`);
        if ("error" in list) return list;
        const ids = arr(obj(list.data).messages).map((m) => str(obj(m).id)).filter(Boolean);
        const messages = await Promise.all(ids.map(async (id) => {
          const one = await call(uid, "gmail", `${api}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
          if ("error" in one) return { id, error: one.error };
          const m = obj(one.data);
          const headers = obj(m.payload).headers;
          return { id, from: header(headers, "from"), subject: header(headers, "subject"), date: header(headers, "date"), preview: clip(str(m.snippet), 200), unread: arr(m.labelIds).includes("UNREAD") };
        }));
        return { count: messages.length, messages };
      },
    }),
    gmail_read: tool({
      description: "Read one email in full, by the id returned from gmail_search.",
      inputSchema: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{6,40}$/) }),
      execute: async ({ id }) => {
        const one = await call(uid, "gmail", `${api}/messages/${id}?format=full`);
        if ("error" in one) return one;
        const m = obj(one.data);
        const headers = obj(m.payload).headers;
        return { from: header(headers, "from"), to: header(headers, "to"), subject: header(headers, "subject"), date: header(headers, "date"), text: clip(mailText(m.payload), 8000) };
      },
    }),
  };
}

const team = (teamId?: string) => (teamId ? `&teamId=${encodeURIComponent(teamId)}` : "");
const vercelId = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/);

function vercelTools(uid: string): ToolSet {
  const api = "https://api.vercel.com";
  return {
    vercel_teams: tool({
      description: "List the Vercel teams the user belongs to. Use a team's id as teamId in the other Vercel tools to look inside that team.",
      inputSchema: z.object({}),
      execute: async () => {
        const res = await call(uid, "vercel", `${api}/v2/teams?limit=20`);
        if ("error" in res) return res;
        return { teams: arr(obj(res.data).teams).map((t) => ({ id: str(obj(t).id), name: str(obj(t).name), slug: str(obj(t).slug) })) };
      },
    }),
    vercel_projects: tool({
      description: "List the user's Vercel projects with their framework and latest production address.",
      inputSchema: z.object({ teamId: vercelId.optional() }),
      execute: async ({ teamId }) => {
        const res = await call(uid, "vercel", `${api}/v9/projects?limit=30${team(teamId)}`);
        if ("error" in res) return res;
        return {
          projects: arr(obj(res.data).projects).map((p) => {
            const o = obj(p);
            const production = obj(obj(o.targets).production);
            return { id: str(o.id), name: str(o.name), framework: str(o.framework), production: str(arr(production.alias)[0]) || str(production.url), updatedAt: typeof o.updatedAt === "number" ? new Date(o.updatedAt).toISOString() : "" };
          }),
        };
      },
    }),
    vercel_deployments: tool({
      description: "List recent Vercel deployments, newest first, with state (READY, ERROR, BUILDING, CANCELED), target and commit message. Optionally for one project.",
      inputSchema: z.object({ projectId: vercelId.optional(), teamId: vercelId.optional(), max: z.number().int().min(1).max(20).default(8) }),
      execute: async ({ projectId, teamId, max }) => {
        const res = await call(uid, "vercel", `${api}/v6/deployments?limit=${max}${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ""}${team(teamId)}`);
        if ("error" in res) return res;
        return {
          deployments: arr(obj(res.data).deployments).map((d) => {
            const o = obj(d);
            return { id: str(o.uid), project: str(o.name), url: str(o.url), state: str(o.state) || str(o.readyState), target: str(o.target) || "preview", created: typeof o.created === "number" ? new Date(o.created).toISOString() : "", commit: clip(str(obj(o.meta).githubCommitMessage), 160) };
          }),
        };
      },
    }),
    vercel_deployment_log: tool({
      description: "Read the build log of one Vercel deployment, by its id from vercel_deployments. Use it to explain why a deployment failed.",
      inputSchema: z.object({ deploymentId: vercelId, teamId: vercelId.optional() }),
      execute: async ({ deploymentId, teamId }) => {
        const res = await call(uid, "vercel", `${api}/v3/deployments/${encodeURIComponent(deploymentId)}/events?builds=1&limit=400${team(teamId)}`);
        if ("error" in res) return res;
        const lines = arr(res.data).map((e) => str(obj(e).text) || str(obj(obj(e).payload).text)).filter(Boolean);
        // The end of a log is where a failure is explained.
        return { lines: lines.length, log: lines.join("\n").slice(-7000) };
      },
    }),
  };
}

/** The file key from a Figma link, or the key itself. */
function figmaKey(file: string): string | null {
  const fromUrl = file.match(/figma\.com\/(?:file|design|proto|board)\/([A-Za-z0-9]{10,60})/)?.[1];
  if (fromUrl) return fromUrl;
  return /^[A-Za-z0-9]{10,60}$/.test(file.trim()) ? file.trim() : null;
}

/** A design tree as indented lines: type, name, and the words in text layers. */
function outline(node: unknown, depth: number, out: string[], budget: { left: number }) {
  if (budget.left <= 0) return;
  const n = obj(node);
  const text = n.type === "TEXT" ? ` "${clip(str(n.characters).replace(/\s+/g, " "), 120)}"` : "";
  const line = `${"  ".repeat(depth)}${str(n.type)} ${str(n.name)}${text} [${str(n.id)}]`;
  budget.left -= line.length + 1;
  out.push(line);
  arr(n.children).forEach((c) => outline(c, depth + 1, out, budget));
}

function figmaTools(uid: string): ToolSet {
  const api = "https://api.figma.com/v1";
  const fileInput = z.string().describe("A Figma file link, or its file key");
  const badFile = { error: "That does not look like a Figma file link. Ask the user for the link to the file." };
  return {
    figma_file: tool({
      description: "Read a Figma file the user links: its name, pages and the top-level frames on each page.",
      inputSchema: z.object({ file: fileInput }),
      execute: async ({ file }) => {
        const k = figmaKey(file);
        if (!k) return badFile;
        const res = await call(uid, "figma", `${api}/files/${k}?depth=2`);
        if ("error" in res) return res;
        const d = obj(res.data);
        return {
          name: str(d.name),
          lastModified: str(d.lastModified),
          pages: arr(obj(d.document).children).map((page) => ({
            id: str(obj(page).id),
            name: str(obj(page).name),
            frames: arr(obj(page).children).slice(0, 60).map((f) => ({ id: str(obj(f).id), name: str(obj(f).name), type: str(obj(f).type) })),
          })),
        };
      },
    }),
    figma_node: tool({
      description: "Read one frame or layer of a Figma file in detail: its layers and the text in them. Use an id from figma_file, or the node-id from a Figma link.",
      inputSchema: z.object({ file: fileInput, nodeId: z.string().regex(/^[0-9A-Za-z:;-]{1,60}$/) }),
      execute: async ({ file, nodeId }) => {
        const k = figmaKey(file);
        if (!k) return badFile;
        const id = nodeId.replace(/-/g, ":");
        const res = await call(uid, "figma", `${api}/files/${k}/nodes?ids=${encodeURIComponent(id)}&depth=6`);
        if ("error" in res) return res;
        const node = obj(obj(obj(res.data).nodes)[id]).document;
        if (!node) return { error: "Figma could not find that frame in the file." };
        const lines: string[] = [];
        outline(node, 0, lines, { left: 7000 });
        return { layers: lines.join("\n") };
      },
    }),
    figma_comments: tool({
      description: "Read the comments on a Figma file the user links, newest first.",
      inputSchema: z.object({ file: fileInput }),
      execute: async ({ file }) => {
        const k = figmaKey(file);
        if (!k) return badFile;
        const res = await call(uid, "figma", `${api}/files/${k}/comments`);
        if ("error" in res) return res;
        const comments = arr(obj(res.data).comments)
          .map((c) => {
            const o = obj(c);
            return { from: str(obj(o.user).handle), at: str(o.created_at), resolved: !!o.resolved_at, text: clip(str(o.message), 500) };
          })
          .sort((a, b) => b.at.localeCompare(a.at))
          .slice(0, 40);
        return { count: comments.length, comments };
      },
    }),
  };
}

const TOOLS: Record<PluginId, (uid: string) => ToolSet> = { gmail: gmailTools, vercel: vercelTools, figma: figmaTools };

/** The tools for the plugins this person has connected, and the names of those plugins. */
export async function pluginToolsFor(uid: string): Promise<{ tools: ToolSet; connected: string[] }> {
  const redis = getRedis();
  if (!redis || !key()) return { tools: {}, connected: [] };
  const stored = await Promise.all(PLUGIN_IDS.map((id) => redis.exists(storeKey(uid, id)).catch(() => 0)));
  const ids = PLUGIN_IDS.filter((id, i) => stored[i] && clientOf(id));
  return {
    tools: Object.assign({}, ...ids.map((id) => TOOLS[id](uid))) as ToolSet,
    connected: ids.map((id) => PROVIDERS[id].name),
  };
}
