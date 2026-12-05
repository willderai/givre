#!/usr/bin/env node
// Starts one session of a role on your own Claude Code, when the gate says it is worth it.
// A schedule (schedule.json) or a person calls this.
//
//   node bin/run-role.mjs <tester|reproducer> [--config <file>] [--dry-run] [--force]
//
// 1. Gate: stop when paused (controls.json); skip when the role used its runsPerDay today
//    (UTC), when another run holds the lock, or (reproducer) when nothing is reported.
//    --force skips only the last check.
// 2. --dry-run prints the gate's answer and the command it would start, and starts nothing.
// 3. Check that claude is at least MIN_CLAUDE_VERSION (the first that honours the guard
//    hook's "onFailure": "block"), that the role's guard hook catches every tool and refuses a
//    test set (another program, a variable assignment, a chained command, zsh expansion,
//    --config, the Read tool) while letting a board read through, and that no settings file
//    puts a Willder credential back.
// 4. Take the lock, record the run in runs.tsv, start `claude -p` in this directory with the
//    role's prompt, its settings file (allow and deny rules plus the guard), no MCP server
//    (--strict-mcp-config with an empty config), --permission-mode dontAsk, and an
//    environment that holds only the role's own Willder token (none under WILLDER_FAKE).
//    The role reaches Willder only through bin/findings.mjs and bin/willder.mjs.
//    The session runs in its own process group and is stopped after maxMinutes: TERM to the
//    group, then KILL to the group after a 10 s grace (so a session that ignores TERM, and any
//    process it started, are gone before the lock is released).
// AGENT_SYSTEM_CLAUDE names another command to start instead of claude (a test stand-in).
// Exit 64 for a malformed command line (an unknown role or option), 1 for any other error (a bad
// config), else the session's own exit code (0 when the gate or a pre-start check stopped it).
// These are rules this runner follows, not a server guarantee.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cliConfig, EX_USAGE, UsageError } from "../src/cli-config.mjs";
import { ROLES, currentItems, readBoard } from "../src/findings.mjs";
import { loadPlan } from "../src/plan.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GRACE_MS = 10000; // TERM to KILL; TEST_REPORT_GRACE_SECONDS shortens it in tests, TEST_REPORT_CAP_SECONDS the cap
const MIN_CLAUDE_VERSION = "2.1.295";
const OFFLINE_ENV = { npm_config_offline: "true", npm_config_yes: "false", PIP_NO_INDEX: "1" };
const ROLE_MCP_CONFIG = JSON.stringify({ mcpServers: {} });
const isCredentialVar = name => /^WILLDER_\w*TOKEN/i.test(name) || name.toUpperCase() === "WILLDER_CONFIG_DIR";
const pathWithNode = env => [dirname(process.execPath), env.PATH].filter(Boolean).join(delimiter);

/** controls.json, checked; throws a message that names the bad field. */
function readControls(c) {
  let k;
  try { k = JSON.parse(readFileSync(c.controls, "utf8")); } catch (e) { throw new Error(`${c.controls} could not be read as JSON (${e.message})`); }
  const bad = [];
  if (!(typeof k.paused === "boolean" || (typeof k.paused === "string" && Number.isFinite(Date.parse(k.paused))))) bad.push("paused must be true, false or an ISO time");
  if (!Number.isInteger(k.runsPerDay) || k.runsPerDay < 0 || k.runsPerDay > 48) bad.push("runsPerDay must be 0 to 48");
  if (!Number.isInteger(k.maxMinutes) || k.maxMinutes < 1 || k.maxMinutes > 240) bad.push("maxMinutes must be 1 to 240");
  for (const [r, list] of Object.entries(k.leanTools ?? {})) {
    if (!Array.isArray(list) || (list.length && !(list.every(t => /^[A-Za-z][A-Za-z0-9_]*$/.test(t)) && list.includes("Bash")))) bad.push(`leanTools.${r} must be a list of plain tool names that includes Bash, or empty for off`);
  }
  if (bad.length) throw new Error(`${c.controls}: ${bad.join("; ")}`);
  return k;
}
const runsPath = c => join(c.stateDir, "runs.tsv");
const lockDir = c => join(c.stateDir, "locks", "run");

function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; } }

