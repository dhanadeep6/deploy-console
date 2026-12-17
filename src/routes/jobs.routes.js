import { unseal } from '../services/crypto.service.js'
import { Router } from "express";
import { db } from "../database/connection.js";
import { wrap } from "../middleware/auth.js";
import { audit, redact } from "../services/audit.service.js";
import { canAdminApp, canViewApp, visibleAppCodes } from "../services/access.service.js";
import { requestCancel } from "../services/jobs.service.js";

const r = Router();

const JOB_SELECT = `
  SELECT j.JobId, j.JobType, j.Status, j.AppId, j.EnvId, j.Branch, j.CommitHash, j.Components, j.Title, j.ErrorMessage,
         j.RequestedBy, j.RequestedName, j.RequestedAt, j.StartedAt, j.EndedAt, j.CancelRequested,
         a.AppCode, a.DisplayName AS AppName, e.EnvName, s.ServerName AS SourceServer, t.ServerName AS TargetServer
    FROM dbo.tbl_Job j
    LEFT JOIN dbo.tbl_App a ON a.AppId = j.AppId
    LEFT JOIN dbo.tbl_AppEnvironment e ON e.EnvId = j.EnvId
    LEFT JOIN dbo.tbl_Server s ON s.ServerId = j.SourceServerId
    LEFT JOIN dbo.tbl_Server t ON t.ServerId = j.TargetServerId`;

r.get("/", wrap(async (req, res) => {
  const codes = visibleAppCodes(req.user.access);
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const rows = await db.rows(
    `${JOB_SELECT}
      WHERE (@all = 1 OR LOWER(a.AppCode) IN (SELECT value FROM STRING_SPLIT(@codes, ',')))
        AND (@app IS NULL OR j.AppId = @app)
        AND (@status IS NULL OR j.Status = @status)
        AND (@type IS NULL OR j.JobType = @type)
      ORDER BY j.JobId DESC OFFSET 0 ROWS FETCH NEXT ${limit} ROWS ONLY`,
    {
      all: codes === null ? 1 : 0, codes: (codes || []).join(","),
      app: req.query.appId ? Number(req.query.appId) : null,
      status: req.query.status || null, type: req.query.type || null,
    }
  );
  res.json(rows);
}));

async function loadVisibleJob(req, res) {
  const job = await db.one(`${JOB_SELECT} WHERE j.JobId = @id`, { id: Number(req.params.id) });
  if (!job) { res.status(404).json({ error: "Job not found" }); return null; }
  const a = req.user.access;
  const ok = job.AppCode ? canViewApp(a, job.AppCode) : a.globalView || a.globalAdmin;
  if (!ok) { res.status(403).json({ error: "No access to this job" }); return null; }
  return job;
}

r.get("/:id", wrap(async (req, res) => {
  const job = await loadVisibleJob(req, res);
  if (!job) return;
  const full = await db.one(`SELECT ParamsJson, ResultJson FROM dbo.tbl_Job WHERE JobId = @id`, { id: job.JobId });
  const steps = await db.rows(`SELECT * FROM dbo.tbl_JobStep WHERE JobId = @id ORDER BY Seq`, { id: job.JobId });
  res.json({ ...job, params: redact(JSON.parse(unseal(full.ParamsJson) || "{}")), result: JSON.parse(full.ResultJson || "null"), steps });
}));

r.get("/:id/logs", wrap(async (req, res) => {
  const job = await loadVisibleJob(req, res);
  if (!job) return;
  const after = Number(req.query.after) || 0;
  const rows = await db.rows(
    `SELECT TOP 2000 LogId, StepId, LogTime, Lvl, Line FROM dbo.tbl_JobLog WHERE JobId = @id AND LogId > @after ORDER BY LogId`,
    { id: job.JobId, after }
  );
  const st = await db.one(`SELECT Status FROM dbo.tbl_Job WHERE JobId = @id`, { id: job.JobId });
  res.json({ status: st.Status, logs: rows });
}));

r.get("/:id/logs.txt", wrap(async (req, res) => {
  const job = await loadVisibleJob(req, res);
  if (!job) return;
  const rows = await db.rows(`SELECT LogTime, Lvl, Line FROM dbo.tbl_JobLog WHERE JobId = @id ORDER BY LogId`, { id: job.JobId });
  const head = [`Job #${job.JobId} ${job.JobType} - ${job.Title}`, `Status: ${job.Status}  Requested by ${job.RequestedName} (${job.RequestedBy}) at ${job.RequestedAt?.toISOString?.() || job.RequestedAt}`, ""];
  const body = rows.map((l) => `${new Date(l.LogTime).toISOString()} [${l.Lvl}] ${l.Line}`);
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="job-${job.JobId}.log"`);
  res.send([...head, ...body].join("\r\n"));
}));

r.post("/:id/cancel", wrap(async (req, res) => {
  const job = await loadVisibleJob(req, res);
  if (!job) return;
  const a = req.user.access;
  const ok = a.globalAdmin || (job.AppCode && canAdminApp(a, job.AppCode)) || job.RequestedBy === (req.user.empid || req.user.userid);
  if (!ok) return res.status(403).json({ error: "Only the requester or an admin can cancel" });
  if (!["Queued", "Running"].includes(job.Status)) return res.status(400).json({ error: `Job is already ${job.Status}` });
  await requestCancel(job.JobId);
  await audit(req, "JOB_CANCEL", { entityType: "Job", entityId: job.JobId, appCode: job.AppCode });
  res.json({ ok: true });
}));

export default r;
