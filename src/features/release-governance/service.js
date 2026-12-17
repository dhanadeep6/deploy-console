/* Deploy Console v3.0 - release governance service
 *
 * Production push flow:
 *   Draft (attach evidence) -> Pending (approvers from ApprovalDirectory, level by level, e-mailed token links)
 *   -> Approved (valid for V30ApprovalValidHours) -> Deploying (normal DEPLOY job, blue/green)
 *   -> Deployed | Failed (retry allowed while the approval is valid)
 *   Other end states: Rejected, Cancelled, Expired.
 *
 * Enforcement: a guard inside createJob() (jobs.service.js, patched by apply-v30) blocks every
 * DEPLOY* job to a production environment unless it was started from an approved request
 * (one-time in-memory grant). It only acts when V30ApprovalEnforce = 1.
 */
import crypto from "node:crypto";
import os from "node:os";
import { db } from "../../database/connection.js";
import { config } from "../../config.js";
import { audit } from "../../services/audit.service.js";
import { canAdminApp, canViewApp, visibleAppCodes } from "../../services/access.service.js";
import { createJob } from "../../services/jobs.service.js";
import * as jobsService from "../../services/jobs.service.js";
import { getV30Settings, num, on, DOC_TYPES } from "./settings.js";
import { resolveApprovers, nameFromEmail } from "./approvers.js";
import { sendMail, templates } from "./mailer.js";
import { checkUpload, storeDocument } from "./documents.js";

/* ------------------------------------------------------------------ helpers */
export const httpError = (status, message) => { const e = new Error(message); e.status = status; return e; };
const empOf = (u) => String(u?.empid || u?.userid || "");
const nameOf = (u) => u?.name || u?.userid || empOf(u);
export const hashToken = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const newToken = () => crypto.randomBytes(24).toString("base64url");
const BRANCH_RE = /^[A-Za-z0-9._\/-]{1,150}$/;
const COMMIT_RE = /^[0-9a-fA-F]{7,40}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+\-]{0,59}$/;
const SYNC_MODES = ["pull", "reset", "none"];
const RISK = ["Low", "Medium", "High"];

export async function publicBaseUrl() {
  const s = await getV30Settings();
  if (s.V30PublicUrl) return s.V30PublicUrl;
  return `http://${os.hostname()}:${config.port}/`;
}
export const approvalLink = (base, token) => `${base}#/v30/approve/${token}`;
export const requestLink = (base, id) => `${base}#/v30/requests/${id}`;

async function event(requestId, user, type, details) {
  try {
    await db.query(
      `INSERT INTO dbo.tbl_ReleaseEvent (RequestId, Actor, ActorName, EventType, Details) VALUES (@r, @a, @n, @t, @d)`,
      { r: requestId, a: user ? empOf(user) : "system", n: user ? nameOf(user) : "System", t: type, d: details ? String(details).slice(0, 2000) : null }
    );
  } catch (e) { console.error("[v30] event write failed:", e.message); }
}

const REQUEST_SELECT = `
  SELECT r.*, a.AppCode, a.DisplayName AS AppName, e.EnvName, e.IsProduction,
         e.SourceServerId AS EnvSourceServerId, e.TargetServerId AS EnvTargetServerId,
         ss.ServerName AS SourceServerName, ts.ServerName AS TargetServerName
    FROM dbo.tbl_ReleaseRequest r
    JOIN dbo.tbl_App a ON a.AppId = r.AppId
    JOIN dbo.tbl_AppEnvironment e ON e.EnvId = r.EnvId
    LEFT JOIN dbo.tbl_Server ss ON ss.ServerId = COALESCE(r.SourceServerId, e.SourceServerId)
    LEFT JOIN dbo.tbl_Server ts ON ts.ServerId = COALESCE(r.TargetServerId, e.TargetServerId)`;

export async function loadRequest(id) {
  const r = await db.one(`${REQUEST_SELECT} WHERE r.RequestId = @id`, { id: Number(id) });
  if (!r) throw httpError(404, "Release request not found");
  return r;
}

async function loadApprovals(id) {
  return db.rows(
    `SELECT ApprovalId, RequestId, ApprovalLevel, ApproverEmpId, ApproverEmail, ApproverDesg, ApproverDept, Category,
            TokenExpiresAt, NotifiedAt, Decision, DecisionAt, DecisionComment, DecisionVia, DecidedByName
       FROM dbo.tbl_ReleaseApproval WHERE RequestId = @id ORDER BY ApprovalLevel, ApprovalId`, { id: Number(id) });
}
async function loadDocuments(id) {
  return db.rows(
    `SELECT DocId, RequestId, DocType, Stage, OriginalName, SizeBytes, ContentType, Sha256, Notes, UploadedBy, UploadedName, UploadedAt
       FROM dbo.tbl_ReleaseDocument WHERE RequestId = @id AND IsDeleted = 0 ORDER BY DocId`, { id: Number(id) });
}
async function loadEvents(id) {
  return db.rows(`SELECT EventId, EventTime, Actor, ActorName, EventType, Details FROM dbo.tbl_ReleaseEvent WHERE RequestId = @id ORDER BY EventId`, { id: Number(id) });
}

function isApproverOf(approvals, user) {
  const me = empOf(user);
  return approvals.some((a) => a.ApproverEmpId === me);
}

/** Full detail + what the signed-in user may do */
export async function requestDetail(id, user) {
  const r = await loadRequest(id);
  const [approvals, documents, events] = await Promise.all([loadApprovals(id), loadDocuments(id), loadEvents(id)]);
  const access = user.access || {};
  const admin = canAdminApp(access, r.AppCode);
  if (!canViewApp(access, r.AppCode) && !isApproverOf(approvals, user)) throw httpError(403, "No access to this release request");
  const s = await getV30Settings();
  const me = empOf(user);
  const myTurn = r.Status === "Pending" && approvals.some((a) => a.ApprovalLevel === r.CurrentLevel && !a.Decision && a.ApproverEmpId === me)
    && (on(s, "V30AllowSelfApproval") || me !== String(r.RequestedBy));
  const valid = r.ApprovedUntil && new Date(r.ApprovedUntil) > new Date();
  return {
    request: r, approvals, documents, events, docTypes: DOC_TYPES,
    can: {
      edit: admin && r.Status === "Draft",
      submit: admin && r.Status === "Draft",
      addDocs: admin && ["Draft", "Pending"].includes(r.Status),
      addPostDocs: admin && ["Deploying", "Deployed", "Failed"].includes(r.Status),
      removeDocs: admin && r.Status === "Draft",
      cancel: admin && ["Draft", "Pending", "Approved", "Failed"].includes(r.Status),
      remind: (admin || me === String(r.RequestedBy)) && r.Status === "Pending",
      deploy: admin && ["Approved", "Failed"].includes(r.Status) && !!valid,
      decide: myTurn,
      clone: admin && ["Rejected", "Cancelled", "Expired", "Failed", "Deployed"].includes(r.Status),
    },
    settings: {
      minDocs: num(s, "V30MinEvidenceDocs"),
      requiredDocTypes: String(s.V30RequiredDocTypes || "").split(",").map((x) => x.trim()).filter(Boolean),
      maxDocMB: num(s, "V30MaxDocMB"),
      requireCommit: on(s, "V30RequireCommit"),
      enforce: on(s, "V30ApprovalEnforce"),
    },
  };
}

