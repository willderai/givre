#!/usr/bin/env node
// The findings board helper. Every board move goes through here.
//
//   node bin/findings.mjs show
//   node bin/findings.mjs report <check-id> "<what you saw>"                       tester
//   node bin/findings.mjs report --free "<page>" "<title>" "<what you saw>"        tester (not in the plan)
//   node bin/findings.mjs confirm|flaky <finding-id> "<note>"                      reproducer
//   node bin/findings.mjs handoff|close <finding-id> "<note>"                      a person
//   node bin/findings.mjs note <finding-id> "<note>"                               anyone
//
// Exit 0 when the move is made, 64 for a malformed command line, 1 for any other error (a move
// the board refuses, a bad config).
import { cliConfig, actorFromEnv, EX_USAGE, UsageError } from "../src/cli-config.mjs";
import { BoardError, currentItems, findingId, formatBoard, move, readBoard } from "../src/findings.mjs";
import { loadPlan } from "../src/plan.mjs";

const args = process.argv.slice(2);
const USAGE = 'usage: findings.mjs show | report <check-id> "<seen>" | report --free "<page>" "<title>" "<seen>" | confirm|flaky|handoff|close|note <finding-id> "<note>"';
async function main() {
  const c = cliConfig(args);
  const [cmd, ...rest] = args;
  const actor = actorFromEnv();
  const checks = c.plan ? loadPlan(c.plan) : [];
  if (cmd === "show") return console.log(formatBoard(readBoard(c)));
  if (cmd === "report") {
    if (rest[0] === "--free") {
      const [, page, title, ...seen] = rest;
      if (!page || !title) throw new UsageError('usage: findings.mjs report --free "<page>" "<title>" "<what you saw>"; give the page path, a short title and what you saw');
      return console.log((await move({ c, move: "report", actor, finding: { id: findingId({ page, title }), page, title }, note: seen.join(" ") || "(no detail)" })).join("\n"));
    }
    if (!rest[0]) throw new UsageError(`usage: findings.mjs report <check-id> "<what you saw>"; give a check id from the plan, or use report --free "<page>" "<title>" "<what you saw>" for something the plan does not cover`);
    const check = checks.find(k => k.id === rest[0]);
    if (!check) throw new UsageError(`No check "${rest[0]}" in the plan ${c.plan ?? "(config.plan is not set)"}. For something the plan does not cover, use report --free.`);
    const finding = { id: findingId({ checkId: check.id, page: check.page }), checkId: check.id, page: check.page, title: check.title };
    return console.log((await move({ c, move: "report", actor, finding, note: rest.slice(1).join(" ") })).join("\n"));
  }
  if (["confirm", "flaky", "handoff", "close", "note"].includes(cmd)) {
    const id = rest[0];
    if (!id) throw new UsageError(`usage: findings.mjs ${cmd} <finding-id> "<note>"; node bin/findings.mjs show lists the ids`);
    if (!currentItems(readBoard(c)).some(r => r.id === id)) throw new BoardError(`No finding ${id} on the board.`);
    const check = checks.find(k => findingId({ checkId: k.id, page: k.page }) === id);
    return console.log((await move({ c, move: cmd, actor, finding: { id, checkId: check?.id }, note: rest.slice(1).join(" ") })).join("\n"));
  }
  throw new UsageError(cmd ? `unknown command "${cmd}". ${USAGE}` : USAGE);
}
main().catch(e => {
  console.error(e instanceof BoardError || e instanceof UsageError ? e.message : `findings: ${e.message}`);
  process.exitCode = e instanceof UsageError ? EX_USAGE : 1;
});
