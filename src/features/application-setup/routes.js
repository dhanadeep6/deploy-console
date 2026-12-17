/**
 * Deploy Console v2.2 module
 *  - Add-application wizard (app + components + environments + targets in one transaction)
 *  - Gateway switch mode (zero downtime, 60 s drain), gateway install/restart/status
 *  - Preflight: check source + target servers for everything a deployment needs
 *  - Git init / first commit / tag / push for apps without git
 *  - Agent script versions per server + "update scripts on all servers"
 */
import { Router } from "express";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { db, getSetting } from "../../database/connection.js";
import { config } from "../../config.js";
import { wrap, appGuard, requireGlobalAdmin } from "../../middleware/auth.js";
import { audit } from "../../services/audit.service.js";
import { canAdminApp } from "../../services/access.service.js";
import { FIELDS, clean, insertRow, updateRow } from "../../services/validation.js";
import { createJob, registerWorkflow } from "../../services/jobs.service.js";
import { runAgentScript, syncAgentScripts, toUnc, winJoin } from "../../services/exec.service.js";
import { loadServer } from "../../workflows/deployment.js";
import { repoPathOn, validRepoFolder } from "../../services/repo-path.js";

/* ------------------------------------------------------------------ model extensions */
FIELDS.target.SwitchMode = { oneOf: ["gateway", "arr-farm", "webconfig-rule", "none"] };
FIELDS.target.GatewayPort = { int: true };
FIELDS.target.GatewayBind = { oneOf: ["127.0.0.1", "0.0.0.0"] };
FIELDS.target.Workers = { int: true };
FIELDS.target.UrlPath = { max: 200 };
/* fleet v2.4 https - HTTP / HTTPS per target (the gateway terminates TLS) */
FIELDS.target.Protocol = { oneOf: ["http", "https"] };
FIELDS.target.CertFile = { max: 400 };
FIELDS.target.KeyFile = { max: 400 };
FIELDS.app.RemoteName = { max: 60, code: true };

