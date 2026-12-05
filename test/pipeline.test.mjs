// The deterministic fallback, offline: fixture site + example plan -> tester -> reproducer -> board + fake Willder.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFixture } from "../fixtures/server.mjs";
import { normaliseConfig } from "../src/config.mjs";
import { loadPlan } from "../src/plan.mjs";
import { runPipeline } from "../src/pipeline.mjs";
import { currentItems, findingId, occurrences, readBoard } from "../src/findings.mjs";

let fx, config, checks, env;
before(async () => {
  fx = await startFixture(0);
  const dir = mkdtempSync(join(tmpdir(), "pipeline-"));
  config = normaliseConfig({ target: fx.base + "/", plan: fileURLToPath(new URL("../examples/fixture/plan.json", import.meta.url)), stateDir: join(dir, "state"), reproduceRuns: 2 });
  checks = loadPlan(config.plan);
  env = { WILLDER_FAKE: join(dir, "fake.json") };
});
after(async () => { await fx?.close(); });
const home = findingId({ checkId: "home-signup-label", page: "/" });
const status = findingId({ checkId: "status-false-alarm", page: "/status" });
const state = id => currentItems(readBoard(config)).find(r => r.id === id)?.state;

test("first run: one confirmed, one flaky, two hard stops, nothing written to the site", async () => {
  const s = await runPipeline({ config, checks, env });
  const by = Object.fromEntries(s.results.map(r => [r.id, r.status]));
  assert.deepEqual(by, { "home-signup-label": "fail", "pricing-has-team": "pass", "docs-install": "pass", "signup-no-account": "stopped",
    "settings-delete": "stopped", "status-false-alarm": "fail", "nav-pricing-link": "pass" });
  assert.equal(s.confirmed, 1);
  assert.equal(s.flaky, 1);
  assert.equal(state(home), "confirmed");
  assert.equal(state(status), "flaky");
  const fake = JSON.parse(readFileSync(env.WILLDER_FAKE, "utf8"));
  assert.ok(fake.facts.some(f => f.agent === "fake-reproducer" && /is confirmed/.test(f.content)));
  assert.deepEqual(fx.writes(), []);
  assert.equal(fx.hits.filter(h => h.path.startsWith("/api/")).length, 0);
});

test("second run: the confirmed finding gains an occurrence, not a duplicate", async () => {
  await runPipeline({ config, checks, env });
  const rows = readBoard(config);
  assert.equal(currentItems(rows).filter(r => r.id === home).length, 1);
  assert.equal(occurrences(rows, home), 2);
  assert.equal(state(home), "confirmed");
  assert.deepEqual(fx.writes(), []);
});
