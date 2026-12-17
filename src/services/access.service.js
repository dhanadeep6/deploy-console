/**
 * Access model (DeployConsole.dbo.ConsoleAccess, STS = 1 rows only)
 *   APPN = Deployment:all        ROLE = Admin -> global admin (servers, certificates, settings, audit, every app)
 *   APPN = Deployment:all        ROLE = User  -> read-only on every app
 *   APPN = Deployment:<AppCode>  ROLE = Admin -> full control of that app (config, deploy, rollback, move)
 *   APPN = Deployment:<AppCode>  ROLE = User  -> read-only on that app
 */
import { db } from "../database/connection.js";
import { config } from "../config.js";
import { applyOwnership } from "./ownership.service.js";

const cache = new Map(); // empid -> { at, access }
const TTL = 60 * 1000;

export function empIdFromUser(localUser) {
  if (localUser?.empid) return String(localUser.empid).trim();
  const m = String(localUser?.userid || "").match(/(\d+)$/); // Username suffix = empid
  return m ? String(Number(m[1])) : null;
}

export async function resolveAccess(empid, { fresh = false } = {}) {
  if (!empid) return emptyAccess();
  const hit = cache.get(empid);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.access;

  const prefix = `${config.accessPrefix}:`;
  const r = await db.access(
    `SELECT LTRIM(RTRIM(APPN)) AS APPN, LTRIM(RTRIM(ROLE)) AS ROLE
       FROM dbo.ConsoleAccess
      WHERE LTRIM(RTRIM(CAST(USR AS NVARCHAR(50)))) = @u
        AND STS = 1
        AND APPN LIKE @p`,
    { u: String(empid), p: `${prefix}%` }
  );
  const access = emptyAccess();
  for (const row of r.recordset) {
    const target = row.APPN.substring(prefix.length).trim().toLowerCase();
    const role = (row.ROLE || "").toLowerCase() === "admin" ? "Admin" : "User";
    if (target === "all") {
      if (role === "Admin") access.globalAdmin = true;
      access.globalView = true;
    } else if (target) {
      if (access.apps[target] !== "Admin") access.apps[target] = role;
    }
  }
  await applyOwnership(access, empid);   // v2.11: applications this user (or their project) created
  access.hasAny = access.globalView || Object.keys(access.apps).length > 0;
  cache.set(empid, { at: Date.now(), access });
  return access;
}

export async function localAccess(role, empid) {
  const access = { globalAdmin: role === 'admin', globalView: true, apps: {}, hasAny: true }
  if (!access.globalAdmin) await applyOwnership(access,empid)
  return access
}

export function clearAccessCache(empid) {
  if (empid) cache.delete(empid); else cache.clear();
}

function emptyAccess() {
  return { globalAdmin: false, globalView: false, apps: {}, hasAny: false };
}

export const canViewApp = (a, code) =>
  !!a && (a.globalAdmin || a.globalView || !!a.apps[String(code).toLowerCase()]);

export const canAdminApp = (a, code) =>
  !!a && (a.globalAdmin || a.apps[String(code).toLowerCase()] === "Admin");

/** SQL-side filter helper: returns null for "all apps" or the list of visible codes */
export const visibleAppCodes = (a) =>
  a.globalAdmin || a.globalView ? null : Object.keys(a.apps);