const r = Router();
const safe = (v) => String(v).replace(/[^A-Za-z0-9._-]/g, "_");
const prefixOf = (t) => t.ProcessPrefix || `${safe(t.AppCode)}-${safe(t.EnvName)}-${safe(t.ComponentCode)}`;
const bad = (m, status = 400) => { const e = new Error(m); e.status = status; throw e; };
const REF = /^(?!-)(?!.*\.\.)[A-Za-z0-9._\/-]{1,150}$/;
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label || "operation"} timed out`)), ms))]);
const byOf = (u) => u.empid || u.userid;

/* ------------------------------------------------------------------ script versions */
const VERSION_FILE = () => path.join(config.paths.agentScripts, "VERSION.json");
let consoleVersion = null;

export async function computeScriptsVersion() {
  const dir = config.paths.agentScripts;
  const files = (await fs.readdir(dir)).filter((f) => f !== "VERSION.json").sort();
  const h = crypto.createHash("sha256");
  const list = [];
  for (const f of files) {
    const p = path.join(dir, f);
    const st = await fs.stat(p);
    if (!st.isFile()) continue;
    h.update(f); h.update(await fs.readFile(p));
    list.push(f);
  }
  consoleVersion = h.digest("hex").substring(0, 12);
  if (process.platform === 'win32') await fs.writeFile(VERSION_FILE(), JSON.stringify({ version: consoleVersion, files: list, generatedAt: new Date().toISOString() }, null, 2));
  return consoleVersion;
}

async function remoteVersion(server) {
  const f = toUnc(server.HostName, winJoin(server.AgentRoot, "scripts", "VERSION.json"));
  const txt = await withTimeout(fs.readFile(f, "utf8"), 6000, "reading scripts version");
  return JSON.parse(txt.replace(/^\uFEFF/, "")).version || null;
}

/** sync scripts only when the server has an older version */
async function ensureLatest(server, log = () => {}) {
  let v = null;
  try { v = await remoteVersion(server); } catch { /* missing or unreachable -> sync */ }
  if (v && v === consoleVersion) return false;
  await syncAgentScripts(server, log);
  await db.query(`UPDATE dbo.tbl_Server SET ScriptsVersion = @v, ScriptsSyncedAt = SYSDATETIME() WHERE ServerId = @id`, { v: consoleVersion, id: server.ServerId });
  return true;
}

export async function initializeApplicationSetup() {
  await computeScriptsVersion();
  try {
    await db.query(`UPDATE dbo.tbl_Setting SET SettingValue = N'5300',
                      Description = N'First port suggested for gateway / blue / green blocks (ports listening on the target are skipped)'
                    WHERE SettingKey = N'PortBase' AND SettingValue = N'5030'`);
  } catch (e) { console.warn("PortBase update skipped:", e.message); }
  if (db.sqlite) return
  // v2.4 https: Protocol / CertFile / KeyFile columns (safe to run repeatedly)
  try {
    await db.query(`IF COL_LENGTH('dbo.tbl_ComponentTarget', 'Protocol') IS NULL ALTER TABLE dbo.tbl_ComponentTarget ADD Protocol NVARCHAR(5) NOT NULL CONSTRAINT DF_ComponentTarget_Protocol DEFAULT N'http'`);
    await db.query(`IF COL_LENGTH('dbo.tbl_ComponentTarget', 'CertFile') IS NULL ALTER TABLE dbo.tbl_ComponentTarget ADD CertFile NVARCHAR(400) NULL`);
    await db.query(`IF COL_LENGTH('dbo.tbl_ComponentTarget', 'KeyFile') IS NULL ALTER TABLE dbo.tbl_ComponentTarget ADD KeyFile NVARCHAR(400) NULL`);
  } catch (e) { console.warn("v2.4: could not add the HTTPS columns automatically - run database/sql-server/03-https.sql once:", e.message); }
  console.log(`v2.2 module ready - agent scripts version ${consoleVersion}`);
}

r.get("/v22/scripts", wrap(async (req, res) => {
  const a = req.user.access;
  if (!(a.globalAdmin || a.globalView)) bad("Deployment:all access required", 403);
  const servers = await db.rows(`SELECT ServerId, ServerName, HostName, AgentRoot, IsActive, Status, ScriptsVersion, ScriptsSyncedAt FROM dbo.tbl_Server ORDER BY ServerName`);
  const out = await Promise.all(servers.map(async (s) => {
    if (!s.IsActive) return { ...s, state: "disabled" };
    try {
      const v = await remoteVersion(s);
      return { ...s, remoteVersion: v, state: v === consoleVersion ? "current" : "outdated" };
    } catch (e) {
      return { ...s, remoteVersion: null, state: /ENOENT/.test(e.message) ? "missing" : "unreachable", error: e.message };
    }
  }));
  res.json({ consoleVersion, servers: out });
}));

r.post("/v22/scripts/sync", requireGlobalAdmin, wrap(async (req, res) => {
  await computeScriptsVersion();
  const ids = Array.isArray(req.body?.serverIds) ? req.body.serverIds.map(Number).filter(Boolean) : [];
  const jobId = await createJob({ type: "SYNC_SCRIPTS", title: `Update agent scripts (${consoleVersion}) on ${ids.length ? ids.length + " server(s)" : "all servers"}`, params: { serverIds: ids }, user: req.user });
  await audit(req, "SCRIPTS_SYNC", { entityType: "Job", entityId: jobId, details: { serverIds: ids, version: consoleVersion } });
  res.json({ jobId });
}));

registerWorkflow("SYNC_SCRIPTS", async (ctx, p) => {
  await computeScriptsVersion();
  const ids = p.serverIds?.length ? p.serverIds : (await db.rows(`SELECT ServerId FROM dbo.tbl_Server WHERE IsActive = 1 ORDER BY ServerName`)).map((x) => x.ServerId);
  ctx.log(`Console scripts version ${consoleVersion}`);
  const ok = [], failed = [];
  for (const id of ids) {
    const s = await loadServer(id);
    try {
      await ctx.step(`Update scripts on ${s.ServerName}`, s.ServerName, async () => {
        await syncAgentScripts(s, ctx.log);
        await db.query(`UPDATE dbo.tbl_Server SET ScriptsVersion = @v, ScriptsSyncedAt = SYSDATETIME() WHERE ServerId = @id`, { v: consoleVersion, id });
      });
      ok.push(s.ServerName);
    } catch (e) {
      failed.push(`${s.ServerName}: ${e.message}`); // keep going with the other servers
    }
  }
  ctx.log(`Updated: ${ok.join(", ") || "none"}`);
  if (failed.length) throw new Error(`${ok.length} updated, ${failed.length} failed - ${failed.join(" | ")}`);
  return { version: consoleVersion, updated: ok };
}, () => ["scripts-sync"]);

/* ------------------------------------------------------------------ target.json */
async function writeTargetJson(targetId) {
  if (process.platform !== 'win32' || process.env.INVENTORY_ONLY === 'true')
    throw Error('Windows target file sync requires a Windows console with share access')
  const t = await db.one(
    `SELECT t.*, c.ComponentCode, c.HealthPath, e.EnvName, a.AppCode, s.HostName, s.ServerName
       FROM dbo.tbl_ComponentTarget t
       JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
       JOIN dbo.tbl_App a ON a.AppId = c.AppId
       JOIN dbo.tbl_Server s ON s.ServerId = e.TargetServerId
      WHERE t.TargetId = @id`, { id: targetId });
  if (!t) return;
  const file = toUnc(t.HostName, winJoin(t.DeployRoot, "target.json"));
  await withTimeout(fs.mkdir(path.win32.dirname(file), { recursive: true }), 10000, `creating ${t.DeployRoot} on ${t.ServerName}`);
  const body = {
    appCode: t.AppCode, envName: t.EnvName, component: t.ComponentCode, processPrefix: prefixOf(t),
    switchMode: t.SwitchMode, gatewayPort: t.GatewayPort || null, gatewayBind: t.GatewayBind || "127.0.0.1",
    workers: t.Workers || 1, urlPath: t.UrlPath || "", drainSeconds: t.DrainSeconds, healthPath: t.HealthPath || "/",
    protocol: t.Protocol === "https" ? "https" : "http", certFile: t.CertFile || "", keyFile: t.KeyFile || "",
    writtenAt: new Date().toISOString(),
  };
  await fs.writeFile(file, JSON.stringify(body, null, 2), "utf8");
}

/* ------------------------------------------------------------------ target validation */
async function usedPorts(targetServerId, exceptTargetId = -1) {
  const rows = await db.rows(
    `SELECT t.TargetId, t.BluePort, t.GreenPort, t.GatewayPort, a.AppCode, c.ComponentCode, e.EnvName
       FROM dbo.tbl_ComponentTarget t
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
       JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
       JOIN dbo.tbl_App a ON a.AppId = c.AppId
      WHERE e.TargetServerId = @s AND t.IsActive = 1 AND t.TargetId <> @x`, { s: targetServerId, x: exceptTargetId });
  const map = new Map();
  for (const x of rows) for (const p of [x.BluePort, x.GreenPort, x.GatewayPort]) if (p) map.set(p, `${x.AppCode}/${x.ComponentCode} (${x.EnvName})`);
  return map;
}

/* fleet v2.4 https - certificate helpers */
const WIN_PATH = /^[A-Za-z]:\\[A-Za-z0-9 _.()\-\\]+$/;
function checkWinPath(v, label) {
  const s = String(v ?? "").trim();
  if (!s) return null;
  if (s.length > 400 || !WIN_PATH.test(s) || s.includes("..")) {
    bad(`${label} must be a full Windows path such as D:\\DeployAgent\\certs\\fullchain.pem (letters, numbers, space and _ . - ( ) only)`);
  }
  return s;
}
function inspectPair(certPem, keyPem) {
  let cert, key;
  try { cert = new crypto.X509Certificate(certPem); } catch { bad("The certificate file is not a valid PEM certificate (expected fullchain.pem)"); }
  try { key = crypto.createPrivateKey(keyPem); } catch { bad("The key file is not a valid, unencrypted PEM private key"); }
  if (!cert.checkPrivateKey(key)) bad("The private key does not belong to this certificate");
  const daysLeft = Math.floor((new Date(cert.validTo).getTime() - Date.now()) / 86400000);
  if (daysLeft < 0) bad(`The certificate expired on ${cert.validTo}`);
  return {
    ok: true, subject: cert.subject.replace(/\n/g, ", "), issuer: cert.issuer.replace(/\n/g, ", "), validTo: cert.validTo, daysLeft,
    chainCerts: (String(certPem).match(/-----BEGIN CERTIFICATE-----/g) || []).length,
    names: (cert.subjectAltName || "").replace(/DNS:/g, "").split(",").map((s) => s.trim()).filter(Boolean),
  };
}
function validateTarget(comp, data) {
  if (data.UrlPath != null) {
    data.UrlPath = "/" + String(data.UrlPath).trim().replace(/^\/+|\/+$/g, "");
    if (data.UrlPath === "/") data.UrlPath = null;
    else if (!/^\/[A-Za-z0-9._\/-]+$/.test(data.UrlPath) || data.UrlPath.includes("..")) bad("URL path may contain letters, numbers, . _ - / only");
  }
  if (data.DrainSeconds == null) data.DrainSeconds = 60;
  if (data.DrainSeconds < -1 || data.DrainSeconds > 3600) bad("Drain seconds must be -1 … 3600");
  if (comp.HostingMode === "service") {
    data.SwitchMode ||= "gateway";
    if (!data.BluePort || !data.GreenPort) bad("Backend needs a blue port and a green port");
    const ports = [data.BluePort, data.GreenPort];
    if (data.SwitchMode === "gateway") {
      if (!data.GatewayPort) bad("Gateway mode needs a gateway port (the port clients / IIS call)");
      ports.push(data.GatewayPort);
      data.GatewayBind ||= "127.0.0.1";
    }
    if (new Set(ports).size !== ports.length) bad("Gateway, blue and green ports must all be different");
    if (ports.some((p) => p < 1024 || p > 65535)) bad("Ports must be between 1024 and 65535");
    if (data.SwitchMode === "webconfig-rule" && (!data.WebConfigPath || !data.RuleName)) bad("webconfig-rule mode needs WebConfigPath and RuleName");
    data.Workers = Math.max(1, Math.min(16, Number(data.Workers) || 1));
    if (data.Protocol != null && data.Protocol !== "") {
      data.Protocol = data.Protocol === "https" ? "https" : "http";
      data.CertFile = checkWinPath(data.CertFile, "Certificate file");
      data.KeyFile = checkWinPath(data.KeyFile, "Key file");
      if (data.Protocol === "https") {
        if (data.SwitchMode !== "gateway") bad("HTTPS is provided by the gateway - set Traffic switch to Gateway, or choose HTTP");
        if (!data.CertFile || !data.KeyFile) bad("HTTPS needs the certificate file (fullchain.pem) and the key file on the target server");
      }
    } else {
      // not sent (older form): leave the saved protocol / certificate settings untouched
      delete data.Protocol; delete data.CertFile; delete data.KeyFile;
    }
  } else {
    if (!data.IisSiteName) bad("Frontend (IIS static) needs an IIS site name");
    data.SwitchMode ||= "none";
    data.Workers = null;
  }
  return data;
}

function checkConflicts(data, used, label) {
  for (const p of [data.BluePort, data.GreenPort, data.GatewayPort]) {
    if (p && used.has(p)) bad(`${label}: port ${p} is already used by ${used.get(p)} on the same server`);
  }
}

/** Replaces the v2.1 target save: adds gateway/workers/url path + port conflict check + target.json */
r.put("/apps/:appId/targets", appGuard("admin"), wrap(async (req, res) => {
  const cid = Number(req.body.ComponentId), eid = Number(req.body.EnvId);
  const comp = await db.one(`SELECT * FROM dbo.tbl_AppComponent WHERE ComponentId = @c AND AppId = @a`, { c: cid, a: req.appRow.AppId });
  if (!comp) bad("Component not found", 404);
  const env = await db.one(`SELECT * FROM dbo.tbl_AppEnvironment WHERE EnvId = @e AND AppId = @a`, { e: eid, a: req.appRow.AppId });
  if (!env) bad("Environment not found", 404);
  const data = validateTarget(comp, clean("target", req.body));
  const existing = await db.one(`SELECT * FROM dbo.tbl_ComponentTarget WHERE ComponentId = @c AND EnvId = @e`, { c: cid, e: eid });
  checkConflicts(data, await usedPorts(env.TargetServerId, existing?.TargetId ?? -1), comp.ComponentCode);
  let id;
  if (existing) { id = existing.TargetId; await updateRow("tbl_ComponentTarget", "TargetId", id, data, req.user); }
  else id = await insertRow("tbl_ComponentTarget", "TargetId", { ...data, ComponentId: cid, EnvId: eid }, req.user);
  let warning = null;
  try { await writeTargetJson(id); } catch (e) { warning = `Saved, but target.json could not be written on the target server: ${e.message}`; }
  if (existing && data.Protocol && data.SwitchMode === "gateway" &&
      ((existing.Protocol || "http") !== data.Protocol ||
       (data.Protocol === "https" && ((existing.CertFile || "") !== (data.CertFile || "") || (existing.KeyFile || "") !== (data.KeyFile || ""))))) {
    warning = (warning ? warning + " " : "") + "Protocol / certificate changed - click Restart in the Gateway bar to apply it (short interruption).";
  }
  await audit(req, existing ? "TARGET_UPDATE" : "TARGET_CREATE", { entityType: "Target", entityId: id, appCode: req.appRow.AppCode, details: data });
  res.json({ TargetId: id, warning });
}));

/* ------------------------------------------------------------------ port suggestions */
/* fleet v2.4 https - certificate check / copy for a target */
async function loadTargetForCert(id) {
  const t = await db.one(
    `SELECT t.*, c.ComponentCode, e.EnvName, e.TargetServerId, a.AppId, a.AppCode, a.DisplayName
       FROM dbo.tbl_ComponentTarget t
       JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
       JOIN dbo.tbl_App a ON a.AppId = c.AppId
      WHERE t.TargetId = @id`, { id });
  if (!t) bad("Target not found", 404);
  return t;
}
/** Checks a certificate/key pair ON THE TARGET SERVER (valid, key matches, not expired). Form values are used when sent, so it works before saving. */
r.post("/v22/targets/:id/cert-check", wrap(async (req, res) => {
  const t = await loadTargetForCert(Number(req.params.id));
  if (!canAdminApp(req.user.access, t.AppCode)) bad(`Admin access to '${t.AppCode}' required`, 403);
  const certFile = checkWinPath(req.body?.certFile ?? t.CertFile, "Certificate file");
  const keyFile = checkWinPath(req.body?.keyFile ?? t.KeyFile, "Key file");
  if (!certFile || !keyFile) bad("Enter the certificate file and the key file first");
  const server = await loadServer(t.TargetServerId);
  await ensureLatest(server);
  const out = await withTimeout(
    runAgentScript(server, "Gateway.ps1", { op: "checkcert", deployRoot: t.DeployRoot, processPrefix: prefixOf(t), pm2Home: server.Pm2Home || "", certFile, keyFile }, { tag: "cert-check" }),
    90000, "certificate check");
  res.json({ server: server.ServerName, certificate: out.certificate || { ok: false, error: "No answer from the server" } });
}));
/** Copies fullchain.pem + key from the CONSOLE server to <AgentRoot>\certs\<target>\ on the target server, locks the folder down, and stores the paths. */
r.post("/v22/targets/:id/cert-install", requireGlobalAdmin, wrap(async (req, res) => {
  const t = await loadTargetForCert(Number(req.params.id));
  if (t.SwitchMode !== "gateway") bad("HTTPS is provided by the gateway - set Traffic switch to Gateway first");
  const srcCert = checkWinPath(req.body?.sourceCert, "Certificate source");
  const srcKey = checkWinPath(req.body?.sourceKey, "Key source");
  if (!srcCert || !srcKey) bad("Enter the path of fullchain.pem and of the .key file on the console server");
  if (!/\.(pem|crt|cer)$/i.test(srcCert)) bad("The certificate file must end in .pem, .crt or .cer");
  if (!/\.(key|pem)$/i.test(srcKey)) bad("The key file must end in .key or .pem");
  const read = async (file, label) => {
    let st;
    try { st = await fs.stat(file); } catch (e) { bad(`Cannot read the ${label} on the console server: ${e.code || e.message}`); }
    if (!st.isFile() || st.size > 200000) bad(`The ${label} is not a certificate-sized file`);
    return fs.readFile(file);
  };
  const certBuf = await read(srcCert, "certificate");
  const keyBuf = await read(srcKey, "key");
  const info = inspectPair(certBuf, keyBuf);          // never copies a wrong pair
  const server = await loadServer(t.TargetServerId);
  await ensureLatest(server);
  const dir = winJoin(server.AgentRoot, "certs", safe(prefixOf(t)));
  const destCert = winJoin(dir, "fullchain.pem"), destKey = winJoin(dir, "privkey.key");
  await withTimeout(fs.mkdir(toUnc(server.HostName, dir), { recursive: true }), 15000, `creating ${dir} on ${server.ServerName}`);
  await withTimeout(fs.writeFile(toUnc(server.HostName, destCert), certBuf), 15000, "copying the certificate");
  await withTimeout(fs.writeFile(toUnc(server.HostName, destKey), keyBuf), 15000, "copying the key");
  const back = await fs.readFile(toUnc(server.HostName, destKey));
  if (!back.equals(keyBuf)) bad("The key on the server does not match after copying - try again");
  const warnings = [];
  try {
    await withTimeout(runAgentScript(server, "Gateway.ps1", { op: "securecert", deployRoot: t.DeployRoot, processPrefix: prefixOf(t), pm2Home: server.Pm2Home || "", keyFile: destKey }, { tag: "cert-acl" }), 60000, "restricting the certificate folder");
  } catch (e) { warnings.push(`Copied, but the folder permissions could not be restricted: ${e.message}`); }
  await updateRow("tbl_ComponentTarget", "TargetId", t.TargetId, { CertFile: destCert, KeyFile: destKey }, req.user);
  try { await writeTargetJson(t.TargetId); } catch (e) { warnings.push(`Saved, but target.json could not be written: ${e.message}`); }
  await audit(req, "CERT_INSTALL", { entityType: "Target", entityId: t.TargetId, appCode: t.AppCode, details: { server: server.ServerName, certFile: destCert, expires: info.validTo } });
  res.json({ certFile: destCert, keyFile: destKey, info, warning: warnings.join(" ") || null, restartNeeded: t.Protocol === "https" });
}));
r.get("/v22/suggest-ports", wrap(async (req, res) => {
  // v2.2.1: start at PortBase (5300), skip ports used by other apps in the console AND ports
  // actually listening on the target server right now.
  const serverId = Number(req.query.serverId);
  if (!serverId) bad("serverId required");
  const used = await usedPorts(serverId);
  const reserved = new Set(String(req.query.reserve || "").split(",").map(Number).filter(Boolean));
  const live = new Set();
  let liveError = null;
  try {
    const server = await loadServer(serverId);
    await ensureLatest(server);
    const out = await withTimeout(runAgentScript(server, "Get-Ports.ps1", {}, { tag: "ports" }), 90000, "port scan");
    for (const p of out.ports || []) live.add(Number(p));
  } catch (e) { liveError = e.message; }
  const isFree = (p) => !used.has(p) && !reserved.has(p) && !live.has(p);
  let base = Number(await getSetting("PortBase", "5300")) || 5300;
  const count = Math.min(Math.max(Number(req.query.blocks) || 1, 1), 4);
  const suggestions = [];
  while (suggestions.length < count && base < 65000) {
    const block = [base, base + 1, base + 2];
    if (block.every(isFree)) { suggestions.push({ gateway: base, blue: base + 1, green: base + 2 }); block.forEach((p) => reserved.add(p)); }
    base += 10;
  }
  res.json({ suggestions, checkedLive: !liveError, liveError, listening: live.size });
}));

/* ------------------------------------------------------------------ preflight */
function buildChecks(components, ctx) {
  const node = components.some((c) => c.Runtime === "node");
  const python = components.some((c) => c.Runtime === "python");
  const services = components.filter((c) => c.HostingMode === "service");
  const statics = components.filter((c) => c.HostingMode === "iis-static");
  const source = {
    need: { git: true, node: components.some((c) => c.Runtime === "node" && c.BuildCommand), python: false },
    repo: { path: repoPathOn(ctx.source, ctx.repoFolder), url: ctx.repoUrl || "", branch: ctx.branch || "" },
    paths: [{ path: winJoin(ctx.source.AgentRoot, "packages"), label: "Package folder" }],
    disks: [ctx.source.GitRoot, ctx.source.AgentRoot],
  };
  const target = {
    need: { git: false, node: services.some((c) => c.Runtime === "node"), python: services.some((c) => c.Runtime === "python"),
      pm2: services.length > 0, iis: statics.length > 0 || services.some((c) => c.SwitchMode === "arr-farm"), arr: services.some((c) => c.SwitchMode === "arr-farm") },
    paths: [{ path: winJoin(ctx.target.AgentRoot, "incoming"), label: "Incoming folder" },
      ...components.filter((c) => c.DeployRoot).map((c) => ({ path: c.DeployRoot, label: `${c.ComponentCode} deploy root` }))],
    ports: services.flatMap((c) => {
      const pre = prefixOf({ ...c, AppCode: ctx.appCode, EnvName: ctx.envName });
      const allow = [`${pre}-blue`, `${pre}-green`, `${pre}-gateway`];
      return [
        { port: c.BluePort, label: `${c.ComponentCode} blue`, allow },
        { port: c.GreenPort, label: `${c.ComponentCode} green`, allow },
        ...(c.SwitchMode === "gateway" ? [{ port: c.GatewayPort, label: `${c.ComponentCode} gateway`, allow }] : []),
      ];
    }),
    sites: statics.map((c) => ({ site: c.IisSiteName, path: c.UrlPath || "", bindings: c.SiteBindings || "", deployRoot: c.DeployRoot })),
    disks: [ctx.target.AgentRoot, ...components.filter((c) => c.DeployRoot).map((c) => c.DeployRoot)],
  };
  if (python && !node) source.need.node = false;
  return { source, target };
}

async function runPreflight(server, role, checks) {
  try {
    if (!server.IsActive) throw new Error("server is disabled in the console");
    await ensureLatest(server);
    const out = await runAgentScript(server, "Preflight.ps1", { role, ...checks, pythonExe: server.PythonExe || "", pm2Home: server.Pm2Home || "" }, { tag: `preflight-${role}` });
    return { role, server: server.ServerName, reachable: true, results: out.results || [] };
  } catch (e) {
    return { role, server: server.ServerName, reachable: false, error: e.message,
      results: [{ group: "Server", name: "Connection", status: "fail", detail: e.message, fix: "Check the admin share (\\\\host\\D$), PsExec and that the server is set up" }] };
  }
}

const summarize = (parts) => {
  const all = parts.flatMap((p) => p.results);
  return { fail: all.filter((x) => x.status === "fail").length, warn: all.filter((x) => x.status === "warn").length, ok: all.filter((x) => x.status === "ok").length };
};

r.post("/v22/preflight", wrap(async (req, res) => {
  const b = req.body || {};
  let components, appCode, envName, repoFolder, repoUrl, branch, sourceId, targetId;
  if (b.draft) {
    if (!req.user.access.globalAdmin) bad("Global admin required", 403);
    const d = b.draft;
    components = (d.components || []).map((c) => ({ ...c, ...(c.target || {}) }));
    ({ appCode, envName, repoFolder, repoUrl, branch } = d);
    sourceId = Number(d.sourceServerId); targetId = Number(d.targetServerId);
  } else {
    const app = await db.one(`SELECT * FROM dbo.tbl_App WHERE AppId = @id`, { id: Number(b.appId) });
    if (!app) bad("Application not found", 404);
    if (!canAdminApp(req.user.access, app.AppCode)) bad(`Admin access to '${app.AppCode}' required`, 403);
    const env = await db.one(`SELECT * FROM dbo.tbl_AppEnvironment WHERE EnvId = @e AND AppId = @a`, { e: Number(b.envId), a: app.AppId });
    if (!env) bad("Environment not found", 404);
    const ids = (b.componentIds || []).map(Number).filter(Boolean);
    components = await db.rows(
      `SELECT c.*, t.DeployRoot, t.IisSiteName, t.SiteBindings, t.BluePort, t.GreenPort, t.GatewayPort, t.SwitchMode, t.ProcessPrefix, t.UrlPath
         FROM dbo.tbl_AppComponent c
         LEFT JOIN dbo.tbl_ComponentTarget t ON t.ComponentId = c.ComponentId AND t.EnvId = @e AND t.IsActive = 1
        WHERE c.AppId = @a AND c.IsActive = 1 ${ids.length ? "AND c.ComponentId IN (SELECT value FROM STRING_SPLIT(@ids, ','))" : ""}`,
      { a: app.AppId, e: env.EnvId, ids: ids.join(",") });
    appCode = app.AppCode; envName = env.EnvName; repoFolder = app.RepoFolder; repoUrl = app.RepoUrl;
    branch = b.branch || env.Branch;
    sourceId = Number(b.sourceServerId) || env.SourceServerId; targetId = Number(b.targetServerId) || env.TargetServerId;
  }
  if (!components?.length) bad("No components to check");
  if (!repoFolder) bad("Repo folder is required");
  const [source, target] = await Promise.all([loadServer(sourceId), loadServer(targetId)]);
  const checks = buildChecks(components, { source, target, appCode, envName, repoFolder, repoUrl, branch });
  const [src, tgt] = await Promise.all([runPreflight(source, "source", checks.source), runPreflight(target, "target", checks.target)]);
  const summary = summarize([src, tgt]);
  await audit(req, "PREFLIGHT", { appCode, details: { source: source.ServerName, target: target.ServerName, env: envName, ...summary } });
  res.json({ source: src, target: tgt, summary, ready: summary.fail === 0 });
}));

/* ------------------------------------------------------------------ repository check + git init */
r.post("/v22/repo-check", wrap(async (req, res) => {
  const b = req.body || {};
  const app = b.appId ? await db.one(`SELECT * FROM dbo.tbl_App WHERE AppId = @id`, { id: Number(b.appId) }) : null;
  if (app ? !canAdminApp(req.user.access, app.AppCode) : !req.user.access.globalAdmin) bad("Admin access required", 403);
  const folder = String(app?.RepoFolder || b.repoFolder || "").trim();
  if (!validRepoFolder(folder)) bad("Repository folder must be a full path (D:\\Apps\\MyApp) or a folder name under the git root");
  const server = await loadServer(Number(b.serverId));
  await ensureLatest(server);
  const out = await runAgentScript(server, "Git-Init.ps1", { action: "check", repoPath: repoPathOn(server, folder) }, { tag: "repo-check" });
  res.json({ server: server.ServerName, ...out });
}));

function gitInitParams(b, user) {
  const branch = String(b.branch || "main").trim();
  if (!REF.test(branch)) bad("Invalid branch name");
  const tag = String(b.tag || "").trim();
  if (tag && !REF.test(tag)) bad("Invalid tag name, e.g. v1.0.0");
  const remoteName = String(b.remoteName || "origin").trim();
  if (!/^[A-Za-z0-9._-]{1,60}$/.test(remoteName)) bad("Invalid remote name");
  const remoteUrl = String(b.remoteUrl || "").trim();
  if (remoteUrl && (remoteUrl.length > 500 || /["\r\n]/.test(remoteUrl))) bad("Invalid remote URL");
  const presets = (Array.isArray(b.presets) ? b.presets : []).filter((p) => ["node", "python"].includes(p));
  return { branch, tag, tagTitle: String(b.tagTitle || tag).substring(0, 200), tagMessage: String(b.tagNotes || b.tagTitle || tag).substring(0, 4000),
    remoteName, remoteUrl, push: b.push !== false, presets, commitMessage: String(b.commitMessage || "").substring(0, 1000),
    authorName: user.name || user.userid, authorEmail: user.email || "" };
}

registerWorkflow("GIT_INIT", async (ctx, p) => {
  const app = await db.one(`SELECT * FROM dbo.tbl_App WHERE AppId = @id`, { id: p.appId });
  const server = await loadServer(p.serverId);
  await ctx.step("Update deployment scripts", server.ServerName, () => ensureLatest(server, ctx.log));
  const out = await ctx.step(`Set up git in ${app.RepoFolder}`, server.ServerName, () =>
    runAgentScript(server, "Git-Init.ps1", { ...p.git, action: "init", repoPath: repoPathOn(server, app.RepoFolder) },
      { jobId: ctx.jobId, tag: "git-init", log: ctx.log, shouldCancel: ctx.shouldCancel }));
  if (p.git.tag) {
    await db.query(
      `INSERT INTO dbo.tbl_GitRelease (AppId, ServerId, TagName, CommitHash, Title, Notes, Pushed, JobId, CreatedBy, CreatedName)
       VALUES (@a, @s, @t, @c, @title, @n, @pushed, @j, @by, @name)`,
      { a: app.AppId, s: server.ServerId, t: p.git.tag, c: out.tagCommit || out.commit || null, title: p.git.tagTitle || p.git.tag,
        n: p.git.tagMessage || null, pushed: !!out.tagPushed, j: ctx.jobId, by: ctx.job.RequestedBy, name: ctx.job.RequestedName });
  }
  if (p.git.remoteName && p.git.remoteName !== app.RemoteName) {
    await db.query(`UPDATE dbo.tbl_App SET RemoteName = @r WHERE AppId = @a`, { r: p.git.remoteName, a: app.AppId });
  }
  return { ...out, server: server.ServerName };
}, (p) => [`repo:${p.serverId}:${p.appId}`]);

r.post("/v22/apps/:appId/git-init", appGuard("admin"), wrap(async (req, res) => {
  const server = await loadServer(Number(req.body.serverId));
  const git = gitInitParams(req.body, req.user);
  const jobId = await createJob({ type: "GIT_INIT", title: `Set up git · ${req.appRow.DisplayName} @ ${server.ServerName}`, appId: req.appRow.AppId,
    sourceServerId: server.ServerId, branch: git.branch, params: { appId: req.appRow.AppId, serverId: server.ServerId, git }, user: req.user });
  await audit(req, "GIT_INIT", { entityType: "Job", entityId: jobId, appCode: req.appRow.AppCode, details: { server: server.ServerName, ...git, authorEmail: undefined } });
  res.json({ jobId });
}));

/* ------------------------------------------------------------------ gateway control */
registerWorkflow("GATEWAY", async (ctx, p) => {
  const t = await db.one(
    `SELECT t.*, c.ComponentCode, e.EnvName, e.TargetServerId, a.AppCode FROM dbo.tbl_ComponentTarget t
       JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
       JOIN dbo.tbl_App a ON a.AppId = c.AppId WHERE t.TargetId = @id`, { id: p.targetId });
  const server = await loadServer(t.TargetServerId);
  await ctx.step("Write target.json", server.ServerName, () => writeTargetJson(t.TargetId));
  await ctx.step("Update deployment scripts", server.ServerName, () => ensureLatest(server, ctx.log));
  return ctx.step(`Gateway ${p.op}`, server.ServerName, () =>
    runAgentScript(server, "Gateway.ps1", { op: p.op, deployRoot: t.DeployRoot, processPrefix: prefixOf(t), pm2Home: server.Pm2Home || "" },
      { jobId: ctx.jobId, tag: "gateway", log: ctx.log, shouldCancel: ctx.shouldCancel }));
}, (p) => [`target:${p.targetId}`]);

r.post("/v22/targets/:id/gateway", wrap(async (req, res) => {
  const t = await db.one(
    `SELECT t.TargetId, t.SwitchMode, c.ComponentCode, a.AppId, a.AppCode, a.DisplayName, e.EnvName, e.EnvId, e.TargetServerId
       FROM dbo.tbl_ComponentTarget t JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId JOIN dbo.tbl_App a ON a.AppId = c.AppId WHERE t.TargetId = @id`,
    { id: Number(req.params.id) });
  if (!t) bad("Target not found", 404);
  if (!canAdminApp(req.user.access, t.AppCode)) bad(`Admin access to '${t.AppCode}' required`, 403);
  if (t.SwitchMode !== "gateway") bad("This target does not use gateway mode");
  const op = ["install", "restart", "status"].includes(req.body?.op) ? req.body.op : "status";
  const jobId = await createJob({ type: "GATEWAY", title: `Gateway ${op} · ${t.DisplayName} ${t.ComponentCode} (${t.EnvName})`, appId: t.AppId, envId: t.EnvId,
    targetServerId: t.TargetServerId, components: t.ComponentCode, params: { targetId: t.TargetId, op }, user: req.user });
  await audit(req, "GATEWAY_" + op.toUpperCase(), { entityType: "Job", entityId: jobId, appCode: t.AppCode });
  res.json({ jobId });
}));

/* ------------------------------------------------------------------ add-application wizard */
async function txInsert(q, table, idCol, data, by) {
  const cols = Object.keys(data);
  const params = { __by: by };
  cols.forEach((c, i) => (params[`p${i}`] = data[c]));
  const r2 = await q(`INSERT INTO dbo.${table} (${cols.join(", ")}, CreatedBy) OUTPUT INSERTED.${idCol}
                      VALUES (${cols.map((_, i) => "@p" + i).join(", ")}, @__by)`, params);
  return r2.recordset[0][idCol];
}

r.post("/v22/apps", requireGlobalAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  const app = clean("app", b.app || {});
  app.AppCode = app.AppCode.toLowerCase();
  app.RepoFolder = app.RepoFolder.replace(/[\\/]+$/, "");
  if (!validRepoFolder(app.RepoFolder)) bad("Repository folder must be a full path (D:\\Apps\\MyApp) or a folder name under the git root");
  const sourceServerId = Number(b.sourceServerId);
  const source = await loadServer(sourceServerId);
  if (!source.IsActive) bad(`Source server ${source.ServerName} is disabled`);
  if (await db.one(`SELECT AppId FROM dbo.tbl_App WHERE AppCode = @c`, { c: app.AppCode })) bad(`App code '${app.AppCode}' already exists`, 409);

  const comps = (b.components || []).map((c) => ({ raw: c, data: clean("component", c) }));
  if (!comps.length) bad("Add at least one component (backend and/or frontend)");
  if (new Set(comps.map((c) => c.data.ComponentCode)).size !== comps.length) bad("Component codes must be unique");
  const envs = (b.environments || []).map((e) => ({ raw: e, data: clean("environment", { ...e, SourceServerId: sourceServerId }) }));
  if (!envs.length) bad("Add at least one environment");
  if (new Set(envs.map((e) => e.data.EnvName.toLowerCase())).size !== envs.length) bad("Environment names must be unique");

  // validate every target + port conflicts (DB and inside this request)
  const plan = [];
  const reqPorts = new Map();
  for (const e of envs) {
    e.data.EnvName = e.data.EnvName.toLowerCase();
    if (!REF.test(e.data.Branch)) bad(`Invalid branch for ${e.data.EnvName}`);
    const target = await loadServer(e.data.TargetServerId);
    if (!target.IsActive) bad(`Target server ${target.ServerName} is disabled`);
    const used = await usedPorts(target.ServerId);
    for (const c of comps) {
      const rawT = (e.raw.targets || {})[c.data.ComponentCode];
      if (!rawT) bad(`Missing deploy settings for ${c.data.ComponentCode} in ${e.data.EnvName}`);
      const t = validateTarget(c.data, clean("target", rawT));
      const label = `${c.data.ComponentCode} (${e.data.EnvName})`;
      checkConflicts(t, used, label);
      for (const p of [t.BluePort, t.GreenPort, t.GatewayPort].filter(Boolean)) {
        const k = `${target.ServerId}:${p}`;
        if (reqPorts.has(k)) bad(`${label}: port ${p} is also used by ${reqPorts.get(k)} in this application`);
        reqPorts.set(k, label);
      }
      plan.push({ env: e, comp: c, target: t });
    }
  }

  const by = byOf(req.user);
  const created = await db.tx(async (q) => {
    const appId = await txInsert(q, "tbl_App", "AppId", app, by);
    const compIds = {};
    for (const c of comps) compIds[c.data.ComponentCode] = await txInsert(q, "tbl_AppComponent", "ComponentId", { ...c.data, AppId: appId }, by);
    const envIds = {};
    for (const e of envs) envIds[e.data.EnvName] = await txInsert(q, "tbl_AppEnvironment", "EnvId", { ...e.data, AppId: appId }, by);
    const targetIds = [];
    for (const p of plan) {
      targetIds.push(await txInsert(q, "tbl_ComponentTarget", "TargetId",
        { ...p.target, ComponentId: compIds[p.comp.data.ComponentCode], EnvId: envIds[p.env.data.EnvName] }, by));
    }
    return { appId, targetIds };
  });

  const warnings = [];
  for (const id of created.targetIds) {
    try { await writeTargetJson(id); } catch (e) { warnings.push(`target.json for target ${id}: ${e.message} (open the target and save it again later)`); }
  }
  let jobId = null;
  if (b.git?.init) {
    const git = gitInitParams({ ...b.git, remoteName: app.RemoteName || b.git.remoteName, remoteUrl: app.RepoUrl || b.git.remoteUrl,
      branch: b.git.branch || envs.find((e) => e.data.IsProduction)?.data.Branch || envs[0].data.Branch }, req.user);
    jobId = await createJob({ type: "GIT_INIT", title: `Set up git · ${app.DisplayName} @ ${source.ServerName}`, appId: created.appId,
      sourceServerId: source.ServerId, branch: git.branch, params: { appId: created.appId, serverId: source.ServerId, git }, user: req.user });
  }
  await audit(req, "APP_CREATE", { entityType: "App", entityId: created.appId, appCode: app.AppCode,
    details: { wizard: true, app, source: source.ServerName, components: comps.map((c) => c.data.ComponentCode), environments: envs.map((e) => e.data.EnvName), gitJob: jobId } });
  res.json({ AppId: created.appId, jobId, warnings });
}));

export default r;
