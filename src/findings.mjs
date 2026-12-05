// The findings board: one append-only TSV file (<stateDir>/board.tsv) in which the last row
// for a finding is its state. Same row shape as the Build & Check board
// (ts, id, state, owner, by, note). Every move goes through here, and it checks who may
// make each one:
//
//   report   tester, person   new, flaky or closed   -> reported   (next: reproducer)
//            (a repeat on a reported, confirmed or handed-off finding adds an occurrence)
//   confirm  reproducer       reported               -> confirmed  (next: person)
//   flaky    reproducer       reported               -> flaky      (next: person)
//   handoff  person           confirmed              -> handed-off (next: builder)
//   close    person           any but closed         -> closed     (next: -)
//   note     anyone           any state, unchanged
//
// A finding from a plan check is confirmed only when at least reproduceRuns fresh re-runs since
// its last report failed and none passed (attempts.tsv, written by check.mjs), and flaky only
// when one passed. A re-run that errored or was stopped is evidence of nothing either way.
// A free-form finding is confirmed or flaky only after at least reproduceRuns fresh loads of its
// page by the reproducer since its last report (result "loaded" in attempts.tsv, written by
// check.mjs --free); a load that errored or was stopped counts for nothing. Its page is read
// back from its report row (freeFormPage).
// Each move is also recorded in Willder (best effort): one event fact per move, plus the
// finding's current fact with its occurrence count. Willder being away never blocks the board.
//
// Each move names who is acting; the bins take it from AGENT_SYSTEM_ROLE (set by run-role.mjs),
// and without it, a person (cli-config.mjs actorFromEnv).
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { recordEvent } from "./willder.mjs";
import { findSecret, redactForExport, redactSecrets } from "./secrets.mjs";

/** The two agent roles. */
export const ROLES = ["tester", "reproducer"];
const ACTORS = [...ROLES, "person"];
const HEADER = "ts\tid\tstate\towner\tby\tnote";
const NOTE_MAX = 500;
const OPEN_REPEAT = ["reported", "confirmed", "handed-off"];

const MOVES = {
  report: { by: ["tester", "person"], from: [null, "flaky", "closed", ...OPEN_REPEAT], to: "reported", next: "reproducer" },
  confirm: { by: ["reproducer"], from: ["reported"], to: "confirmed", next: "person" },
  flaky: { by: ["reproducer"], from: ["reported"], to: "flaky", next: "person" },
  handoff: { by: ["person"], from: ["confirmed"], to: "handed-off", next: "builder" },
  close: { by: ["person"], from: ["reported", "confirmed", "flaky", "handed-off"], to: "closed", next: "-" },
  note: { by: ACTORS, from: ["reported", "confirmed", "flaky", "handed-off", "closed"], to: null, next: null },
};

/** A move the board refuses; its message names the fix. */
export class BoardError extends Error {}

/** The board file, <stateDir>/board.tsv. */
export const boardPath = c => path.join(c.stateDir, "board.tsv");
/** The re-run log, <stateDir>/attempts.tsv. */
export const attemptsPath = c => path.join(c.stateDir, "attempts.tsv");

const norm = s => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const pathOf = page => { try { return new URL(page, "http://x").pathname.replace(/\/+$/, "") || "/"; } catch { return String(page); } };

