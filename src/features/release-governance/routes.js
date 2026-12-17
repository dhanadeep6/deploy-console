/* Deploy Console v3.0 - routes
 *   /api/v30/public/*  approval links from e-mail (approver signs in with own local account; no console access row needed)
 *   /api/v30/*         console pages (mounted behind requireAuth by apply-v30)
 */
import express, { Router } from "express";
import jwt from "jsonwebtoken";
import { db } from "../../database/connection.js";
import { config } from "../../config.js";
import { COOKIE, requireGlobalAdmin, wrap } from "../../middleware/auth.js";
import { audit, clientIp } from "../../services/audit.service.js";
import { empIdFromUser } from "../../services/access.service.js";
import { authenticate, account } from "../../auth/local-accounts.js";
import { getV30Settings, cleanSettings, saveSettings, V30_DEFAULTS, DOC_TYPES } from "./settings.js";
import { resolveApprovers, assignmentOverview, nameFromEmail } from "./approvers.js";
import { sendMail, templates } from "./mailer.js";
import { sendDocument, verifyChecksum } from "./documents.js";
import * as svc from "./service.js";

const APPR_COOKIE = "tdc_v30_appr";
const rawBody = express.raw({ type: () => true, limit: "60mb" });

/* ================================================================== console routes */
export const releaseRouter = Router();
const r = releaseRouter;

r.get("/me", wrap(async (req, res) => {
  const s = await getV30Settings();
  res.json({
    empid: req.user.empid, name: req.user.name, globalAdmin: !!req.user.access?.globalAdmin,
    pending: await svc.pendingCount(req.user).catch(() => 0),
    enforce: s.V30ApprovalEnforce === "1", guardInstalled: svc.guardStatus().installed, docTypes: DOC_TYPES,
  });
}));

r.get("/form/apps", wrap(async (req, res) => res.json(await svc.formApps(req.user))));
r.get("/form/apps/:appId", wrap(async (req, res) => res.json(await svc.formAppDetail(req.params.appId, req.user))));

r.get("/requests", wrap(async (req, res) => res.json(await svc.listRequests(req.user, req.query))));
r.post("/requests", wrap(async (req, res) => res.json(await svc.createRequest(req.body || {}, req.user, req))));
r.get("/requests/:id", wrap(async (req, res) => res.json(await svc.requestDetail(req.params.id, req.user))));
r.put("/requests/:id", wrap(async (req, res) => res.json(await svc.updateRequest(req.params.id, req.body || {}, req.user, req))));
r.post("/requests/:id/submit", wrap(async (req, res) => res.json(await svc.submitRequest(req.params.id, req.user, req))));
r.post("/requests/:id/remind", wrap(async (req, res) => res.json(await svc.remind(req.params.id, req.user, req))));
r.post("/requests/:id/cancel", wrap(async (req, res) => res.json(await svc.cancelRequest(req.params.id, req.user, req.body?.note, req))));
r.post("/requests/:id/deploy", wrap(async (req, res) => res.json(await svc.startDeploy(req.params.id, req.user, req.body?.confirm, req))));
r.post("/requests/:id/clone", wrap(async (req, res) => res.json(await svc.cloneRequest(req.params.id, req.user, req))));
r.post("/requests/:id/decide", wrap(async (req, res) => {
  res.json(await svc.decide({
    requestId: Number(req.params.id), user: req.user, decision: req.body?.decision, comment: req.body?.comment,
    via: "console", ip: clientIp(req), req,
  }));
}));

r.post("/requests/:id/documents", rawBody, wrap(async (req, res) => {
  const name = String(req.query.name || req.get("x-file-name") || "").trim();
  const out = await svc.addDocument(req.params.id, {
    name: decodeURIComponentSafe(name), docType: String(req.query.docType || ""), stage: String(req.query.stage || "pre"),
    notes: decodeURIComponentSafe(String(req.query.notes || "")),
  }, req.body, req.user, req);
  res.json(out);
}));
r.get("/requests/:id/documents/:docId", wrap(async (req, res) => {
  const d = await svc.getDocumentForUser(req.params.id, req.params.docId, req.user);
  await audit(req, "V30_DOC_VIEW", { entityType: "ReleaseDocument", entityId: d.DocId, details: { name: d.OriginalName } });
  await sendDocument(res, d, { download: req.query.download === "1" });
}));
r.get("/requests/:id/documents/:docId/verify", wrap(async (req, res) => {
  const d = await svc.getDocumentForUser(req.params.id, req.params.docId, req.user);
  res.json({ ok: await verifyChecksum(d), sha256: d.Sha256 });
}));
r.delete("/requests/:id/documents/:docId", wrap(async (req, res) => res.json(await svc.removeDocument(req.params.id, req.params.docId, req.user, req))));

