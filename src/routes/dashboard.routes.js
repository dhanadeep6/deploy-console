import { Router } from "express";
import { db } from "../database/connection.js";
import { wrap } from "../middleware/auth.js";
import { visibleAppCodes } from "../services/access.service.js";

const r = Router();

r.get("/", wrap(async (req, res) => {
  const codes = visibleAppCodes(req.user.access);
  const p = { all: codes === null ? 1 : 0, codes: (codes || []).join(",") };
  const appFilter = `(@all = 1 OR LOWER(a.AppCode) IN (SELECT value FROM STRING_SPLIT(@codes, ',')))`;
  const [servers, jobs, stats, live] = await Promise.all([
    db.rows(`SELECT ServerId, ServerName, HostName, Status, IsActive, LastBootstrapAt FROM dbo.tbl_Server ORDER BY ServerName`),
    db.rows(
      `SELECT TOP 12 j.JobId, j.JobType, j.Status, j.Title, j.RequestedName, j.RequestedAt, j.StartedAt, j.EndedAt, a.AppCode
         FROM dbo.tbl_Job j LEFT JOIN dbo.tbl_App a ON a.AppId = j.AppId
        WHERE ${appFilter} OR (j.AppId IS NULL AND @all = 1)
        ORDER BY j.JobId DESC`, p),
    db.one(
      `SELECT
         (SELECT COUNT(*) FROM dbo.tbl_App a WHERE a.IsActive = 1 AND ${appFilter}) AS Apps,
         (SELECT COUNT(*) FROM dbo.tbl_Job j LEFT JOIN dbo.tbl_App a ON a.AppId = j.AppId WHERE j.Status IN (N'Queued', N'Running') AND (${appFilter} OR (j.AppId IS NULL AND @all = 1))) AS ActiveJobs,
         (SELECT COUNT(*) FROM dbo.tbl_Job j JOIN dbo.tbl_App a ON a.AppId = j.AppId WHERE j.JobType = N'DEPLOY' AND j.Status = N'Succeeded' AND j.EndedAt > DATEADD(DAY, -7, SYSDATETIME()) AND ${appFilter}) AS Deploys7d,
         (SELECT COUNT(*) FROM dbo.tbl_Job j JOIN dbo.tbl_App a ON a.AppId = j.AppId WHERE j.Status = N'Failed' AND j.EndedAt > DATEADD(DAY, -7, SYSDATETIME()) AND ${appFilter}) AS Failed7d,
         (SELECT COUNT(*) FROM dbo.tbl_MonitorEvent e LEFT JOIN dbo.tbl_App a ON a.AppId = e.AppId WHERE e.ResolvedAt IS NULL AND (${appFilter.replace("@all = 1", "@all = 1")} OR (e.AppId IS NULL AND @all = 1))) AS OpenAlerts`, p),
    db.rows(
      `SELECT a.AppId, a.AppCode, a.DisplayName, e.EnvName, e.IsProduction, c.ComponentCode, c.Kind, c.Runtime, t.TargetId, t.ActiveSlot,
              r.CommitHash, r.DeployedAt, r.Port, srv.ServerName AS TargetServer
         FROM dbo.tbl_ComponentTarget t
         JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
         JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
         JOIN dbo.tbl_App a ON a.AppId = c.AppId
         JOIN dbo.tbl_Server srv ON srv.ServerId = e.TargetServerId
         LEFT JOIN dbo.tbl_Release r ON r.ReleaseId = t.ActiveReleaseId
        WHERE ${appFilter} AND a.IsActive = 1 AND t.IsActive = 1
        ORDER BY a.DisplayName, e.IsProduction DESC, c.Kind DESC`, p),
  ]);
  res.json({ servers, jobs, stats, live });
}));

export default r;
