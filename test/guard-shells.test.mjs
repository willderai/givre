// The guard against real shells. The hook command, exactly as settings/<role>.json registers it,
// refuses shell expansion under /bin/sh, bash and zsh; every command the role prompts tell a
// role to run still passes; and for each allowed command the argv that sh, bash and zsh pass
// equals the guard's own parse (so the guard checks the words the program will get).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as guard from "../bin/guard.mjs";
import { EXPANSIONS } from "./helpers/shell-cases.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ROLES = ["tester", "reproducer"];
const which = name => spawnSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
// Each shell, as a name and the arguments before the command string.
const SHELLS = [
  ["sh", "/bin/sh", ["-c"]],
  ["bash", which("bash"), ["-c"]],
  ["bash (extglob)", which("bash"), ["-O", "extglob", "-c"]],
  ["zsh", which("zsh"), ["-c"]],
  ["zsh (extendedglob, kshglob, magicequalsubst)", which("zsh"), ["-o", "extendedglob", "-o", "kshglob", "-o", "magicequalsubst", "-c"]],
];

// A scratch dir with files a glob could match, used as HOME (so ~ would differ) and as cwd.
const scratch = mkdtempSync(join(tmpdir(), "guard-shells-"));
for (const f of ["a", "b", "x", "pwned-not"]) writeFileSync(join(scratch, f), "");
mkdirSync(join(scratch, "bin"));
const ARGV = join(scratch, "argv.mjs");
writeFileSync(ARGV, "console.log(JSON.stringify(process.argv.slice(2)));\n");
const shellEnv = { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(":"), HOME: scratch, ZDOTDIR: scratch };
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

// Words to compare in bulk: every plain word of up to 3 characters (4 for the = and : mix) over
// characters with a meaning in some shell, and every double-quoted word of 0 to 2 printable
// characters. The guard accepts some; each accepted one must reach the program unchanged.
const PLAIN_CHARS = ["a", "0", "=", ":", ",", "/", "-", ".", "%", "+", "@", "_", "~", "&", ";", "|"];
const words = (chars, n) => (n === 0 ? [""] : words(chars, n - 1).flatMap(w => chars.map(c => w + c)));
const PRINTABLE = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).filter(c => c !== '"');
const WORDS = [...new Set([...[1, 2, 3].flatMap(n => words(PLAIN_CHARS, n)), ...words(["a", "=", ":", ","], 4),
  ...[0, 1, 2].flatMap(n => words(PRINTABLE, n)).map(w => `"${w}"`)])];

const hookOf = role => JSON.parse(readFileSync(join(ROOT, "settings", `${role}.json`), "utf8")).hooks.PreToolUse.find(h => h.matcher === "*").hooks[0].command;
const runHook = (shell, pre, role, command) => spawnSync(shell, [...pre, hookOf(role)], { cwd: ROOT, encoding: "utf8", timeout: 15000,
  env: { ...shellEnv, HOME: scratch, CLAUDE_PROJECT_DIR: ROOT, AGENT_SYSTEM_ROLE: role }, input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }) }).status;

// Every command the role prompts tell a role to run, with realistic values in the placeholders.
// A bare placeholder whose value needs quoting gets double quotes, as the Rules line says.
const VALUES = {
  "<url or /path>": ["/pricing", "http://127.0.0.1:4173/", '"http://127.0.0.1:4173/search?q=sign+up"', '"/search?q=a,b"', '"/p?a=1&b=2"'],
  "<path>": ["/docs", '"/search?q=sign up"'],
  "<check-id>": ["home-signup-label"],
  "<finding-id>": ["f-3c9a1e07b2d4"],
  "<name>": ["home-page"],
  "[chunk]": ["", "2"],
  '"<visible text or selector>"': ['"Get started"', '"button#signup"'],
  '"<label>"': ['"Email"'],
  '"<value>"': ['"tester@example.com"'],
};
const NOTES = ['"the button\'s label says Get started, not Sign up"', '"Sign up (step 2 of 3): 50% off, see #promo?"'];
function fill(cmd) {
  const holes = [...cmd.matchAll(/"<[^>]*>"|<[^>]*>|\[chunk\]/g)].map(m => m[0]);
  const lists = holes.map(h => VALUES[h] ?? (h.startsWith('"') ? NOTES : assert.fail(`no test value for ${h} in "${cmd}"`)));
  const n = Math.max(1, ...lists.map(l => l.length));
  return Array.from({ length: n }, (_, i) => {
    let k = 0;
    return cmd.replace(/"<[^>]*>"|<[^>]*>|\[chunk\]/g, () => lists[k][i % lists[k++].length]).replace(/ +$/, "");
  });
}
function promptCommands(role) {
  const md = readFileSync(join(ROOT, "roles", `${role}.md`), "utf8");
  const cmds = [...md.matchAll(/`(node bin\/[^`]+)`/g)].map(m => m[1]);
  // The tester's browser command line lists browse subcommands; both roles may run them.
  const line = /## Browser commands\n\n(.*)/.exec(readFileSync(join(ROOT, "roles", "tester.md"), "utf8"))[1];
  for (const m of line.matchAll(/`([^`]+)`/g)) cmds.push(m[1].startsWith("node ") ? m[1] : `node bin/browse.mjs ${m[1]}`);
  return [...new Set(cmds)].flatMap(fill);
}

