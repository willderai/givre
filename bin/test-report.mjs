#!/usr/bin/env node
// test-report: the deterministic fallback and the offline demo. The primary path is the two
// Claude Code roles, started with bin/run-role.mjs (see README.md).
//
//   test-report run  [--config <file>]    tester + reproducer without a model, same board and Willder calls
//   test-report demo [--out <dir>]        offline: bundled fixture site, example plan, fake Willder
//   test-report show [--config <file>]    the findings board
//
// With no command it prints the usage (exit 0); an unknown command exits 64, any other failure 1.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cliConfig, EX_USAGE, UsageError } from "../src/cli-config.mjs";
import { normaliseConfig } from "../src/config.mjs";
import { loadPlan } from "../src/plan.mjs";
import { runPipeline } from "../src/pipeline.mjs";
import { formatBoard, readBoard } from "../src/findings.mjs";
import { DISPLAY_NAME, NAME } from "../src/name.mjs";

const DEMO_MARKER = ".test-report-demo";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const cmd = args.shift();
const opt = k => { const i = args.indexOf(k); if (i === -1) return null; const v = args[i + 1]; args.splice(i, 2); return v; };

function print(s, c, env = process.env) {
  console.log(`${DISPLAY_NAME} (fallback, no model): ${s.checks} checks, ${s.pass} pass, ${s.fail} fail, ${s.stopped} stopped by a hard stop, ${s.error} error`);
  console.log(`reproducer: ${s.confirmed} confirmed, ${s.flaky} flaky`);
  for (const r of s.results) console.log(`  ${r.status.padEnd(7)} ${r.id}${r.reason ? `  (${r.reason})` : ""}`);
  for (const l of s.lines.filter(l => !l.startsWith("willder: recorded"))) console.log(`  ${l}`);
  const recorded = s.lines.filter(l => l.startsWith("willder: recorded")).length;
  console.log(`willder: ${recorded} fact(s) recorded${env.WILLDER_FAKE ? ` in the fake (${env.WILLDER_FAKE})` : ""}`);
  console.log(`\nboard (${s.board}):\n${formatBoard(readBoard(c))}`);
}

async function main() {
  if (cmd === "run") {
    const c = cliConfig(args);
    print(await runPipeline({ config: c, checks: loadPlan(c.plan) }), c);
  } else if (cmd === "demo") {
    const { startFixture } = await import("../fixtures/server.mjs");
    const out = path.resolve(opt("--out") || "out/demo");
    mkdirSync(out, { recursive: true });
    // Start from a clean demo state, so a second run prints the same counts as the first.
    // Only a state dir this demo created (it carries the marker) is ever deleted.
    const state = path.join(out, "state");
    const marker = path.join(state, DEMO_MARKER);
    if (existsSync(state) && !existsSync(marker)) {
      throw new UsageError(`${NAME}: refusing to delete ${state}: it was not created by the demo (no ${DEMO_MARKER} marker inside). Nothing was deleted; pick an empty --out directory.`);
    }
    rmSync(state, { recursive: true, force: true });
    mkdirSync(state, { recursive: true });
    writeFileSync(marker, "created by test-report demo; safe to delete\n");
    if (!process.env.WILLDER_FAKE) rmSync(path.join(out, "fake-willder.json"), { force: true });
    // The demo never reaches a real Willder: always the fake, and no token in the pipeline's env.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^WILLDER_.*TOKEN/.test(k)));
    env.WILLDER_FAKE = process.env.WILLDER_FAKE || path.join(out, "fake-willder.json");
    const fx = await startFixture(0);
    try {
      const ex = JSON.parse(readFileSync(path.join(ROOT, "examples/fixture/config.json"), "utf8"));
      const c = normaliseConfig({ ...ex, target: fx.base + "/", allowHosts: [fx.host], stateDir: path.join(out, "state"), controls: path.join(ROOT, "controls.json") }, path.join(ROOT, "examples/fixture"));
      console.log(`fixture site on ${fx.base} (offline, bundled)`);
      print(await runPipeline({ config: c, checks: loadPlan(c.plan), env }), c, env);
      console.log(`fixture saw ${fx.writes().length} non-GET request(s)`);
    } finally { await fx.close(); }
  } else if (cmd === "show") {
    console.log(formatBoard(readBoard(cliConfig(args))));
  } else {
    const usage = `usage: ${NAME} run|demo|show  (the Claude Code roles: node bin/run-role.mjs tester|reproducer; see README.md)`;
    if (cmd) throw new UsageError(`unknown command "${cmd}"; ${usage}`);
    console.log(usage);
  }
}
main().catch(e => {
  console.error(e instanceof UsageError ? e.message : `${NAME}: ${e.message}`);
  process.exitCode = e instanceof UsageError ? EX_USAGE : 1;
});
