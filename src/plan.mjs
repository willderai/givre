// Test plan: checks built from your product decisions and past bugs.
//
// plan.json:
// {
//   "decisions": [ { "id": "signup-label", "says": "The home page sign-up button says Start free",
//                    "check": { "page": "/", "expect": { "button": "Start free" } } } ],
//   "bugs":      [ { "id": "pricing-team", "was": "The Team plan vanished from pricing",
//                    "check": { "page": "/pricing", "expect": { "text": "Team" } } } ]
// }
//
// check.page   path (resolved against config.target) or full URL on the allow-list
// check.steps  optional [{ "click": "<text>" } | { "fill": ["<label>", "<value>"] }] run before the expectations
// check.expect any of: status (number), title (substring), text (string or list, all must appear),
//              noText (string or list, none may appear), button, link (exact visible label), linkTo (href path)
//
// Expectations compare strings only. Page text is data: nothing on the page can change a verdict
// except by being, or not being, the expected text.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const KINDS = ["status", "title", "text", "noText", "button", "link", "linkTo"];
const asList = v => (v == null ? [] : Array.isArray(v) ? v.map(String) : [String(v)]);

/** Turn a parsed plan into checks: one per decision and per past bug, each with an id, a page and expectations. */
export function buildPlan(plan) {
  if (!plan || typeof plan !== "object") throw new Error("plan must be a JSON object");
  const checks = [];
  const ids = new Set();
  const add = (entry, source, why) => {
    if (!entry || !entry.id || !entry.check) throw new Error(`each ${source} needs an id and a check`);
    const id = String(entry.id);
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id)) throw new Error(`bad check id "${id}"`);
    if (ids.has(id)) throw new Error(`duplicate check id "${id}"`);
    ids.add(id);
    const c = entry.check;
    if (!c.page) throw new Error(`check ${id} needs a page`);
    const expect = c.expect || {};
    const unknown = Object.keys(expect).filter(k => !KINDS.includes(k));
    if (unknown.length) throw new Error(`check ${id}: unknown expectation(s) ${unknown.join(", ")}`);
    if (!Object.keys(expect).length) throw new Error(`check ${id} has no expectations`);
    for (const s of c.steps || []) {
      if (!(typeof s.click === "string" || (Array.isArray(s.fill) && s.fill.length === 2))) throw new Error(`check ${id}: a step is { click } or { fill: [label, value] }`);
    }
    checks.push({ id, source, title: String(why || id), page: String(c.page), steps: c.steps || [], expect });
  };
  for (const d of plan.decisions || []) add(d, "decision", d.says);
  for (const b of plan.bugs || []) add(b, "bug", b.was);
  if (!checks.length) throw new Error("the plan has no checks");
  return checks;
}

/** Read and build a plan file (a path or file URL). Errors name the file and what is wrong. */
export function loadPlan(file) {
  if (!file) throw new Error(`config.plan is not set: point it at your plan file (relative to the config), for example examples/fixture/plan.json`);
  const name = file instanceof URL ? fileURLToPath(file) : String(file);
  let text;
  try { text = readFileSync(file, "utf8"); } catch (e) {
    if (e.code === "ENOENT") throw new Error(`no plan at ${name}: write one (see README.md), or fix "plan" in the config; it is relative to the config file`);
    throw new Error(`cannot read plan ${name}: ${e.message}`);
  }
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new Error(`plan ${name} is not valid JSON (${e.message})`); }
  try { return buildPlan(raw); } catch (e) { throw new Error(`plan ${name}: ${e.message}`); }
}

const norm = s => String(s).toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Compare a page snapshot ({ url, status, title, text, controls: [{ kind, text, href }] }) with a
 * check's expectations. Returns the failures: [{ kind, expected, observed }], empty when it passes.
 */
export function evaluate(check, snap) {
  const e = check.expect;
  const fails = [];
  const text = norm(snap.text || "");
  const labels = kind => (snap.controls || []).filter(c => !kind || c.kind === kind).map(c => c.text);
  if (e.status != null && Number(e.status) !== snap.status) fails.push({ kind: "status", expected: String(e.status), observed: String(snap.status) });
  if (e.title != null && !norm(snap.title || "").includes(norm(e.title))) fails.push({ kind: "title", expected: String(e.title), observed: snap.title || "" });
  for (const t of asList(e.text)) if (!text.includes(norm(t))) fails.push({ kind: "text-missing", expected: t, observed: "(not on the page)" });
  for (const t of asList(e.noText)) if (text.includes(norm(t))) fails.push({ kind: "text-present", expected: `no "${t}"`, observed: t });
  for (const b of asList(e.button)) {
    const all = labels();
    if (!all.some(l => norm(l) === norm(b))) fails.push({ kind: "control-missing", expected: b, observed: all.slice(0, 12).join(" | ") });
  }
  for (const l of asList(e.link)) {
    const all = labels("link");
    if (!all.some(x => norm(x) === norm(l))) fails.push({ kind: "link-missing", expected: l, observed: all.slice(0, 12).join(" | ") });
  }
  for (const p of asList(e.linkTo)) {
    const hrefs = (snap.controls || []).filter(c => c.href).map(c => { try { return new URL(c.href).pathname; } catch { return c.href; } });
    if (!hrefs.includes(p)) fails.push({ kind: "link-target-missing", expected: p, observed: hrefs.slice(0, 12).join(" | ") });
  }
  return fails;
}