/* ------------------------------------------------------------------ create / update */
async function validateBody(b, user, { existing } = {}) {
  const appId = Number(b.appId ?? existing?.AppId);
  const app = await db.one(`SELECT * FROM dbo.tbl_App WHERE AppId = @id`, { id: appId });
  if (!app || !app.IsActive) throw httpError(404, "Application not found or inactive");
  if (!canAdminApp(user.access, app.AppCode)) throw httpError(403, `Admin access to '${app.AppCode}' is required to raise a production request`);
  const envId = Number(b.envId ?? existing?.EnvId);
  const env = await db.one(`SELECT * FROM dbo.tbl_AppEnvironment WHERE EnvId = @e AND AppId = @a AND IsActive = 1`, { e: envId, a: appId });
  if (!env) throw httpError(404, "Environment not found");
  if (!env.IsProduction) throw httpError(400, "Release requests are only for production environments - other environments deploy directly");
  const ids = (b.componentIds ?? String(existing?.ComponentIds || "").split(",")).map(Number).filter(Boolean);
  if (!ids.length) throw httpError(400, "Select at least one component");
  const comps = await db.rows(
    `SELECT c.ComponentId, c.ComponentCode, t.TargetId
       FROM dbo.tbl_AppComponent c
       LEFT JOIN dbo.tbl_ComponentTarget t ON t.ComponentId = c.ComponentId AND t.EnvId = @e AND t.IsActive = 1
      WHERE c.AppId = @a AND c.IsActive = 1 AND c.ComponentId IN (SELECT value FROM STRING_SPLIT(@ids, ','))`,
    { a: appId, e: envId, ids: ids.join(",") });
  if (comps.length !== new Set(ids).size) throw httpError(400, "Invalid component selection");
  const noTarget = comps.filter((c) => !c.TargetId).map((c) => c.ComponentCode);
  if (noTarget.length) throw httpError(400, `No ${env.EnvName} deploy target configured for: ${noTarget.join(", ")}`);

  const s = await getV30Settings();
  const branch = String(b.branch ?? existing?.Branch ?? env.Branch).trim();
  if (!BRANCH_RE.test(branch)) throw httpError(400, "Invalid branch name");
  const commit = String(b.commit ?? existing?.CommitHash ?? "").trim();
  if (commit && !COMMIT_RE.test(commit)) throw httpError(400, "Commit must be a git hash (7-40 hex characters)");
  if (!commit && on(s, "V30RequireCommit")) throw httpError(400, "A commit hash is required for production requests (Approval settings)");
  const versionLabel = String(b.versionLabel ?? existing?.VersionLabel ?? "").trim();
  if (!VERSION_RE.test(versionLabel)) throw httpError(400, "Version is required, e.g. v1.4.2 (letters, numbers, . _ + -)");
  const title = String(b.title ?? existing?.Title ?? "").trim();
  if (title.length < 3 || title.length > 200) throw httpError(400, "Title is required (3-200 characters)");
  const changeSummary = String(b.changeSummary ?? existing?.ChangeSummary ?? "").trim();
  if (changeSummary.length < 10) throw httpError(400, "Describe what changes in this release (at least 10 characters)");
  const testSummary = String(b.testSummary ?? existing?.TestSummary ?? "").trim();
  if (testSummary.length < 10) throw httpError(400, "Describe how it was tested and the result (at least 10 characters)");
  const rollbackPlan = String(b.rollbackPlan ?? existing?.RollbackPlan ?? "").trim() || null;
  const riskLevel = RISK.includes(b.riskLevel ?? existing?.RiskLevel) ? (b.riskLevel ?? existing?.RiskLevel) : "Low";
  if (riskLevel === "High" && !rollbackPlan) throw httpError(400, "High-risk releases need a rollback plan");
  let plannedAt = b.plannedAt === undefined ? existing?.PlannedAt ?? null : b.plannedAt;
  if (plannedAt) { const d = new Date(plannedAt); if (Number.isNaN(d.getTime())) throw httpError(400, "Planned date is invalid"); plannedAt = d; } else plannedAt = null;
  const srvCheck = async (v) => {
    const n = Number(v) || null;
    if (!n) return null;
    const sv = await db.one(`SELECT ServerId FROM dbo.tbl_Server WHERE ServerId = @id AND IsActive = 1`, { id: n });
    if (!sv) throw httpError(400, "Selected server is not active");
    return n;
  };
  const sourceServerId = await srvCheck(b.sourceServerId ?? existing?.SourceServerId);
  const targetServerId = await srvCheck(b.targetServerId ?? existing?.TargetServerId);
  const syncMode = SYNC_MODES.includes(b.syncMode ?? existing?.SyncMode) ? (b.syncMode ?? existing?.SyncMode) : "pull";
  const skipBuild = b.skipBuild === undefined ? !!existing?.SkipBuild : !!b.skipBuild;
  const ordered = comps.sort((x, y) => x.ComponentId - y.ComponentId);
  return {
    app, env,
    row: {
      AppId: appId, EnvId: envId, ComponentIds: ordered.map((c) => c.ComponentId).join(","),
      Components: ordered.map((c) => c.ComponentCode).join(","), Branch: branch, CommitHash: commit || null,
      VersionLabel: versionLabel, Title: title, ChangeSummary: changeSummary, TestSummary: testSummary,
      RollbackPlan: rollbackPlan, RiskLevel: riskLevel, PlannedAt: plannedAt, SourceServerId: sourceServerId,
      TargetServerId: targetServerId, SyncMode: syncMode, SkipBuild: skipBuild,
    },
  };
}

export async function createRequest(b, user, req) {
  const { app, row } = await validateBody(b, user);
  const cols = Object.keys(row);
  const params = { ...row, by: empOf(user), byName: nameOf(user), byEmail: user.email || null };
  const ins = await db.one(
    `INSERT INTO dbo.tbl_ReleaseRequest (${cols.join(", ")}, RequestedBy, RequestedName, RequestedEmail)
     OUTPUT INSERTED.RequestId VALUES (${cols.map((c) => "@" + c).join(", ")}, @by, @byName, @byEmail)`, params);
  const id = Number(ins.RequestId);
  const no = `PRR-${new Date().getFullYear()}-${String(id).padStart(5, "0")}`;
  await db.query(`UPDATE dbo.tbl_ReleaseRequest SET RequestNo = @no WHERE RequestId = @id`, { no, id });
  await event(id, user, "CREATED", `${no} created for ${app.AppCode} ${row.VersionLabel} (${row.Components})`);
  await audit(req, "V30_REQUEST_CREATE", { entityType: "ReleaseRequest", entityId: id, appCode: app.AppCode, details: { no, ...row, ChangeSummary: undefined, TestSummary: undefined } });
  return { RequestId: id, RequestNo: no };
}

export async function updateRequest(id, b, user, req) {
  const r = await loadRequest(id);
  if (r.Status !== "Draft") throw httpError(409, "Only draft requests can be edited");
  const { row } = await validateBody({ ...b, appId: r.AppId, envId: r.EnvId }, user, { existing: r });
  const cols = Object.keys(row).filter((c) => !["AppId", "EnvId"].includes(c));
  await db.query(
    `UPDATE dbo.tbl_ReleaseRequest SET ${cols.map((c) => `${c} = @${c}`).join(", ")}, UpdatedAt = SYSDATETIME()
      WHERE RequestId = @__id AND Status = N'Draft'`, { ...Object.fromEntries(cols.map((c) => [c, row[c]])), __id: r.RequestId });
  await event(r.RequestId, user, "UPDATED", "Request details updated");
  await audit(req, "V30_REQUEST_UPDATE", { entityType: "ReleaseRequest", entityId: r.RequestId, appCode: r.AppCode });
  return { ok: true };
}

/* ------------------------------------------------------------------ documents */
export async function addDocument(id, { name, docType, stage, notes }, buf, user, req) {
  const r = await loadRequest(id);
  if (!canAdminApp(user.access, r.AppCode)) throw httpError(403, `Admin access to '${r.AppCode}' required`);
  const st = stage === "post" ? "post" : "pre";
  if (st === "pre" && !["Draft", "Pending"].includes(r.Status)) throw httpError(409, "Evidence can only be added while the request is Draft or Pending. After deployment you can add post-deployment documents.");
  if (st === "post" && !["Deploying", "Deployed", "Failed"].includes(r.Status)) throw httpError(409, "Post-deployment documents can be added once deployment has started");
  if (!DOC_TYPES[docType]) throw httpError(400, "Choose a document type");
  const s = await getV30Settings();
  const { mime } = checkUpload(name, buf, num(s, "V30MaxDocMB"));
  const { rel, sha256 } = await storeDocument(r.RequestNo, name, buf);
  const row = await db.one(
    `INSERT INTO dbo.tbl_ReleaseDocument (RequestId, DocType, Stage, OriginalName, StoredPath, SizeBytes, ContentType, Sha256, Notes, UploadedBy, UploadedName)
     OUTPUT INSERTED.DocId VALUES (@r, @t, @st, @n, @p, @sz, @ct, @sha, @notes, @by, @byName)`,
    { r: r.RequestId, t: docType, st, n: String(name).slice(0, 260), p: rel, sz: buf.length, ct: mime, sha: sha256,
      notes: notes ? String(notes).slice(0, 500) : null, by: empOf(user), byName: nameOf(user) });
  await event(r.RequestId, user, "DOC_ADDED", `${DOC_TYPES[docType]}: ${name} (${Math.ceil(buf.length / 1024)} KB, sha256 ${sha256.slice(0, 12)}…)`);
  await audit(req, "V30_DOC_UPLOAD", { entityType: "ReleaseDocument", entityId: row.DocId, appCode: r.AppCode, details: { request: r.RequestNo, name, docType, stage: st, sha256 } });
  return { DocId: Number(row.DocId), sha256 };
}

