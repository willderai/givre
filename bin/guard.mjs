#!/usr/bin/env node
// The guard: a Claude Code PreToolUse hook in each role's settings file, registered for every
// tool (matcher "*"). A role may run only its own few commands, one plain command per call:
//
//   tester      node bin/browse.mjs <command> ...
//               node bin/findings.mjs show | report ...
//               node bin/willder.mjs read tester
//   reproducer  node bin/check.mjs <check-id>
//               node bin/check.mjs --free <finding-id>
//               node bin/browse.mjs <command> ...
//               node bin/findings.mjs show | confirm | flaky | note ...
//               node bin/willder.mjs read reproducer
//
// Everything else is refused: other tools, other programs, variable assignments in front of a
// command, a --config argument (the runner sets the session's config), and shell syntax that
// could build or chain another command ($, backticks, newlines, backslashes, and ;, &, |, <, >
// outside double quotes). Each argument is one space from the next and is either plain (letters,
// digits and . _ / : @ % + , = -, not starting with = and with no == or :=) or wrapped in double
// quotes (with no $, backtick, backslash, ! or control character inside; ; & | < > are plain
// text there), so sh, bash and zsh all pass exactly the words the guard read: no glob, brace,
// tilde, EQUALS, magicequalsubst or zsh glob qualifier can expand. Printing
// "guard: allow" and exit 0 lets a call through to the permission rules; the hook command in
// settings/<role>.json refuses every other outcome.
// These are rules the runner follows on this machine, not a server guarantee.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ALLOW = "guard: allow";
// A plain word, and the text of a double-quoted one. RULES and parseCommand accept the same words.
// A plain word has no == or := (zsh's magicequalsubst expands =cmd after the first = or a colon).
const PLAIN = "(?![^ ]*[=:]=)[A-Za-z0-9._/:@%+,-][A-Za-z0-9._/:@%+,=-]*";
const QUOTED = '[^"$`\\\\!\\x00-\\x1f\\x7f]*';
const ARGS = `(?: (?:"${QUOTED}"|${PLAIN}))*`;
const RULES = {
  tester: [
    new RegExp(`^node bin/browse\\.mjs (?:goto|text|links|click|fill|escape|screenshot|back|note|done)${ARGS}$`),
    new RegExp(`^node bin/findings\\.mjs (?:show|report)${ARGS}$`),
    /^node bin\/willder\.mjs read tester$/,
  ],
  reproducer: [
    /^node bin\/check\.mjs [A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
    /^node bin\/check\.mjs --free f-[0-9a-f]{12}$/,
    new RegExp(`^node bin/browse\\.mjs (?:goto|text|links|click|fill|escape|screenshot|back|note|done)${ARGS}$`),
    new RegExp(`^node bin/findings\\.mjs (?:show|confirm|flaky|note)${ARGS}$`),
    /^node bin\/willder\.mjs read reproducer$/,
  ],
};
const SHELL = /[$`;&|<>\\\n\r]/;

/**
 * Split a command into the argv every POSIX-ish shell (sh, bash, zsh) passes for it: returns
 * { argv }, or { error } naming the word a shell could expand or split and how to fix it.
 */
export function parseCommand(cmd) {
  const argv = [];
  for (let i = 0; ; i++) {
    if (cmd[i] === '"') {
      const end = cmd.indexOf('"', i + 1);
      if (end === -1) return { error: "a double quote is not closed" };
      const text = cmd.slice(i + 1, end);
      if (!new RegExp(`^${QUOTED}$`).test(text)) return { error: `inside double quotes use no $, backticks, backslashes, ! or control characters (in "${text}")` };
      argv.push(text);
      i = end + 1;
      if (i < cmd.length && cmd[i] !== " ") return { error: "a quoted word runs into plain text: wrap the whole argument in double quotes" };
    } else {
      const end = cmd.indexOf(" ", i) === -1 ? cmd.length : cmd.indexOf(" ", i);
      const word = cmd.slice(i, end);
      if (!word) return { error: "put exactly one space between words" };
      if (!new RegExp(`^${PLAIN}$`).test(word)) {
        return { error: `${word} has characters a shell may expand (* ? [ ] { } ~ ( ) ' # ! ^, a leading =, == or := and others): wrap it in double quotes` };
      }
      argv.push(word);
      i = end;
    }
    if (i >= cmd.length) return { argv };
  }
}

/** Why the call is refused, or null when it may go on to the permission rules. */
export function refusal(role, tool, input) {
  if (!RULES[role]) return `unknown role "${role}"`;
  if (process.env.AGENT_SYSTEM_ROLE && process.env.AGENT_SYSTEM_ROLE !== role) return "the session's role does not match this guard";
  if (tool !== "Bash") return `the ${role} may use only its Bash commands, not ${tool}`;
  const cmd = String(input?.command ?? "").replace(/^[ \t\n]+|[ \t\n]+$/g, ""); // only what every shell skips
  if (!cmd) return "empty command";
  // ; & | < > are text inside a double-quoted word; parseCommand then checks every word.
  if (SHELL.test(cmd.replace(/(^| )"[^"]*"(?= |$)/g, '$1""'))) return "one plain command per call: no $, backticks, backslashes or newlines, and no ;, &, |, < or > outside double quotes";
  const parsed = parseCommand(cmd);
  if (parsed.error) return parsed.error;
  if (parsed.argv.some(a => a === "--config" || a.startsWith("--config="))) return "no --config in a role session: the runner set this session's config, so drop --config and its file";
  if (!RULES[role].some(r => r.test(cmd))) return `not one of the ${role}'s commands (see roles/${role}.md)`;
  return null;
}

function main() {
  const role = process.argv[2];
  let event = {};
  try { event = JSON.parse(readFileSync(0, "utf8") || "{}"); } catch { console.error("guard: unreadable hook input"); process.exit(2); }
  const why = refusal(role, event.tool_name, event.tool_input);
  if (why) { console.error(`guard: refused: ${why}. When a command is refused, do not look for a way around it.`); process.exit(2); }
  console.log(ALLOW);
}
const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) main();
