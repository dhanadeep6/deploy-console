/**
 * Config file editor (.env, web.config, appsettings ...) for every deploy target.
 * Files live in <DeployRoot>\shared on the target server and are copied into every release.
 * Contents hold secrets -> app ADMINS only (view and edit). Every version is kept (encrypted).
 */
import { Router } from "express";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import { db } from "../database/connection.js";
import { wrap } from "../middleware/auth.js";
import { audit } from "../services/audit.service.js";
import { canAdminApp, canViewApp } from "../services/access.service.js";
import { encryptAny, decrypt } from "../services/crypto.service.js";
import { createJob } from "../services/jobs.service.js";
import { toUnc, winJoin } from "../services/exec.service.js";
import { loadTargetFull, splitList } from "../services/lookup.service.js";

const r = Router();
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const okName = (n) => typeof n === "string" && n.length <= 200 && !/(^|[\\/])\.\.([\\/]|$)/.test(n) && !/^[A-Za-z]:|^[\\/]/.test(n);

export const allowedFiles = (t) => {
  const list = splitList(t.SharedFiles);
  return list.length ? list : t.HostingMode === "service" ? [".env"] : ["web.config"];
};

async function guard(req, res, admin = true) {
  const t = await loadTargetFull(req.params.targetId);
  if (!t) { res.status(404).json({ error: "Deploy target not found" }); return null; }
  const ok = admin ? canAdminApp(req.user.access, t.AppCode) : canViewApp(req.user.access, t.AppCode);
  if (!ok) { res.status(403).json({ error: admin ? `Admin access to '${t.AppCode}' is required to view or edit configuration files` : "No access" }); return null; }
  return t;
}

const fileUnc = (t, name) => toUnc(t.HostName, winJoin(t.DeployRoot, "shared", name));

async function readServerFile(t, name) {
  try {
    const f = fileUnc(t, name);
    const [content, st] = await Promise.all([fs.readFile(f, "utf8"), fs.stat(f)]);
    return { exists: true, content, size: st.size, modified: st.mtime, hash: sha(content) };
  } catch (e) {
    if (e.code === "ENOENT") return { exists: false, content: "", size: 0, hash: null };
    throw new Error(`Cannot read ${name} on ${t.ServerName}: ${e.message}`);
  }
}

async function latestVersion(targetId, name) {
  return db.one(`SELECT TOP 1 VersionId, ContentHash FROM dbo.tbl_ConfigFileVersion WHERE TargetId = @t AND FileName = @f ORDER BY VersionId DESC`, { t: targetId, f: name });
}

async function addVersion(t, name, content, source, comment, user) {
  const row = await db.one(
    `INSERT INTO dbo.tbl_ConfigFileVersion (TargetId, FileName, ContentEnc, ContentHash, SizeBytes, Source, Comment, CreatedBy, CreatedName)
     OUTPUT INSERTED.VersionId VALUES (@t, @f, @c, @h, @s, @src, @cm, @by, @name)`,
    { t: t.TargetId, f: name, c: encryptAny(content), h: sha(content), s: Buffer.byteLength(content), src: source,
      cm: comment ? String(comment).substring(0, 500) : null, by: user.empid || user.userid, name: user.name || user.userid }
  );
  return Number(row.VersionId);
}

/** Version list - metadata only, visible to app viewers (no contents) */
r.get("/target/:targetId/versions", wrap(async (req, res) => {
  const t = await guard(req, res, false); if (!t) return;
  res.json(await db.rows(
    `SELECT VersionId, FileName, ContentHash, SizeBytes, Source, Comment, AppliedLive, JobId, CreatedBy, CreatedName, CreatedAt
       FROM dbo.tbl_ConfigFileVersion WHERE TargetId = @t ORDER BY VersionId DESC`, { t: t.TargetId }));
}));

/** Current files with contents (admin) */
r.get("/target/:targetId", wrap(async (req, res) => {
  const t = await guard(req, res); if (!t) return;
  const files = [];
  for (const name of allowedFiles(t)) {
    const cur = await readServerFile(t, name);
    const last = await latestVersion(t.TargetId, name);
    files.push({ name, ...cur, latestVersionId: last?.VersionId || null, changedOnServer: !!(cur.exists && last && last.ContentHash !== cur.hash), untracked: cur.exists && !last });
  }
  await audit(req, "CONFIG_VIEW", { entityType: "Target", entityId: t.TargetId, appCode: t.AppCode, details: { files: files.map((f) => f.name) } });
  res.json({ target: { TargetId: t.TargetId, AppCode: t.AppCode, DisplayName: t.DisplayName, ComponentCode: t.ComponentCode, EnvName: t.EnvName,
    IsProduction: t.IsProduction, ServerName: t.ServerName, DeployRoot: t.DeployRoot, ActiveSlot: t.ActiveSlot, HostingMode: t.HostingMode }, files });
}));

