import { Router } from "express";
import { db, getSetting } from "../database/connection.js";
import { requireGlobalAdmin, wrap } from "../middleware/auth.js";
import { audit } from "../services/audit.service.js";
import { clean, insertRow, updateRow } from "../services/validation.js";
import { createJob } from "../services/jobs.service.js";

const r = Router();

r.get("/", wrap(async (req, res) => {
  const rows = await db.rows(`SELECT * FROM dbo.tbl_Server ORDER BY ServerName`);
  rows.forEach((s) => { s.Facts = s.FactsJson ? JSON.parse(s.FactsJson) : null; delete s.FactsJson; });
  res.json(rows);
}));

r.post("/", requireGlobalAdmin, wrap(async (req, res) => {
  const data = clean("server", req.body);
  data.GitRoot ||= await getSetting("DefaultGitRoot", "D:\\git repos");
  data.AgentRoot ||= await getSetting("DefaultAgentRoot", "D:\\DeployAgent");
  data.HostName = data.HostName.replace(/^\\\\/, "");
  const id = await insertRow("tbl_Server", "ServerId", data, req.user);
  await audit(req, "SERVER_CREATE", { entityType: "Server", entityId: id, details: data });
  let jobId = null;
  if (req.body.bootstrapNow) {
    jobId = await createJob({ type: "BOOTSTRAP", title: `Set up server ${data.ServerName}`, targetServerId: id, params: { serverId: id, installPm2: true }, user: req.user });
    await audit(req, "SERVER_BOOTSTRAP", { entityType: "Server", entityId: id, details: { jobId } });
  }
  res.json({ ServerId: id, jobId });
}));

r.put("/:id", requireGlobalAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const data = clean("server", req.body, { partial: true });
  if (data.HostName) data.HostName = data.HostName.replace(/^\\\\/, "");
  for (const k of ["GitRoot", "AgentRoot"]) if (data[k] === null) delete data[k]; // NOT NULL columns
  await updateRow("tbl_Server", "ServerId", id, data, req.user);
  if (data.HostName || data.AgentRoot || data.GitRoot) {
    await db.query(`UPDATE dbo.tbl_Server SET Status = N'New' WHERE ServerId = @id`, { id }); // must be set up again
  }
  await audit(req, "SERVER_UPDATE", { entityType: "Server", entityId: id, details: data });
  res.json({ ok: true });
}));

r.post("/:id/active", requireGlobalAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const active = !!req.body.active;
  await db.query(`UPDATE dbo.tbl_Server SET IsActive = @a, Status = CASE WHEN @a = 0 THEN N'Disabled' ELSE N'New' END WHERE ServerId = @id`, { a: active, id });
  await audit(req, active ? "SERVER_ENABLE" : "SERVER_DISABLE", { entityType: "Server", entityId: id });
  res.json({ ok: true });
}));

r.post("/:id/bootstrap", requireGlobalAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const s = await db.one(`SELECT ServerName FROM dbo.tbl_Server WHERE ServerId = @id`, { id });
  if (!s) return res.status(404).json({ error: "Server not found" });
  const jobId = await createJob({
    type: "BOOTSTRAP", title: `Set up server ${s.ServerName}`, targetServerId: id,
    params: { serverId: id, installPm2: req.body.installPm2 !== false, enableArrProxy: req.body.enableArrProxy !== false },
    user: req.user,
  });
  await audit(req, "SERVER_BOOTSTRAP", { entityType: "Server", entityId: id, details: { jobId } });
  res.json({ jobId });
}));

r.delete("/:id", requireGlobalAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const used = await db.one(
    `SELECT COUNT(*) n FROM dbo.tbl_AppEnvironment WHERE SourceServerId = @id OR TargetServerId = @id`, { id });
  if (used.n > 0) return res.status(409).json({ error: "Server is used by application environments - disable it instead" });
  await db.query(`DELETE FROM dbo.tbl_ServerCertificate WHERE ServerId = @id; DELETE FROM dbo.tbl_Server WHERE ServerId = @id`, { id });
  await audit(req, "SERVER_DELETE", { entityType: "Server", entityId: id });
  res.json({ ok: true });
}));

export default r;
