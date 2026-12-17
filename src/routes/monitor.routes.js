/** Monitoring, gateway (IIS / ARR routing) view, service control and log viewer */
import { Router } from "express";
import { db } from "../database/connection.js";
import { wrap, requireGlobalAdmin } from "../middleware/auth.js";
import { audit } from "../services/audit.service.js";
import { canAdminApp, canViewApp } from "../services/access.service.js";
import { createJob } from "../services/jobs.service.js";
import { collectServer } from "../services/monitor.service.js";
import { allActiveTargets, loadTargetFull, processPrefix, farmName, livePort } from "../services/lookup.service.js";
import { targetSources, serverSources, readSource } from "../services/logs.service.js";
import { loadServer } from "../workflows/deployment.js";

const r = Router();
const isGlobal = (a) => a.globalAdmin || a.globalView;

async function snapshotRows() {
  const rows = await db.rows(
    `SELECT s.ServerId, s.ServerName, s.HostName, s.Status, s.IsActive, st.CollectedAt, st.Reachable, st.ErrorMessage, st.StatusJson
       FROM dbo.tbl_Server s LEFT JOIN dbo.tbl_ServerStatus st ON st.ServerId = s.ServerId ORDER BY s.ServerName`);
  return rows.map((x) => ({ ...x, status: x.StatusJson ? JSON.parse(x.StatusJson) : null, StatusJson: undefined }));
}

/* ---------------- monitoring overview ---------------- */
r.get("/monitor", wrap(async (req, res) => {
  const a = req.user.access;
  const servers = await snapshotRows();
  const targets = (await allActiveTargets()).filter((t) => canViewApp(a, t.AppCode));
  const components = targets.map((t) => {
    const s = servers.find((x) => x.ServerId === t.TargetServerId)?.status;
    const h = (s?.health || []).find((x) => x.key === `target:${t.TargetId}`);
    const pname = t.HostingMode === "service" && t.ActiveSlot ? `${processPrefix(t)}-${t.ActiveSlot}` : null;
    const p = pname ? (s?.pm2 || []).find((x) => x.name === pname) : null;
    return {
      TargetId: t.TargetId, AppId: t.AppId, AppCode: t.AppCode, DisplayName: t.DisplayName, ComponentCode: t.ComponentCode, Runtime: t.Runtime,
      HostingMode: t.HostingMode, EnvName: t.EnvName, IsProduction: t.IsProduction, ServerName: t.ServerName, ActiveSlot: t.ActiveSlot,
      port: livePort(t), health: h || null, process: p ? { name: p.name, status: p.status, cpu: p.cpu, memMB: p.memMB, restarts: p.restarts, startedAt: p.startedAt } : pname ? { name: pname, status: "missing" } : null,
    };
  });
  const visibleAppIds = [...new Set(targets.map((t) => t.AppId))];
  const events = await db.rows(
    `SELECT TOP 300 e.*, s.ServerName, a.AppCode, a.DisplayName FROM dbo.tbl_MonitorEvent e
       LEFT JOIN dbo.tbl_Server s ON s.ServerId = e.ServerId LEFT JOIN dbo.tbl_App a ON a.AppId = e.AppId
      WHERE (@g = 1 OR e.AppId IN (SELECT value FROM STRING_SPLIT(@ids, ',')))
      ORDER BY CASE WHEN e.ResolvedAt IS NULL THEN 0 ELSE 1 END, e.EventId DESC`,
    { g: isGlobal(a) ? 1 : 0, ids: visibleAppIds.join(",") || "0" });
  const summary = servers.filter((s) => s.IsActive).map((s) => ({
    ServerId: s.ServerId, ServerName: s.ServerName, HostName: s.HostName, Status: s.Status, CollectedAt: s.CollectedAt, Reachable: s.Reachable,
    ErrorMessage: s.ErrorMessage, cpuLoad: s.status?.cpuLoad, os: s.status?.os, disks: s.status?.disks || [],
    pm2Online: (s.status?.pm2 || []).filter((p) => p.status === "online").length, pm2Total: (s.status?.pm2 || []).length,
    sitesStarted: (s.status?.sites || []).filter((x) => x.state === "Started").length, sitesTotal: (s.status?.sites || []).length,
  }));
  res.json({ servers: summary, components, events });
}));

