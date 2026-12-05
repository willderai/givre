// Usage errors: each bin exits 64 on a malformed command line (a missing or unknown command,
// argument or flag) and names the fix, on stderr (browse.mjs, like its other replies, on stdout).
// Other failures keep their exit codes: 1 for an error, 2 for a refusal. The guard hook is not
// here: it exits 2 on every refusal, as Claude Code expects. No network: the config points at a
// closed local port, and browse starts one headless browser that loads nothing.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "usage-"));
const cfg = join(dir, "config.json");
writeFileSync(cfg, JSON.stringify({ target: "http://127.0.0.1:9/", stateDir: "state", plan: join(ROOT, "examples/fixture/plan.json") }));
after(() => rmSync(dir, { recursive: true, force: true }));

const env = { PATH: process.env.PATH, HOME: dir, WILLDER_FAKE: join(dir, "fake-willder.json"),
  ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}) };
const bin = (name, args, extra = {}) => spawnSync(process.execPath, [join(ROOT, "bin", name), ...args], { cwd: dir, encoding: "utf8", timeout: 60000, env: { ...env, ...extra } });
// browse.mjs prints every reply, a usage error included, on stdout; the other bins use stderr.
const usage = (name, args, fix, extra) => {
  const r = bin(name, args, extra);
  const said = name === "browse.mjs" ? r.stdout : r.stderr;
  assert.equal(r.status, 64, `${name} ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  assert.match(said, fix, `${name} ${args.join(" ")}`);
  assert.doesNotMatch(said, /undefined|TypeError/, `${name} ${args.join(" ")}`);
  return r;
};

test("findings.mjs: a missing or unknown command, check id or argument exits 64 and names the fix", () => {
  usage("findings.mjs", ["--config", cfg], /usage: findings\.mjs show \| report/);
  usage("findings.mjs", ["bogus", "--config", cfg], /unknown command "bogus".*usage: findings\.mjs show/);
  usage("findings.mjs", ["report", "--config", cfg], /usage: findings\.mjs report <check-id> "<what you saw>".*report --free/);
  usage("findings.mjs", ["report", "no-such-check", "seen", "--config", cfg], /No check "no-such-check" in the plan .*plan\.json.*report --free/);
  usage("findings.mjs", ["report", "--free", "/docs", "--config", cfg], /usage: findings\.mjs report --free "<page>" "<title>" "<what you saw>"/);
  usage("findings.mjs", ["confirm", "--config", cfg], /usage: findings\.mjs confirm <finding-id> "<note>".*findings\.mjs show lists the ids/);
  usage("findings.mjs", ["show", "--config"], /--config needs a file: --config <file>/);
  const gone = bin("findings.mjs", ["close", "f-abcdefabcdef", "gone", "--config", cfg]);
  assert.equal(gone.status, 1, "a finding that is not on the board is an error, not a usage error");
  assert.match(gone.stderr, /No finding f-abcdefabcdef on the board/);
});

test("check.mjs: no check id, an unknown one, extra words or a bad --free id exits 64 and names the fix", () => {
  usage("check.mjs", ["--config", cfg], /usage: check\.mjs <check-id> \| --free <finding-id>; give a check id from the plan/);
  usage("check.mjs", ["no-such-check", "--config", cfg], /no check "no-such-check" in the plan .*plan\.json/);
  usage("check.mjs", ["home-signup-label", "again", "--config", cfg], /usage: check\.mjs <check-id> \| --free <finding-id>/);
  usage("check.mjs", ["--free", "--config", cfg], /usage: check\.mjs --free <finding-id>/);
  usage("check.mjs", ["--free", "/docs", "--config", cfg], /usage: check\.mjs --free <finding-id>, an id like f-1a2b3c4d5e6f/);
  const gone = bin("check.mjs", ["--free", "f-abcabcabcabc", "--config", cfg]);
  assert.equal(gone.status, 1, "a finding that is not on the board is an error, not a usage error");
});

test("willder.mjs: anything but read tester|reproducer exits 64", () => {
  usage("willder.mjs", [], /usage: willder\.mjs read tester\|reproducer/);
  usage("willder.mjs", ["read", "builder"], /usage: willder\.mjs read tester\|reproducer/);
});

test("test-report.mjs: an unknown command exits 64 on stderr; no command prints the usage and exits 0", () => {
  usage("test-report.mjs", ["bogus"], /unknown command "bogus"; usage: test-report run\|demo\|show/);
  const none = bin("test-report.mjs", []);
  assert.equal(none.status, 0);
  assert.match(none.stdout, /usage: test-report run\|demo\|show/);
});

test("run-role.mjs: an unknown role, an unknown flag or --config with no file exits 64 and starts nothing", () => {
  usage("run-role.mjs", ["builder"], /usage: run-role\.mjs <tester\|reproducer> \[--config <file>\] \[--dry-run\] \[--force\]/);
  usage("run-role.mjs", ["tester", "--dry-rn", "--config", cfg], /unknown option --dry-rn.*usage: run-role\.mjs <tester\|reproducer>/);
  usage("run-role.mjs", ["tester", "--config"], /--config needs a file: --config <file>/);
});

test("browse.mjs: an unknown command or a command missing its argument exits 64; a refusal stays 2", () => {
  const run = { BROWSE_RUN_DIR: join(dir, "browse-run"), TEST_REPORT_CONFIG: cfg, HOME: process.env.HOME }; // HOME: Playwright finds its cached Chromium there
  try {
    usage("browse.mjs", ["bogus"], /unknown command "bogus"\. commands: goto/, run);
    usage("browse.mjs", ["goto"], /usage: goto <url or \/path>/, run);
    usage("browse.mjs", ["click"], /usage: click <visible text or selector>/, run);
    usage("browse.mjs", ["fill"], /usage: fill <field label> <value>/, run);
    usage("browse.mjs", ["note", "finding"], /usage: note <kind> <text>/, run);
    const off = bin("browse.mjs", ["goto", "http://elsewhere.invalid/"], run);
    assert.equal(off.status, 2, off.stdout + off.stderr);
    assert.match(off.stdout, /refused: .*outside the allow-list/);
  } finally { bin("browse.mjs", ["done"], run); }
});
