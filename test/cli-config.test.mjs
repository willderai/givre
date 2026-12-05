// --config and TEST_REPORT_CONFIG: inside a role session (TEST_REPORT_CONFIG set by
// run-role.mjs) no CLI can be pointed at another config or board, by --config <file> or
// --config=<file>; the guard refuses --config in every role command, and --config without a
// file is an error that says so. A config with no plan stops `test-report run` before anything
// starts, with the fix named.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cliConfig } from "../src/cli-config.mjs";
import { refusal } from "../bin/guard.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "cli-config-"));
const config = name => {
  const f = join(dir, `${name}.json`);
  writeFileSync(f, JSON.stringify({ target: "http://127.0.0.1:4173/", stateDir: `state-${name}`, plan: join(ROOT, "examples/fixture/plan.json") }));
  return f;
};
const own = config("own"), other = config("other");
const withSession = (file, fn) => {
  const was = process.env.TEST_REPORT_CONFIG;
  if (file === undefined) delete process.env.TEST_REPORT_CONFIG; else process.env.TEST_REPORT_CONFIG = file;
  try { return fn(); } finally { if (was === undefined) delete process.env.TEST_REPORT_CONFIG; else process.env.TEST_REPORT_CONFIG = was; }
};
const findings = (args, env) => spawnSync(process.execPath, [join(ROOT, "bin/findings.mjs"), ...args], { cwd: ROOT, encoding: "utf8", timeout: 30000,
  env: { PATH: process.env.PATH, HOME: dir, WILLDER_FAKE: join(dir, "fake-willder.json"), ...env } });

test("a person's --config picks the config file", () => {
  const args = ["show", "--config", other];
  assert.equal(withSession(undefined, () => cliConfig(args)).stateDir, join(dir, "state-other"));
  assert.deepEqual(args, ["show"]);
});

test("--config=<file> works the same as --config <file>", () => {
  const args = ["show", `--config=${other}`, "--dry-run"];
  assert.equal(withSession(undefined, () => cliConfig(args)).stateDir, join(dir, "state-other"));
  assert.deepEqual(args, ["show", "--dry-run"]);
  assert.throws(() => withSession(own, () => cliConfig(["show", `--config=${other}`])),
    /--config .*other\.json.* this role session's config \(TEST_REPORT_CONFIG\).*without --config.*unsets TEST_REPORT_CONFIG/);
  assert.equal(withSession(own, () => cliConfig(["show", `--config=${own}`])).stateDir, join(dir, "state-own"));
  assert.throws(() => withSession(undefined, () => cliConfig(["show", "--config="])), /--config needs a file: --config <file>/);
});

test("in a role session, a --config naming another file is refused and names the fix", () => {
  assert.throws(() => withSession(own, () => cliConfig(["show", "--config", other])),
    /--config .*other\.json.* this role session's config \(TEST_REPORT_CONFIG\).*without --config.*unsets TEST_REPORT_CONFIG/);
  assert.equal(withSession(own, () => cliConfig(["show"])).stateDir, join(dir, "state-own"));
  assert.equal(withSession(own, () => cliConfig(["show", "--config", own])).stateDir, join(dir, "state-own"));
});

test("--config with no file is an error that says so", () => {
  for (const args of [["show", "--config"], ["show", "--config", "--dry-run"]]) {
    assert.throws(() => withSession(undefined, () => cliConfig(args)), /--config needs a file: --config <file>/, args.join(" "));
  }
});

test("bin/findings.mjs in a role session cannot read or move another board", () => {
  const env = { TEST_REPORT_CONFIG: own, AGENT_SYSTEM_ROLE: "reproducer" };
  for (const args of [["show", "--config", other], ["note", "f-3c9a1e07b2d4", "moved", "--config", other], ["show", `--config=${other}`]]) {
    const r = findings(args, env);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /without --config/);
    assert.equal(r.stdout, "");
  }
  assert.equal(existsSync(join(dir, "state-other")), false);
  const none = findings(["show", "--config"], {});
  assert.equal(none.status, 64);
  assert.match(none.stderr, /--config needs a file/);
  assert.doesNotMatch(none.stderr, /TypeError|undefined/);
});

test("the guard refuses --config in every role command, also through the registered hook", () => {
  const cases = { tester: ["node bin/findings.mjs show --config other.json", 'node bin/findings.mjs show "--config" other.json', "node bin/findings.mjs show --config=other.json",
    'node bin/findings.mjs report home-signup-label "x" --config other.json', "node bin/browse.mjs goto / --config other.json"],
  reproducer: ['node bin/findings.mjs confirm f-3c9a1e07b2d4 "x" --config other.json', "node bin/findings.mjs show --config other.json", "node bin/browse.mjs text --config"] };
  for (const [role, cmds] of Object.entries(cases)) {
    const hook = JSON.parse(readFileSync(join(ROOT, "settings", `${role}.json`), "utf8")).hooks.PreToolUse.find(h => h.matcher === "*").hooks[0].command;
    for (const command of cmds) {
      assert.match(refusal(role, "Bash", { command }) ?? "", /no --config in a role session/, `${role}: ${command}`);
      const h = spawnSync("/bin/sh", ["-c", hook], { cwd: ROOT, encoding: "utf8", timeout: 15000, env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: ROOT, AGENT_SYSTEM_ROLE: role },
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }) });
      assert.equal(h.status, 2, `${role} hook: ${command}`);
    }
  }
  assert.equal(refusal("tester", "Bash", { command: 'node bin/findings.mjs report --free "/docs" "the --config flag is documented wrong" "seen"' }), null);
});

test("test-report run with no plan in the config names the fix, and starts nothing", () => {
  const f = join(dir, "no-plan.json");
  writeFileSync(f, JSON.stringify({ target: "http://127.0.0.1:9/", stateDir: "state-no-plan" }));
  const r = spawnSync(process.execPath, [join(ROOT, "bin/test-report.mjs"), "run", "--config", f], { cwd: dir, encoding: "utf8", timeout: 30000,
    env: { PATH: process.env.PATH, HOME: dir, WILLDER_FAKE: join(dir, "fake-willder.json") } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /config\.plan is not set: point it at your plan file \(relative to the config\)/);
  assert.equal(r.stdout, "");
  assert.equal(existsSync(join(dir, "state-no-plan")), false);
});
