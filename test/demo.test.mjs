// `npm run demo` stays on the machine even when the shell has Willder tokens exported: it runs
// the demo as a child with every token set and WILLDER_URL pointing at a local server that
// records each request, and expects no request there and the facts in the demo's fake. It also
// prints the README's expected output and the verdict the README gives for each named check.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/test-report.mjs", import.meta.url));
const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const hits = [];
let server, origin;
before(async () => {
  server = createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.writeHead(500); res.end(); });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }));

const tok = role => `demo-${role}-${"x".repeat(16)}`;
const run = (args, extra) => new Promise((resolve, reject) => {
  hits.length = 0;
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("WILLDER_")));
  const p = spawn(process.execPath, [BIN, ...args], { env: { ...base, WILLDER_URL: origin, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", d => { out += d; });
  p.stderr.on("data", d => { out += d; });
  const timer = setTimeout(() => { p.kill(); reject(new Error(`demo timed out:\n${out}`)); }, 120000);
  p.on("close", code => { clearTimeout(timer); resolve({ code, out }); });
});

test("the demo never calls a real Willder, even with every token exported", async () => {
  const out = mkdtempSync(join(tmpdir(), "demo-"));
  const env = { WILLDER_TOKEN: tok("any"), WILLDER_TOKEN_TESTER: tok("tester"), WILLDER_TOKEN_REPRODUCER: tok("reproducer") };
  const r = await run(["demo", "--out", out], env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /reproducer: 1 confirmed, 1 flaky/);
  const expected = /Expected:\n\n```\n([\s\S]*?)```/.exec(README)?.[1].trim().split("\n");
  assert.ok(expected?.length, "README.md has an Expected: block for npm run demo");
  for (const line of expected) assert.ok(r.out.includes(line), `the demo does not print the README's line: ${line}`);
  for (const [status, id] of [["fail", "home-signup-label"], ["fail", "status-false-alarm"], ["stopped", "signup-no-account"], ["stopped", "settings-delete"]]) {
    assert.match(r.out, new RegExp(`^  ${status} +${id}\\b`, "m"), `README: ${id} is ${status}`);
  }
  assert.deepEqual(hits, []);
  const file = join(out, "fake-willder.json");
  const fake = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(fake.facts.length > 0);
  assert.ok(fake.facts.some(f => f.agent === "fake-tester") && fake.facts.some(f => f.agent === "fake-reproducer"));
  const text = readFileSync(file, "utf8");
  for (const v of Object.values(env)) assert.ok(!text.includes(v), "a token value reached the fake");
});

test("the demo with only the reproducer's token, and with a WILLDER_FAKE the person set", async () => {
  const out = mkdtempSync(join(tmpdir(), "demo-"));
  const own = join(out, "own-fake.json");
  const r = await run(["demo", "--out", out], { WILLDER_TOKEN_REPRODUCER: tok("reproducer"), WILLDER_FAKE: own });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(hits, []);
  assert.ok(existsSync(own) && !existsSync(join(out, "fake-willder.json")));
  assert.ok(JSON.parse(readFileSync(own, "utf8")).facts.some(f => f.agent === "fake-reproducer"));
});

test("demo --out never deletes a state dir it did not create", async () => {
  const out = mkdtempSync(join(tmpdir(), "demo-"));
  const state = join(out, "state");
  mkdirSync(state);
  writeFileSync(join(state, "precious.txt"), "keep");
  const r = await run(["demo", "--out", out]);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /refusing to delete/);
  assert.equal(readFileSync(join(state, "precious.txt"), "utf8"), "keep");
  assert.ok(!existsSync(join(state, ".test-report-demo")), "no marker is added to a foreign dir");
});

test("the default demo still resets: a second run prints the same counts, and its state is marked", async () => {
  const out = mkdtempSync(join(tmpdir(), "demo-"));
  for (let i = 0; i < 2; i++) {
    const r = await run(["demo", "--out", out]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /reproducer: 1 confirmed, 1 flaky/, `run ${i + 1}`);
  }
  assert.ok(existsSync(join(out, "state", ".test-report-demo")));
});
