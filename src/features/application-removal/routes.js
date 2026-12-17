/**
 * Deploy Console v2.7 - Remove application (soft delete).
 *
 *  - Global admins only. Preview first (read-only check of every server), then a DECOMMISSION job.
 *  - On each target server: stop + delete PM2 processes (blue, green, gateway), remove the IIS application /
 *    site that belongs to the app, remove the ARR farm, delete the deployment folder (a copy of the shared
 *    config / .env is saved first) and the console's package / incoming folders.
 *  - NEVER touched: the git repository / source code on the source server, certificates.
 *  - The application is NOT deleted from the database: it is marked inactive (DecommissionedAt). History,
 *    releases, jobs, logs, config versions and the audit log stay. A global admin can restore it.
 *  - One server failing does not stop the others; parts already removed are skipped when you run it again.
 */
import { Router } from "express";
import { db } from "../../database/connection.js";
import { wrap, requireGlobalAdmin, appGuard } from "../../middleware/auth.js";
import { audit } from "../../services/audit.service.js";
import { createJob, registerWorkflow } from "../../services/jobs.service.js";
import { runAgentScript, syncAgentScripts } from "../../services/exec.service.js";
import { processPrefix, farmName, safeName } from "../../services/lookup.service.js";
import { repoPathOn } from "../../services/repo-path.js";
import { loadServer } from "../../workflows/deployment.js";

const r = Router();
const bad = (m, status = 400) => { const e = new Error(m); e.status = status; throw e; };
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const by = (u) => u.empid || u.userid;

/* ------------------------------------------------------------------ schema (self-upgrading) */
let schemaPromise = null;
export function ensureSchema() {
  if (db.sqlite) return Promise.resolve()
  if (!schemaPromise) {
    schemaPromise = db.query(
      `IF COL_LENGTH(N'dbo.tbl_App', N'DecommissionedAt') IS NULL ALTER TABLE dbo.tbl_App ADD DecommissionedAt DATETIME2(0) NULL;
       IF COL_LENGTH(N'dbo.tbl_App', N'DecommissionedBy') IS NULL ALTER TABLE dbo.tbl_App ADD DecommissionedBy NVARCHAR(50) NULL;
       IF COL_LENGTH(N'dbo.tbl_App', N'DecommissionNote') IS NULL ALTER TABLE dbo.tbl_App ADD DecommissionNote NVARCHAR(500) NULL;`
    ).catch((e) => {
      schemaPromise = null;
      throw new Error(`Database upgrade needed - run database/sql-server/04-application-removal.sql in SSMS (${e.message})`);
    });
  }
  return schemaPromise;
}

/* ------------------------------------------------------------------ keep removed apps out of the normal list */
r.get("/apps", (req, res, next) => {
  const json = res.json.bind(res);
  res.json = (d) => json(Array.isArray(d) ? d.filter((a) => !a.DecommissionedAt) : d);
  next();
});

/* a removed app's code stays reserved - say so instead of a database error */
r.post("/v22/apps", wrap(async (req, res, next) => {
  const code = String(req.body?.app?.AppCode || "").trim().toLowerCase();
  if (code) {
    await ensureSchema();
    const x = await db.one(`SELECT DisplayName, DecommissionedAt FROM dbo.tbl_App WHERE AppCode = @c`, { c: code });
    if (x?.DecommissionedAt) {
      return res.status(409).json({ error: `Application code '${code}' belongs to '${x.DisplayName}', which was removed on ${new Date(x.DecommissionedAt).toLocaleDateString()}. Restore it from Applications → Removed applications, or choose another code.` });
    }
  }
  next();
}));

r.use("/v27", wrap(async (req, res, next) => { await ensureSchema(); next(); }));

/* ------------------------------------------------------------------ helpers */
async function loadTargets(appId) {
  return db.rows(
    `SELECT t.*, c.ComponentCode, c.HostingMode, c.Runtime, e.EnvName, e.IsProduction, e.TargetServerId, e.SourceServerId, a.AppCode
       FROM dbo.tbl_ComponentTarget t
       JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
       JOIN dbo.tbl_App a ON a.AppId = c.AppId
      WHERE a.AppId = @a AND t.IsActive = 1`, { a: appId });
}

