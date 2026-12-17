/*
 * Deploy Console blue/green gateway (one per backend component + environment).  v2.4
 * Listens on GATEWAY_PORT and forwards every request to 127.0.0.1:<active port>.
 * The active port is read from GATEWAY_ACTIVE_FILE (written by the deploy scripts).
 * New requests go to the new slot immediately after a switch; requests already in
 * flight finish on the old slot, which the deploy keeps running for DrainSeconds (default 60).
 *
 * v2.4: GATEWAY_PROTOCOL=http (default) | https.  With https the gateway terminates TLS using
 *       GATEWAY_CERT (fullchain.pem) and GATEWAY_KEY (private key); backends stay plain HTTP on
 *       127.0.0.1.  The certificate files are re-read automatically when they change on disk
 *       (certificate renewal needs no restart).
 */
"use strict";
const http = require("http");
const https = require("https");
const net = require("net");
const fs = require("fs");
const crypto = require("crypto");

const PORT = Number(process.env.GATEWAY_PORT);
const HOST = process.env.GATEWAY_HOST || "127.0.0.1";
const FILE = process.env.GATEWAY_ACTIVE_FILE;
const NAME = process.env.GATEWAY_NAME || "gateway";
const PROTOCOL = String(process.env.GATEWAY_PROTOCOL || "http").toLowerCase() === "https" ? "https" : "http";
const CERT = process.env.GATEWAY_CERT || "";
const KEY = process.env.GATEWAY_KEY || "";
if (!PORT || !FILE) { console.error("GATEWAY_PORT and GATEWAY_ACTIVE_FILE are required"); process.exit(1); }
if (PROTOCOL === "https" && (!CERT || !KEY)) { console.error(`[${NAME}] GATEWAY_PROTOCOL=https needs GATEWAY_CERT and GATEWAY_KEY`); process.exit(1); }

let active = 0, changedAt = null, served = 0, errors = 0, inflight = 0;
let certExpires = null, certReloadedAt = null;
const startedAt = new Date().toISOString();

function load() {
  try {
    const p = parseInt(String(fs.readFileSync(FILE, "utf8")).trim(), 10);
    if (p > 0 && p < 65536 && p !== active) {
      console.log(`[${NAME}] active backend ${active || "-"} -> ${p}`);
      active = p; changedAt = new Date().toISOString();
    }
  } catch (e) { console.error(`[${NAME}] cannot read ${FILE}: ${e.message}`); }
  return active;
}
load();
fs.watchFile(FILE, { interval: 1000 }, load);

// ---- TLS material (https only)
function tlsOptions() {
  const cert = fs.readFileSync(CERT);
  const key = fs.readFileSync(KEY);
  try { certExpires = new crypto.X509Certificate(cert).validTo; } catch (e) { certExpires = null; }
  return { cert, key, minVersion: "TLSv1.2" };
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 512 });
const isLocal = (a) => a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
const status = () => ({
  name: NAME, protocol: PROTOCOL, gatewayPort: PORT, activePort: active, changedAt, startedAt, served, errors, inflight, pid: process.pid,
  certFile: PROTOCOL === "https" ? CERT : null, certExpires, certReloadedAt,
});

const handler = (req, res) => {
  if (req.url.startsWith("/__gateway/")) {
    if (!isLocal(req.socket.remoteAddress)) { res.writeHead(403); return res.end(); }
    if (req.url.startsWith("/__gateway/reload")) load();
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(status()));
  }
  const port = active;
  if (!port) { res.writeHead(503, { "content-type": "text/plain" }); return res.end("No active backend"); }
  inflight++;
  const remote = (req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  const headers = { ...req.headers };
  headers["x-forwarded-for"] = headers["x-forwarded-for"] ? `${headers["x-forwarded-for"]}, ${remote}` : remote;
  headers["x-forwarded-proto"] = headers["x-forwarded-proto"] || PROTOCOL;
  headers["x-forwarded-host"] = headers["x-forwarded-host"] || headers.host || "";
  const up = http.request({ host: "127.0.0.1", port, method: req.method, path: req.url, headers, agent }, (ur) => {
    res.writeHead(ur.statusCode, ur.statusMessage, ur.headers);
    ur.pipe(res);
  });
  let done = false;
  const finish = () => { if (!done) { done = true; inflight--; served++; } };
  res.on("finish", finish);
  res.on("close", () => { finish(); if (!res.writableFinished) up.destroy(); });
  up.on("error", (e) => {
    errors++;
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
    res.end(`Bad gateway (backend 127.0.0.1:${port}): ${e.message}`);
  });
  req.pipe(up);
};

let server;
if (PROTOCOL === "https") {
  let opts;
  try { opts = tlsOptions(); } catch (e) { console.error(`[${NAME}] cannot read certificate/key: ${e.message}`); process.exit(1); }
  certReloadedAt = new Date().toISOString();
  try { server = https.createServer(opts, handler); }
  catch (e) { console.error(`[${NAME}] certificate/key rejected: ${e.message}`); process.exit(1); }
  // Renewal without restart: re-read the files when they change; keep the old certificate if the new pair is invalid.
  const reloadCert = () => {
    try { server.setSecureContext(tlsOptions()); certReloadedAt = new Date().toISOString(); console.log(`[${NAME}] certificate reloaded (expires ${certExpires})`); }
    catch (e) { console.error(`[${NAME}] certificate reload failed, keeping the previous one: ${e.message}`); }
  };
  fs.watchFile(CERT, { interval: 30000 }, reloadCert);
  fs.watchFile(KEY, { interval: 30000 }, reloadCert);
} else {
  server = http.createServer(handler);
}

// WebSocket / upgrade passthrough
server.on("upgrade", (req, socket, head) => {
  const port = active;
  if (!port) return socket.destroy();
  const up = net.connect(port, "127.0.0.1", () => {
    let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    up.write(raw + "\r\n");
    if (head && head.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  up.on("error", () => socket.destroy());
  socket.on("error", () => up.destroy());
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.on("tlsClientError", () => {});
server.listen(PORT, HOST, () => console.log(`[${NAME}] listening on ${PROTOCOL}://${HOST}:${PORT} -> 127.0.0.1:${active || "(none yet)"}${certExpires ? ` (certificate expires ${certExpires})` : ""}`));

const stop = () => { console.log(`[${NAME}] stopping`); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 10000).unref(); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