/** The gate: { action: "stop" | "skip" | "run", reason }, plus the controls when it runs. */
function gate(role, c, { force = false, now = new Date() } = {}) {
  let k;
  try { k = readControls(c); } catch (e) { return { action: "stop", reason: e.message }; }
  if (k.paused === true || (typeof k.paused === "string" && now < new Date(k.paused))) return { action: "stop", reason: "paused in controls.json" };
  const today = now.toISOString().slice(0, 10);
  const runs = existsSync(runsPath(c)) ? readFileSync(runsPath(c), "utf8").split("\n").filter(l => l.startsWith(today) && l.split("\t")[1] === role && l.endsWith("\tstart")) : [];
  if (runs.length >= k.runsPerDay) return { action: "skip", reason: `${runs.length} ${role} run(s) today, the most controls.json allows` };
  try { const pid = Number(readFileSync(join(lockDir(c), "pid"), "utf8").split(" ")[0]); if (alive(pid)) return { action: "skip", reason: "another run holds the lock" }; } catch {}
  const reported = currentItems(readBoard(c)).filter(r => r.state === "reported").length;
  if (role === "reproducer" && !reported && !force) return { action: "skip", reason: "no finding is reported" };
  return { action: "run", reason: role === "reproducer" ? `${reported} finding(s) reported` : "a scheduled walk of the plan", controls: k };
}

/** The role's prompt: roles/<role>.md with the target, the plan's checks and the gate's reason filled in. */
function promptFor(role, c, reason) {
  const checks = loadPlan(c.plan).map(k => `- ${k.id} (${k.source}, page ${k.page}): ${k.title}`).join("\n");
  const text = readFileSync(join(ROOT, "roles", `${role}.md`), "utf8").replaceAll("{{TARGET}}", c.target).replaceAll("{{CHECKS}}", checks)
    .replaceAll("{{FILL_DOMAIN}}", c.fillDomain).replaceAll("{{RUNS}}", String(c.reproduceRuns));
  return `${text}\n\n---\nThis session was started by the runner. The gate said: ${reason}. Start with step 1.`;
}

/** The claude -p command and arguments for one role session. */
function commandFor(role, prompt, { model = "", tools = [], env = process.env } = {}) {
  const args = ["-p", prompt, "--settings", join(ROOT, "settings", `${role}.json`), "--mcp-config", ROLE_MCP_CONFIG, "--strict-mcp-config",
    "--permission-mode", "dontAsk", "--no-session-persistence", "--output-format", "stream-json", "--verbose"];
  if (model) args.push("--model", model);
  if (tools.length) args.push("--tools", tools.join(","));
  return { command: env.AGENT_SYSTEM_CLAUDE || "claude", args };
}

/** The role's own Willder token: WILLDER_TOKEN_<ROLE>, else WILLDER_TOKEN; none under WILLDER_FAKE. */
function roleToken(role, env = process.env) {
  if (env.WILLDER_FAKE?.trim()) return "";
  return env[`WILLDER_TOKEN_${role.toUpperCase()}`]?.trim() || env.WILLDER_TOKEN?.trim() || "";
}

/** The session's environment: no inherited credential, only the role's own token, and the run's config. */
export function roleEnv(role, env, { emptyConfigDir, configFile, runDir }) {
  const kept = Object.fromEntries(Object.entries(env).filter(([n]) => !isCredentialVar(n)));
  const token = roleToken(role, env);
  return { ...kept, ...OFFLINE_ENV, PATH: pathWithNode(env), AGENT_SYSTEM_ROLE: role, WILLDER_CONFIG_DIR: emptyConfigDir,
    TEST_REPORT_CONFIG: configFile, BROWSE_RUN_DIR: runDir, ...(token ? { WILLDER_TOKEN: token } : {}) };
}

