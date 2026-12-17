import { account } from "../auth/local-accounts.js";
import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { localAccess, resolveAccess, canAdminApp, canViewApp } from "../services/access.service.js";
import { db } from "../database/connection.js";

export const COOKIE = "tdc_session";

export function issueSession(res, user) {
  const token = jwt.sign(
    { revision: user.revision, userid: user.userid, empid: user.empid, name: user.name, email: user.email },
    config.secret,
    { expiresIn: `${config.sessionHours}h` }
  );
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    maxAge: config.sessionHours * 3600 * 1000,
  });
}

/** Valid session + at least one active Deployment:* row (re-checked every minute) */
export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies?.[COOKIE];
    if (!token) return res.status(401).json({ error: "Not signed in" });
    const payload = jwt.verify(token, config.secret);
    if (payload.scope || !payload.revision || account(payload.userid)?.revision !== payload.revision) return res.sendStatus(401);
    const access = db.sqlite ? await localAccess(account(payload.userid).role,payload.empid) : await resolveAccess(payload.empid);
    if (!access.hasAny) return res.status(403).json({ error: "Your access to the Deploy Console has been removed" });
    req.user = { ...payload, access: req.fleetCreateOk ? { ...access, globalAdmin: true } : access };   // v2.11: set by the creation gate for this request only
    next();
  } catch {
    return res.status(401).json({ error: "Session expired - please sign in again" });
  }
}

export function requireGlobalAdmin(req, res, next) {
  if (!req.user?.access?.globalAdmin) return res.status(403).json({ error: "Global admin (Deployment:all / Admin) required" });
  next();
}

/** Look up app code by AppId and check view/admin rights. Sets req.app */
export function appGuard(level, from = "params", key = "appId") {
  return async (req, res, next) => {
    const appId = Number((from === "params" ? req.params : req.body)?.[key]);
    if (!appId) return res.status(400).json({ error: "appId required" });
    const app = await db.one(`SELECT * FROM dbo.tbl_App WHERE AppId = @id`, { id: appId });
    if (!app) return res.status(404).json({ error: "Application not found" });
    const ok = level === "admin" ? canAdminApp(req.user.access, app.AppCode) : canViewApp(req.user.access, app.AppCode);
    if (!ok) return res.status(403).json({ error: `${level === "admin" ? "Admin" : "View"} access to '${app.AppCode}' required` });
    req.appRow = app;
    next();
  };
}

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
