/**
 * Deploy Console v2.3 module
 *  - Git branches page API: branch graph, merge pre-check (conflicts), merge as an audited job
 *  - Git command console (old Git page): whitelisted git commands, push is never allowed
 *  - Push removed everywhere: every push request is rejected server-side
 *  - /api/v23/time: checks that database and server clocks agree (UTC display fix)
 */
import { Router } from "express";
import { db } from "../../database/connection.js";
import { wrap, appGuard } from "../../middleware/auth.js";
import { audit } from "../../services/audit.service.js";
import { createJob, registerWorkflow } from "../../services/jobs.service.js";
import { runAgentScript, syncAgentScripts, ensureScripts } from "../../services/exec.service.js";
import { loadServer } from "../../workflows/deployment.js";
import { repoPathOn } from "../../services/repo-path.js";

const r = Router();
const bad = (m, status = 400) => { const e = new Error(m); e.status = status; throw e; };
const REF = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._\/-]{1,150}$/;

/* ------------------------------------------------------------------ no push, anywhere */
const NO_PUSH = "Pushing from the Deploy Console is disabled. Push from your own machine or the Git server.";
r.post("/git/:appId/action", (req, res, next) => {
  if (req.body?.action === "push") return res.status(403).json({ error: NO_PUSH });
  if (req.body && typeof req.body === "object") req.body.push = false;
  next();
});
r.post("/v22/apps", (req, res, next) => { if (req.body?.git) req.body.git.push = false; next(); });
r.post("/v22/apps/:appId/git-init", (req, res, next) => { if (req.body) req.body.push = false; next(); });

/* ------------------------------------------------------------------ clock check */
r.get("/v23/time", wrap(async (req, res) => {
  const row = await db.one(`SELECT SYSDATETIME() AS dbNow, SYSUTCDATETIME() AS dbUtc`);
  const nodeNow = new Date();
  const dbNow = new Date(row.dbNow);
  res.json({ nodeNow: nodeNow.toISOString(), dbNow: dbNow.toISOString(), driftSeconds: Math.round((dbNow - nodeNow) / 1000), tzOffsetMinutes: -nodeNow.getTimezoneOffset() });
}));

/* ------------------------------------------------------------------ helpers */
async function sourceServer(app, serverId) {
  if (serverId) return loadServer(Number(serverId));
  const env = await db.one(
    `SELECT TOP 1 SourceServerId FROM dbo.tbl_AppEnvironment WHERE AppId = @a AND IsActive = 1 ORDER BY IsProduction, EnvId`, { a: app.AppId });
  if (!env) bad("No environment configured - choose a server");
  return loadServer(env.SourceServerId);
}

async function runGit(app, server, params, tag) {
  await ensureScripts(server);
  return runAgentScript(server, "Git-Branches.ps1", { ...params, repoPath: repoPathOn(server, app.RepoFolder) }, { tag });
}

async function appBusy(appId) {
  const j = await db.one(`SELECT TOP 1 JobId, JobType FROM dbo.tbl_Job WHERE AppId = @a AND Status = N'Running' ORDER BY JobId DESC`, { a: appId });
  return j;
}

/* ------------------------------------------------------------------ graph + environments */
r.get("/v23/git/:appId/graph", appGuard("view"), wrap(async (req, res) => {
  const server = await sourceServer(req.appRow, req.query.serverId);
  const limit = Math.min(Math.max(Number(req.query.limit) || 300, 20), 1000);
  const out = await runGit(req.appRow, server, { action: "graph", limit }, "git-graph");
  const envs = await db.rows(
    `SELECT e.EnvId, e.EnvName, e.Branch, e.IsProduction, s.ServerName AS TargetServer
       FROM dbo.tbl_AppEnvironment e JOIN dbo.tbl_Server s ON s.ServerId = e.TargetServerId
      WHERE e.AppId = @a AND e.IsActive = 1 ORDER BY e.IsProduction DESC, e.EnvName`, { a: req.appRow.AppId });
  const comps = await db.rows(`SELECT ComponentId, ComponentCode, Kind, Runtime FROM dbo.tbl_AppComponent WHERE AppId = @a AND IsActive = 1`, { a: req.appRow.AppId });
  res.json({ server: { ServerId: server.ServerId, ServerName: server.ServerName }, environments: envs, components: comps, ...out.graph });
}));

/* ------------------------------------------------------------------ merge pre-check (read only) */
r.post("/v23/git/:appId/merge-check", appGuard("admin"), wrap(async (req, res) => {
  const { source, target } = req.body || {};
  if (!REF.test(source || "") || !REF.test(target || "")) bad("Invalid branch name");
  if (source === target) bad("Choose two different branches");
  const server = await sourceServer(req.appRow, req.body.serverId);
  const out = await runGit(req.appRow, server, { action: "mergecheck", source, target }, "git-mergecheck");
  res.json(out.check);
}));