const itemOf = (t) => ({
  targetId: t.TargetId, component: t.ComponentCode, env: t.EnvName, isProduction: !!t.IsProduction,
  kind: t.HostingMode === "service" ? "service" : "static",
  prefix: processPrefix(t), deployRoot: t.DeployRoot,
  siteName: t.IisSiteName || "", urlPath: t.UrlPath || "", appPoolName: t.AppPoolName || "",
  bluePort: t.BluePort || 0, greenPort: t.GreenPort || 0, gatewayPort: t.GatewayPort || 0,
  ports: [t.BluePort, t.GreenPort, t.GatewayPort].filter(Boolean),
  switchMode: t.SwitchMode || "", farmName: t.SwitchMode === "arr-farm" ? farmName(t) : "",
});

function groupByServer(targets) {
  const map = new Map();
  for (const t of targets) {
    if (!map.has(t.TargetServerId)) map.set(t.TargetServerId, { serverId: t.TargetServerId, targets: [], items: [] });
    const g = map.get(t.TargetServerId);
    g.targets.push(t); g.items.push(itemOf(t));
  }
  return [...map.values()];
}

const cleanupDirs = (server, app) => [`${server.AgentRoot}\\incoming\\${safeName(app.AppCode)}`, `${server.AgentRoot}\\packages\\${safeName(app.AppCode)}`];

async function markTargetsRemoved(ids) {
  if (!ids.length) return;
  const p = { ids: ids.join(",") };
  await db.query(
    `UPDATE dbo.tbl_ComponentTarget SET IsActive = 0, ActiveSlot = NULL, ActiveReleaseId = NULL, UpdatedAt = SYSDATETIME()
      WHERE TargetId IN (SELECT value FROM STRING_SPLIT(@ids, N','));
     UPDATE dbo.tbl_Release SET Status = N'Removed'
      WHERE Status = N'Active' AND TargetId IN (SELECT value FROM STRING_SPLIT(@ids, N','));`, p);
}

/* ------------------------------------------------------------------ preview (read-only) */
r.get("/v27/apps/:appId/remove-plan", requireGlobalAdmin, appGuard("view"), wrap(async (req, res) => {
  const app = req.appRow;
  if (app.DecommissionedAt) bad("This application was already removed", 409);
  const targets = await loadTargets(app.AppId);
  const groups = groupByServer(targets);
  const srcRows = await db.rows(`SELECT DISTINCT SourceServerId FROM dbo.tbl_AppEnvironment WHERE AppId = @a`, { a: app.AppId });
  const sources = [];
  for (const x of srcRows) { const s = await loadServer(x.SourceServerId); sources.push({ server: s.ServerName, path: repoPathOn(s, app.RepoFolder) }); }

  const servers = await Promise.all(groups.map(async (g) => {
    const s = await loadServer(g.serverId);
    try {
      await syncAgentScripts(s, () => {});
      const out = await runAgentScript(s, "Decommission.ps1",
        { mode: "inspect", items: g.items, agentRoot: s.AgentRoot, pm2Home: s.Pm2Home || "" }, { tag: "decom-plan", timeoutSec: 90 });
      const found = arr(out.items);
      return { server: s.ServerName, agentRoot: s.AgentRoot, reachable: true,
        items: g.items.map((it) => ({ ...it, facts: found.find((x) => x.targetId === it.targetId)?.facts || null, error: found.find((x) => x.targetId === it.targetId)?.error || null })) };
    } catch (e) {
      return { server: s.ServerName, agentRoot: s.AgentRoot, reachable: false, error: e.message, items: g.items };
    }
  }));
  res.json({ app: { AppId: app.AppId, AppCode: app.AppCode, DisplayName: app.DisplayName }, sources, servers });
}));

