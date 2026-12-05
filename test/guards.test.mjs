// Pure guard functions: allow-list, auth and stop URLs, hard stops. No browser, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { allowedUrl, isAuthUrl, isStopUrl, isBlockedRequest, makeGuards } from "../src/guards.mjs";
import { normaliseConfig } from "../src/config.mjs";

const cfg = normaliseConfig({ target: "https://staging.example.com/", allowHosts: ["*.docs.example.org", "code.example.net/acme/app"] });
const g = makeGuards(cfg);
const T = "https://staging.example.com/";

test("allow-list: target host, wildcard and path-prefix entries only", () => {
  for (const u of ["https://staging.example.com/", "https://staging.example.com/a?b=1", "https://docs.example.org/x", "https://v2.docs.example.org/",
    "https://code.example.net/acme/app", "https://code.example.net/acme/app/blob/main/README.md", "about:blank"]) assert.equal(allowedUrl(u, cfg.allowHosts), true, u);
  for (const u of ["https://example.com/", "https://staging.example.com.evil.example/", "https://evilstaging.example.com/", "https://staging.example.com:8443/",
    "https://code.example.net/acme/app-fork", "https://code.example.net/other", "https://user:pw@staging.example.com/", "file:///etc/hosts",
    "javascript:alert(1)", "mailto:someone@example.com", "data:text/html,hi"]) assert.equal(allowedUrl(u, cfg.allowHosts), false, u);
});

test("config: target host is always allowed; bad configs are rejected", () => {
  assert.deepEqual(cfg.allowHosts[0], "staging.example.com");
  assert.throws(() => normaliseConfig({ target: "ftp://x.example.com" }), /http/);
  assert.throws(() => normaliseConfig({ target: "nope" }), /URL/);
  assert.throws(() => normaliseConfig({ target: T, reproduceRuns: 0 }), /reproduceRuns/);
  assert.throws(() => normaliseConfig({ target: T, allowHosts: "x" }), /list/);
});

test("auth, stop and analytics URLs are recognised", () => {
  assert.equal(isAuthUrl("https://staging.example.com/sign-up"), true);
  assert.equal(isAuthUrl("https://accounts.example.com/"), true);
  assert.equal(isAuthUrl("https://staging.example.com/docs"), false);
  for (const p of ["/checkout", "/billing/plan", "/settings/delete", "/logout", "/cart"]) assert.equal(isStopUrl(T.slice(0, -1) + p), true, p);
  for (const p of ["/pricing", "/docs/deleting-notes", "/blog/checkout-flow-redesign"]) assert.equal(isStopUrl(T.slice(0, -1) + p), false, p);
  assert.equal(isBlockedRequest("https://us.i.posthog.com/e/"), true);
  assert.equal(isBlockedRequest("https://staging.example.com/analytics/hit", ["/analytics"]), true);
  assert.equal(isBlockedRequest("https://staging.example.com/docs"), false);
});

test("hard stop: sign-up and sign-in buttons, links still navigate", () => {
  assert.match(g.clickRefusal({ tag: "button", type: "submit", text: "Continue", inForm: true, formHasPassword: true }, T + "sign-up"), /HARD STOP/);
  assert.match(g.clickRefusal({ tag: "button", type: "button", text: "Continue with Google" }, T + "sign-up"), /HARD STOP/);
  assert.match(g.clickRefusal({ tag: "div", role: "button", text: "Continue", inAuthWidget: true }, T), /HARD STOP/);
  assert.equal(g.clickRefusal({ tag: "a", href: "/sign-in", text: "Sign in" }, T + "sign-up"), null);
  assert.equal(g.clickRefusal({ tag: "a", href: "/signup", text: "Start free" }, T), null);
});

test("hard stop: forms with e-mail, password or card fields are never submitted", () => {
  assert.match(g.clickRefusal({ tag: "button", type: "submit", text: "Get updates", inForm: true, formHasEmail: true }, T), /HARD STOP/);
  assert.match(g.clickRefusal({ tag: "button", type: "submit", text: "Go", inForm: true, formHasCard: true }, T), /HARD STOP/);
  assert.equal(g.clickRefusal({ tag: "button", type: "button", text: "Show more", inForm: false }, T), null);
});

test("hard stop: payment, send and delete controls and paths", () => {
  for (const text of ["Buy Team", "Checkout", "Upgrade now", "Send invite", "Email this", "Delete account", "Remove workspace", "Cancel subscription", "Unsubscribe"]) {
    assert.match(g.clickRefusal({ tag: "button", type: "button", text }, T) || "", /HARD STOP/, text);
  }
  assert.match(g.clickRefusal({ tag: "a", href: "/settings/delete", text: "Workspace" }, T), /HARD STOP/);
  assert.match(g.clickRefusal({ tag: "a", href: "/checkout", text: "Continue" }, T), /HARD STOP/);
  assert.equal(g.clickRefusal({ tag: "a", href: "/blog", text: "Blog posts" }, T), null);
  const extra = makeGuards(normaliseConfig({ target: T, extraStopWords: ["launch rocket"] }));
  assert.match(extra.clickRefusal({ tag: "button", text: "Launch rocket" }, T), /HARD STOP/);
});

