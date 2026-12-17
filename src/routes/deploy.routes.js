import { Router } from "express";
import { db } from "../database/connection.js";
import { appGuard, wrap } from "../middleware/auth.js";
import { audit } from "../services/audit.service.js";
import { canAdminApp } from "../services/access.service.js";
import { createJob } from "../services/jobs.service.js";

const r = Router();
const SYNC_MODES = ["pull", "reset", "none"];

/** Deploy selected components of an app to an environment (optionally overriding source/target server) */
r.post("/deploy", appGuard("admin", "body"), wrap(async (req, res) => {
  const app = req.appRow;
  const b = req.body;
  const env = await db.one(`SELECT * FROM dbo.tbl_AppEnvironment WHERE EnvId = @e AND AppId = @a AND IsActive = 1`, { e: Number(b.envId), a: app.AppId });
  if (!env) return res.status(404).json({ error: "Environment not found" });
  const componentIds = (b.componentIds || []).map(Number).filter(Boolean);
  if (!componentIds.length) return res.status(400).json({ error: "Select at least one component (frontend / backend)" });
  const comps = await db.rows(
    `SELECT ComponentId, ComponentCode FROM dbo.tbl_AppComponent WHERE AppId = @a AND IsActive = 1 AND ComponentId IN (SELECT value FROM STRING_SPLIT(@ids, ','))`,
    { a: app.AppId, ids: componentIds.join(",") }
  );
  if (comps.length !== componentIds.length) return res.status(400).json({ error: "Invalid component selection" });
  const syncMode = SYNC_MODES.includes(b.syncMode) ? b.syncMode : "pull";
  if (env.IsProduction && b.confirm !== app.AppCode) {
    return res.status(400).json({ error: `Production deploy: type the app code '${app.AppCode}' to confirm` });
  }
  const sourceServerId = Number(b.sourceServerId) || env.SourceServerId;
  const targetServerId = Number(b.targetServerId) || env.TargetServerId;
  const branch = String(b.branch || env.Branch).trim();
  if (!/^[A-Za-z0-9._\/-]+$/.test(branch)) return res.status(400).json({ error: "Invalid branch name" });
  const commit = String(b.commit || "").trim();
  if (commit && (!/^(?!-)[A-Za-z0-9._\/-]{1,150}$/.test(commit) || commit.includes(".."))) return res.status(400).json({ error: "Commit / tag must be a git hash or tag name" });

  const params = { appId: app.AppId, envId: env.EnvId, componentIds, sourceServerId, targetServerId, branch, commit, syncMode, skipBuild: !!b.skipBuild };
  const jobId = await createJob({
    type: "DEPLOY",
    title: `Deploy ${app.DisplayName} [${comps.map((c) => c.ComponentCode).join(", ")}] → ${env.EnvName}`,
    appId: app.AppId, envId: env.EnvId, sourceServerId, targetServerId, branch,
    components: comps.map((c) => c.ComponentCode).join(","), params, user: req.user,
  });
  await audit(req, "DEPLOY_START", { entityType: "Job", entityId: jobId, appCode: app.AppCode, details: params });
  res.json({ jobId });
}));

/** Switch a component target back to its previous slot */
r.post("/rollback", wrap(async (req, res) => {
  const t = await db.one(
    `SELECT t.TargetId, c.ComponentCode, a.AppId, a.AppCode, a.DisplayName, e.EnvName, e.EnvId, e.TargetServerId
       FROM dbo.tbl_ComponentTarget t
       JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
       JOIN dbo.tbl_App a ON a.AppId = c.AppId
      WHERE t.TargetId = @id`, { id: Number(req.body.targetId) });
  if (!t) return res.status(404).json({ error: "Target not found" });
  if (!canAdminApp(req.user.access, t.AppCode)) return res.status(403).json({ error: `Admin access to '${t.AppCode}' required` });
  const jobId = await createJob({
    type: "ROLLBACK", title: `Rollback ${t.DisplayName} ${t.ComponentCode} (${t.EnvName})`,
    appId: t.AppId, envId: t.EnvId, targetServerId: t.TargetServerId, components: t.ComponentCode,
    params: { targetId: t.TargetId }, user: req.user,
  });
  await audit(req, "ROLLBACK_START", { entityType: "Job", entityId: jobId, appCode: t.AppCode, details: { targetId: t.TargetId } });
  res.json({ jobId });
}));

/** Copy a repository from one server to another (no deployment) */
r.post("/move", appGuard("admin", "body"), wrap(async (req, res) => {
  const app = req.appRow;
  const b = req.body;
  const sourceServerId = Number(b.sourceServerId);
  const targetServerId = Number(b.targetServerId);
  if (!sourceServerId || !targetServerId) return res.status(400).json({ error: "Source and target servers are required" });
  if (sourceServerId === targetServerId && !b.destPath) return res.status(400).json({ error: "Same server needs a different destination path" });
  if (b.destPath && !/^[A-Za-z]:\\/.test(b.destPath)) return res.status(400).json({ error: "Destination must be an absolute path like D:\\git repos\\app" });
  const branch = String(b.branch || "").trim();
  if (branch && !/^[A-Za-z0-9._\/-]+$/.test(branch)) return res.status(400).json({ error: "Invalid branch name" });
  const params = {
    appId: app.AppId, sourceServerId, targetServerId, branch, destPath: b.destPath || "",
    includeGit: b.includeGit !== false, mirror: !!b.mirror, syncMode: SYNC_MODES.includes(b.syncMode) ? b.syncMode : "none",
  };
  const jobId = await createJob({
    type: "MOVE", title: `Move code ${app.DisplayName}`, appId: app.AppId,
    sourceServerId, targetServerId, branch, params, user: req.user,
  });
  await audit(req, "MOVE_START", { entityType: "Job", entityId: jobId, appCode: app.AppCode, details: params });
  res.json({ jobId });
}));

export default r;