/* ------------------------------------------------------------------ remove */
r.post("/v27/apps/:appId/remove", requireGlobalAdmin, appGuard("admin"), wrap(async (req, res) => {
  const app = req.appRow;
  if (app.DecommissionedAt) bad("This application was already removed", 409);
  if (String(req.body?.confirm || "").trim() !== app.AppCode) bad(`Type the application code '${app.AppCode}' to confirm`);
  const busy = await db.one(`SELECT TOP 1 JobId, JobType, Status FROM dbo.tbl_Job WHERE AppId = @a AND Status IN (N'Queued', N'Running') ORDER BY JobId DESC`, { a: app.AppId });
  if (busy) bad(`Job #${busy.JobId} (${busy.JobType}) is still ${busy.Status.toLowerCase()} for this application - wait for it to finish or cancel it`, 409);
  const deleteFiles = req.body?.deleteFiles !== false;
  const jobId = await createJob({ type: "DECOMMISSION", title: `Remove application ${app.DisplayName}`, appId: app.AppId,
    params: { appId: app.AppId, deleteFiles }, user: req.user });
  await audit(req, "APP_REMOVE_START", { entityType: "Job", entityId: jobId, appCode: app.AppCode, details: { deleteFiles } });
  res.json({ jobId });
}));

registerWorkflow("DECOMMISSION", async (ctx, p) => {
  const app = await db.one(`SELECT * FROM dbo.tbl_App WHERE AppId = @a`, { a: p.appId });
  if (!app) throw new Error("Application not found");
  const deleteFiles = p.deleteFiles !== false;
  const targets = await loadTargets(app.AppId);
  const groups = groupByServer(targets);
  ctx.log(`${app.DisplayName} (${app.AppCode}): ${targets.length} deployed component(s) on ${groups.length} server(s). Source code and the git repository are not touched.`);

  const removedFrom = [], failed = [], warnings = [];
  for (const g of groups) {
    const server = await loadServer(g.serverId);
    try {
      await ctx.step(`Remove from ${server.ServerName}`, server.ServerName, async () => {
        await syncAgentScripts(server, ctx.log);
        const out = await runAgentScript(server, "Decommission.ps1",
          { mode: "remove", deleteFiles, items: g.items, cleanup: cleanupDirs(server, app), agentRoot: server.AgentRoot, pm2Home: server.Pm2Home || "" },
          { jobId: ctx.jobId, tag: "decom", log: ctx.log, shouldCancel: ctx.shouldCancel });
        const okIds = [], problems = [];
        for (const it of arr(out.items)) {
          const t = g.targets.find((x) => x.TargetId === it.targetId);
          const label = t ? `${t.ComponentCode} (${t.EnvName})` : `target ${it.targetId}`;
          arr(it.actions).forEach((a) => ctx.log(`  ${label}: ${a}`));
          arr(it.warnings).forEach((w) => { ctx.log(`  ${label}: WARNING ${w}`, "warn"); warnings.push(`${server.ServerName} ${label}: ${w}`); });
          if (it.ok) okIds.push(it.targetId); else problems.push(`${label}: ${it.error || "failed"}`);
        }
        await markTargetsRemoved(okIds);                 // what is gone is recorded even when something else failed
        if (problems.length) throw new Error(problems.join("; "));
      });
      removedFrom.push(server.ServerName);
    } catch (e) {
      failed.push(`${server.ServerName}: ${e.message}`);   // keep going with the other servers
    }
  }

  // build / transfer leftovers on source-only servers - best effort, never a failure
  const targetIds = new Set(groups.map((g) => g.serverId));
  const srcRows = await db.rows(`SELECT DISTINCT SourceServerId FROM dbo.tbl_AppEnvironment WHERE AppId = @a`, { a: app.AppId });
  for (const x of srcRows) {
    if (targetIds.has(x.SourceServerId)) continue;
    try {
      const s = await loadServer(x.SourceServerId);
      await syncAgentScripts(s, () => {});
      await runAgentScript(s, "Decommission.ps1", { mode: "remove", deleteFiles: false, items: [], cleanup: cleanupDirs(s, app), agentRoot: s.AgentRoot, pm2Home: "" },
        { jobId: ctx.jobId, tag: "decom-src", log: ctx.log, shouldCancel: ctx.shouldCancel });
      ctx.log(`Cleaned build packages of this application on ${s.ServerName} (the git repository was not touched)`);
    } catch (e) { ctx.log(`Could not clean build packages on a source server: ${e.message}`, "warn"); }
  }

  if (failed.length) {
    throw new Error(`Removed from ${removedFrom.length} server(s), failed on ${failed.length}: ${failed.join(" | ")}. ` +
      `The application stays active. Fix the cause and click "Remove application" again - what is already gone is skipped.`);
  }

  const user = { empid: ctx.job.RequestedBy, userid: ctx.job.RequestedBy, name: ctx.job.RequestedName };
  const note = `${deleteFiles ? "servers cleaned, files deleted" : "servers cleaned, files kept"}; job #${ctx.jobId}`;
  await db.tx(async (q) => {
    const a = { a: app.AppId, by: by(user), note };
    await q(`UPDATE dbo.tbl_App SET IsActive = 0, DecommissionedAt = SYSDATETIME(), DecommissionedBy = @by, DecommissionNote = @note, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE AppId = @a`, a);
    await q(`UPDATE dbo.tbl_AppEnvironment SET IsActive = 0, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE AppId = @a`, a);
    await q(`UPDATE dbo.tbl_AppComponent SET IsActive = 0, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE AppId = @a`, a);
    await q(`UPDATE dbo.tbl_ComponentTarget SET IsActive = 0, ActiveSlot = NULL, ActiveReleaseId = NULL WHERE ComponentId IN (SELECT ComponentId FROM dbo.tbl_AppComponent WHERE AppId = @a)`, { a: app.AppId });
    await q(`UPDATE dbo.tbl_MonitorEvent SET ResolvedAt = SYSDATETIME() WHERE AppId = @a AND ResolvedAt IS NULL`, { a: app.AppId });
  });
  await audit(null, "APP_REMOVED", { entityType: "App", entityId: app.AppId, appCode: app.AppCode, user,
    details: { removedFrom, deleteFiles, warnings: warnings.slice(0, 20), jobId: ctx.jobId } });
  ctx.log(`${app.DisplayName} is now inactive. Its history, releases, jobs, logs and audit trail are kept.`);
  return { removedFrom, deleteFiles, warnings };
}, async (p) => {
  const t = await loadTargets(p.appId);
  const envs = [...new Set(t.map((x) => x.EnvId))];
  return [`decom:${p.appId}`, ...t.map((x) => `target:${x.TargetId}`), ...envs.map((e) => `app:${p.appId}:env:${e}`)];
});