export async function removeDocument(id, docId, user, req) {
  const r = await loadRequest(id);
  if (!canAdminApp(user.access, r.AppCode)) throw httpError(403, `Admin access to '${r.AppCode}' required`);
  if (r.Status !== "Draft") throw httpError(409, "Evidence is locked once the request is submitted");
  const d = await db.one(`SELECT DocId, OriginalName FROM dbo.tbl_ReleaseDocument WHERE DocId = @d AND RequestId = @r AND IsDeleted = 0`, { d: Number(docId), r: r.RequestId });
  if (!d) throw httpError(404, "Document not found");
  await db.query(`UPDATE dbo.tbl_ReleaseDocument SET IsDeleted = 1, DeletedBy = @by, DeletedAt = SYSDATETIME() WHERE DocId = @d`, { d: d.DocId, by: empOf(user) });
  await event(r.RequestId, user, "DOC_REMOVED", d.OriginalName);
  await audit(req, "V30_DOC_DELETE", { entityType: "ReleaseDocument", entityId: d.DocId, appCode: r.AppCode });
  return { ok: true };
}

export async function getDocumentForUser(id, docId, user) {
  const r = await loadRequest(id);
  const approvals = await loadApprovals(id);
  if (!canViewApp(user.access || {}, r.AppCode) && !isApproverOf(approvals, user)) throw httpError(403, "No access to this document");
  const d = await db.one(`SELECT * FROM dbo.tbl_ReleaseDocument WHERE DocId = @d AND RequestId = @r AND IsDeleted = 0`, { d: Number(docId), r: r.RequestId });
  if (!d) throw httpError(404, "Document not found");
  return d;
}

/* ------------------------------------------------------------------ submit + notify */
export async function submitRequest(id, user, req) {
  const r = await loadRequest(id);
  if (!canAdminApp(user.access, r.AppCode)) throw httpError(403, `Admin access to '${r.AppCode}' required`);
  if (r.Status !== "Draft") throw httpError(409, `Request is already ${r.Status}`);
  const s = await getV30Settings();
  const docs = (await loadDocuments(id)).filter((d) => d.Stage === "pre");
  const min = num(s, "V30MinEvidenceDocs");
  if (docs.length < min) throw httpError(400, `Attach at least ${min} evidence document${min === 1 ? "" : "s"} (test results, UAT sign-off …) before submitting`);
  const required = String(s.V30RequiredDocTypes || "").split(",").map((x) => x.trim()).filter(Boolean);
  const missing = required.filter((t) => !docs.some((d) => d.DocType === t));
  if (missing.length) throw httpError(400, `Missing required evidence: ${missing.map((t) => DOC_TYPES[t] || t).join(", ")}`);
  if (!r.CommitHash && on(s, "V30RequireCommit")) throw httpError(400, "A commit hash is required (Approval settings)");

  let resolved;
  try { resolved = await resolveApprovers(s, r.AppCode, r.RequestedBy); }
  catch (e) { throw httpError(502, `Could not read approvers from ${s.V30ApproverDb}.dbo.tbl_DefaultUsers: ${e.message}`); }
  const { levels, source, removedRequester, emptyLevels } = resolved;
  if (removedRequester && emptyLevels.length) {
    throw httpError(400, `You are the only approver at one approval level (sno ${emptyLevels.join(", ")}) for '${source}'. Someone else must be added to tbl_DefaultUsers, or another admin must raise the request.`);
  }
  if (!levels.length) {
    throw httpError(400, `No active approvers found in ${s.V30ApproverDb}.dbo.tbl_DefaultUsers for appn '${s.V30ApproverAppn}' or '${s.V30ApproverAppn}:${r.AppCode}'${s.V30ApproverCategory ? `, Catgry '${s.V30ApproverCategory}'` : ""}${s.V30ApproverType ? `, type '${s.V30ApproverType}'` : ""}. Ask a global admin to check Approval settings.`);
  }
  const mode = s.V30ApprovalMode === "all" && String(s.V30SingleApprover ?? "1") !== "1" ? "all" : "any"; // fleet-V30.1 mode
  await db.tx(async (q) => {
    const upd = await q(
      `UPDATE dbo.tbl_ReleaseRequest SET Status = N'Pending', CurrentLevel = 1, TotalLevels = @tl, ApprovalMode = @m,
              SubmittedAt = SYSDATETIME(), UpdatedAt = SYSDATETIME()
        WHERE RequestId = @id AND Status = N'Draft'`, { tl: levels.length, m: mode, id: r.RequestId });
    if (!upd.rowsAffected?.[0]) throw httpError(409, "Request was changed by someone else - reload");
    for (const lv of levels) {
      for (const a of lv.approvers) {
        await q(
          `INSERT INTO dbo.tbl_ReleaseApproval (RequestId, ApprovalLevel, ApproverEmpId, ApproverEmail, ApproverDesg, ApproverDept, Category, SourceRowId)
           VALUES (@r, @l, @emp, @mail, @desg, @dept, @cat, @row)`,
          { r: r.RequestId, l: lv.level, emp: a.empid, mail: a.email, desg: a.desg, dept: a.dept, cat: a.category, row: a.rowId });
      }
    }
  });
  const summary = levels.map((l) => `L${l.level}: ${l.approvers.map((a) => a.email || a.empid).join(" / ")}`).join(" → ");
  await event(r.RequestId, user, "SUBMITTED", `Approvers from '${source}' (${mode === "all" ? "all approvers per level" : "one approver per level"}): ${summary}`);
  await audit(req, "V30_REQUEST_SUBMIT", { entityType: "ReleaseRequest", entityId: r.RequestId, appCode: r.AppCode, details: { source, mode, levels: levels.length } });
  const notified = await notifyLevel(r.RequestId, 1, user);
  const fresh = await loadRequest(r.RequestId);
  if (fresh.RequestedEmail) {
    const t = templates.submitted(fresh, { approvers: levels[0].approvers.map((a) => nameFromEmail(a.email) || a.empid).join(", ") });
    const m = await sendMail(s, { to: fresh.RequestedEmail, ...t });
    if (m.error) await event(r.RequestId, null, "MAIL_ERROR", `Requester e-mail: ${m.error}`);
  }
  return { ok: true, levels: levels.length, notified };
}

/** Issue fresh tokens to the undecided approvers of a level and e-mail them. Returns count e-mailed. */
async function notifyLevel(requestId, level, actor) {
  const s = await getV30Settings();
  const r = await loadRequest(requestId);
  const rows = await db.rows(
    `SELECT ApprovalId, ApproverEmpId, ApproverEmail FROM dbo.tbl_ReleaseApproval
      WHERE RequestId = @r AND ApprovalLevel = @l AND Decision IS NULL`, { r: requestId, l: level });
  const docCount = (await loadDocuments(requestId)).length;
  const base = await publicBaseUrl();
  const hours = num(s, "V30TokenHours");
  let mailed = 0;
  const problems = [];
  for (const a of rows) {
    const token = newToken();
    const expires = new Date(Date.now() + hours * 3600 * 1000);
    await db.query(
      `UPDATE dbo.tbl_ReleaseApproval SET TokenHash = @h, TokenExpiresAt = @x, NotifiedAt = SYSDATETIME() WHERE ApprovalId = @id`,
      { h: hashToken(token), x: expires, id: a.ApprovalId });
    if (!a.ApproverEmail) { problems.push(`${a.ApproverEmpId}: no e-mail in tbl_DefaultUsers`); continue; }
    const t = templates.approvalNeeded(r, { link: approvalLink(base, token), level, totalLevels: r.TotalLevels, expiresAt: expires, docCount });
    const m = await sendMail(s, { to: a.ApproverEmail, ...t });
    if (m.sent.length) mailed++;
    else problems.push(`${a.ApproverEmail}: ${m.error || (m.mode === "off" ? "mail is off" : "not sent")}`);
  }
  await event(requestId, actor || null, "NOTIFIED", `Level ${level}: ${mailed} of ${rows.length} approver(s) e-mailed${problems.length ? " · " + problems.join("; ") : ""}`);
  return mailed;
}

