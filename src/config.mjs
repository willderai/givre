// Loads and checks a run config. Every target, host and path comes from here;
// nothing in the code points at a real site.
//
// {
//   "target":       "http://127.0.0.1:4173/",      site the tester starts on (required)
//   "allowHosts":   ["127.0.0.1:4173"],             hosts the browser may load; "host", "host:port",
//                                                    "*.example.com", or "host/path-prefix"
//   "plan":         "plan.json",                    test plan (decisions + past bugs), relative to the config
//   "stateDir":     "state",                        board.tsv, attempts.tsv, runs.tsv, logs; relative to the config
//   "controls":     "controls.json",                pause switch and limits for the scheduled roles
//   "buildCheckBoard": null,                        optional: path to Build & Check's board.mjs, for hand-offs
//   "reproduceRuns": 2,                              fresh re-runs per failure before it is filed
//   "blockRequests": ["/analytics"],                 extra request URL substrings to drop (analytics etc.)
//   "authWidgetSelectors": [],                       extra CSS selectors of a sign-in widget
//   "extraStopWords": [],                            extra words that mark a control as a hard stop
//   "extraStopPaths": [],                            extra path segments ("wipe") that are hard stops
//   "fillDomain":   "example.com"                    the only e-mail domain the tester may type
// }
//
// There is deliberately no switch for write requests: this version is GET/HEAD only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { NAME } from "./name.mjs";

const DEFAULTS = {
  allowHosts: [],
  plan: null,
  stateDir: "state",
  controls: "controls.json",
  buildCheckBoard: null,
  reproduceRuns: 2,
  blockRequests: [],
  authWidgetSelectors: [],
  extraStopWords: [],
  extraStopPaths: [],
  fillDomain: "example.com",
};

/** Check a parsed config, fill the defaults and resolve its paths against baseDir. */
export function normaliseConfig(raw, baseDir = process.cwd()) {
  if (!raw || typeof raw !== "object") throw new Error("config must be a JSON object");
  const c = { ...DEFAULTS, ...raw };
  let t;
  try { t = new URL(c.target); } catch { throw new Error(`config.target is not a URL: ${c.target}`); }
  if (!/^https?:$/.test(t.protocol)) throw new Error("config.target must be http or https");
  if (!Array.isArray(c.allowHosts)) throw new Error("config.allowHosts must be a list");
  c.allowHosts = c.allowHosts.map(h => String(h).trim().toLowerCase()).filter(Boolean);
  // The target's own host is always allowed; nothing else is unless listed.
  if (!c.allowHosts.includes(t.host.toLowerCase())) c.allowHosts.unshift(t.host.toLowerCase());
  for (const k of ["blockRequests", "authWidgetSelectors", "extraStopWords"]) {
    if (!Array.isArray(c[k])) throw new Error(`config.${k} must be a list`);
    c[k] = c[k].map(String);
  }
  // One segment each, matched anywhere in a path: "wipe" stops /wipe and /settings/wipe/now.
  if (!Array.isArray(c.extraStopPaths)) throw new Error('config.extraStopPaths must be a list of path segments, e.g. ["wipe"]');
  c.extraStopPaths = c.extraStopPaths.map(s => {
    let seg = typeof s === "string" ? s.trim() : "";
    try { seg = decodeURIComponent(seg).toLowerCase(); } catch { seg = ""; }
    if (!seg || seg === "." || seg === ".." || /[/?#;\s]/.test(seg)) {
      throw new Error(`config.extraStopPaths: ${JSON.stringify(s)} is not one path segment; give a segment such as "wipe" (no slashes, ?, #, ; or spaces); a URL with that segment anywhere in its path is a hard stop`);
    }
    return seg;
  });
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(c.fillDomain)) throw new Error("config.fillDomain must be a domain");
  const n = Number(c.reproduceRuns);
  if (!Number.isInteger(n) || n < 1 || n > 10) throw new Error("config.reproduceRuns must be 1 to 10");
  c.reproduceRuns = n;
  c.target = t.href;
  c.baseDir = baseDir;
  if (c.plan) c.plan = path.resolve(baseDir, c.plan);
  c.stateDir = path.resolve(baseDir, c.stateDir);
  c.controls = path.resolve(baseDir, c.controls);
  if (c.buildCheckBoard) c.buildCheckBoard = path.resolve(baseDir, c.buildCheckBoard);
  return Object.freeze(c);
}

/** Read a config file; its paths resolve against the file's own directory. Errors name the fix. */
export function loadConfig(file) {
  const abs = path.resolve(file);
  let text;
  try { text = readFileSync(abs, "utf8"); } catch (e) {
    if (e.code === "ENOENT") throw new Error(`no config at ${abs}: copy examples/config.json to ${NAME}.config.json, or pass --config <file>`);
    throw new Error(`cannot read config ${abs}: ${e.message}`);
  }
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new Error(`config ${abs} is not valid JSON (${e.message}); fix it, or copy examples/config.json again`); }
  try { return normaliseConfig(raw, path.dirname(abs)); } catch (e) { throw new Error(`config ${abs}: ${e.message}`); }
}