r.get("/version/:versionId", wrap(async (req, res) => {
  const v = await db.one(`SELECT * FROM dbo.tbl_ConfigFileVersion WHERE VersionId = @v`, { v: Number(req.params.versionId) });
  if (!v) return res.status(404).json({ error: "Version not found" });
  req.params.targetId = v.TargetId;
  const t = await guard(req, res); if (!t) return;
  await audit(req, "CONFIG_VERSION_VIEW", { entityType: "ConfigVersion", entityId: v.VersionId, appCode: t.AppCode });
  res.json({ VersionId: v.VersionId, FileName: v.FileName, content: decrypt(v.ContentEnc), CreatedAt: v.CreatedAt, CreatedName: v.CreatedName, Source: v.Source, Comment: v.Comment });
}));

async function saveAndQueue(req, res, t, name, content, source, comment, applyNow, extra = {}) {
  // keep whatever is on the server right now as a version if it was never recorded / changed outside the console
  const cur = await readServerFile(t, name);
  const last = await latestVersion(t.TargetId, name);
  if (cur.exists && (!last || last.ContentHash !== cur.hash)) {
    await addVersion(t, name, cur.content, "server", "Found on server before change", req.user);
  }
  if (cur.exists && /\r\n/.test(cur.content) && !/\r\n/.test(content)) content = content.replace(/\n/g, "\r\n");
  if (cur.exists && sha(content) === cur.hash && !applyNow) { const e = new Error("No changes to save"); e.status = 400; throw e; }
  const versionId = await addVersion(t, name, content, source, comment, req.user);
  const jobId = await createJob({
    type: "CONFIG_APPLY", title: `${applyNow ? "Apply" : "Save"} ${name} · ${t.DisplayName} ${t.ComponentCode} (${t.EnvName})`,
    appId: t.AppId, envId: t.EnvId, targetServerId: t.TargetServerId, components: t.ComponentCode,
    params: { targetId: t.TargetId, versionId, applyNow: !!applyNow }, user: req.user,
  });
  await audit(req, source === "restore" ? "CONFIG_RESTORE" : "CONFIG_SAVE", { entityType: "Target", entityId: t.TargetId, appCode: t.AppCode,
    details: { file: name, versionId, applyNow: !!applyNow, comment, jobId, ...extra } });
  res.json({ versionId, jobId });
}

r.post("/target/:targetId/save", wrap(async (req, res) => {
  const t = await guard(req, res); if (!t) return;
  const { fileName, content, comment, applyNow, baseHash, force } = req.body || {};
  if (!okName(fileName) || !allowedFiles(t).includes(fileName)) return res.status(400).json({ error: "File is not in the component's Shared files list" });
  if (typeof content !== "string" || content.length > 1024 * 1024) return res.status(400).json({ error: "Content missing or larger than 1 MB" });
  if (t.IsProduction && !String(comment || "").trim()) return res.status(400).json({ error: "A change comment is required for production" });
  if (!force) {
    const cur = await readServerFile(t, fileName);
    if ((cur.hash || null) !== (baseHash || null)) return res.status(409).json({ error: "The file changed on the server since you opened it. Reload, or save again with 'overwrite'." });
  }
  await saveAndQueue(req, res, t, fileName, content, "console", comment, applyNow);
}));

r.post("/version/:versionId/restore", wrap(async (req, res) => {
  const v = await db.one(`SELECT * FROM dbo.tbl_ConfigFileVersion WHERE VersionId = @v`, { v: Number(req.params.versionId) });
  if (!v) return res.status(404).json({ error: "Version not found" });
  req.params.targetId = v.TargetId;
  const t = await guard(req, res); if (!t) return;
  await saveAndQueue(req, res, t, v.FileName, decrypt(v.ContentEnc), "restore", `Restored version #${v.VersionId}${req.body?.comment ? " – " + req.body.comment : ""}`, !!req.body?.applyNow, { restoredFrom: v.VersionId });
}));

export default r;