test("every command the role prompts give passes refusal() and the registered hook under /bin/sh", () => {
  for (const role of ROLES) {
    const cmds = promptCommands(role);
    assert.ok(cmds.length >= 10, `${role}: only ${cmds.length} prompt commands found`);
    assert.ok(cmds.some(c => c.includes("?")) && cmds.some(c => c.includes("'")), `${role}: no sample with ? or an apostrophe`);
    for (const c of cmds) {
      assert.equal(guard.refusal(role, "Bash", { command: c }), null, `${role}: ${c}`);
      assert.equal(runHook("/bin/sh", ["-c"], role, c), 0, `${role} hook: ${c}`);
    }
  }
});

for (const [name, path, pre] of SHELLS) {
  test(`the hook as registered refuses shell expansion when run by ${name}`, t => {
    if (!path) return t.skip(`${name.split(" ")[0]} is not installed`);
    for (const role of ROLES) for (const c of EXPANSIONS) assert.equal(runHook(path, pre, role, c), 2, `${role} under ${name}: ${c}`);
    assert.equal(runHook(path, pre, "tester", "node bin/findings.mjs show"), 0);
    assert.equal(runHook(path, pre, "tester", 'node bin/browse.mjs goto "/p?a=1&b=2"'), 0);
  });

  test(`${name} passes exactly the argv the guard parsed, for every allowed command`, t => {
    if (!path) return t.skip(`${name.split(" ")[0]} is not installed`);
    assert.equal(typeof guard.parseCommand, "function", "guard.mjs exports parseCommand");
    const samples = [...new Set([...promptCommands("tester"), ...promptCommands("reproducer"),
      'node bin/findings.mjs report --free "/docs" "Odd ~ {a,b} *.md [x] =node (y)" "seen"', 'node bin/browse.mjs fill "Name" ""',
      "node bin/browse.mjs goto http://127.0.0.1:4173/a,b@c%20d+e=f:g", "node bin/browse.mjs goto -",
      'node bin/findings.mjs report --free "/docs" "a;b|c<d>e&f && g || h >| i <> j &> k |& l 2>&1" "a==node b=x:=node café"'])];
    for (const c of samples) {
      const parsed = guard.parseCommand(c);
      assert.ok(parsed.argv, `guard could not parse ${c}: ${parsed.error}`);
      const swapped = c.replace(/^node bin\/[a-z-]+\.mjs/, `node ${ARGV}`);
      const r = spawnSync(path, [...pre, swapped], { cwd: scratch, env: shellEnv, encoding: "utf8", timeout: 15000 });
      assert.equal(r.status, 0, `${name}: ${swapped}: ${r.stderr}`);
      assert.deepEqual(JSON.parse(r.stdout), parsed.argv.slice(2), `${name}: ${c}`);
    }
  });

  test(`${name} passes exactly the guard's parse for every plain word up to 3 characters and every quoted pair`, t => {
    if (!path) return t.skip(`${name.split(" ")[0]} is not installed`);
    const want = WORDS.filter(w => guard.parseCommand(w).argv).map(w => guard.parseCommand(w).argv[0]);
    assert.ok(want.length > 5000, `only ${want.length} words accepted`);
    const quoted = WORDS.filter(w => w.startsWith('"')).map(w => [w, guard.parseCommand(w).argv?.[0]]).filter(([, a]) => a !== undefined);
    assert.ok(quoted.some(([, a]) => a.includes("&")) && quoted.some(([, a]) => a.includes(";")), "no quoted ; or & in the sample");
    const r = spawnSync(path, [...pre, `node ${ARGV} ${WORDS.filter(w => guard.parseCommand(w).argv).join(" ")}`], { cwd: scratch, env: shellEnv, encoding: "utf8", timeout: 30000, maxBuffer: 1 << 24 });
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    const got = JSON.parse(r.stdout);
    const k = want.findIndex((w, j) => got[j] !== w);
    assert.equal(k, -1, `${name}: the guard read ${JSON.stringify(want[k])}, the shell passed ${JSON.stringify(got[k])}`);
    assert.equal(got.length, want.length);
  });
}
