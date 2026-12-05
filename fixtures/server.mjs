#!/usr/bin/env node
// Bundled fixture site "Acme Notes" (fictional) for offline runs and tests.
//   node fixtures/server.mjs [--port 4173]
// /status flips between two answers on every request, to show flaky handling.
// /old-docs redirects to an off-list host, to show the allow-list.
// Every request is recorded; writes() lists the ones that were not GET or HEAD.
import { createServer } from "node:http";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), "site");
const ROUTES = { "/": "index.html", "/pricing": "pricing.html", "/signup": "signup.html", "/settings": "settings.html",
  "/contact": "contact.html", "/docs": "docs.html" };

/** Start the fixture site; resolves to { port, host, base, hits, writes(), close() }. Port 0 picks a free one. */
export function startFixture(port = 4173, host = "127.0.0.1") {
  const hits = [];
  let statusSeq = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", c => { body += c; });
    req.on("end", () => {
      const u = new URL(req.url, "http://fixture");
      hits.push({ method: req.method, path: u.pathname, query: u.search, body });
      if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("written (a tester must never reach this)"); }
      if (u.pathname === "/status") {
        statusSeq += 1;
        const bad = statusSeq % 2 === 1;
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(`<!doctype html><title>Status - Acme Notes</title><h1>Status</h1><p>${bad ? "Sync is degraded" : "All systems normal"}</p>`);
      }
      if (u.pathname === "/old-docs") { res.writeHead(302, { location: "http://elsewhere.invalid/docs" }); return res.end(); }
      const file = ROUTES[u.pathname];
      if (!file) { res.writeHead(404, { "content-type": "text/html" }); return res.end("<!doctype html><title>Not found</title><h1>Not found</h1>"); }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(readFileSync(path.join(SITE, file)));
    });
  });
  return new Promise(resolve => server.listen(port, host, () => {
    const p = server.address().port;
    resolve({ port: p, host: `${host}:${p}`, base: `http://${host}:${p}`, hits, writes: () => hits.filter(h => h.method !== "GET" && h.method !== "HEAD"),
      close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }) });
  }));
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) {
  const i = process.argv.indexOf("--port");
  const port = i === -1 ? 4173 : Number(process.argv[i + 1]);
  startFixture(port).then(f => console.log(`fixture site on ${f.base}`));
}