/** A finding's id. A plan check is one finding per check and page; a free-form one is keyed by page and title. */
export function findingId({ checkId, page, title }) {
  const key = checkId ? `check|${checkId}|${pathOf(page)}` : `free|${pathOf(page)}|${norm(title)}`;
  return `f-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
}

function parseBoard(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    const f = line.split("\t");
    if (f.length !== 6 || line === HEADER) continue;
    const [ts, id, state, owner, by, note] = f;
    rows.push({ ts, id, state, owner, by, note });
  }
  return rows;
}
/** Every board row, oldest first; [] when there is no board yet. */
export function readBoard(c) {
  const p = boardPath(c);
  return existsSync(p) ? parseBoard(readFileSync(p, "utf8")) : [];
}
/** Each finding's last row: its current state. */
export function currentItems(rows) {
  const m = new Map();
  for (const r of rows) m.set(r.id, r);
  return [...m.values()];
}
/** How many times a finding was reported. */
export const occurrences = (rows, id) => rows.filter(r => r.id === id && /^report #\d+/.test(r.note)).length;

/** Every re-run in attempts.tsv: { ts, id, result, by, detail }. */
export function readAttempts(c) {
  const p = attemptsPath(c);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").flatMap(l => {
    const [ts, id, result, by, detail] = l.split("\t");
    return ts && id && result ? [{ ts, id, result, by, detail: detail ?? "" }] : [];
  });
}
/** Append one re-run's result. The detail is machine-written (from page text): secrets in it are redacted. */
export function recordAttempt(c, { id, result, by, detail = "" }, now = new Date(), env = process.env) {
  mkdirSync(c.stateDir, { recursive: true });
  appendFileSync(attemptsPath(c), `${now.toISOString()}\t${id}\t${result}\t${by}\t${cleanNote(redactSecrets(detail, env), env)}\n`);
}

/**
 * A typed note as one TSV field: one line, bounded. A note holding a token or key (secrets.mjs,
 * including the env's WILLDER_*TOKEN* values) is refused, naming the shape and never the value.
 * Personal data stays in this local text; it is redacted on the way out (redactForExport).
 */
function cleanNote(note, env = process.env) {
  const text = String(note ?? "").replace(/[\t\r\n]+/g, " ").trim();
  const shape = findSecret(text, env);
  if (shape) throw new BoardError(`Refused: the note holds a token or key (${shape}). Remove it and run the command again; keys never go on the board.`);
  // The board is a local file and keeps the text as written: a free-form finding's page and title are
  // read back from it (freeFormPage), so redacting it would break that. Personal data is redacted
  // where text leaves the machine: the Willder client (willder.mjs) and the Build & Check hand-off.
  return text.length > NOTE_MAX ? `${text.slice(0, NOTE_MAX)}…` : text;
}

/**
 * The page of a free-form finding, read from its latest report row ("report #n: <title> (<path>). ..."):
 * the split of title and path that hashes to the finding's id, so a title holding " (/x). " cannot
 * mislead it. Null when no report row names one (a plan-check finding).
 */
export function freeFormPage(rows, id) {
  for (const r of [...rows].reverse()) {
    if (r.id !== id || !/^report #\d+: /.test(r.note)) continue;
    const rest = r.note.replace(/^report #\d+: /, "");
    for (const m of rest.matchAll(/ \((\/[^ ]*)\)(?=\. |$)/g)) {
      if (findingId({ page: m[1], title: rest.slice(0, m.index) }) === id) return m[1];
    }
  }
  return null;
}

/** The re-runs by the reproducer since the finding's last report. */
function attemptsSinceReport(c, rows, id) {
  const reports = rows.filter(r => r.id === id && /^report #\d+/.test(r.note));
  const since = reports.length ? reports[reports.length - 1].ts : "";
  return readAttempts(c).filter(a => a.id === id && a.by === "reproducer" && a.ts >= since);
}

/**
 * The row a move appends, checked against the board as it stands.
 * finding: { id, checkId?, page, title } for report; { id } otherwise.
 */
function planMove({ c, move, actor, finding, note, rows, now = new Date(), env = process.env }) {
  const rule = MOVES[move];
  if (!rule) throw new BoardError(`Unknown move "${move}".`);
  if (!ACTORS.includes(actor)) throw new BoardError(`Unknown actor "${actor}".`);
  if (!rule.by.includes(actor)) throw new BoardError(`The ${actor} may not ${move}. Only ${rule.by.join(" or ")} may.`);
  const text = cleanNote(note, env);
  if (!text) throw new BoardError(`${move} needs a note saying why.`);
  const id = finding.id;
  const current = currentItems(rows).find(r => r.id === id);
  const state = current ? current.state : null;
  if (!rule.from.includes(state)) throw new BoardError(`${id} is ${state ?? "not on the board"}; ${move} needs it ${rule.from.map(s => s ?? "new").join(" or ")}.`);
  const ts = now.toISOString();
  if (move === "report") {
    const n = occurrences(rows, id) + 1;
    const head = `report #${n}: ${finding.checkId ? `${finding.checkId}: ` : ""}${finding.title} (${pathOf(finding.page)})`;
    if (!finding.checkId && cleanNote(head, env).length > NOTE_MAX - 2) {
      throw new BoardError(`The title is too long to keep with its page on the board (at most ${NOTE_MAX - 2} characters with "report #${n}: " and the page). Shorten the title and put the detail in what you saw.`);
    }
    if (OPEN_REPEAT.includes(state)) return { ts, id, state, owner: current.owner, by: actor, note: cleanNote(`${head}. Repeat: ${text}`, env) };
    return { ts, id, state: rule.to, owner: rule.next, by: actor, note: cleanNote(`${head}. ${text}`, env) };
  }
  if ((move === "confirm" || move === "flaky") && finding.checkId) {
    const att = attemptsSinceReport(c, rows, id);
    const count = result => att.filter(a => a.result === result).length;
    const fails = count("fail"), passes = count("pass"), stopped = count("stopped");
    const has = `has ${fails} fail, ${passes} pass, ${count("error")} error${stopped ? `, ${stopped} stopped` : ""}`;
    if (move === "confirm" && (fails < c.reproduceRuns || passes > 0)) {
      throw new BoardError(`Not confirmed: ${id} needs ${c.reproduceRuns} fresh re-runs that fail, and none that passes, since its last report (${has}; error and stopped runs count for nothing). ${passes ? "Mark it flaky instead." : `Run check.mjs ${finding.checkId}.`}`);
    }
    if (move === "flaky" && passes === 0) {
      throw new BoardError(`Not flaky: ${id} has no re-run that passed since its last report (${has}; only a pass proves flaky). Run check.mjs ${finding.checkId}.`);
    }
  }
  if ((move === "confirm" || move === "flaky") && !finding.checkId) {
    const att = attemptsSinceReport(c, rows, id);
    const count = result => att.filter(a => a.result === result).length;
    const loaded = count("loaded"), need = c.reproduceRuns - loaded;
    if (need > 0) {
      throw new BoardError(`Not ${move === "confirm" ? "confirmed" : "flaky"}: ${id} is a free-form finding and needs ${c.reproduceRuns} fresh loads of its page by the reproducer since its last report (has ${loaded} loaded, ${count("error")} error, ${count("stopped")} stopped; error and stopped loads count for nothing). Run node bin/check.mjs --free ${id} ${need === 1 ? "once more" : `${need} more times`}, read the page text each time, then ${move === "confirm" ? "confirm it" : "mark it flaky"}.`);
    }
  }
  return { ts, id, state: rule.to ?? state, owner: rule.next ?? current.owner, by: actor, note: text };
}

