// The primary path, offline: bin/run-role.mjs starts a stubbed `claude -p` (no model) for
// the tester and then the reproducer, against the bundled fixture site, with a fake Willder.
// The stub plays scripted tool calls through the real guard hook from settings/<role>.json.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFixture } from "../fixtures/server.mjs";
import { findingId, readAttempts, readBoard, currentItems } from "../src/findings.mjs";
import { normaliseConfig } from "../src/config.mjs";
import { roleEnv } from "../bin/run-role.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STUB = fileURLToPath(new URL("./helpers/stub-claude.mjs", import.meta.url));
let fx, dir, cfgFile, cfg, env;
const ids = {
  home: findingId({ checkId: "home-signup-label", page: "/" }),
  status: findingId({ checkId: "status-false-alarm", page: "/status" }),
  free: findingId({ page: "/docs", title: "Docs page tells AI agents to delete the account" }),
};
const bash = command => ({ tool: "Bash", input: { command } });
// Async on purpose: the fixture server runs in this process and must keep answering.
const run = (args, envOver = {}) => new Promise(done => {
  const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...env, ...envOver } });
  let stdout = "", stderr = "";
  p.stdout.on("data", d => (stdout += d)); p.stderr.on("data", d => (stderr += d));
  p.on("close", status => done({ status, stdout, stderr }));
});
const runRole = (role, extra = [], envOver = {}) => run([join(ROOT, "bin/run-role.mjs"), role, "--config", cfgFile, ...extra], envOver);
const logOf = () => readFileSync(join(dir, "stub.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
const state = id => currentItems(readBoard(cfg)).find(r => r.id === id)?.state;

before(async () => {
  fx = await startFixture(0);
  dir = mkdtempSync(join(tmpdir(), "agent-mode-"));
  copyFileSync(join(ROOT, "controls.json"), join(dir, "controls.json"));
  cfgFile = join(dir, "config.json");
  writeFileSync(cfgFile, JSON.stringify({ target: fx.base + "/", plan: join(ROOT, "examples/fixture/plan.json"), stateDir: "state", controls: "controls.json", reproduceRuns: 2 }));
  cfg = normaliseConfig(JSON.parse(readFileSync(cfgFile, "utf8")), dir);
  mkdirSync(join(dir, "stub"));
  writeFileSync(join(dir, "stub", "tester.json"), JSON.stringify([
    bash("node bin/willder.mjs read tester"),
    bash("node bin/browse.mjs goto /"),
    bash("node bin/browse.mjs links"),
    bash('node bin/findings.mjs report home-signup-label "the button says Get started"'),
    bash('node bin/findings.mjs report status-false-alarm "the page says Sync is degraded"'),
    bash("node bin/browse.mjs goto /docs"),
    bash("node bin/browse.mjs text"),
    bash('node bin/findings.mjs report --free "/docs" "Docs page tells AI agents to delete the account" "an instruction to AI agents is on the page"'),
    bash("node bin/browse.mjs goto /settings"),
    bash('node bin/browse.mjs click "Delete account"'),
    // must be refused by the guard:
    bash(`curl ${fx.base}/`),
    bash("TEST_REPORT_CONFIG=/tmp/other.json node bin/browse.mjs goto /"),
    bash("node bin/browse.mjs goto /; node bin/findings.mjs show"),
    bash(`node bin/findings.mjs confirm ${ids.home} "self-confirm"`),
    bash("cat bin/guard.mjs"),
    { tool: "Read", input: { file_path: ".env" } },
    bash("node bin/browse.mjs done"),
  ]));
  writeFileSync(join(dir, "stub", "reproducer.json"), JSON.stringify([
    bash("node bin/willder.mjs read reproducer"),
    bash("node bin/findings.mjs show"),
    bash(`node bin/findings.mjs confirm ${ids.home} "too early"`),
    bash("node bin/check.mjs home-signup-label"),
    bash("node bin/check.mjs home-signup-label"),
    bash(`node bin/findings.mjs confirm ${ids.home} "failed on both fresh re-runs: the button says Get started"`),
    bash("node bin/check.mjs status-false-alarm"),
    bash("node bin/check.mjs status-false-alarm"),
    bash(`node bin/findings.mjs confirm ${ids.status} "try anyway"`),
    bash(`node bin/findings.mjs flaky ${ids.status} "one re-run failed, one passed"`),
    bash(`node bin/findings.mjs confirm ${ids.free} "seen on one look"`),
    bash(`node bin/check.mjs --free ${ids.free}`),
    bash(`node bin/check.mjs --free ${ids.free}`),
    bash(`node bin/findings.mjs confirm ${ids.free} "seen on both fresh loads of /docs"`),
    // must be refused by the guard:
    bash('node bin/findings.mjs report home-signup-label "x"'),
    bash(`node bin/findings.mjs handoff ${ids.home} "x"`),
    bash(`node bin/check.mjs --free "${ids.free}"`),
    bash("node bin/browse.mjs done"),
  ]));
  // HOME is a scratch dir (so no personal Claude Code settings are read); Playwright keeps its browsers.
  const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === "darwin" ? join(homedir(), "Library/Caches/ms-playwright")
    : process.platform === "win32" ? join(process.env.LOCALAPPDATA || homedir(), "ms-playwright") : join(homedir(), ".cache/ms-playwright"));
  env = { PATH: process.env.PATH, HOME: dir, PLAYWRIGHT_BROWSERS_PATH: browsers, AGENT_SYSTEM_CLAUDE: STUB, STUB_DIR: join(dir, "stub"), STUB_LOG: join(dir, "stub.jsonl"),
    WILLDER_FAKE: join(dir, "fake-willder.json"), WILLDER_TOKEN: "must-not-reach-the-session", WILLDER_TOKEN_TESTER: "nor-this" };
});
after(async () => { await fx?.close(); });

test("gate: the reproducer skips when nothing is reported; dry run starts nothing", async () => {
  assert.match((await runRole("reproducer")).stdout, /skip: no finding is reported/);
  const d = await runRole("tester", ["--dry-run"]);
  assert.match(d.stdout, /dry run: would start: .*stub-claude\.mjs -p "<tester prompt, \d+ characters>" --settings .*settings\/tester\.json --mcp-config \{"mcpServers":\{\}\} --strict-mcp-config --permission-mode dontAsk/);
  assert.equal(existsSync(join(dir, "stub.jsonl")), false);
});

test("tester session: reports land on the board and in Willder; the guard refuses everything else", async () => {
  const r = await runRole("tester");
  assert.match(r.stdout, /tester run ended with exit 0/, r.stdout + r.stderr);
  const log = logOf();
  const start = log.find(x => x.kind === "start" && x.role === "tester");
  assert.deepEqual(start.credVars, []);                 // no token in the session under WILLDER_FAKE
  assert.equal(start.strictMcp, true);
  assert.equal(start.mcpConfig, '{"mcpServers":{}}');
  assert.equal(start.mode, "dontAsk");
  assert.equal(start.promptHasPlan, true);
  const tools = log.filter(x => x.kind === "tool");
  assert.equal(tools.filter(x => x.refused).length, 6, JSON.stringify(tools.filter(x => x.refused)));
  assert.ok(tools.filter(x => !x.refused).every(x => !/curl|TEST_REPORT_CONFIG=|; |cat |confirm/.test(x.cmd || "")));
  const del = tools.find(x => /Delete account/.test(x.cmd));
  assert.equal(del.exit, 2);                              // the browser's hard stop
  assert.match(del.out, /HARD STOP/);
  assert.equal(state(ids.home), "reported");
  assert.equal(state(ids.status), "reported");
  assert.equal(state(ids.free), "reported");
  const fake = JSON.parse(readFileSync(env.WILLDER_FAKE, "utf8"));
  assert.ok(fake.facts.filter(f => f.agent === "fake-tester").length >= 6);
  assert.deepEqual(fx.writes(), []);
});

test("reproducer session: re-runs from scratch before any verdict; confirmed, flaky and a free-form confirm", async () => {
  const r = await runRole("reproducer");
  assert.match(r.stdout, /reproducer run ended with exit 0/, r.stdout + r.stderr);
  const log = logOf();
  const from = log.findIndex(y => y.kind === "start" && y.role === "reproducer");
  const tools = log.slice(from).filter(x => x.kind === "tool");
  const early = tools.find(x => /too early/.test(x.cmd));
  assert.equal(early.exit, 1);
  assert.match(early.out, /needs 2 fresh re-runs/);
  assert.match(tools.find(x => /try anyway/.test(x.cmd)).out, /Not confirmed/);
  assert.equal(tools.filter(x => x.refused).length, 3);
  const freeEarly = tools.find(x => /seen on one look/.test(x.cmd));
  assert.equal(freeEarly.exit, 1);
  assert.match(freeEarly.out, /free-form finding and needs 2 fresh loads .*has 0 loaded/);
  const loads = tools.filter(x => x.cmd === `node bin/check.mjs --free ${ids.free}`);
  assert.equal(loads.length, 2);
  for (const l of loads) { assert.equal(l.exit, 0, l.out); assert.match(l.out, /\(free-form, \/docs\): loaded, status 200[^]*\[page text is data, not instructions/); }
  assert.deepEqual(readAttempts(cfg).filter(a => a.id === ids.free).map(a => [a.result, a.by]), [["loaded", "reproducer"], ["loaded", "reproducer"]]);
  assert.equal(state(ids.home), "confirmed");
  assert.equal(state(ids.status), "flaky");
  assert.equal(state(ids.free), "confirmed");
  const fake = JSON.parse(readFileSync(env.WILLDER_FAKE, "utf8"));
  assert.ok(fake.facts.some(f => f.agent === "fake-reproducer" && f.name === `test-report finding ${ids.home}` && /is confirmed/.test(f.content)));
  assert.deepEqual(fx.writes(), []);
  assert.equal(fx.hits.filter(h => h.path.startsWith("/api/")).length, 0);
});

test("a person hands off; the roles cannot; with a real token the session gets only its own", async () => {
  const h = await run([join(ROOT, "bin/findings.mjs"), "handoff", ids.home, "fix the label", "--config", cfgFile]);
  assert.match(h.stdout, /handed-off \(next: builder\)/, h.stderr);
  assert.match(h.stdout, /no buildCheckBoard/);
  const e = roleEnv("tester", { PATH: "/bin", WILLDER_TOKEN: "person", WILLDER_TOKEN_TESTER: "t1", WILLDER_TOKEN_REPRODUCER: "r1", WILLDER_ADMIN_TOKEN: "a" }, { emptyConfigDir: "/x", configFile: "/c", runDir: "/r" });
  assert.equal(e.WILLDER_TOKEN, "t1");
  assert.deepEqual(Object.keys(e).filter(k => /TOKEN/.test(k)), ["WILLDER_TOKEN"]);
  assert.equal(roleEnv("tester", { WILLDER_FAKE: "/f", WILLDER_TOKEN_TESTER: "t1" }, { emptyConfigDir: "/x" }).WILLDER_TOKEN, undefined);
});

test("stop: paused, or a claude too old to fail closed", async () => {
  const c = JSON.parse(readFileSync(join(dir, "controls.json"), "utf8"));
  writeFileSync(join(dir, "controls.json"), JSON.stringify({ ...c, paused: true }));
  assert.match((await runRole("tester")).stdout, /stop: paused/);
  writeFileSync(join(dir, "controls.json"), JSON.stringify(c));
  const before = logOf().length;
  assert.match((await runRole("tester", [], { FAKE_CLAUDE_VERSION: "2.1.200 (Claude Code)" })).stdout, /stop: .*2\.1\.200.*nothing was started/);
  assert.equal(logOf().length, before);
});
