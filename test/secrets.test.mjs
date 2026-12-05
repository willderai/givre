// Tokens and keys never reach the board, attempts.tsv or Willder: a typed note that holds one
// is refused (naming the shape, never the value); text built from page text is redacted and
// the run goes on. Every test value is assembled at runtime, so no provider prefix sits here.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attemptsPath, boardPath, findingId, freeFormPage, move, readAttempts, readBoard, recordAttempt, BoardError } from "../src/findings.mjs";
import { findSecret, redactForExport, redactPersonal, redactSecrets } from "../src/secrets.mjs";
import { recordEvent } from "../src/willder.mjs";
import { normaliseConfig } from "../src/config.mjs";
import { buildPlan } from "../src/plan.mjs";
import { runPipeline } from "../src/pipeline.mjs";

const r = (n, set = "aB3") => set.repeat(n).slice(0, n);
const SAMPLES = {
  "Willder token": ["wc", "ap_", r(24)].join(""),
  "private key": ["-".repeat(5), "BEGIN RSA PRIVATE KEY", "-".repeat(5), " ", r(40)].join(""),
  "sk_ or pk_ key": ["s", "k_live_", r(24)].join(""),
  "webhook secret": ["wh", "sec_", r(24)].join(""),
  "GitHub token": ["gh", "p_", r(36)].join(""),
  "Slack token": ["xo", "xb-", r(12, "1"), "-", r(24)].join(""),
  "AWS access key": ["AK", "IA", r(16, "Q7")].join(""),
  "Google API key": ["AI", "za", r(35)].join(""),
  "JWT": ["ey", "J", r(20), ".ey", "J", r(24), ".", r(30)].join(""),
  "Bearer token": ["Bear", "er ", r(32)].join(""),
  "database URL password": ["postgres", "ql://app:", r(16), "@db.example.com/app"].join(""),
  "bot token": ["https://api.example.org/bot", r(9, "4"), ":", r(35)].join(""),
};
const extra = { "GitHub token": ["github", "_pat_", r(40)].join(""), "sk_ or pk_ key": ["p", "k_test_", r(24)].join("") };
const ENV_VALUE = `plain-${r(20, "q9")}`; // no known shape: only the env makes it a secret
const env = { WILLDER_TOKEN: ENV_VALUE };
const fresh = () => normaliseConfig({ target: "http://127.0.0.1:9/", stateDir: mkdtempSync(join(tmpdir(), "sec-")), reproduceRuns: 1 });
const F = { id: findingId({ checkId: "a", page: "/" }), checkId: "a", page: "/", title: "Keys stay off the board" };

test("each secret shape is found, named, and redacted", () => {
  for (const [shape, value] of [...Object.entries(SAMPLES), ...Object.entries(extra)]) {
    assert.equal(findSecret(`seen ${value} here`, {}), shape, shape);
    const out = redactSecrets(`seen ${value} here`, {});
    assert.ok(!out.includes(value) && out.includes(`[redacted ${shape}]`), `${shape}: ${out.slice(0, 40)}`);
  }
  assert.equal(findSecret(["the docs explain Bear", "er authentication and the bot123 page"].join(""), {}), null);
});

test("a typed note with any shape is refused naming the shape, never the value", async () => {
  const c = fresh();
  for (const [shape, value] of Object.entries(SAMPLES)) {
    await assert.rejects(move({ c, move: "report", actor: "tester", finding: F, note: `saw ${value}`, env: {} }), e => {
      assert.ok(e instanceof BoardError);
      assert.match(e.message, /token or key/);
      assert.ok(e.message.includes(shape) && /Remove it/.test(e.message) && !e.message.includes(value), e.message);
      return true;
    });
  }
  assert.ok(!existsSync(boardPath(c)));
});

test("the session's own WILLDER_*TOKEN* values are secrets too (8 chars or more)", async () => {
  const c = fresh();
  const role = { WILLDER_TOKEN_REPRODUCER: `other-${r(12, "z5")}`, WILLDER_TOKEN_TESTER: "short" };
  await assert.rejects(move({ c, move: "report", actor: "tester", finding: F, note: `the page shows ${ENV_VALUE}`, env }), e => e.message.includes("WILLDER_TOKEN value") && !e.message.includes(ENV_VALUE));
  await assert.rejects(move({ c, move: "report", actor: "tester", finding: F, note: `x ${role.WILLDER_TOKEN_REPRODUCER}`, env: role }), /WILLDER_TOKEN_REPRODUCER value/);
  await move({ c, move: "report", actor: "tester", finding: F, note: "a short word: short", env: role });
  recordAttempt(c, { id: F.id, result: "fail", by: "reproducer", detail: `observed ${ENV_VALUE} and ${SAMPLES.JWT}` }, new Date(), env);
  const [a] = readAttempts(c);
  assert.equal(a.detail, "observed [redacted WILLDER_TOKEN value] and [redacted JWT]");
});

let server, base;
const page = () => `<!doctype html><title>Keys ${SAMPLES["AWS access key"]} ${ENV_VALUE}</title><h1>Keys</h1>
  <p>${SAMPLES.JWT}</p><p>${ENV_VALUE}</p><button type="button">${SAMPLES["GitHub token"]}</button>`;
before(async () => {
  server = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(page()); });
  await new Promise(ok => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(ok => { server.closeAllConnections?.(); server.close(() => ok()); }));

