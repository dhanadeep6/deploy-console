/** Global-admin areas: certificates, audit log, settings */
import { Router } from "express";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { db } from "../database/connection.js";
import { config } from "../config.js";
import { requireGlobalAdmin, wrap } from "../middleware/auth.js";
import { audit } from "../services/audit.service.js";
import { encrypt } from "../services/crypto.service.js";
import { createJob } from "../services/jobs.service.js";

const r = Router();
r.use(requireGlobalAdmin);

/* ---------------- certificates ---------------- */
r.get("/certs", wrap(async (req, res) => {
  const certs = await db.rows(
    `SELECT CertId, CertName, FileName, Thumbprint, Subject, ExpiresOn, Notes, IsActive, CreatedBy, CreatedAt,
            CASE WHEN PasswordEnc IS NULL THEN 0 ELSE 1 END AS HasPassword
       FROM dbo.tbl_Certificate ORDER BY CertName`);
  const installs = await db.rows(
    `SELECT sc.*, s.ServerName FROM dbo.tbl_ServerCertificate sc JOIN dbo.tbl_Server s ON s.ServerId = sc.ServerId ORDER BY sc.Id DESC`);
  res.json({ certs, installs });
}));

r.post("/certs", wrap(async (req, res) => {
  const { CertName, FileName, PfxBase64, Password, Notes } = req.body || {};
  if (!CertName || !PfxBase64) return res.status(400).json({ error: "Name and PFX file are required" });
  if (!/\.(pfx|p12)$/i.test(FileName || "")) return res.status(400).json({ error: "Only .pfx / .p12 files are supported" });
  const buf = Buffer.from(String(PfxBase64).replace(/^data:.*?;base64,/, ""), "base64");
  if (buf.length < 100 || buf.length > 10 * 1024 * 1024) return res.status(400).json({ error: "Invalid PFX file size" });
  const stored = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}-${path.basename(FileName).replace(/[^A-Za-z0-9._-]/g, "_")}`;
  await fs.mkdir(config.paths.certs, { recursive: true });
  await fs.writeFile(path.join(config.paths.certs, stored), buf);
  const row = await db.one(
    `INSERT INTO dbo.tbl_Certificate (CertName, FileName, PasswordEnc, Notes, CreatedBy) OUTPUT INSERTED.CertId
     VALUES (@n, @f, @p, @notes, @by)`,
    { n: String(CertName).trim().substring(0, 150), f: stored, p: encrypt(Password || ""), notes: Notes || null, by: req.user.empid || req.user.userid }
  );
  await audit(req, "CERT_UPLOAD", { entityType: "Certificate", entityId: row.CertId, details: { CertName, FileName } });
  res.json({ CertId: row.CertId });
}));

r.post("/certs/:id/active", wrap(async (req, res) => {
  await db.query(`UPDATE dbo.tbl_Certificate SET IsActive = @a WHERE CertId = @id`, { a: !!req.body.active, id: Number(req.params.id) });
  await audit(req, req.body.active ? "CERT_ENABLE" : "CERT_DISABLE", { entityType: "Certificate", entityId: req.params.id });
  res.json({ ok: true });
}));

r.post("/certs/:id/install", wrap(async (req, res) => {
  const certId = Number(req.params.id);
  const cert = await db.one(`SELECT CertName, IsActive FROM dbo.tbl_Certificate WHERE CertId = @id`, { id: certId });
  if (!cert || !cert.IsActive) return res.status(404).json({ error: "Certificate not found or disabled" });
  const serverId = Number(req.body.serverId);
  const s = await db.one(`SELECT ServerName FROM dbo.tbl_Server WHERE ServerId = @id`, { id: serverId });
  if (!s) return res.status(404).json({ error: "Server not found" });
  const params = { certId, serverId, siteName: req.body.siteName || "", hostName: req.body.hostName || "", port: Number(req.body.port || 443) };
  const jobId = await createJob({
    type: "CERT_INSTALL", title: `Install certificate ${cert.CertName} on ${s.ServerName}${params.siteName ? " → " + params.siteName : ""}`,
    targetServerId: serverId, params, user: req.user,
  });
  await audit(req, "CERT_INSTALL", { entityType: "Certificate", entityId: certId, details: { ...params, jobId } });
  res.json({ jobId });
}));

/* ---------------- audit ---------------- */
r.get("/audit", wrap(async (req, res) => {
  const q = req.query;
  const page = Math.max(Number(q.page) || 1, 1);
  const size = Math.min(Number(q.size) || 100, 500);
  const where = `WHERE (@user IS NULL OR EmpId = @user OR UserId LIKE @userLike OR UserName LIKE @userLike)
                   AND (@action IS NULL OR Action = @action)
                   AND (@app IS NULL OR AppCode = @app)
                   AND (@from IS NULL OR AuditTime >= @from)
                   AND (@to IS NULL OR AuditTime < DATEADD(DAY, 1, @to))
                   AND (@text IS NULL OR Details LIKE @textLike OR EntityId = @text)`;
  const p = {
    user: q.user || null, userLike: q.user ? `%${q.user}%` : null, action: q.action || null, app: q.app || null,
    from: q.from || null, to: q.to || null, text: q.text || null, textLike: q.text ? `%${q.text}%` : null,
  };
  const rows = await db.rows(
    `SELECT * FROM dbo.tbl_AuditLog ${where} ORDER BY AuditId DESC OFFSET ${(page - 1) * size} ROWS FETCH NEXT ${size} ROWS ONLY`, p);
  const total = await db.one(`SELECT COUNT(*) n FROM dbo.tbl_AuditLog ${where}`, p);
  const actions = await db.rows(`SELECT DISTINCT Action FROM dbo.tbl_AuditLog ORDER BY Action`);
  res.json({ rows, total: total.n, page, size, actions: actions.map((a) => a.Action) });
}));

/* ---------------- settings ---------------- */
const EDITABLE = ["PsExecPath", "PsExecTimeoutSec", "DefaultGitRoot", "DefaultAgentRoot", "KeepPackages", "LogRetentionDays", "PsExecUser", "MonitorIntervalMin", "DiskWarnGB", "LogTailKB"];

r.get("/settings", wrap(async (req, res) => {
  const rows = await db.rows(`SELECT * FROM dbo.tbl_Setting ORDER BY SettingKey`);
  rows.forEach((s) => { if (s.SettingKey === "PsExecPasswordEnc") s.SettingValue = s.SettingValue ? "********" : ""; });
  res.json(rows);
}));

r.put("/settings", wrap(async (req, res) => {
  const changed = [];
  for (const [k, v] of Object.entries(req.body || {})) {
    let key = k, val = v == null ? null : String(v).trim();
    if (k === "PsExecPassword") { key = "PsExecPasswordEnc"; val = val ? encrypt(val) : null; }
    else if (!EDITABLE.includes(k)) continue;
    await db.query(
      `MERGE dbo.tbl_Setting AS t USING (SELECT @k AS SettingKey) s ON t.SettingKey = s.SettingKey
       WHEN MATCHED THEN UPDATE SET SettingValue = @v, UpdatedBy = @by, UpdatedAt = SYSDATETIME()
       WHEN NOT MATCHED THEN INSERT (SettingKey, SettingValue, UpdatedBy, UpdatedAt) VALUES (@k, @v, @by, SYSDATETIME());`,
      { k: key, v: val, by: req.user.empid || req.user.userid });
    changed.push(k);
  }
  await audit(req, "SETTINGS_UPDATE", { details: { changed } });
  res.json({ ok: true, changed });
}));

export default r;
