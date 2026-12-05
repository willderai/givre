#!/usr/bin/env node
// A stand-in for `claude -p`, for offline tests of the agent wiring. No model is called.
// It plays a scripted session: for each step in $STUB_DIR/<AGENT_SYSTEM_ROLE>.json
// ({ tool, input }), it runs the PreToolUse hook from the --settings file exactly as Claude
// Code would, and runs the Bash command only when the hook lets it through. Everything is
// logged to $STUB_LOG as JSON lines; environment values are never logged, only names.
import { appendFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const args = process.argv.slice(2);
if (args[0] === "--version") { console.log(process.env.FAKE_CLAUDE_VERSION || "2.1.300 (Claude Code)"); process.exit(0); }
const log = rec => appendFileSync(process.env.STUB_LOG, JSON.stringify(rec) + "\n");
const role = process.env.AGENT_SYSTEM_ROLE;
const settings = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
const hook = settings.hooks.PreToolUse.find(h => h.matcher === "*").hooks[0].command;
const credVars = Object.keys(process.env).filter(n => /^WILLDER_\w*TOKEN/i.test(n));
log({ kind: "start", role, cwd: process.cwd(), credVars, configDir: !!process.env.WILLDER_CONFIG_DIR,
  strictMcp: args.includes("--strict-mcp-config"), mcpConfig: args[args.indexOf("--mcp-config") + 1], mode: args[args.indexOf("--permission-mode") + 1],
  promptHasPlan: /home-signup-label/.test(args[args.indexOf("-p") + 1] || "") });
const script = JSON.parse(readFileSync(path.join(process.env.STUB_DIR, `${role}.json`), "utf8"));
for (const step of script) {
  const h = spawnSync("/bin/sh", ["-c", hook], { cwd: process.cwd(), env: { ...process.env, CLAUDE_PROJECT_DIR: process.cwd() },
    input: JSON.stringify({ tool_name: step.tool, tool_input: step.input }), encoding: "utf8" });
  if (h.status !== 0) { log({ kind: "tool", tool: step.tool, cmd: step.input.command, hook: h.status, refused: true }); continue; }
  const r = spawnSync("/bin/sh", ["-c", step.input.command], { cwd: process.cwd(), env: process.env, encoding: "utf8", timeout: 120000 });
  log({ kind: "tool", tool: step.tool, cmd: step.input.command, hook: 0, exit: r.status, out: (r.stdout + r.stderr).slice(0, 400) });
}
log({ kind: "end", role });