export async function remind(id, user, req) {
  const r = await loadRequest(id);
  if (r.Status !== "Pending") throw httpError(409, "Only pending requests can be re-sent");
  if (!canAdminApp(user.access, r.AppCode) && empOf(user) !== String(r.RequestedBy)) throw httpError(403, "Only the requester or an app admin can re-send");
  const n = await notifyLevel(r.RequestId, r.CurrentLevel, user);
  await audit(req, "V30_REMIND", { entityType: "ReleaseRequest", entityId: r.RequestId, appCode: r.AppCode, details: { level: r.CurrentLevel, mailed: n } });
  return { mailed: n };
}

/* ------------------------------------------------------------------ decisions */
/**
 * decision: "Approved" | "Rejected". via: "console" | "token". approvalId restricts to one row (token flow).
 */
export async function decide({ requestId, user, decision, comment, via, ip, approvalId, req }) {
  if (!["Approved", "Rejected"].includes(decision)) throw httpError(400, "Decision must be Approved or Rejected");
  comment = String(comment || "").trim().slice(0, 1000);
  if (decision === "Rejected" && comment.length < 3) throw httpError(400, "Give a reason when rejecting");
  const s = await getV30Settings();
  const r = await loadRequest(requestId);
  if (r.Status !== "Pending") throw httpError(409, `This request is ${r.Status} - no decision is needed`);
  const me = empOf(user);
  if (!on(s, "V30AllowSelfApproval") && me === String(r.RequestedBy)) throw httpError(403, "You cannot approve your own release request");
  const mine = await db.rows(
    `SELECT ApprovalId FROM dbo.tbl_ReleaseApproval
      WHERE RequestId = @r AND ApprovalLevel = @l AND Decision IS NULL AND ApproverEmpId = @me ${approvalId ? "AND ApprovalId = @aid" : ""}`,
    { r: r.RequestId, l: r.CurrentLevel, me, aid: approvalId ? Number(approvalId) : null });
  if (!mine.length) throw httpError(403, `You are not an approver for level ${r.CurrentLevel} of this request (or you already decided)`);
  const aId = mine[0].ApprovalId;
  const level = r.CurrentLevel;
  const mode = r.ApprovalMode === "all" ? "all" : "any";
  const validHours = num(s, "V30ApprovalValidHours");
  let outcome = "level";
  await db.tx(async (q) => {
    const u = await q(
      `UPDATE dbo.tbl_ReleaseApproval
          SET Decision = @d, DecisionAt = SYSDATETIME(), DecisionComment = @c, DecisionVia = @via, DecisionIp = @ip,
              DecidedByName = @n, TokenHash = NULL
        WHERE ApprovalId = @a AND Decision IS NULL
          AND EXISTS (SELECT 1 FROM dbo.tbl_ReleaseRequest WHERE RequestId = @r AND Status = N'Pending' AND CurrentLevel = @l)`,
      { d: decision, c: comment || null, via, ip: ip || null, n: nameOf(user), a: aId, r: r.RequestId, l: level });
    if (!u.rowsAffected?.[0]) throw httpError(409, "Someone else decided first - reload the request");
    if (decision === "Rejected") {
      await q(`UPDATE dbo.tbl_ReleaseRequest SET Status = N'Rejected', DecidedAt = SYSDATETIME(), UpdatedAt = SYSDATETIME() WHERE RequestId = @r`, { r: r.RequestId });
      await q(`UPDATE dbo.tbl_ReleaseApproval SET Decision = N'Skipped', DecisionAt = SYSDATETIME(), DecisionVia = N'system', DecisionComment = N'Request rejected', TokenHash = NULL
                WHERE RequestId = @r AND Decision IS NULL`, { r: r.RequestId });
      outcome = "rejected";
      return;
    }
    const left = await q(`SELECT COUNT(*) AS n FROM dbo.tbl_ReleaseApproval WHERE RequestId = @r AND ApprovalLevel = @l AND Decision IS NULL`, { r: r.RequestId, l: level });
    const levelDone = mode === "any" || Number(left.recordset[0].n) === 0;
    if (!levelDone) { outcome = "partial"; return; }
    if (mode === "any") {
      await q(`UPDATE dbo.tbl_ReleaseApproval SET Decision = N'Skipped', DecisionAt = SYSDATETIME(), DecisionVia = N'system',
                      DecisionComment = @c, TokenHash = NULL
                WHERE RequestId = @r AND ApprovalLevel = @l AND Decision IS NULL`,
        { r: r.RequestId, l: level, c: `Level approved by ${nameOf(user)}` });
    }
    if (level < Number(r.TotalLevels)) {
      await q(`UPDATE dbo.tbl_ReleaseRequest SET CurrentLevel = @n, UpdatedAt = SYSDATETIME() WHERE RequestId = @r`, { n: level + 1, r: r.RequestId });
      outcome = "next";
    } else {
      await q(`UPDATE dbo.tbl_ReleaseRequest SET Status = N'Approved', DecidedAt = SYSDATETIME(), UpdatedAt = SYSDATETIME(),
                      ApprovedUntil = DATEADD(HOUR, @h, SYSDATETIME()) WHERE RequestId = @r`, { h: validHours, r: r.RequestId });
      outcome = "approved";
    }
  });

  const who = nameOf(user);
  await event(r.RequestId, user, decision === "Approved" ? "APPROVED" : "REJECTED",
    `Level ${level} ${decision.toLowerCase()} by ${who} via ${via}${comment ? `: ${comment}` : ""}`);
  await audit(req || null, decision === "Approved" ? "V30_APPROVE" : "V30_REJECT",
    { entityType: "ReleaseRequest", entityId: r.RequestId, appCode: r.AppCode, user, details: { level, via, comment } });

  const base = await publicBaseUrl();
  const fresh = await loadRequest(r.RequestId);
  const requester = fresh.RequestedEmail ? [fresh.RequestedEmail] : [];
  if (outcome === "rejected") {
    await event(r.RequestId, null, "CLOSED", "Request rejected");
    if (requester.length) await sendMail(s, { to: requester, ...templates.rejected(fresh, { by: who, comment, link: requestLink(base, r.RequestId) }) });
  } else if (outcome === "next") {
    await event(r.RequestId, null, "LEVEL_COMPLETE", `Level ${level} of ${fresh.TotalLevels} complete`);
    await notifyLevel(r.RequestId, level + 1, null);
    if (requester.length) await sendMail(s, { to: requester, ...templates.levelApproved(fresh, { by: who, level, totalLevels: fresh.TotalLevels }) });
  } else if (outcome === "approved") {
    await event(r.RequestId, null, "FULLY_APPROVED", `All ${fresh.TotalLevels} level(s) approved. Deploy before ${new Date(fresh.ApprovedUntil).toLocaleString("en-IN")}`);
    if (requester.length) await sendMail(s, { to: requester, ...templates.approved(fresh, { validUntil: fresh.ApprovedUntil, link: requestLink(base, r.RequestId) }) });
    if (String(s.V30AutoDeploy ?? "1") === "1") { // fleet-V30.1 auto deploy
      try {
        const actor = { userid: String(fresh.RequestedBy), empid: String(fresh.RequestedBy), name: fresh.RequestedName || String(fresh.RequestedBy), email: fresh.RequestedEmail || null };
        var v30AutoJob = (await deployApproved(fresh, actor, "approved by " + who)).jobId;
      } catch (e) {
        console.error("[v30] auto deploy:", e.message);
        await event(r.RequestId, null, "AUTO_DEPLOY_FAILED", e.message + " - use Deploy to production on the request");
      }
    }
  }
  const v30After = typeof v30AutoJob !== "undefined" && v30AutoJob ? await loadRequest(r.RequestId) : fresh;
  return { outcome, status: v30After.Status, currentLevel: v30After.CurrentLevel, jobId: (typeof v30AutoJob !== "undefined" && v30AutoJob) || null };
}

export async function cancelRequest(id, user, note, req) {
  const r = await loadRequest(id);
  if (!canAdminApp(user.access, r.AppCode)) throw httpError(403, `Admin access to '${r.AppCode}' required`);
  if (!["Draft", "Pending", "Approved", "Failed"].includes(r.Status)) throw httpError(409, `A ${r.Status} request cannot be cancelled`);
  const u = await db.query(
    `UPDATE dbo.tbl_ReleaseRequest SET Status = N'Cancelled', ClosedNote = @n, UpdatedAt = SYSDATETIME()
      WHERE RequestId = @id AND Status IN (N'Draft', N'Pending', N'Approved', N'Failed')`, { id: r.RequestId, n: note ? String(note).slice(0, 1000) : null });
  if (!u.rowsAffected?.[0]) throw httpError(409, "Request changed - reload");
  await db.query(`UPDATE dbo.tbl_ReleaseApproval SET Decision = N'Skipped', DecisionAt = SYSDATETIME(), DecisionVia = N'system', DecisionComment = N'Request cancelled', TokenHash = NULL
                   WHERE RequestId = @id AND Decision IS NULL`, { id: r.RequestId });
  await event(r.RequestId, user, "CANCELLED", note || "Cancelled");
  await audit(req, "V30_REQUEST_CANCEL", { entityType: "ReleaseRequest", entityId: r.RequestId, appCode: r.AppCode });
  return { ok: true };
}

