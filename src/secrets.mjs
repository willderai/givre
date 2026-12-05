// Secret shapes: the token and key patterns that never go on the findings board, into
// attempts.tsv or into Willder, plus the values of the WILLDER_*TOKEN* variables in the
// environment (8 characters or more). findings.mjs refuses a note a role or person typed that
// holds one, naming the shape and never the value; text built from page text is redacted to
// "[redacted <shape>]" instead, so a staging page that shows a key does not stop the run.
//
// The patterns are written in parts so that this file does not itself look like a secret.
const SHAPES = [
  ["Willder token", "\\bwcap_[A-Za-z0-9_-]{6,}"],
  ["private key", "-{5}BEGIN [A-Z ]*PRIVATE KEY"],
  ["sk_ or pk_ key", "\\b(?:sk|pk)[_-][A-Za-z0-9_-]{16,}"],
  ["webhook secret", "\\b(?:wh)sec_[A-Za-z0-9_-]{8,}"],
  ["GitHub token", "\\b(?:gh[pousr][_-][A-Za-z0-9_-]{16,}|github_(?:pat)_[A-Za-z0-9_]{20,})"],
  ["Slack token", "\\bxox[abposr][_-][A-Za-z0-9_-]{10,}"],
  ["AWS access key", "\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b"],
  ["Google API key", "\\bAIza[0-9A-Za-z_-]{30,}"],
  ["JWT", "\\beyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}(?:\\.[A-Za-z0-9_-]*)?"],
  ["Bearer token", "\\b(?:bearer)\\s+(?=[A-Za-z0-9._~+/=-]*\\d)[A-Za-z0-9._~+/=-]{16,}", "i"],
  ["database URL password", "\\bpostgres(?:ql)?:\\/\\/[^\\s:/@]+:[^\\s@/]+@"],
  ["bot token", "\\bbot\\d{5,}:[A-Za-z0-9_-]{20,}"],
].map(([name, source, flags = ""]) => ({ name, re: new RegExp(source, `g${flags}`) }));

const TOKEN_VAR = /^WILLDER_.*TOKEN/i;
const MIN_ENV_TOKEN = 8;

// The WILLDER_*TOKEN* values of env and of this process, longest first, as [name, value].
function envTokens(env) {
  const found = new Map();
  for (const e of env === process.env ? [env] : [process.env, env || {}]) {
    for (const [k, v] of Object.entries(e)) if (TOKEN_VAR.test(k) && typeof v === "string" && v.length >= MIN_ENV_TOKEN) found.set(v, k);
  }
  return [...found].sort((a, b) => b[0].length - a[0].length).map(([v, k]) => [`the ${k} value`, v]);
}

/** The name of the first secret shape in text (or "the <VAR> value" for an env token), else null. */
export function findSecret(text, env = process.env) {
  const s = String(text ?? "");
  for (const [name, value] of envTokens(env)) if (s.includes(value)) return name;
  for (const { name, re } of SHAPES) { re.lastIndex = 0; if (re.test(s)) return name; }
  return null;
}

/** text with every secret in it replaced by "[redacted <shape>]". */
export function redactSecrets(text, env = process.env) {
  let s = String(text ?? "");
  for (const [name, value] of envTokens(env)) s = s.split(value).join(`[redacted ${name.replace(/^the /, "")}]`);
  for (const { name, re } of SHAPES) s = s.replace(re, `[redacted ${name}]`);
  return s;
}

// Personal data a staging page may show (redacted where text leaves the machine, see willder.mjs and findings.mjs): e-mail addresses, phone numbers and street addresses.
// Nothing goes to the board or to Willder with these in it. The patterns favour catching too much
// over too little; a redacted word in a note is cheaper than a customer's address in a memory store.
// A street address is a number, then one to four capitalised name words, then a street word:
// "221B Baker Street", "500 Market St Suite 200". A street word with no name before it ("2 Place order",
// "3 Row items", "found 2 Close buttons") is ordinary text and is left alone.
const SUFFIXES = ["street", "st", "avenue", "ave", "road", "rd", "boulevard", "blvd", "lane", "ln", "drive", "dr", "court", "ct", "way", "place", "pl",
  "square", "sq", "terrace", "highway", "hwy", "parkway", "pkwy", "circle", "cir", "alley", "crescent", "trail"];
const suffix = SUFFIXES.map(w => `[${w[0].toUpperCase()}${w[0]}]${w.slice(1)}`).join("|");
const digitsIn = x => x.replace(/\D/g, "").length;
const PERSONAL = [
  ["email address", /[A-Za-z0-9._%+-]+[@＠﹫][A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g],
  ["street address", new RegExp(`(?<![\\w.])\\d{1,6}[A-Za-z]?\\s+(?:[A-Z][A-Za-z0-9.'-]*\\s+){1,4}(?:${suffix})\\b\\.?(?:,?\\s+(?:Apt|Apartment|Suite|Ste|Unit|Floor|Fl|#)\\.?\\s*[\\w-]+)?`, "g")],
  ["street address", /\bP\.?\s?O\.?\s?Box\s+\d+/gi],
  // A phone number has 10 or more digits in a separated structure; a bare 7-digit "555-0142" or a date is not one.
  ["phone number", /(?<![\w.])\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}(?![\w])/g, x => digitsIn(x) >= 10],
  ["phone number", /(?<![\w.])\(\d{3}\)\s?\d{3}[\s.-]?\d{4}(?!\d)/g],
  ["phone number", /(?<![\w.-])\d{3}[\s.-]\d{3}[\s.-]\d{4}(?![\w-])/g],
];

/** text with every e-mail address, phone number and street-address-like string replaced by "[redacted <kind>]". */
export function redactPersonal(text) {
  let s = String(text ?? "");
  for (const [kind, re, keep] of PERSONAL) s = s.replace(re, m => (keep && !keep(m) ? m : `[redacted ${kind}]`));
  return s;
}

/** Everything that may leave the machine goes through this: key and token shapes, then personal data. */
export function redactForExport(text, env = process.env) {
  return redactPersonal(redactSecrets(text, env));
}
