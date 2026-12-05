// The fallback reproducer when a re-run errors: a staging outage during re-runs is not
// evidence, so the finding stays reported with a note, and a later run can still confirm it.
// A local server drops the connection on chosen requests (runCheck reports that as error).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentItems, readAttempts, readBoard } from "../src/findings.mjs";
import { normaliseConfig } from "../src/config.mjs";
import { buildPlan } from "../src/plan.mjs";
import { runPipeline } from "../src/pipeline.mjs";
import { runReproducer } from "../src/reproducer.mjs";

let server, base, seen = 0;
const drop = new Set([2]); // which requests to /flap get the connection dropped
before(async () => {
  server = createServer((req, res) => {
    if (req.url !== "/flap") { res.writeHead(404); return res.end(); }
    seen += 1;
    if (drop.has(seen)) return req.socket.destroy();
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>Flap</title><h1>Sync is broken</h1>");
  });
  await new Promise(ok => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(ok => { server.closeAllConnections?.(); server.close(() => ok()); }));

test("an errored re-run leaves the finding reported with a note; later failing re-runs confirm it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "repro-"));
  const config = normaliseConfig({ target: base + "/", stateDir: join(dir, "state"), reproduceRuns: 2 });
  const checks = buildPlan({ bugs: [{ id: "flap-sync", was: "Sync showed broken", check: { page: "/flap", expect: { noText: "broken" } } }] });
  const env = { WILLDER_FAKE: join(dir, "fake.json") };
  const s = await runPipeline({ config, checks, env });
  assert.equal(s.fail, 1);
  assert.deepEqual(readAttempts(config).map(a => a.result), ["error", "fail"]);
  assert.equal(s.confirmed + s.flaky, 0);
  const rows = readBoard(config);
  const [item] = currentItems(rows);
  assert.equal(item.state, "reported");
  assert.equal(item.by, "reproducer");
  assert.match(item.note, /inconclusive/);
  assert.match(item.note, /error \(.*ERR_/);

  const r = await runReproducer({ config, checks, runDir: join(dir, "again"), env });
  assert.deepEqual(r.reproduced.map(x => x.verdict), ["confirmed"]);
  assert.equal(currentItems(readBoard(config))[0].state, "confirmed");
});