/* ------------------------------------------------------------------ merge (job) */
registerWorkflow("GIT_MERGE", async (ctx, p) => {
  const app = await db.one(`SELECT * FROM dbo.tbl_App WHERE AppId = @id`, { id: p.appId });
  const server = await loadServer(p.serverId);
  await ctx.step("Sync deployment scripts", server.ServerName, () => syncAgentScripts(server, ctx.log));
  return ctx.step(`Merge ${p.source} into ${p.target}`, server.ServerName, () =>
    runAgentScript(server, "Git-Branches.ps1", {
      action: "merge", source: p.source, target: p.target, message: p.message, noFastForward: p.noFastForward !== false,
      repoPath: repoPathOn(server, app.RepoFolder), authorName: p.authorName, authorEmail: p.authorEmail,
    }, { jobId: ctx.jobId, tag: "git-merge", log: ctx.log, shouldCancel: ctx.shouldCancel }));
}, (p) => [`repo:${p.serverId}:${p.appId}`]);

r.post("/v23/git/:appId/merge", appGuard("admin"), wrap(async (req, res) => {
  const b = req.body || {};
  if (!REF.test(b.source || "") || !REF.test(b.target || "")) bad("Invalid branch name");
  if (b.source === b.target) bad("Choose two different branches");
  const message = String(b.message || "").trim();
  if (!message) bad("A merge commit message is required");
  if (message.length > 2000) bad("Commit message is too long");
  const server = await sourceServer(req.appRow, b.serverId);
  const params = { appId: req.appRow.AppId, serverId: server.ServerId, source: b.source, target: b.target, message,
    noFastForward: b.noFastForward !== false, authorName: req.user.name || req.user.userid, authorEmail: req.user.email || "" };
  const jobId = await createJob({ type: "GIT_MERGE", title: `git merge ${b.source} → ${b.target} · ${req.appRow.DisplayName} @ ${server.ServerName}`,
    appId: req.appRow.AppId, sourceServerId: server.ServerId, branch: b.target, params, user: req.user });
  await audit(req, "GIT_MERGE", { entityType: "Job", entityId: jobId, appCode: req.appRow.AppCode,
    details: { server: server.ServerName, source: b.source, target: b.target, message: message.substring(0, 300) } });
  res.json({ jobId });
}));

/* ------------------------------------------------------------------ git command console */
const ALLOWED = new Set(["status", "log", "diff", "show", "branch", "checkout", "switch", "merge", "tag", "add", "commit",
  "restore", "reset", "stash", "fetch", "pull", "revert", "cherry-pick", "rebase", "describe", "shortlog", "rev-parse",
  "ls-files", "blame", "remote", "mv", "rm", "grep", "reflog", "merge-base", "rev-list", "cat-file"]);
const BLOCKED_OPT = /^-(c|C)$|^--(exec|upload-pack|receive-pack|config-env|git-dir|work-tree|namespace|output|ext-diff|textconv|open-files-in-pager|exec-path)\b|^--?push/i;

export function tokenize(cmd) {
  const out = []; let cur = ""; let q = null; let has = false;
  for (const ch of String(cmd)) {
    if (q) { if (ch === q) q = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; has = true; continue; }
    if (/\s/.test(ch)) { if (has || cur) { out.push(cur); cur = ""; has = false; } continue; }
    cur += ch; has = true;
  }
  if (q) bad("Unclosed quote in command");
  if (has || cur) out.push(cur);
  return out;
}

export function validateGitCommand(cmd) {
  const t = tokenize(cmd);
  if (t[0] === "git") t.shift();
  if (!t.length) bad("Enter a git command, e.g. git status");
  const sub = t[0];
  if (sub === "push") bad(NO_PUSH, 403);
  if (!ALLOWED.has(sub)) bad(`'git ${sub}' is not allowed here. Allowed: ${[...ALLOWED].sort().join(", ")}`);
  for (const a of t) {
    if (a.length > 1000) bad("Argument too long");
    if (BLOCKED_OPT.test(a) || /^ext::/i.test(a) || /[\r\n\0]/.test(a)) bad(`Option '${a}' is not allowed`);
  }
  if (sub === "remote" && t.length > 1 && !["-v", "show", "get-url"].includes(t[1])) bad("Only 'git remote -v', 'show' and 'get-url' are allowed");
  if (sub === "branch" && t.some((a) => /^--set-upstream|^-u$|^--edit-description/.test(a))) bad("That branch option is not allowed");
  return t;
}

r.post("/v23/git/:appId/command", appGuard("admin"), wrap(async (req, res) => {
  const args = validateGitCommand(req.body?.command);
  const busy = await appBusy(req.appRow.AppId);
  if (busy) bad(`Job #${busy.JobId} (${busy.JobType}) is running for this app - try again when it finishes`, 409);
  const server = await sourceServer(req.appRow, req.body.serverId);
  const out = await runGit(req.appRow, server, { action: "command", args, authorName: req.user.name || req.user.userid, authorEmail: req.user.email || "" }, "git-cmd");
  await audit(req, "GIT_COMMAND", { appCode: req.appRow.AppCode, outcome: out.exitCode === 0 ? "Success" : "Failed",
    details: { server: server.ServerName, command: "git " + args.join(" ").substring(0, 500), exitCode: out.exitCode } });
  res.json({ server: server.ServerName, command: "git " + args.join(" "), exitCode: out.exitCode, output: out.output });
}));

export default r;
