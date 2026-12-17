import { db } from "../../database/connection.js";

const trim = (v) => (v == null ? "" : String(v).trim());

/** Raw active rows for the app (default + app-specific), filters applied */
export async function fetchApproverRows(settings, appCode) {
  const base = trim(settings.V30ApproverAppn) || "Deployment";
  return db.rows(
    `SELECT id, LTRIM(RTRIM(appn)) AS appn, LTRIM(RTRIM(Catgry)) AS Catgry, LTRIM(RTRIM(dept)) AS dept,
            sno, LTRIM(RTRIM(Desg)) AS Desg, LTRIM(RTRIM(type)) AS type, userempid, LTRIM(RTRIM(email)) AS email
       FROM dbo.ApprovalAssignments
      WHERE isactive = 1
        AND LTRIM(RTRIM(appn)) IN (@a1, @a2)
        AND (@cat = N'' OR LTRIM(RTRIM(Catgry)) = @cat)
        AND (@typ = '' OR LTRIM(RTRIM(type)) = @typ)
      ORDER BY sno, id`,
    { a1: base, a2: `${base}:${appCode}`, cat: trim(settings.V30ApproverCategory), typ: trim(settings.V30ApproverType) }
  );
}

/**
 * Pure function (unit-tested): rows -> levels.
 * App-specific rows win over default rows. Same sno = same level. Duplicate empids are merged
 * (kept at their first level). The requester is removed unless self-approval is allowed.
 * Returns { levels: [{ level, sno, approvers: [...] }], source, removedRequester, emptyLevels }
 */
export function buildLevels(rows, { appCode, baseAppn = "Deployment", requesterEmpId = null, allowSelf = false } = {}) {
  const specific = `${baseAppn}:${appCode}`.toLowerCase();
  const own = rows.filter((r) => trim(r.appn).toLowerCase() === specific);
  const use = own.length ? own : rows.filter((r) => trim(r.appn).toLowerCase() === trim(baseAppn).toLowerCase());
  const source = own.length ? `${baseAppn}:${appCode}` : baseAppn;
  const bySno = new Map();
  const seen = new Set();
  let removedRequester = false;
  const emptyLevels = [];
  for (const r of [...use].sort((a, b) => (Number(a.sno ?? 0) - Number(b.sno ?? 0)) || (Number(a.id) - Number(b.id)))) {
    const emp = r.userempid == null ? "" : String(r.userempid).trim();
    if (!emp || emp === "0") continue;
    const key = Number(r.sno ?? 0);
    if (!bySno.has(key)) bySno.set(key, []);
    if (seen.has(emp)) continue;
    if (!allowSelf && requesterEmpId && emp === String(requesterEmpId)) { removedRequester = true; continue; }
    seen.add(emp);
    bySno.get(key).push({
      empid: emp, email: trim(r.email) || null, desg: trim(r.Desg) || null, dept: trim(r.dept) || null,
      category: trim(r.Catgry) || null, rowId: r.id ?? null,
    });
  }
  const levels = [];
  for (const [sno, approvers] of [...bySno.entries()].sort((a, b) => a[0] - b[0])) {
    if (!approvers.length) { emptyLevels.push(sno); continue; }
    levels.push({ level: levels.length + 1, sno, approvers });
  }
  return { levels, source, removedRequester, emptyLevels };
}

export async function resolveApprovers(settings, appCode, requesterEmpId) {
  const rows = await fetchApproverRows(settings, appCode);
  const out = buildLevels(rows, {
    appCode, baseAppn: trim(settings.V30ApproverAppn) || "Deployment",
    requesterEmpId, allowSelf: String(settings.V30AllowSelfApproval) === "1",
  });
  // fleet-V30.1 single level: every approver row is one level, the first one to approve decides
  if (String(settings.V30SingleApprover ?? "1") !== "1" || out.levels.length <= 1) return out;
  return { ...out, emptyLevels: [], levels: [{ level: 1, sno: out.levels[0].sno, approvers: out.levels.flatMap((l) => l.approvers) }] };
}

/** Read-only overview of the table, for the settings page */
export async function assignmentOverview(settings) {
  return db.rows(
    `SELECT LTRIM(RTRIM(appn)) AS appn, LTRIM(RTRIM(Catgry)) AS Catgry, LTRIM(RTRIM(type)) AS type,
            COUNT(*) AS RowsTotal, SUM(CASE WHEN isactive = 1 THEN 1 ELSE 0 END) AS RowsActive
       FROM dbo.ApprovalAssignments
      GROUP BY LTRIM(RTRIM(appn)), LTRIM(RTRIM(Catgry)), LTRIM(RTRIM(type))
      ORDER BY appn, Catgry, type`,
    {}
  );
}

/** "alex.smith@x" -> "Alex Smith" (no name column in ApprovalAssignments) */
export function nameFromEmail(email) {
  const local = String(email || "").split("@")[0];
  if (!local) return "";
  return local.split(/[._-]+/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1).toLowerCase()).join(" ");
}