/* ------------------------------------------------------------------ deploy (hand-off to the normal DEPLOY job) */
const grants = new Map(); // nonce -> { requestId, appId, envId, exp }

export async function startDeploy(id, user, confirm, req) {
  const r = await loadRequest(id);
  if (!canAdminApp(user.access, r.AppCode)) throw httpError(403, `Admin access to '${r.AppCode}' required`);
  if (!["Approved", "Failed"].includes(r.Status)) throw httpError(409, `Request is ${r.Status} - only approved requests can be deployed`);
  if (!r.ApprovedUntil || new Date(r.ApprovedUntil) <= new Date()) {
    await db.query(`UPDATE dbo.tbl_ReleaseRequest SET Status = N'Expired', UpdatedAt = SYSDATETIME() WHERE RequestId = @id AND Status IN (N'Approved', N'Failed')`, { id: r.RequestId });
    await event(r.RequestId, null, "EXPIRED", "Approval window passed before deployment");
    throw httpError(409, "The approval has expired - clone the request and submit it again");
  }
  if (String(confirm || "") !== r.AppCode) throw httpError(400, `Production deploy: type the app code '${r.AppCode}' to confirm`);
  const ids = String(r.ComponentIds).split(",").map(Number).filter(Boolean);
  const comps = await db.rows(
    `SELECT c.ComponentId, c.ComponentCode FROM dbo.tbl_AppComponent c
       JOIN dbo.tbl_ComponentTarget t ON t.ComponentId = c.ComponentId AND t.EnvId = @e AND t.IsActive = 1
      WHERE c.AppId = @a AND c.IsActive = 1 AND c.ComponentId IN (SELECT value FROM STRING_SPLIT(@ids, ','))`,
    { a: r.AppId, e: r.EnvId, ids: ids.join(",") });
  if (comps.length !== ids.length) throw httpError(409, "A component or its production target was disabled since approval - clone the request");

  const prev = r.Status;
  const claim = await db.query(
    `UPDATE dbo.tbl_ReleaseRequest SET Status = N'Deploying', UpdatedAt = SYSDATETIME(), DeployAttempts = DeployAttempts + 1
      WHERE RequestId = @id AND Status IN (N'Approved', N'Failed') AND ApprovedUntil > SYSDATETIME()`, { id: r.RequestId });
  if (!claim.rowsAffected?.[0]) throw httpError(409, "Deployment already started by someone else - reload");

  const nonce = crypto.randomBytes(18).toString("hex");
  grants.set(nonce, { requestId: r.RequestId, appId: r.AppId, envId: r.EnvId, exp: Date.now() + 60000 });
  const sourceServerId = r.SourceServerId || r.EnvSourceServerId;
  const targetServerId = r.TargetServerId || r.EnvTargetServerId;
  const params = {
    appId: r.AppId, envId: r.EnvId, componentIds: ids, sourceServerId, targetServerId,
    branch: r.Branch, commit: r.CommitHash || "", syncMode: r.SyncMode || "pull", skipBuild: !!r.SkipBuild,
    v30Nonce: nonce, v30ReleaseRequestId: r.RequestId, v30RequestNo: r.RequestNo, v30Version: r.VersionLabel,
  };
  let jobId;
  try {
    jobId = await createJob({
      type: "DEPLOY",
      title: `Deploy ${r.AppName} [${comps.map((c) => c.ComponentCode).join(", ")}] → ${r.EnvName} · ${r.VersionLabel} · ${r.RequestNo}`,
      appId: r.AppId, envId: r.EnvId, sourceServerId, targetServerId, branch: r.Branch,
      components: comps.map((c) => c.ComponentCode).join(","), params, user,
    });
  } catch (e) {
    grants.delete(nonce);
    await db.query(`UPDATE dbo.tbl_ReleaseRequest SET Status = @p WHERE RequestId = @id AND Status = N'Deploying'`, { p: prev, id: r.RequestId });
    throw e;
  }
  await db.query(`UPDATE dbo.tbl_ReleaseRequest SET JobId = @j WHERE RequestId = @id`, { j: jobId, id: r.RequestId });
  await event(r.RequestId, user, "DEPLOY_STARTED", `Job #${jobId} started by ${nameOf(user)}`);
  await audit(req, "V30_DEPLOY_START", { entityType: "Job", entityId: jobId, appCode: r.AppCode, details: { request: r.RequestNo, version: r.VersionLabel } });
  return { jobId };
}

/** Installed into createJob() by apply-v30 (jobs.service.js). Throws 403 for unapproved production deploys. */
export async function productionDeployGuard({ type, appId, envId, params, user }) {
  if (!/^DEPLOY/i.test(String(type || ""))) return;
  const nonce = params?.v30Nonce;
  const g = nonce ? grants.get(nonce) : null;
  if (g) grants.delete(nonce);
  const s = await getV30Settings();
  if (!on(s, "V30ApprovalEnforce")) return;
  const eId = Number(envId ?? params?.envId);
  const env = eId ? await db.one(
    `SELECT e.IsProduction, e.EnvName, a.AppCode FROM dbo.tbl_AppEnvironment e JOIN dbo.tbl_App a ON a.AppId = e.AppId WHERE e.EnvId = @e`, { e: eId }) : null;
  if (!env) {
    // unknown environment: fail closed only if the params say production
    if (params?.isProduction) throw httpError(403, "Production deployments need an approved release request");
    return;
  }
  if (!env.IsProduction) return;
  const aId = Number(appId ?? params?.appId);
  if (g && g.exp > Date.now() && g.appId === aId && g.envId === eId) return;
  await audit(null, "V30_DIRECT_PROD_BLOCKED", {
    entityType: "Environment", entityId: eId, appCode: env.AppCode, outcome: "Denied", user,
    details: { type, env: env.EnvName, reason: "No approved release request" },
  });
  throw httpError(403,
    `Production deployment of '${env.AppCode}' needs an approved release request. Open "Release Requests", raise a request with the test evidence, and deploy it from there once it is approved.`);
}

export function guardStatus() {
  return { installed: typeof jobsService.addJobGuard === "function" && guardInstalled };
}
let guardInstalled = false;
if (typeof jobsService.addJobGuard === "function") {
  jobsService.addJobGuard(productionDeployGuard);
  guardInstalled = true;
} else {
  console.warn("[v30] jobs.service.js has no addJobGuard - production approval is NOT enforced. Run apply-v30.mjs --apply.");
}

