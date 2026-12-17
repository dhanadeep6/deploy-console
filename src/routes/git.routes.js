import { repoPathOn } from "../services/repo-path.js";
import { Router } from "express";
import { db } from "../database/connection.js";
import { appGuard, wrap } from "../middleware/auth.js";
import { audit } from "../services/audit.service.js";
import { createJob } from "../services/jobs.service.js";
import { runAgentScript, ensureScripts, winJoin } from "../services/exec.service.js";
import { loadServer } from "../workflows/deployment.js";

const r = Router();
const REF = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._\/-]{1,150}$/;
const FILE = (f) => typeof f === "string" && f.length < 400 && !f.startsWith("-") && !/(^|[\\/])\.\.([\\/]|$)/.test(f) && !/^[A-Za-z]:/.test(f);
const bad = (m) => { const e = new Error(m); e.status = 400; throw e; };

/** Which server's copy of the repo: ?serverId, else first environment's source server */
async function pickServer(app, serverId) {
  if (serverId) return loadServer(Number(serverId));
  const env = await db.one(`SELECT TOP 1 SourceServerId FROM dbo.tbl_AppEnvironment WHERE AppId = @a AND IsActive = 1 ORDER BY IsProduction, EnvId`, { a: app.AppId });
  if (!env) bad("No environment configured - choose a server");
  return loadServer(env.SourceServerId);
}

async function quick(app, server, action, args = {}) {
  await ensureScripts(server);
  return runAgentScript(server, "Git-Ops.ps1", { ...args, action, repoPath: repoPathOn(server, app.RepoFolder), repoUrl: "" }, { tag: `git-${action}` });
}

r.get("/:appId/info", appGuard("view"), wrap(async (req, res) => {
  const server = await pickServer(req.appRow, req.query.serverId);
  const out = await quick(req.appRow, server, "info", { limit: Math.min(Number(req.query.limit) || 60, 300) });
  res.json({ server: { ServerId: server.ServerId, ServerName: server.ServerName }, repoPath: repoPathOn(server, req.appRow.RepoFolder), ...out.info });
}));

r.get("/:appId/diff", appGuard("view"), wrap(async (req, res) => {
  const server = await pickServer(req.appRow, req.query.serverId);
  if (req.query.ref) {
    if (!REF.test(req.query.ref)) bad("Invalid ref");
    return res.json(await quick(req.appRow, server, "show", { ref: req.query.ref }));
  }
  if (!FILE(req.query.file)) bad("Invalid file");
  res.json(await quick(req.appRow, server, "diff", { file: req.query.file }));
}));

r.get("/:appId/releases", appGuard("view"), wrap(async (req, res) => {
  res.json(await db.rows(
    `SELECT g.*, s.ServerName FROM dbo.tbl_GitRelease g JOIN dbo.tbl_Server s ON s.ServerId = g.ServerId
      WHERE g.AppId = @a ORDER BY g.GitReleaseId DESC`, { a: req.appRow.AppId }));
}));

/** All write actions run as audited jobs (admin of the app only) */
r.post("/:appId/action", appGuard("admin"), wrap(async (req, res) => {
  const app = req.appRow;
  const b = req.body || {};
  const server = await pickServer(app, b.serverId);
  const a = {};
  let release = null;
  switch (b.action) {
    case "fetch": case "pull": case "push": case "clone": break;
    case "checkout":
      if (!REF.test(b.branch || "")) bad("Invalid branch"); a.branch = b.branch.replace(/^origin\//, ""); break;
    case "create-branch":
      if (!REF.test(b.newBranch || "")) bad("Invalid new branch name");
      if (b.fromRef && !REF.test(b.fromRef)) bad("Invalid source ref");
      Object.assign(a, { newBranch: b.newBranch, fromRef: b.fromRef || "", checkout: !!b.checkout, push: !!b.push }); break;
    case "delete-branch":
      if (!REF.test(b.branch || "")) bad("Invalid branch"); Object.assign(a, { branch: b.branch, force: !!b.force, push: !!b.push }); break;
    case "merge":
      if (!REF.test(b.branch || "")) bad("Invalid branch"); Object.assign(a, { branch: b.branch, push: !!b.push }); break;
    case "commit": {
      const msg = String(b.message || "").trim();
      if (!msg) bad("Commit message is required");
      if (msg.length > 5000) bad("Commit message too long");
      const files = Array.isArray(b.files) ? b.files : [];
      if (files.some((f) => !FILE(f))) bad("Invalid file in selection");
      Object.assign(a, { message: msg, files, push: !!b.push }); break;
    }
    case "tag":
      if (!REF.test(b.tag || "")) bad("Invalid tag name, e.g. v1.4.0");
      if (b.ref && !REF.test(b.ref)) bad("Invalid ref");
      Object.assign(a, { tag: b.tag, ref: b.ref || "HEAD", tagMessage: String(b.notes || b.title || b.tag).substring(0, 5000), push: b.push !== false });
      release = { title: String(b.title || b.tag).substring(0, 200), notes: b.notes ? String(b.notes) : null };
      break;
    case "delete-tag":
      if (!REF.test(b.tag || "")) bad("Invalid tag"); Object.assign(a, { tag: b.tag, push: !!b.push }); break;
    default: bad("Unknown git action");
  }
  const params = { appId: app.AppId, serverId: server.ServerId, action: b.action, args: a, release,
    authorName: req.user.name || req.user.userid, authorEmail: req.user.email || "" };
  const title = `git ${b.action}${a.branch ? " " + a.branch : ""}${a.newBranch ? " " + a.newBranch : ""}${a.tag ? " " + a.tag : ""} · ${app.DisplayName} @ ${server.ServerName}`;
  const jobId = await createJob({ type: "GIT", title, appId: app.AppId, sourceServerId: server.ServerId, branch: a.branch || a.newBranch || null, params, user: req.user });
  await audit(req, `GIT_${b.action.toUpperCase().replace(/-/g, "_")}`, { entityType: "Job", entityId: jobId, appCode: app.AppCode, details: { server: server.ServerName, ...a, message: a.message ? a.message.substring(0, 300) : undefined } });
  res.json({ jobId });
}));

export default r;
