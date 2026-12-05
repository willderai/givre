// A local stand-in for Willder, for trying the loop with no account and no network.
// willder.mjs uses it when WILLDER_FAKE names a file: every call is answered from that JSON
// file and logged in it, and nothing leaves the machine. Build & Check's fake, cut to the tools used here.
//
// It answers the three tools this system calls, in the shape the real endpoint uses (a
// JSON-RPC result whose text the client reads): memory_ingest, memory_changes (what other
// agents wrote since this agent's last read) and memory_query (the newest facts). Any other
// tool gets a JSON-RPC error.
// The agent is whoever the bearer token names. It is not Willder: no access rules, scopes or
// history, only enough to follow one finding through the loop.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const empty = () => ({ calls: [], facts: [], cursors: {} });

function load(file) {
  if (!existsSync(file)) return empty();
  try {
    return { ...empty(), ...JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    return empty();
  }
}

/** The answer to one tool call, given the state, which it updates; undefined for a tool it does not answer. */
export function answer(state, agent, tool, args = {}, now = new Date()) {
  state.calls.push({ at: now.toISOString(), agent, tool, args });
  if (tool === "memory_ingest") {
    const seq = state.facts.length + 1;
    state.facts.push({ seq, agent, name: args.name, content: args.content });
    return `Stored. Version: v${seq}`;
  }
  if (tool === "memory_changes") {
    const since = state.cursors[agent] ?? 0;
    const news = state.facts.filter((f) => f.seq > since && f.agent !== agent).slice(0, args.limit ?? 20);
    state.cursors[agent] = state.facts.length;
    return news.length ? news.map((f) => `• ${f.content} (from ${f.agent})`).join("\n") : "No changes since your last call.";
  }
  if (tool === "memory_query") {
    const newest = state.facts.slice(-(args.limit ?? 10));
    return newest.length ? newest.map((f) => `• ${f.content}`).join("\n") : "No facts found.";
  }
  return undefined;
}

/** A fetch that answers JSON-RPC tool calls from `file`, the way the Willder endpoint would. */
export function fakeFetch(file) {
  return async (_url, init) => {
    const agent = String(init?.headers?.authorization ?? "").replace(/^Bearer /, "") || "anonymous";
    const { id, params } = JSON.parse(String(init?.body ?? "{}"));
    const state = load(file);
    const text = answer(state, agent, params?.name, params?.arguments);
    writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
    const body = text === undefined ? { jsonrpc: "2.0", id, error: { code: -32601, message: `the fake does not answer ${params?.name}` } } : { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
}