/* ------------------------------------------------------------------ watcher: job results + expiry */
let watching = false;
async function watch() {
  if (watching) return;
  watching = true;
  try {
    const done = await db.rows(
      `SELECT r.RequestId, r.JobId, r.CommitHash, j.Status AS JobStatus, j.CommitHash AS JobCommit, j.ErrorMessage, j.RequestedName, j.RequestedBy
         FROM dbo.tbl_ReleaseRequest r
         LEFT JOIN dbo.tbl_Job j ON j.JobId = r.JobId
        WHERE r.Status = N'Deploying' AND r.JobId IS NOT NULL
          AND (j.JobId IS NULL OR j.Status IN (N'Succeeded', N'Failed', N'Cancelled', N'Interrupted'))`);
    if (done.length) {
      const s = await getV30Settings();
      for (const d of done) {
        const ok = d.JobStatus === "Succeeded";
        const mismatch = ok && d.CommitHash && d.JobCommit && !String(d.JobCommit).toLowerCase().startsWith(String(d.CommitHash).toLowerCase());
        const u = await db.query(
          `UPDATE dbo.tbl_ReleaseRequest
              SET Status = @st, DeployedAt = CASE WHEN @ok = 1 THEN SYSDATETIME() ELSE DeployedAt END,
                  DeployedBy = CASE WHEN @ok = 1 THEN @by ELSE DeployedBy END,
                  DeployedCommit = COALESCE(@jc, DeployedCommit), CommitMismatch = @mm, UpdatedAt = SYSDATETIME()
            WHERE RequestId = @r AND Status = N'Deploying' AND JobId = @j`,
          { st: ok ? "Deployed" : "Failed", ok: ok ? 1 : 0, by: d.RequestedBy || null, jc: d.JobCommit || null, mm: mismatch ? 1 : 0, r: d.RequestId, j: d.JobId });
        if (!u.rowsAffected?.[0]) continue;
        const r = await loadRequest(d.RequestId);
        if (ok) {
          await db.query(`UPDATE dbo.tbl_Release SET VersionLabel = @v, ReleaseRequestId = @r WHERE JobId = @j`, { v: r.VersionLabel, r: r.RequestId, j: d.JobId });
          await event(r.RequestId, null, "DEPLOYED", `Job #${d.JobId} succeeded · commit ${String(d.JobCommit || "").slice(0, 10)}${mismatch ? " · WARNING: differs from requested commit " + r.CommitHash : ""}`);
        } else {
          await event(r.RequestId, null, "DEPLOY_FAILED", `Job #${d.JobId} ${d.JobStatus || "missing"}${d.ErrorMessage ? ": " + d.ErrorMessage : ""}`);
        }
        const approvers = (await loadApprovals(r.RequestId)).filter((a) => a.Decision === "Approved" && a.ApproverEmail).map((a) => a.ApproverEmail);
        const to = [r.RequestedEmail, ...approvers].filter(Boolean);
        if (to.length) {
          const t = ok ? templates.deployed(r, { jobId: d.JobId, by: d.RequestedName || d.RequestedBy, mismatch })
                       : templates.deployFailed(r, { jobId: d.JobId, error: d.ErrorMessage || d.JobStatus });
          await sendMail(s, { to: ok ? to : [r.RequestedEmail].filter(Boolean), ...t });
        }
      }
    }
    const expired = await db.rows(
      `UPDATE dbo.tbl_ReleaseRequest SET Status = N'Expired', UpdatedAt = SYSDATETIME()
       OUTPUT INSERTED.RequestId
        WHERE Status IN (N'Approved', N'Failed') AND ApprovedUntil IS NOT NULL AND ApprovedUntil <= SYSDATETIME()`);
    for (const x of expired) await event(x.RequestId, null, "EXPIRED", "Approval window passed without a successful deployment");
    for (const [k, g] of grants) if (g.exp < Date.now()) grants.delete(k);
  } catch (e) {
    if (!/not (been )?initiali[sz]ed|Cannot read properties of undefined/i.test(e.message)) console.error("[v30] watcher:", e.message);
  } finally { watching = false; }
}
setInterval(watch, 15000).unref();

/* ------------------------------------------------------------------ token (e-mail link) flow */
export async function approvalByToken(token) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || ""))) throw httpError(404, "This approval link is not valid");
  const a = await db.one(
    `SELECT ApprovalId, RequestId, ApprovalLevel, ApproverEmpId, ApproverEmail, TokenExpiresAt, Decision
       FROM dbo.tbl_ReleaseApproval WHERE TokenHash = @h`, { h: hashToken(token) });
  if (!a) throw httpError(404, "This approval link is not valid any more. It is replaced when a reminder is sent and closed once a decision is made.");
  return a;
}

/* ------------------------------------------------------------------ lists + dashboards */
function visibility(user) {
  const codes = visibleAppCodes(user.access || { apps: {} });
  return { all: codes === null ? 1 : 0, codes: (codes || []).join(","), emp: empOf(user) };
}
const VIS_WHERE = `(@all = 1 OR LOWER(a.AppCode) IN (SELECT value FROM STRING_SPLIT(@codes, ','))
                    OR r.RequestId IN (SELECT RequestId FROM dbo.tbl_ReleaseApproval WHERE ApproverEmpId = @emp))`;

export async function listRequests(user, q = {}) {
  const size = Math.min(Math.max(Number(q.size) || 50, 1), 200);
  const page = Math.max(Number(q.page) || 1, 1);
  const search = q.q ? `%${String(q.q).trim().slice(0, 60).replace(/[%_[]/g, "[$&]")}%` : null;
  const params = {
    ...visibility(user), app: q.appId ? Number(q.appId) : null, status: q.status || null,
    from: q.from ? new Date(q.from) : null, to: q.to ? new Date(q.to) : null, q: search,
    mine: q.mine === "1" ? 1 : 0, off: (page - 1) * size, size,
  };
  const where = `${VIS_WHERE}
      AND (@app IS NULL OR r.AppId = @app) AND (@status IS NULL OR r.Status = @status)
      AND (@from IS NULL OR r.RequestedAt >= @from) AND (@to IS NULL OR r.RequestedAt < DATEADD(DAY, 1, @to))
      AND (@mine = 0 OR r.RequestedBy = @emp)
      AND (@q IS NULL OR r.RequestNo LIKE @q OR r.VersionLabel LIKE @q OR r.Title LIKE @q OR r.CommitHash LIKE @q OR r.Branch LIKE @q OR r.Components LIKE @q)`;
  const rows = await db.rows(
    `SELECT r.RequestId, r.RequestNo, r.AppId, a.AppCode, a.DisplayName AS AppName, e.EnvName, r.Components, r.Branch, r.CommitHash,
            r.DeployedCommit, r.CommitMismatch, r.VersionLabel, r.Title, r.RiskLevel, r.Status, r.CurrentLevel, r.TotalLevels,
            r.RequestedBy, r.RequestedName, r.RequestedAt, r.SubmittedAt, r.DecidedAt, r.ApprovedUntil, r.JobId, r.DeployedAt, r.PlannedAt,
            (SELECT COUNT(*) FROM dbo.tbl_ReleaseDocument d WHERE d.RequestId = r.RequestId AND d.IsDeleted = 0) AS DocCount
       FROM dbo.tbl_ReleaseRequest r
       JOIN dbo.tbl_App a ON a.AppId = r.AppId
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = r.EnvId
      WHERE ${where}
      ORDER BY r.RequestId DESC OFFSET @off ROWS FETCH NEXT @size ROWS ONLY`, params);
  const total = await db.one(
    `SELECT COUNT(*) AS n FROM dbo.tbl_ReleaseRequest r JOIN dbo.tbl_App a ON a.AppId = r.AppId WHERE ${where}`, params);
  if (q.withDetails && rows.length) {
    const ids = rows.map((x) => x.RequestId).join(",");
    const [docs, appr] = await Promise.all([
      db.rows(`SELECT DocId, RequestId, DocType, Stage, OriginalName, SizeBytes, Sha256, UploadedName, UploadedAt FROM dbo.tbl_ReleaseDocument
                WHERE IsDeleted = 0 AND RequestId IN (SELECT value FROM STRING_SPLIT(@ids, ',')) ORDER BY DocId`, { ids }),
      db.rows(`SELECT RequestId, ApprovalLevel, ApproverEmpId, ApproverEmail, Decision, DecisionAt, DecidedByName, DecisionComment
                 FROM dbo.tbl_ReleaseApproval WHERE RequestId IN (SELECT value FROM STRING_SPLIT(@ids, ',')) ORDER BY ApprovalLevel, ApprovalId`, { ids }),
    ]);
    for (const r of rows) {
      r.documents = docs.filter((d) => d.RequestId === r.RequestId);
      r.approvals = appr.filter((a) => a.RequestId === r.RequestId);
    }
  }
  return { rows, total: Number(total?.n || 0), page, size };
}