r.post("/monitor/refresh", wrap(async (req, res) => {
  const ids = req.body?.serverId ? [Number(req.body.serverId)] :
    (await db.rows(`SELECT ServerId FROM dbo.tbl_Server WHERE IsActive = 1 AND Status = N'Ready'`)).map((x) => x.ServerId);
  const results = await Promise.all(ids.map(async (id) => {
    const s = await loadServer(id);
    const out = await collectServer(s);
    return { ServerId: id, ServerName: s.ServerName, ok: !out.error, error: out.error, skipped: out.skipped };
  }));
  await audit(req, "MONITOR_REFRESH", { details: { servers: results.map((x) => x.ServerName) } });
  res.json(results);
}));

r.post("/monitor/events/:id/ack", wrap(async (req, res) => {
  const e = await db.one(`SELECT e.*, a.AppCode FROM dbo.tbl_MonitorEvent e LEFT JOIN dbo.tbl_App a ON a.AppId = e.AppId WHERE EventId = @id`, { id: Number(req.params.id) });
  if (!e) return res.status(404).json({ error: "Event not found" });
  if (!(req.user.access.globalAdmin || (e.AppCode && canAdminApp(req.user.access, e.AppCode)))) return res.status(403).json({ error: "Admin access required" });
  await db.query(`UPDATE dbo.tbl_MonitorEvent SET AckBy = @by, AckAt = SYSDATETIME() WHERE EventId = @id`, { by: req.user.empid || req.user.userid, id: e.EventId });
  await audit(req, "MONITOR_ACK", { entityType: "Event", entityId: e.EventId, appCode: e.AppCode });
  res.json({ ok: true });
}));

/* ---------------- gateway: what routes where ---------------- */
r.get("/gateway", wrap(async (req, res) => {
  const a = req.user.access;
  const servers = await snapshotRows();
  const targets = (await allActiveTargets()).filter((t) => canViewApp(a, t.AppCode));
  const out = servers.filter((s) => s.IsActive).map((s) => {
    const mine = targets.filter((t) => t.TargetServerId === s.ServerId);
    const st = s.status || {};
    const map = {
      site: (n) => mine.find((t) => t.IisSiteName && t.IisSiteName.toLowerCase() === String(n).toLowerCase()),
      farm: (n) => mine.find((t) => t.HostingMode === "service" && t.SwitchMode === "arr-farm" && farmName(t) === String(n).toLowerCase()),
      proc: (n) => mine.find((t) => t.HostingMode === "service" && (n === `${processPrefix(t)}-blue` || n === `${processPrefix(t)}-green`)),
    };
    const tag = (t, extra = {}) => (t ? { TargetId: t.TargetId, AppId: t.AppId, AppCode: t.AppCode, App: t.DisplayName, Component: t.ComponentCode, Env: t.EnvName, ActiveSlot: t.ActiveSlot, canAdmin: canAdminApp(a, t.AppCode), ...extra } : null);
    let sites = (st.sites || []).map((x) => ({ ...x, target: tag(map.site(x.name)) }));
    let farms = (st.farms || []).map((f) => ({ ...f, target: tag(map.farm(f.name)) }));
    let procs = (st.pm2 || []).map((p) => {
      const t = map.proc(p.name);
      return { name: p.name, status: p.status, cpu: p.cpu, memMB: p.memMB, restarts: p.restarts, startedAt: p.startedAt, cwd: p.cwd,
        target: tag(t, t ? { slot: p.name.endsWith("-blue") ? "blue" : "green", live: p.name === `${processPrefix(t)}-${t.ActiveSlot}` } : {}) };
    });
    let pools = st.appPools || [];
    if (!isGlobal(a)) { // app-only users see just their own pieces
      sites = sites.filter((x) => x.target); farms = farms.filter((x) => x.target); procs = procs.filter((x) => x.target);
      const poolNames = new Set(sites.map((x) => x.appPool)); pools = pools.filter((p) => poolNames.has(p.name));
    }
    return { ServerId: s.ServerId, ServerName: s.ServerName, HostName: s.HostName, CollectedAt: s.CollectedAt, Reachable: s.Reachable,
      sites, farms, processes: procs, appPools: pools, globalRules: isGlobal(a) ? st.globalRules || [] : [] };
  });
  res.json(out);
}));