r.get("/approvals", wrap(async (req, res) => res.json(await svc.myApprovals(req.user))));

r.get("/register", wrap(async (req, res) => res.json(await svc.registerOverview(req.user))));
r.get("/register/list", wrap(async (req, res) => res.json(await svc.listRequests(req.user, { ...req.query, withDetails: true }))));
r.get("/register.csv", wrap(async (req, res) => {
  const { rows } = await svc.listRequests(req.user, { ...req.query, page: 1, size: 200, withDetails: true });
  const cols = ["RequestNo", "AppName", "AppCode", "EnvName", "VersionLabel", "Components", "Branch", "CommitHash", "DeployedCommit", "CommitMismatch",
    "Status", "RiskLevel", "Title", "RequestedName", "RequestedAt", "SubmittedAt", "DecidedAt", "DeployedAt", "JobId", "Approvers", "Documents"];
  const val = (x, c) => {
    if (c === "Approvers") return (x.approvals || []).filter((a) => a.Decision === "Approved").map((a) => `L${a.ApprovalLevel} ${a.DecidedByName || a.ApproverEmail || a.ApproverEmpId} ${iso(a.DecisionAt)}`).join(" | ");
    if (c === "Documents") return (x.documents || []).map((d) => `${d.DocType}:${d.OriginalName} sha256=${d.Sha256}`).join(" | ");
    const v = x[c];
    return v instanceof Date ? iso(v) : v ?? "";
  };
  const q = (v) => { const s = String(v); return /[",\r\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; };
  const csv = "\uFEFF" + [cols.join(","), ...rows.map((x) => cols.map((c) => q(val(x, c))).join(","))].join("\r\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="release-register-${new Date().toISOString().slice(0, 10)}.csv"`);
  await audit(req, "V30_REGISTER_EXPORT", { details: { rows: rows.length } });
  res.end(csv);
}));

r.get("/apps/:appId/live", wrap(async (req, res) => res.json(await svc.appLive(req.params.appId, req.user))));
r.get("/apps/:appId/components", wrap(async (req, res) => res.json(await svc.appComponents(req.params.appId, req.user))));
r.get("/jobs/:jobId/request", wrap(async (req, res) => res.json({ request: await svc.requestForJob(req.params.jobId, req.user) })));

/* ---------- approval settings (global admin) ---------- */
r.get("/settings", requireGlobalAdmin, wrap(async (req, res) => {
  const values = await getV30Settings({ fresh: true });
  const desc = await db.rows(`SELECT SettingKey, Description, UpdatedBy, UpdatedAt FROM dbo.tbl_Setting WHERE SettingKey LIKE N'V30%'`);
  const schema = await svc.schemaStatus().catch((e) => ({ ok: false, error: e.message }));
  res.json({ values, defaults: V30_DEFAULTS, meta: desc, guard: svc.guardStatus(), schema, publicUrl: await svc.publicBaseUrl(), docTypes: DOC_TYPES });
}));
r.put("/settings", requireGlobalAdmin, wrap(async (req, res) => {
  const before = await getV30Settings({ fresh: true });
  const values = cleanSettings(req.body || {});
  if (values.V30ApprovalEnforce === "1" && before.V30ApprovalEnforce !== "1" && !svc.guardStatus().installed) {
    return res.status(409).json({ error: "The approval guard is not installed in jobs.service.js - run apply-v30.mjs --apply before switching enforcement on" });
  }
  await saveSettings(values, req.user);
  const changed = Object.fromEntries(Object.entries(values).filter(([k, v]) => before[k] !== v));
  await audit(req, "V30_SETTINGS_UPDATE", { details: changed });
  res.json({ ok: true, changed: Object.keys(changed) });
}));
r.post("/settings/test-mail", requireGlobalAdmin, wrap(async (req, res) => {
  const s = await getV30Settings({ fresh: true });
  const to = String(req.body?.to || s.V30MailTestTo || req.user.email || "").trim();
  if (!to) return res.status(400).json({ error: "Enter a recipient" });
  const t = templates.test(req.user.name || req.user.userid);
  const out = await sendMail({ ...s, V30MailMode: s.V30MailMode === "off" ? "live" : s.V30MailMode }, { to, ...t }, { throwOnError: true })
    .catch((e) => { e.status = 502; throw e; });
  await audit(req, "V30_TEST_MAIL", { details: { to, sent: out.sent, skipped: out.skipped } });
  res.json(out);
}));
r.get("/settings/approvers", requireGlobalAdmin, wrap(async (req, res) => {
  const s = await getV30Settings({ fresh: true });
  const appCode = String(req.query.appCode || "").trim().toLowerCase();
  if (!/^[a-z0-9._-]{1,60}$/.test(appCode)) return res.status(400).json({ error: "Choose an application" });
  const out = await resolveApprovers(s, appCode, req.query.requester || null);
  out.levels.forEach((l) => l.approvers.forEach((a) => (a.name = nameFromEmail(a.email))));
  res.json(out);
}));
r.get('/assignments',requireGlobalAdmin,wrap(async(req,res)=>{
  res.json(await db.rows('SELECT * FROM dbo.ApprovalAssignments ORDER BY appn,sno,id'))
}))
r.post('/assignments',requireGlobalAdmin,wrap(async(req,res)=>{
  const {username,scope,level,email,category,type}=req.body
  const user=account(username)
  if(!user || !/^[a-zA-Z0-9:_-]{1,140}$/.test(scope)||!Number.isInteger(level)||level<1||level>100||
    (email&&!/^[^@\s]+@[^@\s]+$/.test(email)))return res.status(400).json({error:'Check local username, scope, level and email'})
  await db.query('INSERT INTO dbo.ApprovalAssignments (appn,userempid,sno,email,Catgry,type) VALUES (@scope,@uid,@level,@email,@category,@type)',
    {scope,uid:user.id,level,email:email||null,category:category||null,type:type||null})
  await audit(req,'APPROVER_ASSIGN',{details:{scope,level,username}})
  res.json({ok:true})
}))
r.delete('/assignments/:id',requireGlobalAdmin,wrap(async(req,res)=>{
  await db.query('DELETE FROM dbo.ApprovalAssignments WHERE id=@id',{id:Number(req.params.id)})
  await audit(req,'APPROVER_REMOVE',{entityId:req.params.id})
  res.json({ok:true})
}))
r.get("/settings/ApprovalDirectory", requireGlobalAdmin, wrap(async (req, res) => {
  const s = await getV30Settings({ fresh: true });
  res.json(await assignmentOverview(s));
}));

/* ================================================================== public (token) routes */
export const publicApprovalRouter = Router();
const p = publicApprovalRouter;
const attempts = new Map();

function identityFor(req, approval) {
  const check = (raw, needScope) => {
    if (!raw) return null;
    try {
      const x = jwt.verify(raw, config.secret);
      if (!x.revision || account(x.userid)?.revision !== x.revision) return null;
      if (needScope && x.scope !== "v30-approval") return null;
      if (String(x.empid) !== String(approval.ApproverEmpId)) return null;
      return { userid: x.userid, empid: String(x.empid), name: x.name, email: x.email, access: { apps: {} } };
    } catch { return null; }
  };
  return check(req.cookies?.[COOKIE], false) || check(req.cookies?.[APPR_COOKIE], true);
}

async function publicView(a, who) {
  const r0 = await svc.loadRequest(a.RequestId);
  const base = {
    requestNo: r0.RequestNo, appName: r0.AppName, envName: r0.EnvName, versionLabel: r0.VersionLabel,
    status: r0.Status, level: a.ApprovalLevel, totalLevels: r0.TotalLevels,
    tokenExpired: !a.TokenExpiresAt || new Date(a.TokenExpiresAt) <= new Date(),
    decided: a.Decision || null, approverHint: maskEmail(a.ApproverEmail),
  };
  if (!who) return { ...base, needLogin: true };
  const detail = await db.rows(
    `SELECT ApprovalLevel, ApproverEmail, ApproverDesg, Decision, DecisionAt, DecisionComment, DecidedByName
       FROM dbo.tbl_ReleaseApproval WHERE RequestId = @r ORDER BY ApprovalLevel, ApprovalId`, { r: a.RequestId });
  const docs = await db.rows(
    `SELECT DocId, DocType, Stage, OriginalName, SizeBytes, Sha256, UploadedName, UploadedAt
       FROM dbo.tbl_ReleaseDocument WHERE RequestId = @r AND IsDeleted = 0 ORDER BY DocId`, { r: a.RequestId });
  return {
    ...base, needLogin: false, me: { empid: who.empid, name: who.name },
    canDecide: r0.Status === "Pending" && !a.Decision && r0.CurrentLevel === a.ApprovalLevel && !base.tokenExpired,
    request: {
      RequestNo: r0.RequestNo, Title: r0.Title, AppName: r0.AppName, AppCode: r0.AppCode, EnvName: r0.EnvName, Components: r0.Components,
      Branch: r0.Branch, CommitHash: r0.CommitHash, VersionLabel: r0.VersionLabel, RiskLevel: r0.RiskLevel, PlannedAt: r0.PlannedAt,
      ChangeSummary: r0.ChangeSummary, TestSummary: r0.TestSummary, RollbackPlan: r0.RollbackPlan,
      RequestedName: r0.RequestedName, RequestedBy: r0.RequestedBy, SubmittedAt: r0.SubmittedAt, CurrentLevel: r0.CurrentLevel,
      TargetServerName: r0.TargetServerName,
    },
    approvals: detail, documents: docs, docTypes: DOC_TYPES,
  };
}

p.get("/approval/:token", wrap(async (req, res) => {
  const a = await svc.approvalByToken(req.params.token);
  res.setHeader("Cache-Control", "no-store");
  res.json(await publicView(a, identityFor(req, a)));
}));

p.post("/approval/:token/login", wrap(async (req, res) => {
  const a = await svc.approvalByToken(req.params.token);
  const key = `${clientIp(req)}|${a.ApprovalId}`;
  const at = attempts.get(key);
  if (at && at.until > Date.now()) return res.status(429).json({ error: "Too many attempts - try again in a few minutes" });
  const username = String(req.body?.username || "").trim().replace(/^.*\\/, "");
  const password = String(req.body?.password || "");
  if (!username || !password) return res.status(400).json({ error: "Enter your username and password" });
  let user;
  try { user = await authenticate(username, password, req.body?.otp); }
  catch (e) { return res.status(503).json({ error: e.message }); }
  if (!user) {
    const n = (at?.n || 0) + 1;
    attempts.set(key, { n, until: n >= 5 ? Date.now() + 5 * 60 * 1000 : 0 });
    await audit(req, "V30_APPROVER_LOGIN_FAILED", { outcome: "Denied", user: { userid: username }, details: { approvalId: a.ApprovalId } });
    return res.status(401).json({ error: "Invalid user name or password" });
  }
  attempts.delete(key);
  user.empid = empIdFromUser(user);
  if (String(user.empid) !== String(a.ApproverEmpId)) {
    await audit(req, "V30_APPROVER_LOGIN_MISMATCH", { outcome: "Denied", user, details: { approvalId: a.ApprovalId } });
    return res.status(403).json({ error: "This approval link belongs to another approver. Sign in with the account it was sent to." });
  }
  const tok = jwt.sign({ scope: "v30-approval", revision: user.revision, userid: user.userid, empid: user.empid, name: user.name, email: user.email }, config.secret, { expiresIn: "2h" });
  res.cookie(APPR_COOKIE, tok, { httpOnly: true, sameSite: "lax", secure: config.cookieSecure, maxAge: 2 * 3600 * 1000 });
  await audit(req, "V30_APPROVER_LOGIN", { user, details: { approvalId: a.ApprovalId } });
  res.json(await publicView(a, { ...user, empid: String(user.empid) }));
}));

p.post("/approval/:token/decide", wrap(async (req, res) => {
  const a = await svc.approvalByToken(req.params.token);
  const who = identityFor(req, a);
  if (!who) return res.status(401).json({ error: "Sign in first" });
  if (a.Decision) return res.status(409).json({ error: `You already ${a.Decision.toLowerCase()} this request` });
  if (!a.TokenExpiresAt || new Date(a.TokenExpiresAt) <= new Date()) {
    return res.status(410).json({ error: "This link has expired. Ask the requester to re-send it, or approve from the Deploy Console (Approvals)." });
  }
  const out = await svc.decide({
    requestId: a.RequestId, approvalId: a.ApprovalId, user: who, decision: req.body?.decision, comment: req.body?.comment,
    via: "token", ip: clientIp(req), req,
  });
  res.json(out);
}));

p.get("/approval/:token/documents/:docId", wrap(async (req, res) => {
  const a = await svc.approvalByToken(req.params.token);
  const who = identityFor(req, a);
  if (!who) return res.status(401).json({ error: "Sign in first" });
  const d = await db.one(`SELECT * FROM dbo.tbl_ReleaseDocument WHERE DocId = @d AND RequestId = @r AND IsDeleted = 0`, { d: Number(req.params.docId), r: a.RequestId });
  if (!d) return res.status(404).json({ error: "Document not found" });
  await audit(req, "V30_DOC_VIEW", { user: who, entityType: "ReleaseDocument", entityId: d.DocId, details: { via: "token" } });
  await sendDocument(res, d, { download: req.query.download === "1" });
}));

p.post("/approval/:token/logout", (req, res) => { res.clearCookie(APPR_COOKIE); res.json({ ok: true }); });

/* ================================================================== helpers */
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }
function iso(d) { if (!d) return ""; const x = new Date(d); return Number.isNaN(x.getTime()) ? "" : x.toISOString().replace("T", " ").slice(0, 19); }
function maskEmail(e) {
  if (!e) return null;
  const [u, d] = String(e).split("@");
  return `${u.slice(0, 2)}${"•".repeat(Math.max(1, u.length - 2))}@${d || ""}`;
}

export default releaseRouter;
