// Calls to Willder, the shared memory and record, over MCP (JSON-RPC tools/call). Same
// shape as Build & Check: the local board file is the authority for finding state, so every
// call here is best effort and a failure is printed, never fatal.
//
// Environment (values are never printed):
//   WILLDER_TOKEN_TESTER, WILLDER_TOKEN_REPRODUCER  one token per role; else WILLDER_TOKEN.
//                                                    With no token, nothing is sent.
//   WILLDER_URL   the Willder origin (default https://willder.ai); https, or http on localhost
//   WILLDER_FAKE  a file path: every call is answered from that local file instead, and
//                 nothing leaves the machine (willder-fake.mjs); no token is read, the agent
//                 is fake-<role>
import { isAbsolute, resolve } from "node:path";
import { fakeFetch } from "./willder-fake.mjs";
import { redactForExport } from "./secrets.mjs";

const DEFAULT_ORIGIN = "https://willder.ai";
const TIMEOUT_MS = 15000;

/** The MCP endpoint of an https origin, or of http on localhost; undefined for anything else. */
function endpointOf(origin = DEFAULT_ORIGIN) {
  let url;
  try { url = new URL(origin); } catch { return undefined; }
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) return undefined;
  return new URL("/api/mcp", url.origin).href;
}

/** How this role reaches Willder, or why it cannot. */
export function connection(role, env = process.env, cwd = process.cwd()) {
  if (env.WILLDER_FAKE) {
    const file = isAbsolute(env.WILLDER_FAKE) ? env.WILLDER_FAKE : resolve(cwd, env.WILLDER_FAKE);
    return { fetchImpl: fakeFetch(file), url: "http://localhost/api/mcp", token: `fake-${role}` };
  }
  const token = env[`WILLDER_TOKEN_${role.toUpperCase()}`] || env.WILLDER_TOKEN || "";
  if (!token) return { unavailable: `no token (set WILLDER_TOKEN_${role.toUpperCase()} or WILLDER_TOKEN); the local board stands` };
  const url = endpointOf(env.WILLDER_URL || DEFAULT_ORIGIN);
  if (!url) return { unavailable: "WILLDER_URL must be an https:// origin, or http://localhost" };
  return { fetchImpl: fetch, url, token };
}

/** Call one Willder tool. Never throws: a failure comes back as ok: false with the reason. */
async function call(role, tool, args, { env = process.env, cwd = process.cwd() } = {}) {
  const conn = connection(role, env, cwd);
  if ("unavailable" in conn) return { ok: false, off: true, text: conn.unavailable };
  // The last stop before the network: every text argument is redacted (keys and tokens, e-mail
  // addresses, phone numbers, street addresses), whatever put it there.
  args = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "string" ? redactForExport(v, env) : v]));
  try {
    const res = await conn.fetchImpl(conn.url, {
      method: "POST",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: `Bearer ${conn.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    });
    if (res.status === 401) return { ok: false, text: "the token is invalid, expired or revoked" };
    const raw = await res.text();
    const lines = raw.startsWith("event:") || raw.startsWith("data:") ? raw.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()) : [raw];
    let body;
    for (const line of lines) {
      try { const j = JSON.parse(line); if (j && typeof j === "object" && ("result" in j || "error" in j)) body = j; } catch {}
    }
    if (!body) return { ok: false, text: `no answer from Willder (HTTP ${res.status})` };
    const text = (body.result?.content ?? []).map(c => c.text ?? "").join("\n") || body.error?.message || "";
    return { ok: res.ok && !body.error && !body.result?.isError, text };
  } catch (e) {
    return { ok: false, text: `Willder unreachable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** s cut to n characters, with an ellipsis when cut. */
export const short = (s, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Record one fact. Each event has its own name, so events never contradict each other. */
export async function recordEvent(role, name, content, opts) {
  const r = await call(role, "memory_ingest", { name, content }, opts);
  return { ...r, line: r.ok ? `willder: recorded "${name}"` : `willder: not recorded (${short(r.text)}); the board row stands` };
}

/** What changed since this role's last read, then the recent findings and hand-offs. */
export async function readForRun(role, opts) {
  const changes = await call(role, "memory_changes", { limit: 20 }, opts);
  const facts = await call(role, "memory_query", { query: `test-report findings, occurrences and hand-offs for the ${role}`, limit: 10 }, opts);
  return { changes, facts };
}