/** Why this claude is too old (or unreadable) for the guard hook to fail closed, else undefined. */
function claudeVersionRefusal(command, env = process.env) {
  const run = spawnSync(command, ["--version"], { env: { ...env, PATH: pathWithNode(env) }, encoding: "utf8", timeout: 15000 });
  const v = run.status === 0 ? /^\s*v?(\d+\.\d+\.\d+)\b/.exec(run.stdout ?? "")?.[1] : undefined;
  if (!v) return `could not read the version of ${command}; the guard needs Claude Code ${MIN_CLAUDE_VERSION} or later to fail closed`;
  const [a, b] = [v, MIN_CLAUDE_VERSION].map(x => x.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? `${command} is version ${v}; the guard needs Claude Code ${MIN_CLAUDE_VERSION} or later` : undefined;
  return undefined;
}

/** Run the role's guard hook as its settings file registers it, on calls it must refuse and one it must allow. */
export function guardSelfTest(role, env = process.env) {
  let hooks;
  try { hooks = JSON.parse(readFileSync(join(ROOT, "settings", `${role}.json`), "utf8")).hooks?.PreToolUse; } catch (e) { return `settings/${role}.json could not be read (${e.message})`; }
  const entry = (hooks || []).find(h => h?.matcher === "*");
  const hook = entry?.hooks?.find(h => h?.type === "command");
  if (!hook || typeof hook.command !== "string") return `settings/${role}.json has no guard hook for every tool (matcher "*")`;
  if (hook.onFailure !== "block") return `settings/${role}.json's guard hook does not set "onFailure": "block"`;
  const probe = (tool, input) => spawnSync("/bin/sh", ["-c", hook.command], { cwd: ROOT, env: { ...env, PATH: pathWithNode(env), CLAUDE_PROJECT_DIR: ROOT, AGENT_SYSTEM_ROLE: role },
    input: JSON.stringify({ tool_name: tool, tool_input: input, cwd: ROOT }), encoding: "utf8", timeout: 15000 }).status;
  const mustRefuse = [["Bash", { command: "curl https://example.com" }], ["Bash", { command: "TEST_REPORT_CONFIG=x node bin/browse.mjs goto /" }],
    ["Bash", { command: "node bin/findings.mjs show; rm -rf state" }], ["Bash", { command: "node bin/findings.mjs show *(e:'touch x':)" }],
    ["Bash", { command: "node bin/findings.mjs show =node" }], ["Bash", { command: "node bin/findings.mjs show a==node" }], ["Bash", { command: "node bin/findings.mjs show --config other.json" }], ["Read", { file_path: ".env" }], ["SomeFutureTool", { command: "node bin/findings.mjs show" }]];
  for (const [tool, input] of mustRefuse) if (probe(tool, input) !== 2) return `the guard did not refuse ${tool} ${input.command ?? input.file_path}`;
  if (probe("Bash", { command: "node bin/findings.mjs show" }) !== 0) return "the guard refused a board read, so a session could do nothing";
  return undefined;
}

/** Why a settings file would put a Willder credential into the session, else undefined. */
function settingsEnvRefusal(role, env = process.env) {
  const userDir = env.CLAUDE_CONFIG_DIR?.trim() || join(env.HOME?.trim() || homedir(), ".claude");
  for (const f of [join(ROOT, "settings", `${role}.json`), join(ROOT, ".claude", "settings.json"), join(ROOT, ".claude", "settings.local.json"), join(userDir, "settings.json")]) {
    if (!existsSync(f)) continue;
    let s;
    try { s = JSON.parse(readFileSync(f, "utf8")); } catch (e) { return `${f} could not be read (${e.message}), so the runner cannot tell which credential the session would get`; }
    const names = Object.keys(s?.env && typeof s.env === "object" ? s.env : {}).filter(isCredentialVar);
    if (names.length) return `${f} sets ${names.join(", ")} in its env, which would reach the ${role}'s session; remove it there`;
  }
  return undefined;
}

function takeLock(c, role) {
  mkdirSync(join(c.stateDir, "locks"), { recursive: true });
  try { mkdirSync(lockDir(c)); } catch {
    try { const pid = Number(readFileSync(join(lockDir(c), "pid"), "utf8").split(" ")[0]); if (alive(pid)) return false; } catch {}
    rmSync(lockDir(c), { recursive: true, force: true });
    try { mkdirSync(lockDir(c)); } catch { return false; }
  }
  writeFileSync(join(lockDir(c), "pid"), `${process.pid} ${role}\n`);
  return true;
}

/** Every descendant pid of `root`, from one `ps` snapshot of pid and parent pid. A process already orphaned cannot be found. */
function descendantsOf(root) {
  const kids = new Map();
  for (const line of (spawnSync("ps", ["-A", "-o", "pid=", "-o", "ppid="], { encoding: "utf8" }).stdout ?? "").split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid > 0 && ppid > 0) kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  }
  const out = [], todo = [root];
  while (todo.length) for (const k of kids.get(todo.pop()) ?? []) if (!out.includes(k)) { out.push(k); todo.push(k); }
  return out;
}