/* ---------------- service control (admin) ---------------- */
r.post("/control", wrap(async (req, res) => {
  const { serverId, kind, name, op } = req.body || {};
  if (!["pm2", "apppool", "site"].includes(kind)) return res.status(400).json({ error: "Invalid kind" });
  if (!["start", "stop", "restart", "recycle"].includes(op)) return res.status(400).json({ error: "Invalid operation" });
  if (!name || String(name).length > 200 || /["\r\n]/.test(name)) return res.status(400).json({ error: "Invalid name" });
  const server = await loadServer(Number(serverId));
  const targets = (await allActiveTargets()).filter((t) => t.TargetServerId === server.ServerId);
  const t = targets.find((x) =>
    (kind === "pm2" && (name === `${processPrefix(x)}-blue` || name === `${processPrefix(x)}-green`)) ||
    (kind === "site" && x.IisSiteName && x.IisSiteName.toLowerCase() === name.toLowerCase()) ||
    (kind === "apppool" && x.AppPoolName && x.AppPoolName.toLowerCase() === name.toLowerCase()));
  const a = req.user.access;
  if (!(a.globalAdmin || (t && canAdminApp(a, t.AppCode)))) return res.status(403).json({ error: t ? `Admin access to '${t.AppCode}' required` : "Only global admins can control resources not owned by an application" });
  if (t && op === "stop" && t.IsProduction && req.body.confirm !== name) return res.status(400).json({ error: `Production: type '${name}' to confirm stop` });
  const jobId = await createJob({ type: "CONTROL", title: `${op} ${kind} ${name} on ${server.ServerName}`, appId: t?.AppId, envId: t?.EnvId,
    targetServerId: server.ServerId, params: { serverId: server.ServerId, kind, name, op, targetId: t?.TargetId }, user: req.user });
  await audit(req, "SERVICE_CONTROL", { entityType: "Job", entityId: jobId, appCode: t?.AppCode, details: { server: server.ServerName, kind, name, op } });
  res.json({ jobId });
}));

/* ---------------- logs ---------------- */
async function targetGuard(req, res) {
  const t = await loadTargetFull(req.params.targetId);
  if (!t) { res.status(404).json({ error: "Target not found" }); return null; }
  if (!canViewApp(req.user.access, t.AppCode)) { res.status(403).json({ error: "No access" }); return null; }
  return t;
}

r.get("/logs/target/:targetId/sources", wrap(async (req, res) => {
  const t = await targetGuard(req, res); if (!t) return;
  res.json(await targetSources(t));
}));

r.get("/logs/target/:targetId/read", wrap(async (req, res) => {
  const t = await targetGuard(req, res); if (!t) return;
  const src = (await targetSources(t)).find((s) => s.id === req.query.source);
  if (!src) return res.status(404).json({ error: "Log source not found" });
  if (req.query.offset == null || req.query.offset === "") await audit(req, "LOG_VIEW", { entityType: "Target", entityId: t.TargetId, appCode: t.AppCode, details: { source: src.label } });
  res.json(await readSource(src, req.query));
}));

r.get("/logs/server/:serverId/sources", wrap(async (req, res) => {
  if (!isGlobal(req.user.access)) return res.status(403).json({ error: "Server logs need Deployment:all access" });
  res.json(await serverSources(await loadServer(Number(req.params.serverId))));
}));

r.get("/logs/server/:serverId/read", wrap(async (req, res) => {
  if (!isGlobal(req.user.access)) return res.status(403).json({ error: "Server logs need Deployment:all access" });
  const server = await loadServer(Number(req.params.serverId));
  const src = (await serverSources(server)).find((s) => s.id === req.query.source);
  if (!src) return res.status(404).json({ error: "Log source not found" });
  if (req.query.offset == null || req.query.offset === "") await audit(req, "LOG_VIEW", { entityType: "Server", entityId: server.ServerId, details: { source: src.label } });
  res.json(await readSource(src, req.query));
}));

export default r;
