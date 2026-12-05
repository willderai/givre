// The session cap: the role's session runs in its own process group; at the cap the group gets
// TERM, then KILL after a grace period, so a session that ignores TERM and a sleeping grandchild
// are both gone, the runner exits, and the lock is released. No model runs: the stub ignores TERM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("the cap sends TERM then KILL to the session's whole process group, and the lock is released", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cap-"));
  const pids = join(dir, "pids.json");
  const stub = join(dir, "stubborn-claude.mjs");
  writeFileSync(stub, `#!${process.execPath}
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
if (process.argv[2] === "--version") { console.log("2.1.300 (Claude Code)"); process.exit(0); }
process.on("SIGTERM", () => {});
const kid = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
// Like Claude Code's Bash tool shells: a child in a process group of its own, with a child of its own.
const own = spawn(process.execPath, ["-e", "const {spawn}=require('node:child_process');const g=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(g.pid);setInterval(()=>{},1000)"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
own.stdout.on("data", d => writeFileSync(${JSON.stringify(pids)}, JSON.stringify({ stub: process.pid, kid: kid.pid, own: own.pid, grand: Number(String(d).trim()) })));
setInterval(() => {}, 1000);
`);
  chmodSync(stub, 0o755);
  copyFileSync(join(ROOT, "controls.json"), join(dir, "controls.json"));
  const cfg = join(dir, "config.json");
  writeFileSync(cfg, JSON.stringify({ target: "http://127.0.0.1:9/", plan: join(ROOT, "examples/fixture/plan.json"), stateDir: "state", controls: "controls.json" }));
  const env = { PATH: process.env.PATH, HOME: dir, AGENT_SYSTEM_CLAUDE: stub, TEST_REPORT_CAP_SECONDS: "2", TEST_REPORT_GRACE_SECONDS: "1" };
  const t0 = Date.now();
  const r = await new Promise(done => {
    const p = spawn(process.execPath, [join(ROOT, "bin/run-role.mjs"), "tester", "--config", cfg], { cwd: ROOT, env });
    let out = ""; p.stdout.on("data", d => (out += d)); p.stderr.on("data", d => (out += d));
    p.on("close", status => done({ status, out }));
  });
  assert.ok(Date.now() - t0 < 30000, "the runner exited instead of waiting forever on a session that ignores TERM");
  assert.match(r.out, /tester run ended with exit/, r.out);
  const { stub: stubPid, kid, own, grand } = JSON.parse(readFileSync(pids, "utf8"));
  assert.equal(alive(own), false, "a descendant in a process group of its own is gone (found by parent pid)");
  assert.equal(alive(grand), false, "and so is that one's child");
  assert.equal(alive(stubPid), false, "the session is gone");
  assert.equal(alive(kid), false, "its sleeping grandchild is gone");
  assert.equal(existsSync(join(dir, "state", "locks", "run")), false, "the lock is released");
  const log = readFileSync(join(dir, "state", "runs", readdirSync(join(dir, "state", "runs"))[0], "session.log"), "utf8");
  assert.match(log, /killed at the cap/);
});