export async function registerOverview(user) {
  const v = visibility(user);
  const stats = await db.one(
    `SELECT SUM(CASE WHEN r.Status = N'Deployed' AND r.DeployedAt >= DATEADD(DAY, -30, SYSDATETIME()) THEN 1 ELSE 0 END) AS Deployed30,
            SUM(CASE WHEN r.Status = N'Pending' THEN 1 ELSE 0 END) AS Pending,
            SUM(CASE WHEN r.Status = N'Approved' THEN 1 ELSE 0 END) AS ReadyToDeploy,
            SUM(CASE WHEN r.Status IN (N'Rejected', N'Failed') AND r.RequestedAt >= DATEADD(DAY, -30, SYSDATETIME()) THEN 1 ELSE 0 END) AS RejectedFailed30,
            AVG(CASE WHEN r.DecidedAt IS NOT NULL AND r.SubmittedAt IS NOT NULL AND r.Status IN (N'Approved', N'Deploying', N'Deployed', N'Failed', N'Expired')
                     THEN CAST(DATEDIFF(MINUTE, r.SubmittedAt, r.DecidedAt) AS FLOAT) END) AS AvgApprovalMin
       FROM dbo.tbl_ReleaseRequest r JOIN dbo.tbl_App a ON a.AppId = r.AppId WHERE ${VIS_WHERE}`, v);
  const live = await db.rows(
    `SELECT a.AppId, a.AppCode, a.DisplayName AS AppName, e.EnvId, e.EnvName, c.ComponentId, c.ComponentCode, c.Kind, c.Runtime,
            t.TargetId, t.ActiveSlot, s.ServerName AS TargetServer,
            rl.ReleaseId, rl.Branch, rl.CommitHash, rl.Port, rl.DeployedAt, rl.DeployedBy, rl.Status AS ReleaseStatus, rl.VersionLabel,
            rl.ReleaseRequestId, rr.RequestNo, rr.Status AS RequestStatus, rr.CommitMismatch,
            (SELECT COUNT(*) FROM dbo.tbl_ReleaseDocument d WHERE d.RequestId = rr.RequestId AND d.IsDeleted = 0) AS DocCount
       FROM dbo.tbl_ComponentTarget t
       JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
       JOIN dbo.tbl_App a ON a.AppId = c.AppId
       LEFT JOIN dbo.tbl_Server s ON s.ServerId = e.TargetServerId
       LEFT JOIN dbo.tbl_Release rl ON rl.ReleaseId = t.ActiveReleaseId
       LEFT JOIN dbo.tbl_ReleaseRequest rr ON rr.RequestId = rl.ReleaseRequestId
      WHERE e.IsProduction = 1 AND e.IsActive = 1 AND t.IsActive = 1 AND c.IsActive = 1 AND a.IsActive = 1
        AND (@all = 1 OR LOWER(a.AppCode) IN (SELECT value FROM STRING_SPLIT(@codes, ',')))
      ORDER BY a.DisplayName, e.EnvName, c.Kind, c.ComponentCode`, v);
  return { stats: stats || {}, live };
}

export async function appLive(appId, user) {
  const app = await db.one(`SELECT AppId, AppCode, DisplayName FROM dbo.tbl_App WHERE AppId = @id`, { id: Number(appId) });
  if (!app) throw httpError(404, "Application not found");
  if (!canViewApp(user.access, app.AppCode)) throw httpError(403, "No access");
  const rows = await db.rows(
    `SELECT e.EnvId, e.EnvName, e.IsProduction, e.Branch AS EnvBranch, c.ComponentId, c.ComponentCode, c.Kind, c.Runtime, c.HostingMode,
            t.TargetId, t.ActiveSlot, s.ServerName AS TargetServer,
            rl.ReleaseId, rl.Branch, rl.CommitHash, rl.Port, rl.DeployedAt, rl.DeployedBy, rl.Status AS ReleaseStatus, rl.JobId,
            rl.VersionLabel, rl.ReleaseRequestId, rr.RequestNo
       FROM dbo.tbl_ComponentTarget t
       JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
       LEFT JOIN dbo.tbl_Server s ON s.ServerId = e.TargetServerId
       LEFT JOIN dbo.tbl_Release rl ON rl.ReleaseId = t.ActiveReleaseId
       LEFT JOIN dbo.tbl_ReleaseRequest rr ON rr.RequestId = rl.ReleaseRequestId
      WHERE c.AppId = @id AND t.IsActive = 1 AND c.IsActive = 1 AND e.IsActive = 1
      ORDER BY e.IsProduction DESC, e.EnvName, c.Kind, c.ComponentCode`, { id: app.AppId });
  const pending = await db.rows(
    `SELECT RequestId, RequestNo, VersionLabel, Status, CurrentLevel, TotalLevels FROM dbo.tbl_ReleaseRequest
      WHERE AppId = @id AND Status IN (N'Pending', N'Approved', N'Deploying') ORDER BY RequestId DESC`, { id: app.AppId });
  return { app, rows, open: pending, canAdmin: canAdminApp(user.access, app.AppCode) };
}

/** Form data: admin apps with a production environment */
export async function formApps(user) {
  const codes = visibleAppCodes(user.access);
  const apps = await db.rows(
    `SELECT a.AppId, a.AppCode, a.DisplayName FROM dbo.tbl_App a
      WHERE a.IsActive = 1 AND EXISTS (SELECT 1 FROM dbo.tbl_AppEnvironment e WHERE e.AppId = a.AppId AND e.IsActive = 1 AND e.IsProduction = 1)
        AND (@all = 1 OR LOWER(a.AppCode) IN (SELECT value FROM STRING_SPLIT(@codes, ',')))
      ORDER BY a.DisplayName`, { all: codes === null ? 1 : 0, codes: (codes || []).join(",") });
  return apps.filter((a) => canAdminApp(user.access, a.AppCode));
}

export async function formAppDetail(appId, user) {
  const app = await db.one(`SELECT AppId, AppCode, DisplayName FROM dbo.tbl_App WHERE AppId = @id AND IsActive = 1`, { id: Number(appId) });
  if (!app) throw httpError(404, "Application not found");
  if (!canAdminApp(user.access, app.AppCode)) throw httpError(403, `Admin access to '${app.AppCode}' required`);
  const [envs, comps, targets, candidates, servers] = await Promise.all([
    db.rows(`SELECT e.EnvId, e.EnvName, e.Branch, e.IsProduction, s.ServerName AS SourceServerName, t.ServerName AS TargetServerName
               FROM dbo.tbl_AppEnvironment e JOIN dbo.tbl_Server s ON s.ServerId = e.SourceServerId JOIN dbo.tbl_Server t ON t.ServerId = e.TargetServerId
              WHERE e.AppId = @id AND e.IsActive = 1 ORDER BY e.IsProduction DESC, e.EnvName`, { id: app.AppId }),
    db.rows(`SELECT ComponentId, ComponentCode, Kind, Runtime, HostingMode FROM dbo.tbl_AppComponent WHERE AppId = @id AND IsActive = 1 ORDER BY Kind DESC, ComponentCode`, { id: app.AppId }),
    db.rows(`SELECT t.ComponentId, t.EnvId, t.ActiveSlot FROM dbo.tbl_ComponentTarget t JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId WHERE c.AppId = @id AND t.IsActive = 1`, { id: app.AppId }),
    db.rows(`SELECT e.EnvId, e.EnvName, c.ComponentId, c.ComponentCode, rl.Branch, rl.CommitHash, rl.DeployedAt, rl.JobId
               FROM dbo.tbl_ComponentTarget t
               JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
               JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
               JOIN dbo.tbl_Release rl ON rl.ReleaseId = t.ActiveReleaseId
              WHERE c.AppId = @id AND e.IsProduction = 0 AND e.IsActive = 1 AND t.IsActive = 1 ORDER BY rl.DeployedAt DESC`, { id: app.AppId }),
    db.rows(`SELECT ServerId, ServerName, HostName, Status FROM dbo.tbl_Server WHERE IsActive = 1 ORDER BY ServerName`),
  ]);
  return { app, envs, comps, targets, candidates, servers };
}

export async function myApprovals(user) {
  const me = empOf(user);
  const pending = await db.rows(
    `SELECT r.RequestId, r.RequestNo, a.AppCode, a.DisplayName AS AppName, e.EnvName, r.VersionLabel, r.Title, r.Components, r.RiskLevel,
            r.RequestedName, r.RequestedBy, r.SubmittedAt, r.CurrentLevel, r.TotalLevels, r.PlannedAt, ap.ApprovalId, ap.ApprovalLevel,
            (SELECT COUNT(*) FROM dbo.tbl_ReleaseDocument d WHERE d.RequestId = r.RequestId AND d.IsDeleted = 0) AS DocCount
       FROM dbo.tbl_ReleaseApproval ap
       JOIN dbo.tbl_ReleaseRequest r ON r.RequestId = ap.RequestId
       JOIN dbo.tbl_App a ON a.AppId = r.AppId
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = r.EnvId
      WHERE ap.ApproverEmpId = @me AND ap.Decision IS NULL AND r.Status = N'Pending' AND ap.ApprovalLevel = r.CurrentLevel
      ORDER BY r.SubmittedAt`, { me });
  const recent = await db.rows(
    `SELECT TOP 30 r.RequestId, r.RequestNo, a.DisplayName AS AppName, r.VersionLabel, r.Status, ap.Decision, ap.DecisionAt, ap.DecisionComment, ap.ApprovalLevel
       FROM dbo.tbl_ReleaseApproval ap
       JOIN dbo.tbl_ReleaseRequest r ON r.RequestId = ap.RequestId
       JOIN dbo.tbl_App a ON a.AppId = r.AppId
      WHERE ap.ApproverEmpId = @me AND ap.Decision IN (N'Approved', N'Rejected')
      ORDER BY ap.DecisionAt DESC`, { me });
  return { pending, recent };
}

