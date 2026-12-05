// The deterministic fallback, end to end: tester -> reproducer -> board (+ Willder when set).
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { runTester } from "./tester.mjs";
import { runReproducer } from "./reproducer.mjs";

/** Run the deterministic tester, then the reproducer, and write summary.json; returns the counts and lines to print. */
export async function runPipeline({ config, checks, env = process.env }) {
  const runDir = path.join(config.stateDir, "runs", `fallback-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  mkdirSync(runDir, { recursive: true });
  const t = await runTester({ config, checks, runDir: path.join(runDir, "tester"), env });
  const r = await runReproducer({ config, checks, runDir: path.join(runDir, "reproducer"), env });
  const count = s => t.results.filter(x => x.status === s).length;
  const summary = {
    runDir, board: path.join(config.stateDir, "board.tsv"),
    checks: t.results.length, pass: count("pass"), fail: count("fail"), stopped: count("stopped"), error: count("error"),
    confirmed: r.reproduced.filter(x => x.verdict === "confirmed").length, flaky: r.reproduced.filter(x => x.verdict === "flaky").length,
    results: t.results.map(x => ({ id: x.id, status: x.status, finding: x.finding, ...(x.reason ? { reason: x.reason } : {}) })),
    lines: [...t.lines, ...r.lines],
  };
  writeFileSync(path.join(runDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  return summary;
}
