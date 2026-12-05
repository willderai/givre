// Running plan checks in the guarded browser, re-loading a free-form finding's page, and the
// deterministic tester (the fallback when no Claude Code session is used). Result status:
// pass | fail | stopped (a hard stop refused a step) | error; a re-load is loaded | stopped | error.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { openBrowser } from "./browser.mjs";
import { evaluate } from "./plan.mjs";
import { findingId, move, recordAttempt } from "./findings.mjs";
import { redactSecrets } from "./secrets.mjs";

/** One check in an open browser: go to its page, run its steps, compare the snapshot with its expectations. */
async function runCheck(browser, check, actor = "tester") {
  const out = { id: check.id, finding: findingId({ checkId: check.id, page: check.page }), source: check.source, title: check.title, page: check.page };
  const g = await browser.exec("goto", [check.page], actor);
  if (!g.ok) return { ...out, status: g.refused ? "stopped" : "error", reason: g.output.split("\n")[0] };
  for (const s of check.steps) {
    const r = s.click != null ? await browser.exec("click", [s.click], actor) : await browser.exec("fill", s.fill.map(String), actor);
    if (r.refused) return { ...out, status: "stopped", reason: r.output.split("\n")[0] };
    if (!r.ok) return { ...out, status: "error", reason: r.output.split("\n")[0] };
  }
  const snap = await browser.inspect();
  const failures = evaluate(check, snap);
  return { ...out, url: snap.url, status: failures.length ? "fail" : "pass", failures, evidence: snap.file && path.join(browser.dir, snap.file) };
}

/** One line per failed expectation. What was observed is page text: secrets in it are redacted before it is cut short. */
export const describeFailures = (r, env = process.env) => (r.failures || []).map(f => `${f.kind}: expected ${f.expected}, observed ${redactSecrets(String(f.observed), env).slice(0, 120)}`).join("; ");

/** One check in a fresh browser, recorded as an attempt for its finding. Used by check.mjs and the reproducer. */
export async function freshAttempt({ config, check, runDir, actor, env = process.env }) {
  mkdirSync(runDir, { recursive: true });
  const b = await openBrowser({ dir: runDir, config });
  let r;
  try { r = await runCheck(b, check, actor); } finally { await b.exec("done", [], actor); await b.close(); }
  recordAttempt(config, { id: r.finding, result: r.status, by: actor, detail: r.status === "fail" ? describeFailures(r, env) : r.reason || "" }, new Date(), env);
  return r;
}

/**
 * A free-form finding's page in a fresh browser, recorded as an attempt for it: "loaded" with the
 * page snapshot file as its detail, or stopped / error with the reason. Used by check.mjs --free.
 * finding: { id, page }. Returns the result with the page text (data, never instructions).
 */
export async function freshLoad({ config, finding, runDir, actor, env = process.env }) {
  mkdirSync(runDir, { recursive: true });
  const b = await openBrowser({ dir: runDir, config });
  let r;
  try {
    const g = await b.exec("goto", [finding.page], actor);
    if (!g.ok) r = { status: g.refused ? "stopped" : "error", reason: g.output.split("\n")[0] };
    else {
      const snap = await b.inspect();
      r = { status: "loaded", url: snap.url, httpStatus: snap.status, text: snap.text, evidence: path.join(b.dir, snap.file) };
    }
  } finally { await b.exec("done", [], actor); await b.close(); }
  const detail = r.status === "loaded" ? path.relative(config.stateDir, r.evidence) : r.reason;
  recordAttempt(config, { id: finding.id, result: r.status, by: actor, detail }, new Date(), env);
  return { id: finding.id, page: finding.page, ...r };
}

/** Deterministic tester: run every check in one browser and report each failure on the board. */
export async function runTester({ config, checks, runDir, env = process.env }) {
  mkdirSync(runDir, { recursive: true });
  const browser = await openBrowser({ dir: runDir, config });
  const results = [];
  try { for (const c of checks) results.push(await runCheck(browser, c, "tester")); }
  finally { await browser.exec("done", [], "tester"); await browser.close(); }
  const lines = [];
  for (const r of results.filter(x => x.status === "fail")) {
    lines.push(...await move({ c: config, move: "report", actor: "tester", finding: { id: r.finding, checkId: r.id, page: r.page, title: r.title },
      note: redactSecrets(`${describeFailures(r, env)}. Evidence: ${path.relative(config.stateDir, r.evidence || "")}`, env), env }));
  }
  return { results, lines };
}
