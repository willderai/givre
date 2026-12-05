// Pure guard functions: which URLs the browser may load, which requests are
// dropped, and which clicks and fills are hard stops. No browser, no network.
//
// Hard stops are always on. Config can add stop words, stop path segments and
// auth-widget selectors, never remove the built-in ones.

const AT_SIGNS = /[@＠﹫]/; // ASCII @, fullwidth @, small @

// Built-in hard-stop vocabulary, by category.
const STOP_WORDS = {
  payment: ["buy", "purchase", "pay", "pay now", "checkout", "check out", "place order", "upgrade", "subscribe", "add card", "add payment"],
  send: ["send", "invite", "share", "email", "notify", "post", "publish", "reply", "comment"],
  delete: ["delete", "remove", "destroy", "erase", "deactivate", "close account", "cancel subscription", "unsubscribe", "revoke", "reset", "archive",
    "purge", "wipe", "clear", "cancel", "terminate", "disconnect", "deauthorize", "deauthorise", "unlink", "disable", "drop", "truncate", "flush",
    "discard", "nuke", "rollback", "roll back", "restore defaults", "restore default", "empty trash", "empty bin", "empty cart", "empty recycle bin", "delete account", "leave team", "leave workspace", "leave organization", "leave organisation", "leave group"],
  // Signing out ends the session the whole run depends on, and many sites do it on a GET.
  signout: ["log out", "logout", "log off", "logoff", "sign out", "signout", "sign off"],
};
const ACCOUNT_WORDS = ["sign up", "signup", "sign in", "signin", "log in", "login", "create account", "register", "continue", "submit"];
// Built-in stop path segments (payment, delete, sign-out), matched as whole segments.
const STOP_SEGMENTS = ["checkout", "billing", "payment", "payments", "pay", "purchase", "order", "orders", "cart", "subscribe",
  "unsubscribe", "delete", "remove", "destroy", "deactivate", "logout", "log-out", "signout", "sign-out", "logoff", "log-off", "signoff", "sign-off",
  "purge", "wipe", "clear", "reset", "cancel", "terminate", "disconnect", "deauthorize", "deauthorise", "revoke", "drop", "truncate", "flush",
  "unlink", "disable", "erase", "close-account", "delete-account", "deactivate-account", "empty-trash", "leave"];
// Words that mark a path segment as destructive when they are a whole token of it: "wipe-everything",
// "delete_all", "cancelSubscription", "reset.php" and "purge" all stop. This stops a docs page such as
// /docs/wipe-guide too: telling it apart from a wipe link cannot be done deterministically, so it is stopped.
const STOP_TOKENS = new Set(["delete", "remove", "destroy", "deactivate", "logout", "signout", "logoff", "signoff", "purge", "wipe", "clear", "reset",
  "cancel", "terminate", "disconnect", "deauthorize", "deauthorise", "revoke", "drop", "truncate", "flush", "unlink", "disable", "erase", "unsubscribe",
  "discard", "nuke", "rollback"]);
// A path segment that merely STARTS with one of these (run-together words: /deleteuser, /wipeall, /purgecache, /resetdb) stops too.
// The short, ambiguous words (clear, drop, disable, flush, unlink) are left out: /clearance and /dropdown stay open. Noise this adds:
// /reset-password, /cancelled, /removed-items, /resetting and /purger-guide stop as well; extra words can not turn it off.
const STOP_PREFIXES = ["delete", "remove", "destroy", "deactivate", "purge", "wipe", "reset", "cancel", "terminate", "disconnect", "deauthorize", "deauthorise", "revoke",
  "truncate", "unsubscribe", "logout", "signout", "discard", "nuke", "rollback", "erase"];
const tokensOf = text => String(text).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const AUTH_PATH = /(^|\/)(sign-?up|sign-?in|login|log-in|register)(\/|$)/i;
const AUTH_HOST = /^(accounts|auth|login|sso|clerk)\./i;

// Common hosted sign-in widgets (Clerk, Auth0 Lock, FirebaseUI) plus a generic hook.
const AUTH_WIDGET_SELECTORS = [
  '[data-auth-widget]', '[data-clerk-component]', '[class*="cl-rootBox"]', '[class*="cl-signIn"]', '[class*="cl-signUp"]',
  '.auth0-lock', '.firebaseui-container',
];

import { normaliseText } from "./defuse.mjs";

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordsRe = list => new RegExp(`(^|[^a-z0-9])(${list.map(w => esc(w).replace(/ /g, "\\s*")).join("|")})([^a-z0-9]|$)`, "i");

/**
 * True when an http(s) URL with no credentials is on the allow-list (or is about:blank). Entries:
 * "host" or "host:port" (exact), "*.example.com" (apex and subdomains), "host/path" (that path prefix only).
 */
export function allowedUrl(raw, allowHosts) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.href === "about:blank") return true;
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (u.username || u.password) return false;
  const host = u.host.toLowerCase();
  const p = u.pathname.toLowerCase();
  for (const entry of allowHosts || []) {
    const slash = entry.indexOf("/");
    const h = slash === -1 ? entry : entry.slice(0, slash);
    const prefix = slash === -1 ? "" : entry.slice(slash).replace(/\/+$/, "");
    let hostOk;
    if (h.startsWith("*.")) { const apex = h.slice(2); hostOk = u.hostname === apex || u.hostname.endsWith("." + apex); }
    else hostOk = host === h;
    if (!hostOk) continue;
    if (!prefix || p === prefix || p.startsWith(prefix + "/")) return true;
  }
  return false;
}

/** True for a sign-up or sign-in page: an accounts/auth/login/sso host, or a sign-up, sign-in or login path. */
export function isAuthUrl(raw) {
  try { const u = new URL(raw); return AUTH_HOST.test(u.hostname) || AUTH_PATH.test(u.pathname); } catch { return false; }
}

