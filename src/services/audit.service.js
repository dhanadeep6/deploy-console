import { db } from "../database/connection.js";

export const clientIp = (req) =>
  (req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim() || req?.socket?.remoteAddress || null;

/** Record a user action. Never throws - audit failure must not break the request. */
export async function audit(req, action, { entityType, entityId, appCode, outcome = "Success", details, user } = {}) {
  const u = user || req?.user || {};
  try {
    await db.query(
      `INSERT INTO dbo.tbl_AuditLog (UserId, EmpId, UserName, ClientIp, Action, EntityType, EntityId, AppCode, Outcome, Details)
       VALUES (@uid, @emp, @name, @ip, @act, @et, @eid, @app, @out, @det)`,
      {
        uid: u.userid || null,
        emp: u.empid || null,
        name: u.name || null,
        ip: clientIp(req),
        act: action,
        et: entityType || null,
        eid: entityId != null ? String(entityId) : null,
        app: appCode || null,
        out: outcome,
        det: details == null ? null : typeof details === "string" ? details : JSON.stringify(redact(details)),
      }
    );
  } catch (e) {
    console.error("Audit write failed:", action, e.message);
  }
}

/** Remove secrets before storing details */
export function redact(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    if (/pass(word)?|secret|token|pfx(base64)?|content|envvars|privatekey|authorization|apikey/i.test(k)) out[k] = v ? "***" : v;
    else out[k] = typeof v === "object" ? redact(v) : v;
  }
  return out;
}