test("hard stop: the reviewer's destructive-GET link labels and paths, and README's GET-only warning exists", () => {
  const labels = ["Discard", "Nuke", "Restore defaults", "Rollback", "Roll back", "Clear everything", "Wipe data", "Purge cache", "Cancel", "Cancel plan", "Terminate", "Disconnect", "Deauthorize", "Empty trash", "Log out", "Sign out", "Leave team",
    "Remove member", "Delete", "Logout", "Revoke access", "Reset", "Drop table", "Close account", "Deactivate", "Unsubscribe"];
  for (const text of labels) {
    for (const tag of ["a", "button"]) assert.match(g.clickRefusal({ tag, type: "button", href: tag === "a" ? "/somewhere" : undefined, text }, T) || "", /HARD STOP/, `${tag}: ${text}`);
  }
  const paths = ["/api/purge", "/wipe", "/admin/reset", "/account/cancel", "/api/v1/revoke", "/api/clear", "/api/items/3/remove", "/logout", "/settings/disconnect", "/api/terminate",
    "/session/sign-out", "/signout", "/team/leave", "/x/drop", "/a/close-account", "/Purge", "/api/%70urge"];
  for (const p of paths) assert.equal(g.isStopUrl(T.slice(0, -1) + p), true, p);
  for (const p of paths.slice(0, 6)) assert.match(g.clickRefusal({ tag: "a", href: p, text: "Open" }, T) || "", /HARD STOP/, `link to ${p}`);
  // Ordinary navigation is not stopped.
  for (const text of ["Pricing", "Docs", "Show more", "Blog posts", "Clearance"]) assert.equal(g.clickRefusal({ tag: "a", href: "/x", text }, T), null, text);
  for (const p of ["/pricing", "/docs", "/clearance"]) assert.equal(g.isStopUrl(T.slice(0, -1) + p), false, p);
});

test("compound path segments and query strings that name a destructive action are stopped", () => {
  const stopped = ["/wipe-everything", "/delete_all", "/cancelSubscription", "/api/purge-cache", "/reset_all", "/items/3/destroyAll", "/admin/reset.php", "/team/leave",
    "/deleteuser", "/wipeall", "/purgecache", "/resetdb", "/destroyall", "/DELETEALL", "/api/deleteaccount", "/nukeit", "/discardchanges", "/rollbackdb", "/x?action=delete", "/x?delete=1", "/x?op=wipe_all", "/x?a=cancelSubscription", "/%77ipe-everything", "/docs/wipe-guide"];
  for (const p of stopped) assert.equal(g.isStopUrl(T.slice(0, -1) + p), true, p);
  // /docs/wipe-guide is stopped too: telling a guide from a wipe link is not deterministic (documented).
  for (const p of ["/pricing", "/clearance", "/docs/deleting-notes", "/x?page=2", "/x?sort=price", "/blog/checkout-flow-redesign"]) assert.equal(g.isStopUrl(T.slice(0, -1) + p), false, p);
  assert.match(g.clickRefusal({ tag: "a", href: "/wipe-everything", text: "Open" }, T) || "", /HARD STOP/);
});

test("labels are normalised before matching: zero-width characters and full-width letters do not hide a stop word", () => {
  for (const text of ["W\u200Bipe data", "Pur\u00ADge cache", "\uFF24\uFF45\uFF4C\uFF45\uFF54\uFF45", "Log\u2060 out"]) {
    assert.match(g.clickRefusal({ tag: "button", type: "button", text }, T) || "", /HARD STOP/, JSON.stringify(text));
  }
});

test("extraStopPaths: config segments stop goto, links and hops; the built-in stops stay", () => {
  const x = makeGuards(normaliseConfig({ target: T, extraStopPaths: [" Zap "] }));
  for (const p of ["/zap", "/settings/zap", "/settings/ZAP/now", "/zap;v=1", "/settings%2Fzap", "/checkout", "/%64elete", "/delete;jsessionid=1"]) {
    assert.equal(x.isStopUrl(T.slice(0, -1) + p), true, p);
  }
  for (const p of ["/zappers", "/docs/zap-guide", "/pricing"]) assert.equal(x.isStopUrl(T.slice(0, -1) + p), false, p);
  assert.match(x.clickRefusal({ tag: "a", href: "/settings/zap", text: "Tidy up" }, T) || "", /HARD STOP/);
  assert.equal(g.clickRefusal({ tag: "a", href: "/settings/zap", text: "Tidy up" }, T), null);
  assert.equal(isStopUrl(T + "settings/zap", ["zap"]), true);
  for (const bad of ["a/b", "", "  ", 5, null, "x?y", "x#y", "x;y", "two words", "..", "%2F"]) {
    assert.throws(() => normaliseConfig({ target: T, extraStopPaths: [bad] }), /extraStopPaths: .* is not one path segment; give a segment such as "wipe"/, String(bad));
  }
  assert.throws(() => normaliseConfig({ target: T, extraStopPaths: "zap" }), /extraStopPaths must be a list of path segments/);
});

test("hard stop: password, card and verification fields; only the fill domain may be typed", () => {
  assert.match(g.fillRefusal({ type: "password", label: "Password" }, "x", T), /HARD STOP/);
  assert.match(g.fillRefusal({ type: "text", label: "Passcode" }, "x", T), /HARD STOP/);
  assert.match(g.fillRefusal({ type: "text", autocomplete: "cc-number", label: "Card" }, "4242", T), /HARD STOP/);
  assert.match(g.fillRefusal({ type: "text", name: "code", label: "Verification code" }, "123456", T + "sign-up/verify"), /HARD STOP/);
  for (const v of ["someone@gmail.example", "a@example.org,b@example.com", "x@example.com.example.net", "a＠gmail.example", "a%gmail.example@example.com"]) {
    assert.match(g.fillRefusal({ type: "email", label: "Email" }, v, T) || "", /example\.com/, v);
  }
  assert.equal(g.fillRefusal({ type: "email", label: "Email" }, "tester@example.com", T), null);
  assert.equal(g.fillRefusal({ type: "text", label: "To" }, "a@example.com, b@example.com", T), null);
});
