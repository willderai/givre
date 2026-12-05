#!/usr/bin/env node
// browse.mjs: the only tool an agent tester gets. Drives one persistent guarded
// headless Chromium (a small daemon on 127.0.0.1) and logs every action.
//
//   BROWSE_RUN_DIR=<run-dir> node bin/browse.mjs <command> [args...]
//
// The config comes from TEST_REPORT_CONFIG, which run-role.mjs sets before the
// session starts; the guard hook refuses commands that set environment variables,
// so a role cannot point the browser at another config or widen the allow-list.
//
// Commands: goto <url or /path> | text [chunk] | links | click <text or selector> |
//   fill <field label> <value> | escape | screenshot <name> | back |
//   note <kind> <text> | done
//
// Every reply is printed on stdout. Exit 0 when the action ran, 2 when a guard refused it, 64 for
// an unknown command or a missing argument, 1 for any other error.
import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.mjs";
import { EX_USAGE } from "../src/cli-config.mjs";
import { openBrowser } from "../src/browser.mjs";

const SELF = fileURLToPath(import.meta.url);
const ACTION_TIMEOUT_MS = 20000;
const IDLE_EXIT_MS = 20 * 60 * 1000;

function runDir() {
  const d = process.env.BROWSE_RUN_DIR;
  if (!d) { console.error("browse: set BROWSE_RUN_DIR to the run directory"); process.exit(1); }
  return path.resolve(d);
}

function readState(dir) {
  try { return JSON.parse(readFileSync(path.join(dir, "browser.json"), "utf8")); } catch { return null; }
}

function post(state, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({ ...body, token: state.token });
    const req = httpRequest({ host: "127.0.0.1", port: state.port, path: "/cmd", method: "POST", agent: false,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data) },
      timeout: ACTION_TIMEOUT_MS + 15000 }, res => {
      let buf = ""; res.on("data", c => (buf += c)); res.on("end", () => {
        try { resolve(JSON.parse(buf)); } catch { reject(new Error("bad reply")); }
      });
    });
    req.on("error", reject); req.on("timeout", () => req.destroy(new Error("timeout")));
    req.end(data);
  });
}

async function ensureDaemon(dir) {
  let st = readState(dir);
  if (st) { try { const r = await post(st, { cmd: "__ping", args: [] }); if (r.ok) return st; } catch {} }
  mkdirSync(dir, { recursive: true });
  const log = openSync(path.join(dir, "daemon.log"), "a");
  const child = spawn(process.execPath, [SELF, "__daemon"], { detached: true, stdio: ["ignore", log, log],
    env: { ...process.env, BROWSE_RUN_DIR: dir } });
  child.unref();
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    await new Promise(r => setTimeout(r, 250));
    st = readState(dir);
    if (st && st.pid === child.pid) { try { const r = await post(st, { cmd: "__ping", args: [] }); if (r.ok) return st; } catch {} }
  }
  throw new Error("browser daemon did not start (see daemon.log)");
}

async function client(argv) {
  const dir = runDir();
  const [cmd, ...args] = argv;
  if (!cmd || cmd === "help") {
    console.log("commands: goto <url|/path> | text [chunk] | links | click <text|selector> | fill <label> <value> | escape | screenshot <name> | back | note <kind> <text> | done");
    return 0;
  }
  if (cmd === "done") {
    const s = readState(dir);
    let alive = false;
    if (s) { try { alive = (await post(s, { cmd: "__ping", args: [] })).ok; } catch {} }
    if (!alive) { console.log("no browser running"); return 0; }
  }
  const st = await ensureDaemon(dir);
  const r = await post(st, { cmd, args, actor: process.env.BROWSE_ACTOR || "tester" });
  console.log(r.output);
  return r.ok ? 0 : r.refused ? 2 : r.usage ? EX_USAGE : 1;
}

async function daemon() {
  const dir = runDir();
  const file = process.env.TEST_REPORT_CONFIG;
  if (!file) throw new Error("browse: TEST_REPORT_CONFIG is not set");
  const config = loadConfig(file);
  const b = await openBrowser({ dir, config });
  let idle;
  const bump = () => { clearTimeout(idle); idle = setTimeout(async () => { b.log({ action: "idle-exit", url: b.currentUrl(), result: "ok" }); await b.close(); process.exit(0); }, IDLE_EXIT_MS); };
  const token = randomBytes(16).toString("hex");
  let queue = Promise.resolve();
  const server = createServer((req, res) => {
    let buf = ""; req.on("data", c => (buf += c)); req.on("end", () => {
      queue = queue.then(async () => {
        let body; try { body = JSON.parse(buf); } catch { body = {}; }
        if (body.token !== token) { res.writeHead(403); return res.end("{}"); }
        bump();
        if (body.cmd === "__ping") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, output: "pong" })); }
        const r = await b.exec(String(body.cmd), Array.isArray(body.args) ? body.args.map(String) : [], String(body.actor || "tester"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: r.ok, refused: !!r.refused, usage: !!r.usage, output: r.output }));
        if (r.exit) { server.close(); await b.close(); process.exit(0); }
      }).catch(() => {});
    });
  });
  server.listen(0, "127.0.0.1", () => {
    writeFileSync(path.join(dir, "browser.json"), JSON.stringify({ port: server.address().port, token, pid: process.pid }));
    bump();
  });
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(SELF); } catch { return false; } };
if (process.argv[1] && isMain()) {
  if (process.argv[2] === "__daemon") daemon().catch(e => { console.error(e); process.exit(1); });
  else client(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(`browse: ${e.message}`); process.exitCode = 1; });
}
