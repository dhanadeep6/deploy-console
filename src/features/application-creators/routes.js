/**
 * Deploy Console v2.11 - application admins create applications; a global admin can allow N MORE per
 * PROJECT CODE (shared by everyone who is Admin of that code) or per single user.
 *
 *  Rule 1: an admin of an application (Deployment:<code> / Admin) with no active application and a granted
 *          code that has no application yet can create one application with that code.
 *  Rule 2: "Application creators" (global admin): allow a PROJECT CODE or a single user N more applications.
 *          The creator chooses any NEW code; the application is owned by the project (every Admin of that project
 *          code becomes Admin of it) or by the user - recorded in tbl_AppOwner, no access-table row needed.
 *
 *  v2.11 fix: every `app.use("/api", requireAuth, router)` line runs requireAuth again, and requireAuth rebuilds
 *  req.user from the access table each time. Rights added to req.user in this router were therefore lost before
 *  the next router ran (creation failed with "Global admin required", owners lost Admin on their applications).
 *  Now: owners get their rights inside resolveAccess() (access.service.js), and the one-request creation
 *  elevation is a flag on the request (req.fleetCreateOk) that requireAuth honours (middleware/auth.js).
 */
import { Router } from "express";
import { db } from "../../database/connection.js";
import { config } from "../../config.js";
import { wrap, requireGlobalAdmin } from "../../middleware/auth.js";
import { audit } from "../../services/audit.service.js";
import { ensureOwnerSchema, normEmp } from "../../services/ownership.service.js";
import { clearAccessCache } from "../../services/access.service.js";

const r = Router();
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const bad = (m, status = 400) => { const e = new Error(m); e.status = status; throw e; };

export const ensureCreatorSchema = ensureOwnerSchema;

const idsOf = (u) => [...new Set([u?.empid, u?.userid].filter(Boolean).map((x) => String(x).trim().toLowerCase()))];
/** project codes the user is Admin of: the access-table rows only (never the applications they own) */
const projectsOf = (u) => Object.entries(u?.access?.rowApps || u?.access?.apps || {}).filter(([, role]) => role === "Admin").map(([code]) => String(code).toLowerCase());

/** kept for older installs that mount it; owner rights are now applied by resolveAccess() */
export async function augmentAccess(req, res, next) { next(); }

/* ------------------------------------------------------------------ allowances that apply to a user (own + project) */
const USED_SQL = `(SELECT COUNT(*) FROM dbo.tbl_AppOwner o WHERE o.ViaAllowance = 1 AND o.OwnerKind = c.Kind AND LOWER(o.EmpId) = LOWER(c.EmpId))`;
async function grantOf(user, projects) {
  const rows = await db.rows(`SELECT c.Kind, c.EmpId, c.Allowance, ${USED_SQL} AS Used FROM dbo.tbl_AppCreator c`);
  const me = [normEmp(user?.empid), normEmp(user?.userid)].filter(Boolean);
  const mine = rows.filter((x) => ((x.Kind || "user") === "project" ? projects.includes(String(x.EmpId).toLowerCase()) : me.includes(normEmp(x.EmpId))));
  const list = mine.map((x) => ({ kind: x.Kind || "user", key: x.EmpId, remaining: Math.max(0, (Number(x.Allowance) || 0) - (Number(x.Used) || 0)) })).filter((x) => x.remaining > 0);
  list.sort((a, b) => (a.kind === b.kind ? b.remaining - a.remaining : a.kind === "user" ? -1 : 1));   // own allowance first, then project
  return { remaining: list.reduce((n, x) => n + x.remaining, 0), consume: list[0] || null, sources: list };
}