export async function pendingCount(user) {
  const r = await db.one(
    `SELECT COUNT(*) AS n FROM dbo.tbl_ReleaseApproval ap JOIN dbo.tbl_ReleaseRequest r ON r.RequestId = ap.RequestId
      WHERE ap.ApproverEmpId = @me AND ap.Decision IS NULL AND r.Status = N'Pending' AND ap.ApprovalLevel = r.CurrentLevel`, { me: empOf(user) });
  return Number(r?.n || 0);
}

export async function requestForJob(jobId, user) {
  const r = await db.one(
    `SELECT TOP 1 r.RequestId, r.RequestNo, r.VersionLabel, r.Status, a.AppCode FROM dbo.tbl_ReleaseRequest r JOIN dbo.tbl_App a ON a.AppId = r.AppId
      WHERE r.JobId = @j OR r.RequestId IN (SELECT ReleaseRequestId FROM dbo.tbl_Release WHERE JobId = @j)`, { j: Number(jobId) });
  if (!r || !canViewApp(user.access, r.AppCode)) return null;
  return r;
}

export async function schemaStatus() {
  const r = await db.one(
    `SELECT CASE WHEN OBJECT_ID(N'dbo.tbl_ReleaseRequest', N'U') IS NULL THEN 0 ELSE 1 END AS req,
            CASE WHEN OBJECT_ID(N'dbo.tbl_ReleaseApproval', N'U') IS NULL THEN 0 ELSE 1 END AS appr,
            CASE WHEN OBJECT_ID(N'dbo.tbl_ReleaseDocument', N'U') IS NULL THEN 0 ELSE 1 END AS doc,
            CASE WHEN COL_LENGTH(N'dbo.tbl_Release', N'VersionLabel') IS NULL THEN 0 ELSE 1 END AS ver`);
  return { ok: !!(r && r.req && r.appr && r.doc && r.ver), detail: r };
}

/* ------------------------------------------------------------------ clone (re-submit after reject / expiry / new version) */
export async function cloneRequest(id, user, req) {
  const r = await loadRequest(id);
  if (!canAdminApp(user.access, r.AppCode)) throw httpError(403, `Admin access to '${r.AppCode}' required`);
  if (!["Rejected", "Cancelled", "Expired", "Failed", "Deployed"].includes(r.Status)) throw httpError(409, `A ${r.Status} request cannot be cloned`);
  const out = await createRequest({
    appId: r.AppId, envId: r.EnvId, componentIds: String(r.ComponentIds).split(",").map(Number), branch: r.Branch, commit: r.CommitHash || "",
    versionLabel: r.VersionLabel, title: r.Title, changeSummary: r.ChangeSummary, testSummary: r.TestSummary, rollbackPlan: r.RollbackPlan,
    riskLevel: r.RiskLevel, plannedAt: null, sourceServerId: r.SourceServerId, targetServerId: r.TargetServerId, syncMode: r.SyncMode, skipBuild: !!r.SkipBuild,
  }, user, req);
  // carry the evidence over (same stored file and checksum - files are never modified)
  await db.query(
    `INSERT INTO dbo.tbl_ReleaseDocument (RequestId, DocType, Stage, OriginalName, StoredPath, SizeBytes, ContentType, Sha256, Notes, UploadedBy, UploadedName, UploadedAt)
     SELECT @n, DocType, Stage, OriginalName, StoredPath, SizeBytes, ContentType, Sha256,
            LEFT(CONCAT(N'Carried over from ', @from, CASE WHEN Notes IS NULL THEN N'' ELSE N' - ' + Notes END), 500), UploadedBy, UploadedName, UploadedAt
       FROM dbo.tbl_ReleaseDocument WHERE RequestId = @o AND IsDeleted = 0 AND Stage = N'pre'`,
    { n: out.RequestId, o: r.RequestId, from: r.RequestNo });
  await event(out.RequestId, user, "CLONED", `Copied from ${r.RequestNo} (${r.Status}) with its evidence`);
  return out;
}

export async function appComponents(appId, user) {
  const app = await db.one(`SELECT AppId, AppCode FROM dbo.tbl_App WHERE AppId = @id`, { id: Number(appId) });
  if (!app) throw httpError(404, "Application not found");
  if (!canViewApp(user.access, app.AppCode)) throw httpError(403, "No access");
  return db.rows(`SELECT ComponentId, ComponentCode, Kind, Runtime, HostingMode FROM dbo.tbl_AppComponent WHERE AppId = @id ORDER BY ComponentCode`, { id: app.AppId });
}
export const _watchOnce = watch; // used by tests

/* fleet-V30.1-AUTODEPLOY-START - deploy right after the final approval (setting V30AutoDeploy) */
async function deployApproved(r, user, note) {
  if (!r.ApprovedUntil || new Date(r.ApprovedUntil) <= new Date()) throw httpError(409, "The approval has expired");
  const ids = String(r.ComponentIds).split(",").map(Number).filter(Boolean);
  const comps = await db.rows(
    "SELECT c.ComponentId, c.ComponentCode FROM dbo.tbl_AppComponent c " +
    "JOIN dbo.tbl_ComponentTarget t ON t.ComponentId = c.ComponentId AND t.EnvId = @e AND t.IsActive = 1 " +
    "WHERE c.AppId = @a AND c.IsActive = 1 AND c.ComponentId IN (SELECT value FROM STRING_SPLIT(@ids, ','))",
    { a: r.AppId, e: r.EnvId, ids: ids.join(",") });
  if (comps.length !== ids.length) throw httpError(409, "A component or its production target was disabled since the request was raised");
  const claim = await db.query(
    "UPDATE dbo.tbl_ReleaseRequest SET Status = N'Deploying', UpdatedAt = SYSDATETIME(), DeployAttempts = DeployAttempts + 1 " +
    "WHERE RequestId = @id AND Status IN (N'Approved', N'Failed') AND ApprovedUntil > SYSDATETIME()", { id: r.RequestId });
  if (!claim.rowsAffected?.[0]) throw httpError(409, "Deployment was already started");
  const nonce = crypto.randomBytes(18).toString("hex");
  grants.set(nonce, { requestId: r.RequestId, appId: r.AppId, envId: r.EnvId, exp: Date.now() + 60000 });
  const sourceServerId = r.SourceServerId || r.EnvSourceServerId;
  const targetServerId = r.TargetServerId || r.EnvTargetServerId;
  const codes = comps.map((c) => c.ComponentCode).join(",");
  let jobId;
  try {
    jobId = await createJob({
      type: "DEPLOY",
      title: "Deploy " + r.AppName + " [" + codes.split(",").join(", ") + "] → " + r.EnvName + " · " + r.VersionLabel + " · " + r.RequestNo,
      appId: r.AppId, envId: r.EnvId, sourceServerId, targetServerId, branch: r.Branch, components: codes,
      params: {
        appId: r.AppId, envId: r.EnvId, componentIds: ids, sourceServerId, targetServerId, branch: r.Branch, commit: r.CommitHash || "",
        syncMode: r.SyncMode || "pull", skipBuild: !!r.SkipBuild,
        v30Nonce: nonce, v30ReleaseRequestId: r.RequestId, v30RequestNo: r.RequestNo, v30Version: r.VersionLabel,
      },
      user,
    });
  } catch (e) {
    grants.delete(nonce);
    await db.query("UPDATE dbo.tbl_ReleaseRequest SET Status = N'Approved' WHERE RequestId = @id AND Status = N'Deploying'", { id: r.RequestId });
    throw e;
  }
  await db.query("UPDATE dbo.tbl_ReleaseRequest SET JobId = @j WHERE RequestId = @id", { j: jobId, id: r.RequestId });
  await event(r.RequestId, null, "DEPLOY_STARTED", "Job #" + jobId + " started automatically (" + note + ")");
  try {
    await audit(null, "V30_AUTO_DEPLOY", { entityType: "Job", entityId: jobId, appCode: r.AppCode, user, details: { request: r.RequestNo, version: r.VersionLabel } });
  } catch { /* audit problems must not stop the deployment */ }
  return { jobId };
}
/* fleet-V30.1-AUTODEPLOY-END */
