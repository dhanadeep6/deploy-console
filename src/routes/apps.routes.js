import { unseal } from '../services/crypto.service.js'
import { Router } from "express";
import { db } from "../database/connection.js";
import { appGuard, requireGlobalAdmin, wrap } from "../middleware/auth.js";
import { audit } from "../services/audit.service.js";
import { canAdminApp, visibleAppCodes } from "../services/access.service.js";
import { clean, insertRow, updateRow } from "../services/validation.js";

const r = Router();

/* ---------- list apps visible to the user ---------- */
r.get("/", wrap(async (req, res) => {
  const codes = visibleAppCodes(req.user.access);
  const apps = await db.rows(
    `SELECT a.*,
            (SELECT COUNT(*) FROM dbo.tbl_AppComponent c WHERE c.AppId = a.AppId AND c.IsActive = 1) AS ComponentCount,
            (SELECT COUNT(*) FROM dbo.tbl_AppEnvironment e WHERE e.AppId = a.AppId AND e.IsActive = 1) AS EnvCount,
            (SELECT TOP 1 j.Status FROM dbo.tbl_Job j WHERE j.AppId = a.AppId ORDER BY j.JobId DESC) AS LastJobStatus,
            (SELECT TOP 1 j.RequestedAt FROM dbo.tbl_Job j WHERE j.AppId = a.AppId ORDER BY j.JobId DESC) AS LastJobAt
       FROM dbo.tbl_App a
      WHERE (@all = 1 OR LOWER(a.AppCode) IN (SELECT value FROM STRING_SPLIT(@codes, ',')))
      ORDER BY a.DisplayName`,
    { all: codes === null ? 1 : 0, codes: (codes || []).join(",") }
  );
  apps.forEach((a) => (a.canAdmin = canAdminApp(req.user.access, a.AppCode)));
  res.json(apps);
}));

/* ---------- full app detail ---------- */
r.get("/:appId", appGuard("view"), wrap(async (req, res) => {
  const id = req.appRow.AppId;
  const [components, environments, targets, releases] = await Promise.all([
    db.rows(`SELECT * FROM dbo.tbl_AppComponent WHERE AppId = @id ORDER BY Kind DESC, ComponentCode`, { id }),
    db.rows(
      `SELECT e.*, s.ServerName AS SourceServerName, t.ServerName AS TargetServerName
         FROM dbo.tbl_AppEnvironment e
         JOIN dbo.tbl_Server s ON s.ServerId = e.SourceServerId
         JOIN dbo.tbl_Server t ON t.ServerId = e.TargetServerId
        WHERE e.AppId = @id ORDER BY e.IsProduction, e.EnvName`, { id }),
    db.rows(
      `SELECT t.*, r.CommitHash AS ActiveCommit, r.DeployedAt AS ActiveDeployedAt, r.DeployedBy AS ActiveDeployedBy, r.Port AS ActivePort
         FROM dbo.tbl_ComponentTarget t
         JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
         LEFT JOIN dbo.tbl_Release r ON r.ReleaseId = t.ActiveReleaseId
        WHERE c.AppId = @id`, { id }),
    db.rows(
      `SELECT TOP 50 r.*, c.ComponentCode, e.EnvName
         FROM dbo.tbl_Release r
         JOIN dbo.tbl_ComponentTarget t ON t.TargetId = r.TargetId
         JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
         JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
        WHERE c.AppId = @id ORDER BY r.ReleaseId DESC`, { id }),
  ]);
  for(const t of targets) t.EnvVarsJson = canAdminApp(req.user.access,req.appRow.AppCode) ? unseal(t.EnvVarsJson) : null;
  res.json({ app: { ...req.appRow, canAdmin: canAdminApp(req.user.access, req.appRow.AppCode) }, components, environments, targets, releases });
}));

/* ---------- history: every action on this app (jobs joined to outcome) ---------- */
r.get("/:appId/history", appGuard("view"), wrap(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 300, 1000);
  const rows = await db.rows(
    `SELECT TOP (${limit}) l.AuditId, l.AuditTime, l.UserId, l.EmpId, l.UserName, l.Action, l.EntityType, l.EntityId, l.Outcome, l.Details,
            j.Status AS JobStatus, j.Title AS JobTitle, j.EndedAt AS JobEndedAt, j.CommitHash
       FROM dbo.tbl_AuditLog l
       LEFT JOIN dbo.tbl_Job j ON l.EntityType = N'Job' AND j.JobId = TRY_CAST(l.EntityId AS BIGINT)
      WHERE l.AppCode = @code AND l.Action NOT IN (N'LOG_VIEW', N'CONFIG_VIEW', N'CONFIG_VERSION_VIEW')
      ORDER BY l.AuditId DESC`, { code: req.appRow.AppCode });
  res.json(rows);
}));

/* ---------- create app (global admin) ---------- */
r.post("/", requireGlobalAdmin, wrap(async (req, res) => {
  const data = clean("app", req.body);
  data.AppCode = data.AppCode.toLowerCase();
  const id = await insertRow("tbl_App", "AppId", data, req.user);
  await audit(req, "APP_CREATE", { entityType: "App", entityId: id, appCode: data.AppCode, details: data });
  res.json({ AppId: id });
}));