// A path's segments as a server would read them: percent-decoded (so "%2F" splits too),
// ";params" dropped, lower-cased. "/a/%64elete;x=1" gives ["", "a", "delete"].
const pathSegments = pathname => pathname.split("/").flatMap(s => {
  let d = s;
  try { d = decodeURIComponent(s); } catch {}
  return d.split("/").map(x => normaliseText(x.split(";")[0]));
});

/**
 * True when any path segment is a built-in payment stop or one of extraStopPaths, when any segment holds a
 * destructive word as a whole token (wipe-everything, delete_all, cancelSubscription), or when a query
 * string key or value does (?action=delete). A search such as ?q=cancel is stopped too.
 */
export function isStopUrl(raw, extraStopPaths = []) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  const stops = new Set([...STOP_SEGMENTS, ...extraStopPaths.map(x => String(x).toLowerCase())]);
  const segs = pathSegments(u.pathname);
  if (segs.some(seg => stops.has(seg.toLowerCase()) || tokensOf(seg).some(t => STOP_TOKENS.has(t)) || STOP_PREFIXES.some(p => seg.toLowerCase().startsWith(p)))) return true;
  // A query string that names a destructive action: ?action=delete, ?delete=1, ?op=wipe_all.
  for (const [k, v] of u.searchParams) if ([k, v].some(x => tokensOf(normaliseText(x)).some(t => STOP_TOKENS.has(t)))) return true;
  return false;
}

/** True for a request to drop: a known analytics host or path, or one holding a blockRequests substring. */
export function isBlockedRequest(raw, blockRequests = []) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  const h = u.hostname.toLowerCase();
  if (h.endsWith("posthog.com") || h.includes("google-analytics") || h.includes("googletagmanager") || h.endsWith("segment.io") || h.endsWith("plausible.io")) return true;
  if (/^\/(_vercel\/insights|_vercel\/speed-insights)(\/|$)/.test(u.pathname)) return true;
  return blockRequests.some(s => s && raw.includes(s));
}

/** The config's guards: allow, clickRefusal, fillRefusal, isBlockedRequest, isStopUrl, isAuthUrl, authWidgetSelector. */
export function makeGuards(config) {
  const stopRe = wordsRe([...STOP_WORDS.payment, ...STOP_WORDS.send, ...STOP_WORDS.delete, ...STOP_WORDS.signout, ...(config.extraStopWords || [])]);
  const accountRe = wordsRe(ACCOUNT_WORDS);
  const domainRe = new RegExp(`^[a-z0-9._+-]+@${esc(config.fillDomain || "example.com")}$`, "i");
  const allow = url => allowedUrl(url, config.allowHosts);
  const stopUrl = url => isStopUrl(url, config.extraStopPaths || []);

  // info: { tag, type, role, text, href, inForm, formHasPassword, formHasEmail, formHasCard, inAuthWidget }
  function clickRefusal(info, pageUrl) {
    const auth = isAuthUrl(pageUrl) || info.inAuthWidget;
    const buttonish = info.tag === "button" || info.role === "button" ||
      (info.tag === "input" && /^(submit|button|image|reset)$/i.test(info.type || ""));
    const linkNav = info.tag === "a" && info.href && !/^javascript:/i.test(info.href);
    const text = normaliseText(info.text || "");
    if (auth && (buttonish || (info.tag === "a" && !linkNav))) return "HARD STOP (account): buttons on sign-up and sign-in pages are never clicked";
    const submitLike = info.tag === "input" ? /^(submit|image)$/i.test(info.type || "")
      : info.tag === "button" ? (info.type || "submit").toLowerCase() === "submit" : false;
    if ((submitLike || (buttonish && info.inForm)) && (info.formHasPassword || info.formHasEmail || info.formHasCard)) {
      return "HARD STOP (account/send): a form with an e-mail, password or card field is never submitted";
    }
    if (auth && accountRe.test(text) && !linkNav) return "HARD STOP (account): account-creation control";
    if ((buttonish || linkNav || info.tag === "a") && stopRe.test(text)) return `HARD STOP (payment/send/delete): control "${text.slice(0, 60)}"`;
    if (linkNav) {
      try { if (stopUrl(new URL(info.href, pageUrl).href)) return "HARD STOP (payment/delete): link goes to a payment, delete, purge, cancel or sign-out path, or one in extraStopPaths"; } catch {}
    }
    return null;
  }

  function fillRefusal(info, value, pageUrl) {
    const meta = `${info.name || ""} ${info.label || ""} ${info.id || ""} ${info.autocomplete || ""}`;
    if ((info.type || "").toLowerCase() === "password" || /pass(word|code|phrase)/i.test(meta)) return "HARD STOP: password fields are never filled";
    if (/cc-|card|cvc|cvv|iban|expiry/i.test(meta)) return "HARD STOP: payment fields are never filled";
    const v = String(value);
    if (AT_SIGNS.test(v)) {
      const addrs = v.split(/[\s,;<>()"'[\]]+/).filter(t => AT_SIGNS.test(t));
      if (!addrs.length || addrs.some(a => !domainRe.test(a))) return `only @${config.fillDomain} addresses may be typed`;
    }
    if ((isAuthUrl(pageUrl) || info.inAuthWidget) && /code|otp|verification/i.test(meta)) return "HARD STOP: verification codes are never entered";
    return null;
  }

  return {
    allow, clickRefusal, fillRefusal,
    isBlockedRequest: url => isBlockedRequest(url, config.blockRequests),
    isStopUrl: stopUrl, isAuthUrl,
    authWidgetSelector: [...AUTH_WIDGET_SELECTORS, ...(config.authWidgetSelectors || [])].join(", "),
  };
}