function appendRow(c, row) {
  mkdirSync(c.stateDir, { recursive: true });
  const p = boardPath(c);
  const text = existsSync(p) ? readFileSync(p, "utf8") : "";
  const prefix = text === "" ? `${HEADER}\n` : text.endsWith("\n") ? "" : "\n";
  appendFileSync(p, `${prefix}${[row.ts, row.id, row.state, row.owner, row.by, row.note].join("\t")}\n`);
}

const titleOf = (rows, id) => (rows.find(r => r.id === id)?.note ?? id).replace(/^report #\d+: /, "").replace(/\. .*$/, "");

/** Make one move: check it, append the row, then record it in Willder. Returns the lines to print. */
export async function move({ c, move: name, actor, finding, note, env = process.env, now = new Date() }) {
  const rows = readBoard(c);
  const row = planMove({ c, move: name, actor, finding, note, rows, now, env });
  appendRow(c, row);
  const after = [...rows, row];
  const n = occurrences(after, row.id);
  const title = titleOf(after, row.id);
  const lines = [`${row.id}: ${row.state} (next: ${row.owner})${name === "report" && n > 1 ? `, seen ${n} times` : ""}`];
  if (name === "handoff") lines.push(...handoffToBuildCheck(c, title, row, env));
  const opts = { env, cwd: process.cwd() };
  const event = `${row.ts} the ${actor} moved test-report finding ${row.id} (${title}) to ${row.state}: ${row.note}`;
  lines.push((await recordEvent(actor, `test-report ${row.id} ${name} ${row.ts}`, event, opts)).line);
  if (name !== "note") {
    const fact = `test-report finding ${row.id} is ${row.state}, seen ${n} time(s), next: ${row.owner}. ${title}. Last note: ${row.note}`;
    lines.push((await recordEvent(actor, `test-report finding ${row.id}`, fact, opts)).line);
  }
  return lines;
}

/** A person's hand-off: add the confirmed finding to Build & Check's board when one is configured. */
function handoffToBuildCheck(c, title, row, env) {
  if (!c.buildCheckBoard) return ["build-check: no buildCheckBoard in the config; the hand-off is on this board and in Willder only"];
  const item = redactForExport(`Fix confirmed finding ${row.id}: ${title}. ${row.note}`, env).slice(0, 480);
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => k !== "AGENT_SYSTEM_ROLE")); // a person adds Build & Check items
  const r = spawnSync(process.execPath, [c.buildCheckBoard, "add", item], { env: clean, encoding: "utf8", cwd: path.resolve(path.dirname(c.buildCheckBoard), "..", "..") });
  return r.status === 0 ? [`build-check: ${(r.stdout || "").trim().split("\n")[0]}`] : [`build-check: not added (${(r.stderr || r.stdout || "").trim().split("\n")[0]}); the hand-off stands here`];
}

/** The board for a person to read: one line per finding, open states first. */
export function formatBoard(rows) {
  const items = currentItems(rows);
  if (!items.length) return "The findings board is empty.";
  const order = ["reported", "confirmed", "flaky", "handed-off", "closed"];
  return [...items].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
    .map(r => `${r.id}\t${r.state}\tnext: ${r.owner}\tseen ${occurrences(rows, r.id)}\t${r.ts}\t${titleOf(rows, r.id)}`).join("\n");
}