/* ------------------------------------------------------------------ path helpers */
const normPath = (p) => String(p || "").trim().replace(/\//g, "\\").replace(/\\+$/, "");
const SYSTEM = /^[a-z]:\\(windows|program files|program files \(x86\)|users|programdata)(\\|$)/i;
const isAbs = (p) => /^[A-Za-z]:\\/.test(p);
const okFullPath = (p) => /^[A-Za-z]:\\[^\\]+\\[^\\]+/.test(p) && !SYSTEM.test(p) && !p.includes("..") && !/[<>"|?*]/.test(p);
const inside = (a, b) => { a = a.toLowerCase(); b = b.toLowerCase(); return !!b && (a === b || a.startsWith(b + "\\")); };
const overlaps = (a, b) => inside(a, b) || inside(b, a);
const normUrl = (u) => { const t = String(u || "").trim().replace(/^\/+|\/+$/g, "").toLowerCase(); return t ? "/" + t : ""; };
const insideUrl = (a, b) => !!b && (a === b || a.startsWith(b + "/"));
const urlOverlaps = (a, b) => insideUrl(a, b) || insideUrl(b, a);

/* ------------------------------------------------------------------ standing: may this user create an application? */
const CODE_RE = /^[a-z0-9][a-z0-9._-]{1,38}$/;
export async function standing(user) {
  const a = user?.access || {};
  if (a.globalAdmin) return { global: true, can: true, mode: "global", codes: [], anyCode: true, remaining: 0, adminCodes: [], active: [], message: "" };
  await ensureOwnerSchema();
  const adminCodes = projectsOf(user);
  const grant = await grantOf(user, adminCodes);
  let active = [], free = [], removed = [];
  if (adminCodes.length) {
    const rows = await db.rows(
      `SELECT AppCode, DisplayName, IsActive, DecommissionedAt FROM dbo.tbl_App WHERE LOWER(AppCode) IN (SELECT value FROM STRING_SPLIT(@codes, N','))`,
      { codes: adminCodes.join(",") });
    const byCode = new Map(rows.map((x) => [String(x.AppCode).toLowerCase(), x]));
    active = adminCodes.filter((c) => { const x = byCode.get(c); return x && x.IsActive && !x.DecommissionedAt; });
    free = adminCodes.filter((c) => !byCode.has(c));
    removed = adminCodes.filter((c) => byCode.get(c)?.DecommissionedAt);
  }
  const ruleCan = adminCodes.length > 0 && !active.length && free.length > 0;
  const can = ruleCan || grant.remaining > 0;
  const via = grant.consume ? (grant.consume.kind === "project" ? `Your project (${grant.consume.key})` : "You") : "";
  let message = "";
  if (grant.remaining > 0) message = `${via} can create ${grant.remaining} more application${grant.remaining > 1 ? "s" : ""}. Choose a new application code.`;
  else if (!adminCodes.length) message = "Only application admins can create an application. Ask a global admin to allow your project or you to create one.";
  else if (active.length) message = `You already have an active application (${active.join(", ")}). Ask a global admin to allow your project (${adminCodes.join(", ")}) to create one more.`;
  else if (!free.length) message = removed.length
    ? `Your application${removed.length > 1 ? "s" : ""} (${removed.join(", ")}) ${removed.length > 1 ? "were" : "was"} removed and the code stays reserved. Ask a global admin to allow your project (${removed.join(", ")}) to create one more.`
    : "No application code is assigned to you. Ask a global admin to allow you to create an application.";
  return { global: false, can, mode: grant.remaining > 0 ? "allowance" : ruleCan ? "rule" : "none",
    codes: ruleCan ? free : [], anyCode: grant.remaining > 0, remaining: grant.remaining,
    grantKind: grant.consume?.kind || null, grantKey: grant.consume?.key || null, grantEmpId: grant.consume?.key || null,
    consume: grant.consume, adminCodes, active, message };
}

r.get("/v28/can-create", wrap(async (req, res) => { res.json(await standing(req.user)); }));

/* ------------------------------------------------------------------ server-side checks of the creation form */
async function validateCreate(body, st) {
  const app = body?.app || {};
  const code = String(app.AppCode || "").trim().toLowerCase();
  let viaAllowance;
  if (st.codes.includes(code)) viaAllowance = false;               // a code granted to them: no allowance used
  else if (st.remaining > 0) {                                     // allowance: any NEW code
    if (!CODE_RE.test(code) || ["all", "admin", "new"].includes(code)) bad("Application code: lower case letters, numbers, . _ - (2 to 39 characters, starting with a letter or number)");
    const used = await db.one(`SELECT AppCode FROM dbo.tbl_App WHERE LOWER(AppCode) = @c`, { c: code });
    if (used) bad(`The code '${code}' is already used (a removed application keeps its code reserved) - choose another code`);
    viaAllowance = true;
  } else bad(st.codes.length ? `You can only create the application for a code assigned to you: ${st.codes.join(", ")}` : (st.message || "You are not allowed to create an application"));

  const envs = arr(body.environments), comps = arr(body.components);
  const ids = new Set([Number(body.sourceServerId), ...envs.map((e) => Number(e.TargetServerId))].filter(Boolean));
  const servers = new Map((await db.rows(`SELECT ServerId, ServerName, GitRoot, AgentRoot FROM dbo.tbl_Server WHERE ServerId IN (SELECT value FROM STRING_SPLIT(@ids, N','))`,
    { ids: [...ids].join(",") })).map((s) => [Number(s.ServerId), s]));
  for (const id of ids) if (!servers.has(id)) bad("Unknown server selected");

  const apps = await db.rows(`SELECT AppCode, RepoFolder FROM dbo.tbl_App WHERE IsActive = 1`);
  const existing = await db.rows(
    `SELECT t.DeployRoot, t.IisSiteName, t.UrlPath, e.TargetServerId, a.AppCode
       FROM dbo.tbl_ComponentTarget t
       JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
       JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
       JOIN dbo.tbl_App a ON a.AppId = c.AppId
      WHERE t.IsActive = 1 AND a.IsActive = 1`);

  // repository
  const repo = normPath(app.RepoFolder);
  if (!repo) bad("Repository folder is required");
  if (isAbs(repo)) {
    if (!okFullPath(repo)) bad("Repository folder must be a full path at least two levels deep (for example D:\\Applications\\MyApp), not a system folder");
    if (inside(repo, normPath(config.paths.root))) bad("Repository folder cannot be inside the Deploy Console folder");
    for (const s of servers.values()) if (inside(repo, normPath(s.AgentRoot))) bad(`Repository folder cannot be inside the deployment agent folder of ${s.ServerName}`);
  } else if (!/^[A-Za-z0-9._ -]+$/.test(repo) || /^\.+$/.test(repo)) bad("Repository folder must be a folder name (letters, numbers, . _ -) or a full path");
  const sameRepo = apps.find((x) => String(x.AppCode).toLowerCase() !== code && normPath(x.RepoFolder).toLowerCase() === repo.toLowerCase());
  if (sameRepo) bad(`That repository folder is already used by the application '${sameRepo.AppCode}'`);

  // deploy targets
  const planned = [];
  for (const env of envs) {
    const srv = servers.get(Number(env.TargetServerId));
    for (const [compCode, t] of Object.entries(env.targets || {})) {
      const comp = comps.find((c) => c.ComponentCode === compCode);
      const label = `${compCode} (${env.EnvName || env.key})`;
      const root = normPath(t.DeployRoot);
      if (!okFullPath(root)) bad(`${label}: deploy folder must be a full path at least two levels deep (for example D:\\Apps\\myapp-production), not a system folder`);
      for (const [what, base] of [["the git root", srv.GitRoot], ["the deployment agent folder", srv.AgentRoot], ["the Deploy Console folder", config.paths.root]]) {
        if (base && overlaps(root, normPath(base))) bad(`${label}: deploy folder cannot be, or contain, ${what} (${normPath(base)})`);
      }
      const clash = existing.find((x) => Number(x.TargetServerId) === Number(srv.ServerId) && overlaps(root, normPath(x.DeployRoot)));
      if (clash) bad(`${label}: deploy folder overlaps the folder of application '${clash.AppCode}' (${normPath(clash.DeployRoot)})`);
      const own = planned.find((x) => x.serverId === srv.ServerId && overlaps(root, x.root));
      if (own) bad(`${label}: deploy folder overlaps ${own.label} of this application - every component and environment needs its own folder`);
      const row = { serverId: srv.ServerId, root, label, site: "", url: "" };
      if (comp?.HostingMode === "iis-static") {
        const url = normUrl(t.UrlPath);
        if (!url) bad(`${label}: a frontend needs its own URL path (for example /${code}). Only a global admin can set up a whole IIS site.`);
        const site = String(t.IisSiteName || "").trim().toLowerCase();
        const sc = existing.find((x) => Number(x.TargetServerId) === Number(srv.ServerId) && String(x.IisSiteName || "").trim().toLowerCase() === site && normUrl(x.UrlPath) && urlOverlaps(url, normUrl(x.UrlPath)));
        if (sc) bad(`${label}: the URL path ${url} on '${t.IisSiteName}' overlaps the path of application '${sc.AppCode}'`);
        const so = planned.find((x) => x.serverId === srv.ServerId && x.site === site && x.url && urlOverlaps(url, x.url));
        if (so) bad(`${label}: the URL path ${url} overlaps ${so.label} of this application`);
        row.site = site; row.url = url;
      }
      planned.push(row);
    }
  }
  return { viaAllowance };
}

/* ------------------------------------------------------------------ gate in front of the global-admin-only routes */
const creating = new Set();
async function gate(req, res, next) {
  const a = req.user?.access || {};
  if (a.globalAdmin) return next();
  const path = req.path;
  if (path === "/v22/preflight" && !req.body?.draft) return next();      // existing application: normal app-admin rules
  if (path === "/v22/repo-check" && req.body?.appId) return next();
  const st = await standing(req.user);
  if (!st.can) {
    if (path === "/v22/apps") return res.status(403).json({ error: st.message || "Global admin required" });
    return next();                                                       // other routes answer with their own "global admin required"
  }
  if (path === "/v22/apps") {
    const key = st.consume ? `${st.consume.kind}:${String(st.consume.key).toLowerCase()}` : `user:${idsOf(req.user)[0] || "?"}`;
    if (creating.has(key)) return res.status(409).json({ error: "Another application creation for your project / you is still running - wait a moment" });
    creating.add(key);                                           // one at a time per allowance, so a shared allowance cannot be used twice at once
    let viaAllowance;
    try { ({ viaAllowance } = await validateCreate(req.body, st)); } catch (e) { creating.delete(key); throw e; }
    const code = String(req.body.app.AppCode).trim().toLowerCase();
    if (typeof res.on === "function") res.on("finish", () => creating.delete(key)); else { const t = setTimeout(() => creating.delete(key), 60000); if (t.unref) t.unref(); }
    const json = res.json.bind(res);
    res.json = (d) => {
      if (!(d && d.AppId)) { creating.delete(key); return json(d); }
      (async () => {
        if (viaAllowance) {
          try {
            await db.query(`INSERT INTO dbo.tbl_AppOwner (AppId, EmpId, OwnerKind, ViaAllowance, CreatedBy) VALUES (@a, @e, @k, 1, @by)`,
              { a: d.AppId, e: st.consume.key, k: st.consume.kind, by: req.user.empid || req.user.userid });
            clearAccessCache();                                  // the creator / project members see the new application at once
          } catch (e) { d.warnings = [...arr(d.warnings), `Created, but you could not be recorded as its admin (${e.message}) - ask a global admin`]; }
        }
        await audit(req, "APP_CREATE_BY_APP_ADMIN", { entityType: "App", entityId: d.AppId, appCode: code,
          details: { code, via: viaAllowance ? `allowance (${st.consume.kind} ${st.consume.key})` : "granted code" } }).catch(() => {});
      })().finally(() => { creating.delete(key); json(d); });
    };
  }
  // The form's helpers (server / repository check, draft server check) and the creation itself run as the normal
  // creation flow. requireAuth runs again for every router, so the elevation is a flag on the request, which
  // requireAuth honours (middleware/auth.js, v2.11) - assigning req.user alone would be overwritten.
  req.fleetCreateOk = true;
  req.user = { ...req.user, access: { ...a, globalAdmin: true } };
  next();
}
for (const p of ["/v22/apps", "/v22/repo-check", "/v22/preflight"]) r.post(p, wrap(gate));

/* ------------------------------------------------------------------ global admin: application creators (allowances) */
const EMP_RE = /^[A-Za-z0-9._@-]{2,50}$/;
const PROJ_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,49}$/;

r.get("/v28/creators", requireGlobalAdmin, wrap(async (req, res) => {
  await ensureOwnerSchema();
  const creators = await db.rows(
    `SELECT c.CreatorId, c.Kind, c.EmpId, c.DisplayName, c.Allowance, c.Note, c.GrantedBy, c.GrantedAt, ${USED_SQL} AS Used
       FROM dbo.tbl_AppCreator c ORDER BY c.GrantedAt DESC`);
  const owned = await db.rows(
    `SELECT o.OwnerKind, o.EmpId, a.AppCode, a.DisplayName, a.DecommissionedAt FROM dbo.tbl_AppOwner o JOIN dbo.tbl_App a ON a.AppId = o.AppId ORDER BY o.OwnerId`);
  const suggestions = await db.rows(
    `SELECT TOP 40 EmpId, MAX(UserName) AS UserName FROM dbo.tbl_AuditLog WHERE EmpId IS NOT NULL AND EmpId <> N'' GROUP BY EmpId ORDER BY MAX(AuditTime) DESC`);
  const projects = await db.rows(`SELECT AppCode, DisplayName, DecommissionedAt FROM dbo.tbl_App ORDER BY AppCode`);
  res.json({
    creators: creators.map((c) => ({ ...c, Kind: c.Kind || "user", Used: Number(c.Used) || 0, Remaining: Math.max(0, (Number(c.Allowance) || 0) - (Number(c.Used) || 0)),
      apps: owned.filter((o) => (o.OwnerKind || "user") === (c.Kind || "user") && String(o.EmpId).toLowerCase() === String(c.EmpId).toLowerCase())
        .map((o) => ({ AppCode: o.AppCode, DisplayName: o.DisplayName, removed: !!o.DecommissionedAt })) })),
    suggestions,
    projects: projects.map((p) => ({ AppCode: p.AppCode, DisplayName: p.DisplayName, removed: !!p.DecommissionedAt })),
  });
}));

/** body: { kind: "project" | "user", key, add?: n, remaining?: n, note? }   (old form { empid } = user) */
r.post("/v28/creators", requireGlobalAdmin, wrap(async (req, res) => {
  await ensureOwnerSchema();
  const kind = req.body?.kind === "project" ? "project" : "user";
  let key = String(req.body?.key ?? req.body?.empid ?? "").trim();
  if (kind === "project") {
    if (!PROJ_RE.test(key)) bad("Enter the project code: the application code used in the access rows (Deployment:<code>) - letters, numbers, . _ -");
    key = key.toLowerCase();
  } else if (!EMP_RE.test(key)) bad("Enter the user's employee / Username (letters, numbers, . _ - @)");
  const hasAdd = req.body?.add != null, hasRem = req.body?.remaining != null;
  if (hasAdd === hasRem) bad("Give either 'add' or 'remaining'");
  const n = Number(hasAdd ? req.body.add : req.body.remaining);
  if (!Number.isInteger(n) || n < (hasAdd ? 1 : 0) || n > (hasAdd ? 20 : 50)) bad(hasAdd ? "Add between 1 and 20 applications" : "Remaining must be between 0 and 50");
  const note = req.body?.note ? String(req.body.note).trim().substring(0, 300) : null;
  const by = req.user.empid || req.user.userid;
  const row = await db.one(
    `SELECT TOP 1 c.CreatorId, c.EmpId, c.Allowance, ${USED_SQL} AS Used
       FROM dbo.tbl_AppCreator c WHERE c.Kind = @k AND LOWER(c.EmpId) = LOWER(@e)`, { k: kind, e: key });
  let name = null, known = null;
  if (kind === "user") name = (await db.one(`SELECT TOP 1 UserName FROM dbo.tbl_AuditLog WHERE LOWER(EmpId) = LOWER(@e) OR LOWER(UserId) = LOWER(@e) ORDER BY AuditId DESC`, { e: key }))?.UserName || null;
  else { const a = await db.one(`SELECT TOP 1 DisplayName FROM dbo.tbl_App WHERE LOWER(AppCode) = LOWER(@e)`, { e: key }); name = a?.DisplayName || null; known = !!a; }
  const used = row ? Number(row.Used) || 0 : 0, before = row ? Number(row.Allowance) || 0 : 0;
  const allowance = hasAdd ? before + n : used + n;
  if (row) await db.query(`UPDATE dbo.tbl_AppCreator SET Allowance = @al, Note = COALESCE(@note, Note), DisplayName = COALESCE(@name, DisplayName), GrantedBy = @by, UpdatedAt = SYSDATETIME() WHERE CreatorId = @id`,
    { al: allowance, note, name, by, id: row.CreatorId });
  else await db.query(`INSERT INTO dbo.tbl_AppCreator (Kind, EmpId, DisplayName, Allowance, Note, GrantedBy) VALUES (@k, @e, @name, @al, @note, @by)`, { k: kind, e: key, name, al: allowance, note, by });
  clearAccessCache();
  await audit(req, "CREATOR_ALLOWANCE", { entityType: kind === "project" ? "Project" : "User", entityId: key, details: { kind, key, before: Math.max(0, before - used), after: Math.max(0, allowance - used), note } });
  res.json({ Kind: kind, EmpId: key, Allowance: allowance, Used: used, Remaining: Math.max(0, allowance - used), knownProject: known });
}));

/** self-check: the access this console sees for the signed-in user (open /api/v28/access-shape while signed in) */
r.get("/v28/access-shape", wrap(async (req, res) => {
  const a = req.user?.access || {};
  res.json({ keys: Object.keys(a), globalAdmin: !!a.globalAdmin, appsIsObject: !!a.apps && typeof a.apps === "object" && !Array.isArray(a.apps),
    appRoles: a.apps && typeof a.apps === "object" ? Object.entries(a.apps).slice(0, 30) : null,
    fromAccessTable: a.rowApps ? Object.entries(a.rowApps).slice(0, 30) : null, ids: idsOf(req.user), projects: projectsOf(req.user) });
}));

export default r;
