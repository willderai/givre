// Deterministic reproducer (the fallback when no Claude Code session is used): every
// finding in "reported" that comes from a plan check is re-run reproduceRuns times, each in
// a fresh browser, then confirmed (all failed) or logged as flaky (one passed). A re-run that
// errored or was stopped proves nothing, so then the finding stays reported with a note and
// the next run tries again. Free-form findings need the agent reproducer and stay reported.
import path from "node:path";
import { currentItems, move, readBoard, findingId } from "./findings.mjs";
import { freshAttempt } from "./tester.mjs";
import { redactSecrets } from "./secrets.mjs";

/** Re-run every reported plan-check finding and move it: confirmed, flaky, or a note when inconclusive. */
export async function runReproducer({ config, checks, runDir, env = process.env }) {
  const byFinding = new Map(checks.map(c => [findingId({ checkId: c.id, page: c.page }), c]));
  const open = currentItems(readBoard(config)).filter(r => r.state === "reported");
  const out = [], lines = [];
  for (const item of open) {
    const check = byFinding.get(item.id);
    if (!check) { lines.push(`${item.id}: free-form finding, left for the agent reproducer`); continue; }
    const runs = [];
    for (let i = 1; i <= config.reproduceRuns; i++) {
      runs.push(await freshAttempt({ config, check, runDir: path.join(runDir, `${check.id}-${i}`), actor: "reproducer", env }));
    }
    const attempts = runs.map(r => r.status);
    const said = runs.map(r => (r.status === "pass" || r.status === "fail" ? r.status : `${r.status} (${redactSecrets(r.reason || "no reason given", env).slice(0, 120)})`)).join(", ");
    const finding = { id: item.id, checkId: check.id };
    if (!attempts.includes("pass") && !attempts.every(s => s === "fail")) {
      lines.push(...await move({ c: config, move: "note", actor: "reproducer", finding, env,
        note: `${config.reproduceRuns} fresh re-runs inconclusive: ${said}. An errored or stopped re-run proves nothing; left reported for the next run` }));
      out.push({ id: item.id, check: check.id, verdict: "inconclusive", attempts });
      continue;
    }
    const verdict = attempts.includes("pass") ? "flaky" : "confirm";
    lines.push(...await move({ c: config, move: verdict, actor: "reproducer", finding, note: `${config.reproduceRuns} fresh re-runs: ${said}`, env }));
    out.push({ id: item.id, check: check.id, verdict: verdict === "confirm" ? "confirmed" : "flaky", attempts });
  }
  return { reproduced: out, lines };
}
