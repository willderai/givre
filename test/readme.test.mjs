// The README's cold path, followed as written: in a fresh copy of the repo, copy the config the
// README names to the default config file, run the commands the README gives against the
// bundled fixture site with the fake Willder, and hand off the confirmed finding. Only the
// target may change (to the fixture's free port). No model, no network: the dry run starts nothing.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFixture } from "../fixtures/server.mjs";
import { boardPath, findingId } from "../src/findings.mjs";
import { NAME } from "../src/name.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const README = readFileSync(join(ROOT, "README.md"), "utf8");
const CONFIG = `${NAME}.config.json`;
const SKIP = new Set(["node_modules", ".git", "state", "out", CONFIG]);
let fx, clone, env;

// Async on purpose: the fixture server runs in this process and must keep answering.
const run = (line, cwd = clone) => new Promise(done => {
  const args = line.match(/"[^"]*"|\S+/g).map(a => a.replace(/^"(.*)"$/, "$1"));
  assert.equal(args.shift(), "node");
  const p = spawn(process.execPath, args, { cwd, env });
  let stdout = "", stderr = "";
  p.stdout.on("data", d => (stdout += d)); p.stderr.on("data", d => (stderr += d));
  p.on("close", status => done({ status, stdout, stderr }));
});
// A command the README gives, word for word.
const given = line => { assert.ok(README.includes(line), `README.md does not give: ${line}`); return line; };

before(async () => {
  fx = await startFixture(0);
  clone = mkdtempSync(join(tmpdir(), "readme-"));
  cpSync(ROOT, clone, { recursive: true, filter: src => !SKIP.has(src.slice(ROOT.length).split(/[\\/]/).filter(Boolean)[0]) });
  symlinkSync(join(ROOT, "node_modules"), join(clone, "node_modules"), "junction");
  const fake = /export WILLDER_FAKE=(\S+)/.exec(README)?.[1];
  assert.ok(fake, "README.md does not export WILLDER_FAKE");
  env = { PATH: process.env.PATH, HOME: process.env.HOME, WILLDER_FAKE: fake,
    ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}) };
});
after(async () => { await fx?.close(); if (clone) rmSync(clone, { recursive: true, force: true }); });

test("README: copy the config it names, then dry run, no-model run, show and a person's hand-off", async () => {
  const copies = [...README.matchAll(/Copy `([^`]+)` to `([^`]+)`|^cp (\S+) (\S+)$/gm)].filter(m => (m[2] ?? m[4]) === CONFIG).map(m => m[1] ?? m[3]);
  assert.ok(copies.length, `README.md never says which file to copy to ${CONFIG}`);
  assert.equal(new Set(copies).size, 1, `README.md names more than one file to copy: ${copies.join(", ")}`);
  copyFileSync(join(clone, copies[0]), join(clone, CONFIG));
  const cfg = JSON.parse(readFileSync(join(clone, CONFIG), "utf8"));
  assert.equal(cfg.target, "http://127.0.0.1:4173/", "the template points at npm run fixture's port");
  writeFileSync(join(clone, CONFIG), JSON.stringify({ ...cfg, target: fx.base + "/" }));

  const dry = await run(given("node bin/run-role.mjs tester --dry-run"));
  assert.match(dry.stdout, /^run: a scheduled walk of the plan\n/, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /dry run: would start: claude -p "<tester prompt, \d+ characters>"/);
  assert.equal(existsSync(join(clone, "state", "runs.tsv")), false);

  const r = await run(given("node bin/test-report.mjs run"));
  assert.match(r.stdout, /7 checks, 3 pass, 2 fail, 2 stopped by a hard stop, 0 error/, r.stdout + r.stderr);
  assert.match(r.stdout, /reproducer: 1 confirmed, 1 flaky/);
  assert.ok(existsSync(boardPath({ stateDir: join(clone, "state") })), "the board lands in the clone's state/");
  assert.ok(existsSync(join(clone, env.WILLDER_FAKE)), "the fake Willder file lands where WILLDER_FAKE says");

  const home = findingId({ checkId: "home-signup-label", page: "/" });
  const show = await run(given("node bin/findings.mjs show"));
  assert.match(show.stdout, new RegExp(`${home}\\s+confirmed`), show.stdout + show.stderr);

  const handoff = new RegExp(`node bin/findings\\.mjs handoff ${home} "[^"]+"`).exec(README)?.[0];
  assert.ok(handoff, `README.md gives no hand-off of ${home}, the finding the fixture confirms`);
  const h = await run(handoff);
  assert.match(h.stdout, /handed-off \(next: builder\)/, h.stdout + h.stderr);
  assert.deepEqual(fx.writes(), []);
});

test("a missing config or plan names the fix", async () => {
  const empty = mkdtempSync(join(tmpdir(), "readme-empty-"));
  try {
    const none = await run(`node ${join(ROOT, "bin/test-report.mjs")} run`, empty);
    assert.equal(none.status, 1);
    assert.match(none.stderr, new RegExp(`no config at .*${CONFIG.replace(/\./g, "\\.")}: copy examples/config\\.json to ${CONFIG.replace(/\./g, "\\.")}, or pass --config <file>`), none.stderr);
    writeFileSync(join(empty, "c.json"), JSON.stringify({ target: "http://127.0.0.1:9/", plan: "my-plan.json" }));
    const noPlan = await run(`node ${join(ROOT, "bin/test-report.mjs")} run --config c.json`, empty);
    assert.match(noPlan.stderr, /no plan at .*my-plan\.json: /, noPlan.stderr);
    writeFileSync(join(empty, "my-plan.json"), "{ not json");
    const badPlan = await run(`node ${join(ROOT, "bin/test-report.mjs")} run --config c.json`, empty);
    assert.match(badPlan.stderr, /plan .*my-plan\.json is not valid JSON/, badPlan.stderr);
    writeFileSync(join(empty, "my-plan.json"), JSON.stringify({ decisions: [{ id: "a" }] }));
    const shape = await run(`node ${join(ROOT, "bin/test-report.mjs")} run --config c.json`, empty);
    assert.match(shape.stderr, /plan .*my-plan\.json: each decision needs an id and a check/, shape.stderr);
  } finally { rmSync(empty, { recursive: true, force: true }); }
});
