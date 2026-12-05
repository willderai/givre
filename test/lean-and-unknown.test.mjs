// Two run-time rules: leanTools in controls.json (a short claude --tools list, off when empty)
// and an unreadable Willder being UNKNOWN (exit 3), not "nothing new".
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^WILLDER_/.test(k)));

function dryRun(lean) {
  const dir = mkdtempSync(join(tmpdir(), "lean-"));
  const controls = { paused: false, runsPerDay: 6, maxMinutes: 20, ...(lean ? { leanTools: lean } : {}) };
  writeFileSync(join(dir, "controls.json"), JSON.stringify(controls));
  copyFileSync(join(ROOT, "examples/fixture/plan.json"), join(dir, "plan.json"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ target: "http://127.0.0.1:4173/", plan: "plan.json", stateDir: "state", controls: "controls.json" }));
  return spawnSync(process.execPath, [join(ROOT, "bin/run-role.mjs"), "tester", "--config", join(dir, "config.json"), "--dry-run"], { cwd: ROOT, env: { ...CLEAN_ENV, AGENT_SYSTEM_CLAUDE: "claude" }, encoding: "utf8" });
}

test("leanTools: off by default, passed as --tools when set, refused without Bash", () => {
  assert.doesNotMatch(dryRun(null).stdout, /--tools/);
  assert.match(dryRun({ tester: ["Bash", "Read"] }).stdout, /--tools Bash,Read/);
  const bad = dryRun({ tester: ["Read"] });
  assert.match(bad.stdout + bad.stderr, /leanTools\.tester must be a list of plain tool names that includes Bash/);
  assert.doesNotMatch(bad.stdout, /would start/);
});

const read = env => spawnSync(process.execPath, [join(ROOT, "bin/willder.mjs"), "read", "tester"], { cwd: ROOT, env: { ...CLEAN_ENV, ...env }, encoding: "utf8" });

test("willder read: no token is off (exit 0); a tried and failed read is UNKNOWN (exit 3)", () => {
  const off = read({});
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.match(off.stdout, /no token/);
  assert.doesNotMatch(off.stdout, /UNKNOWN/);
  const down = read({ WILLDER_TOKEN: "t-" + "x".repeat(8), WILLDER_URL: "http://localhost:1" });
  assert.equal(down.status, 3, down.stdout + down.stderr);
  assert.match(down.stdout, /UNKNOWN, not none/);
});