r.put("/:appId", appGuard("admin"), wrap(async (req, res) => {
  const data = clean("app", req.body, { partial: true });
  if (data.AppCode && !req.user.access.globalAdmin) delete data.AppCode; // code drives access rows - global admin only
  if (data.AppCode) data.AppCode = data.AppCode.toLowerCase();
  if ("IsActive" in req.body) data.IsActive = !!req.body.IsActive;
  await updateRow("tbl_App", "AppId", req.appRow.AppId, data, req.user);
  await audit(req, "APP_UPDATE", { entityType: "App", entityId: req.appRow.AppId, appCode: req.appRow.AppCode, details: data });
  res.json({ ok: true });
}));

/* ---------- components ---------- */
r.post("/:appId/components", appGuard("admin"), wrap(async (req, res) => {
  const data = clean("component", req.body);
  data.AppId = req.appRow.AppId;
  const id = await insertRow("tbl_AppComponent", "ComponentId", data, req.user);
  await audit(req, "COMPONENT_CREATE", { entityType: "Component", entityId: id, appCode: req.appRow.AppCode, details: data });
  res.json({ ComponentId: id });
}));

r.put("/:appId/components/:cid", appGuard("admin"), wrap(async (req, res) => {
  const cid = Number(req.params.cid);
  await ownsComponent(req.appRow.AppId, cid);
  const data = clean("component", req.body, { partial: true });
  if ("IsActive" in req.body) data.IsActive = !!req.body.IsActive;
  await updateRow("tbl_AppComponent", "ComponentId", cid, data, req.user);
  await audit(req, "COMPONENT_UPDATE", { entityType: "Component", entityId: cid, appCode: req.appRow.AppCode, details: data });
  res.json({ ok: true });
}));

/* ---------- environments ---------- */
r.post("/:appId/environments", appGuard("admin"), wrap(async (req, res) => {
  const data = clean("environment", req.body);
  data.EnvName = data.EnvName.toLowerCase();
  data.AppId = req.appRow.AppId;
  const id = await insertRow("tbl_AppEnvironment", "EnvId", data, req.user);
  await audit(req, "ENV_CREATE", { entityType: "Environment", entityId: id, appCode: req.appRow.AppCode, details: data });
  res.json({ EnvId: id });
}));

r.put("/:appId/environments/:eid", appGuard("admin"), wrap(async (req, res) => {
  const eid = Number(req.params.eid);
  const own = await db.one(`SELECT EnvId FROM dbo.tbl_AppEnvironment WHERE EnvId = @e AND AppId = @a`, { e: eid, a: req.appRow.AppId });
  if (!own) return res.status(404).json({ error: "Environment not found" });
  const data = clean("environment", req.body, { partial: true });
  if (data.EnvName) data.EnvName = data.EnvName.toLowerCase();
  if ("IsActive" in req.body) data.IsActive = !!req.body.IsActive;
  await updateRow("tbl_AppEnvironment", "EnvId", eid, data, req.user);
  await audit(req, "ENV_UPDATE", { entityType: "Environment", entityId: eid, appCode: req.appRow.AppCode, details: data });
  res.json({ ok: true });
}));

/* ---------- component targets (upsert per component + environment) ---------- */
r.put("/:appId/targets", appGuard("admin"), wrap(async (req, res) => {
  const cid = Number(req.body.ComponentId);
  const eid = Number(req.body.EnvId);
  const comp = await ownsComponent(req.appRow.AppId, cid);
  const env = await db.one(`SELECT EnvId FROM dbo.tbl_AppEnvironment WHERE EnvId = @e AND AppId = @a`, { e: eid, a: req.appRow.AppId });
  if (!env) return res.status(404).json({ error: "Environment not found" });
  const data = clean("target", req.body);
  if (comp.HostingMode === "service") {
    if (!data.BluePort || !data.GreenPort) return res.status(400).json({ error: "Service components need BluePort and GreenPort" });
    if (data.BluePort === data.GreenPort) return res.status(400).json({ error: "BluePort and GreenPort must differ" });
    if ((data.SwitchMode || "arr-farm") === "webconfig-rule" && (!data.WebConfigPath || !data.RuleName))
      return res.status(400).json({ error: "webconfig-rule mode needs WebConfigPath and RuleName" });
  } else if (!data.IisSiteName) {
    return res.status(400).json({ error: "IIS static components need IisSiteName" });
  }
  data.SwitchMode ||= "arr-farm";
  if (data.DrainSeconds == null) data.DrainSeconds = 30;
  const existing = await db.one(`SELECT TargetId FROM dbo.tbl_ComponentTarget WHERE ComponentId = @c AND EnvId = @e`, { c: cid, e: eid });
  let id;
  if (existing) {
    id = existing.TargetId;
    await updateRow("tbl_ComponentTarget", "TargetId", id, data, req.user);
  } else {
    id = await insertRow("tbl_ComponentTarget", "TargetId", { ...data, ComponentId: cid, EnvId: eid }, req.user);
  }
  await audit(req, existing ? "TARGET_UPDATE" : "TARGET_CREATE", { entityType: "Target", entityId: id, appCode: req.appRow.AppCode, details: data });
  res.json({ TargetId: id });
}));

async function ownsComponent(appId, cid) {
  const c = await db.one(`SELECT * FROM dbo.tbl_AppComponent WHERE ComponentId = @c AND AppId = @a`, { c: cid, a: appId });
  if (!c) { const e = new Error("Component not found"); e.status = 404; throw e; }
  return c;
}

export default r;