test("a fallback run against a page that shows keys completes and stores none of them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sec-run-"));
  const config = normaliseConfig({ target: base + "/", stateDir: join(dir, "state"), reproduceRuns: 2 });
  const checks = buildPlan({ decisions: [{ id: "keys-page", says: "The keys page is titled Settings and has Save",
    check: { page: "/keys", expect: { title: "Settings", button: "Save" } } }] });
  const runEnv = { ...env, WILLDER_FAKE: join(dir, "fake.json") };
  const s = await runPipeline({ config, checks, env: runEnv });
  assert.equal(s.fail, 1);
  assert.equal(s.confirmed, 1);
  const files = [boardPath(config), attemptsPath(config), runEnv.WILLDER_FAKE];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const v of [SAMPLES["AWS access key"], SAMPLES.JWT, SAMPLES["GitHub token"], ENV_VALUE]) assert.ok(!text.includes(v), `${f} holds a secret`);
  }
  assert.match(readFileSync(files[0], "utf8"), /\[redacted AWS access key\]/);
  assert.match(readFileSync(files[1], "utf8"), /\[redacted GitHub token\]/);
});

// Personal data a staging page shows: assembled from parts, all fictional.
const PERSONAL = {
  "email address": ["jane.doe+test", "@", "customer-mail.co.uk"].join(""),
  "street address": "221B Baker Street, Apt 4",
  "phone number": ["+1 (415) ", "555-0142"].join(""),
};
const MORE_PHONES = ["(415) 555-0142", "415-555-0142", "415.555.0142", "+44 20 7946 0958"];
const MORE_ADDRESSES = ["1600 Pennsylvania Avenue NW", "42 Wallaby Way", "7 Elm Rd.", "PO Box 1234", "500 Market St Suite 200"];

test("e-mail addresses, phone numbers and street addresses are redacted; ordinary text and ids are left alone", () => {
  for (const [kind, value] of Object.entries(PERSONAL)) {
    const out = redactPersonal(`seen ${value} here`);
    assert.ok(!out.includes(value) && out.includes(`[redacted ${kind}]`), `${kind}: ${out}`);
  }
  for (const v of MORE_PHONES) assert.match(redactPersonal(`call ${v} now`), /\[redacted phone number\]/, v);
  for (const v of MORE_ADDRESSES) assert.match(redactPersonal(`ships to ${v} today`), /\[redacted street address\]/, v);
  for (const keep of ["3 items on the road", "report #2: pricing-team (/pricing)", "2026-12-03T10:11:12.345Z", "f-196ba0da252d", "12 items, 3 pass, 2 fail", "Start free", "Step 2 Place order fails", "found 2 Close buttons", "returns 3 Row items", "version 1.2.3 Way off", "555-0142", "/orders/555-1234", "Total wrong"]) {
    assert.equal(redactPersonal(keep), keep, keep);
  }
  assert.equal(redactForExport(`${SAMPLES.JWT} and ${PERSONAL["email address"]}`, {}), "[redacted JWT] and [redacted email address]");
});

test("a move's note keeps personal data on the local board and redacts it in what goes to Willder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pii-"));
  const c = normaliseConfig({ target: "http://127.0.0.1:9/", stateDir: join(dir, "state"), reproduceRuns: 1 });
  const fake = join(dir, "fake.json");
  const note = `the page shows ${PERSONAL["email address"]}, ${PERSONAL["phone number"]} and ${PERSONAL["street address"]}`;
  const lines = await move({ c, move: "report", actor: "tester", finding: F, note, env: { WILLDER_FAKE: fake } });
  assert.ok(lines.some(l => /willder: recorded/.test(l)), lines.join("\n"));
  assert.ok(readFileSync(boardPath(c), "utf8").includes(PERSONAL["email address"]), "the local board keeps the text as written");
  const sent = readFileSync(fake, "utf8");
  for (const v of Object.values(PERSONAL)) assert.ok(!sent.includes(v), `Willder got ${v}`);
  assert.match(sent, /\[redacted email address\]/);
  assert.match(sent, /\[redacted phone number\]/);
});

test("free-form findings whose title or page holds personal-looking text are still found again by the reproducer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pii-free-"));
  const c = normaliseConfig({ target: "http://127.0.0.1:9/", stateDir: join(dir, "state"), reproduceRuns: 1 });
  const cases = [["Total wrong", "/cart"], ["Footer shows 555-123-4567", "/about"], ["Step 2 Place order spinner hangs", "/shop"], ["Order page blank", "/orders/555-1234"],
    [`Greeting shows ${PERSONAL["email address"]}`, "/welcome"], ["Ships to 221B Baker Street", "/checkout-preview"]];
  for (const [title, page] of cases) {
    const finding = { id: findingId({ page, title }), page, title };
    await move({ c, move: "report", actor: "tester", finding, note: "saw it", env: { WILLDER_FAKE: join(dir, "fake.json") } });
    assert.equal(freeFormPage(readBoard(c), finding.id), page, `${title} (${page})`);
  }
});

test("the Willder client redacts every text it sends, whoever called it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pii-direct-"));
  const fake = join(dir, "fake.json");
  const r = await recordEvent("tester", `event for ${PERSONAL["email address"]}`, `${SAMPLES["GitHub token"]} ${PERSONAL["email address"]} ${PERSONAL["phone number"]}`, { env: { WILLDER_FAKE: fake }, cwd: dir });
  assert.equal(r.ok, true);
  const text = readFileSync(fake, "utf8");
  for (const v of [...Object.values(PERSONAL), SAMPLES["GitHub token"]]) assert.ok(!text.includes(v), `the fake Willder holds ${v}`);
  assert.match(text, /\[redacted GitHub token\]/);
});