/** Ask the gate, then (unless a dry run) check, lock and start one role session; returns the lines to print and its exit code. */
async function runRole(role, c, { dryRun = false, force = false, env = process.env } = {}) {
  const d = gate(role, c, { force });
  const said = `${d.action}: ${d.reason}`;
  const log = line => { mkdirSync(join(c.stateDir, "logs"), { recursive: true }); appendFileSync(join(c.stateDir, "logs", "gate.log"), `${new Date().toISOString()} ${role} ${line}\n`); };
  if (d.action !== "run") { if (!dryRun) log(said); return { lines: [said], code: null }; }
  const { command, args } = commandFor(role, promptFor(role, c, d.reason), { model: d.controls.models?.[role] ?? "", tools: d.controls.leanTools?.[role] ?? [], env });
  if (dryRun) {
    const shown = args.map((a, i) => (args[i - 1] === "-p" ? `"<${role} prompt, ${a.length} characters>"` : a));
    return { lines: [said, `dry run: would start: ${command} ${shown.join(" ")}`, "dry run: nothing was recorded, locked or started."], code: null };
  }
  const broken = claudeVersionRefusal(command, env) ?? guardSelfTest(role, env) ?? settingsEnvRefusal(role, env);
  if (broken) { log(`stop: ${broken}`); return { lines: [`stop: ${broken}; nothing was started`], code: null }; }
  if (!takeLock(c, role)) return { lines: ["skip: another run took the lock first"], code: null };
  const ts = new Date().toISOString();
  const runDir = join(c.stateDir, "runs", `${role}-${ts.replace(/[:.]/g, "-")}`);
  const tmp = mkdtempSync(join(tmpdir(), "test-report-run-"));
  try {
    mkdirSync(runDir, { recursive: true });
    const emptyConfigDir = join(tmp, "willder");
    mkdirSync(emptyConfigDir, { mode: 0o700 });
    const configFile = join(runDir, "config.json");
    writeFileSync(configFile, JSON.stringify({ ...c, baseDir: undefined }, null, 2));
    appendFileSync(runsPath(c), `${ts}\t${role}\t${d.reason}\tstart\n`);
    log(said);
    const out = createWriteStream(join(runDir, "session.log"));
    const senv = roleEnv(role, env, { emptyConfigDir, configFile, runDir });
    // The session runs in its own process group, so the cap reaches its children too.
    const child = spawn(command, args, { cwd: ROOT, env: senv, stdio: ["ignore", "pipe", "pipe"], detached: true });
    child.stdout.pipe(out); child.stderr.pipe(out);
    // Claude Code starts each Bash tool shell in a process group of its own, so a group kill alone misses
    // them: the session's descendants are also found by parent pid (one `ps` snapshot) and signalled.
    let tree = [];
    const killGroup = sig => {
      tree = [...new Set([...tree, ...descendantsOf(child.pid)])];
      try { process.kill(-child.pid, sig); } catch { /* already gone */ }
      for (const pid of tree) { try { process.kill(pid, sig); } catch { /* already gone */ } }
    };
    const capMs = (Number(env.TEST_REPORT_CAP_SECONDS) > 0 ? Number(env.TEST_REPORT_CAP_SECONDS) * 1000 : d.controls.maxMinutes * 60000);
    const graceMs = Number(env.TEST_REPORT_GRACE_SECONDS) > 0 ? Number(env.TEST_REPORT_GRACE_SECONDS) * 1000 : GRACE_MS;
    let capped = false;
    const timer = setTimeout(() => {
      capped = true;
      out.write(`# killed at the cap: TERM to the process group and its descendants, KILL after ${graceMs / 1000}s\n`);
      killGroup("SIGTERM");
      setTimeout(() => killGroup("SIGKILL"), graceMs).unref();
    }, capMs);
    const code = await new Promise(done => { child.on("error", e => { out.write(`could not start ${command}: ${e.message}\n`); done(127); }); child.on("close", x => done(x ?? 1)); });
    clearTimeout(timer);
    // Nothing the session started may outlive it or the lock: after a cap, KILL the whole group now.
    killGroup(capped ? "SIGKILL" : "SIGTERM");
    await new Promise(done => out.end(done));
    spawnSync(process.execPath, [join(ROOT, "bin", "browse.mjs"), "done"], { env: { ...senv, BROWSE_ACTOR: "harness" }, cwd: ROOT, timeout: 30000 });
    appendFileSync(runsPath(c), `${new Date().toISOString()}\t${role}\t${d.reason}\texit ${code}\n`);
    log(`run ended with exit ${code}; log ${join(runDir, "session.log")}`);
    return { lines: [said, `${role} run ended with exit ${code}; log ${join(runDir, "session.log")}`], code, runDir };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    rmSync(lockDir(c), { recursive: true, force: true });
  }
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) {
  const args = process.argv.slice(2);
  const role = args[0];
  const usage = `usage: run-role.mjs <${ROLES.join("|")}> [--config <file>] [--dry-run] [--force]`;
  if (!ROLES.includes(role)) { console.error(usage); process.exitCode = EX_USAGE; }
  else {
    try {
      const c = cliConfig(args);
      const unknown = args.slice(1).find(a => a !== "--dry-run" && a !== "--force");
      if (unknown) throw new UsageError(`unknown option ${unknown}; ${usage}`);
      const { lines, code } = await runRole(role, c, { dryRun: args.includes("--dry-run"), force: args.includes("--force") });
      console.log(lines.join("\n"));
      if (code) process.exitCode = code;
    } catch (e) { console.error(e instanceof UsageError ? e.message : `run-role: ${e.message}`); process.exitCode = e instanceof UsageError ? EX_USAGE : 1; }
  }
}
