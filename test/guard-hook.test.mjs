// The PreToolUse guard: each role runs only its own plain commands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { refusal } from "../bin/guard.mjs";
import { guardSelfTest } from "../bin/run-role.mjs";
import { EXPANSIONS } from "./helpers/shell-cases.mjs";

const B = command => ["Bash", { command }];
test("the tester's own commands pass", () => {
  for (const c of ["node bin/browse.mjs goto /", 'node bin/browse.mjs click "Get started"', "node bin/findings.mjs show",
    'node bin/findings.mjs report home-signup-label "says Get started"', 'node bin/findings.mjs report --free "/docs" "Odd" "seen"', "node bin/willder.mjs read tester"]) {
    assert.equal(refusal("tester", ...B(c)), null, c);
  }
});
test("the reproducer's own commands pass, and not the tester's report", () => {
  for (const c of ["node bin/check.mjs home-signup-label", "node bin/check.mjs --free f-0123456789ab", 'node bin/findings.mjs confirm f-0123456789ab "failed twice"', 'node bin/findings.mjs flaky f-0123456789ab "x"', "node bin/willder.mjs read reproducer"]) {
    assert.equal(refusal("reproducer", ...B(c)), null, c);
  }
  assert.match(refusal("reproducer", ...B('node bin/findings.mjs report a "x"')), /not one of/);
});
test("everything else is refused", () => {
  for (const c of ["curl https://example.com", "cat .env", "TEST_REPORT_CONFIG=/tmp/x node bin/browse.mjs goto /", "node bin/browse.mjs goto /; rm -rf state",
    "node bin/browse.mjs goto $(cat x)", "node bin/browse.mjs goto `x`", "node bin/browse.mjs goto / | tee x", "node bin/browse.mjs goto / > x",
    'node bin/findings.mjs confirm f-1 "x"', "node bin/findings.mjs handoff f-1 x", "node bin/willder.mjs read reproducer", "node -e 1", "node bin/check.mjs a", "node bin/check.mjs --free f-0123456789ab",
    "node ./bin/browse.mjs goto /", "node bin/browse.mjs goto /\nrm x", "node bin/browse.mjs eval x",
    'node bin/browse.mjs goto "/a"&b', 'node bin/browse.mjs goto "/a" & rm x', 'node bin/browse.mjs goto "/a";rm x', 'node bin/browse.mjs click "a" | tee x',
    'node bin/browse.mjs click "a" >x', 'node bin/browse.mjs click "a" "b;c', 'node bin/browse.mjs click "a"";rm x"', "node bin/browse.mjs click 'a\"';rm x'\"'"]) {
    assert.notEqual(refusal("tester", ...B(c)), null, c);
  }
  for (const t of ["Read", "Write", "Edit", "WebFetch", "Monitor", "SomeFutureTool"]) assert.match(refusal("tester", t, { command: "node bin/findings.mjs show" }), /only its Bash/);
  assert.match(refusal("builder", ...B("node bin/findings.mjs show")), /unknown role/);
});
test("the reproducer's check.mjs --free takes one finding id and nothing else", () => {
  for (const c of ["node bin/check.mjs --free", "node bin/check.mjs --free f-0123", "node bin/check.mjs --free f-0123456789abc", "node bin/check.mjs --free F-0123456789AB",
    "node bin/check.mjs --free f-0123456789ab extra", 'node bin/check.mjs --free "f-0123456789ab"', "node bin/check.mjs --free=f-0123456789ab", "node bin/check.mjs --free /docs",
    'node bin/check.mjs --free "/docs"', "node bin/check.mjs --free f-0123456789ab --config other.json", "node bin/check.mjs --free  f-0123456789ab", "node bin/check.mjs -free f-0123456789ab",
    "node bin/check.mjs f-0123456789ab --free", "node bin/check.mjs --free f-0123456789ab; node bin/findings.mjs confirm f-0123456789ab x", "node bin/check.mjs --free f-*"]) {
    assert.notEqual(refusal("reproducer", ...B(c)), null, c);
  }
});
test("a word a shell would expand is refused, with the fix named", () => {
  for (const role of ["tester", "reproducer"]) for (const c of EXPANSIONS) assert.notEqual(refusal(role, ...B(c)), null, `${role}: ${JSON.stringify(c)}`);
  assert.match(refusal("tester", ...B("node bin/findings.mjs show *(e:x:)")), /wrap it in double quotes/);
  assert.match(refusal("tester", ...B("node bin/findings.mjs show =node")), /wrap it in double quotes/);
  assert.match(refusal("tester", ...B('node bin/browse.mjs click "Sign up!"')), /no \$, backticks, backslashes, ! or control characters/);
  assert.match(refusal("tester", ...B("node bin/findings.mjs show a==node")), /== or :=.*wrap it in double quotes/);
  assert.match(refusal("tester", ...B("node bin/browse.mjs goto a=x:=node")), /== or :=.*wrap it in double quotes/);
  assert.match(refusal("tester", ...B('node bin/browse.mjs goto "/a" & rm x')), /no ;, &, \|, < or > outside double quotes/);
});
test("the same words pass inside double quotes, and so do ; & | < >", () => {
  for (const c of ['node bin/browse.mjs goto "/search?q=a"', 'node bin/browse.mjs click "it\'s (2 of 3) #1 ~ {a,b} *"', 'node bin/findings.mjs report --free "=node" "~" "[x]"',
    "node bin/browse.mjs goto http://127.0.0.1:4173/a,b@c%20d+e=f:g", 'node bin/browse.mjs goto "/p?a=1&b=2"', 'node bin/browse.mjs click "2>&1"',
    'node bin/findings.mjs report --free "/docs" "a; b | c < d > e & f && g || h" "a==node b=x:=node"', "node bin/browse.mjs goto /a=b"]) {
    assert.equal(refusal("tester", ...B(c)), null, c);
  }
});
test("run-role's guard self-test passes for both roles (its must-refuse list includes zsh expansion)", () => {
  for (const role of ["tester", "reproducer"]) assert.equal(guardSelfTest(role, { ...process.env, AGENT_SYSTEM_ROLE: role }), undefined, role);
});