/* ------------------------------------------------------------------ removed applications + restore */
r.get("/v27/removed-apps", requireGlobalAdmin, wrap(async (req, res) => {
  res.json(await db.rows(
    `SELECT a.AppId, a.AppCode, a.DisplayName, a.RepoFolder, a.DecommissionedAt, a.DecommissionedBy, a.DecommissionNote,
            (SELECT TOP 1 UserName FROM dbo.tbl_AuditLog WHERE Action = N'APP_REMOVED' AND AppCode = a.AppCode ORDER BY AuditId DESC) AS RemovedByName
       FROM dbo.tbl_App a WHERE a.DecommissionedAt IS NOT NULL ORDER BY a.DecommissionedAt DESC`));
}));

r.post("/v27/apps/:appId/restore", requireGlobalAdmin, appGuard("admin"), wrap(async (req, res) => {
  const app = req.appRow;
  if (!app.DecommissionedAt) bad("This application is not removed", 409);
  const a = { a: app.AppId, by: by(req.user) };
  await db.tx(async (q) => {
    await q(`UPDATE dbo.tbl_App SET IsActive = 1, DecommissionedAt = NULL, DecommissionedBy = NULL, DecommissionNote = NULL, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE AppId = @a`, a);
    await q(`UPDATE dbo.tbl_AppEnvironment SET IsActive = 1, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE AppId = @a`, a);
    await q(`UPDATE dbo.tbl_AppComponent SET IsActive = 1, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE AppId = @a`, a);
    await q(`UPDATE dbo.tbl_ComponentTarget SET IsActive = 1 WHERE ComponentId IN (SELECT ComponentId FROM dbo.tbl_AppComponent WHERE AppId = @a)`, { a: app.AppId });
  });
  await audit(req, "APP_RESTORE", { entityType: "App", entityId: app.AppId, appCode: app.AppCode });
  res.json({ ok: true });
}));

export default r;
