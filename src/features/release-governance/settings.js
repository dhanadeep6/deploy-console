/* Deploy Console v3.0 - settings (stored in dbo.tbl_Setting, keys start with V30) */
import { db } from "../../database/connection.js";

export const V30_DEFAULTS = {
  V30ApprovalEnforce: "0",
  V30PublicUrl: "",
  V30ApproverDb: "ApprovalDirectory",
  V30ApproverAppn: "Deployment",
  V30ApproverCategory: "",
  V30ApproverType: "",
  V30ApprovalMode: "any",
  V30AllowSelfApproval: "0",
  V30SingleApprover: "1",
  V30AutoDeploy: "1",
  V30TokenHours: "72",
  V30ApprovalValidHours: "48",
  V30MinEvidenceDocs: "1",
  V30RequiredDocTypes: "test-results",
  V30MaxDocMB: "25",
  V30RequireCommit: "0",
  V30MailMode: "off",
  V30MailTestTo: "",
  V30MailFrom: "noreply@example.org",
  V30SmtpHost: "smtp.example.org",
  V30SmtpPort: "25",
  V30MailDomains: "example.org",
};

/** Validation per key: returns the cleaned value or throws */
const RULES = {
  V30ApprovalEnforce: (v) => oneOf(v, ["0", "1"]),
  V30PublicUrl: (v) => {
    if (!v) return "";
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(v)) throw bad("Public URL must start with http:// or https://");
    return v.endsWith("/") ? v : v + "/";
  },
  V30ApproverDb: (v) => { if (!/^[A-Za-z0-9_]{1,128}$/.test(v)) throw bad("Approver database: letters, numbers and _ only"); return v; },
  V30ApproverAppn: (v) => { if (!v || v.length > 100) throw bad("Approver appn is required (max 100)"); return v; },
  V30ApproverCategory: (v) => maxLen(v, 400),
  V30ApproverType: (v) => maxLen(v, 10),
  V30ApprovalMode: (v) => oneOf(v, ["any", "all"]),
  V30AllowSelfApproval: (v) => oneOf(v, ["0", "1"]),
  V30SingleApprover: (v) => oneOf(v, ["0", "1"]),
  V30AutoDeploy: (v) => oneOf(v, ["0", "1"]),
  V30TokenHours: (v) => int(v, 1, 720),
  V30ApprovalValidHours: (v) => int(v, 1, 720),
  V30MinEvidenceDocs: (v) => int(v, 0, 20),
  V30RequiredDocTypes: (v) => {
    const list = String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
    for (const t of list) if (!DOC_TYPES[t]) throw bad(`Unknown document type '${t}'. Use: ${Object.keys(DOC_TYPES).join(", ")}`);
    return list.join(",");
  },
  V30MaxDocMB: (v) => int(v, 1, 50),
  V30RequireCommit: (v) => oneOf(v, ["0", "1"]),
  V30MailMode: (v) => oneOf(v, ["live", "redirect", "off"]),
  V30MailTestTo: (v) => { if (v && !/^[^\s@]+@[^\s@]+$/.test(v)) throw bad("Test recipient must be an e-mail address"); return v; },
  V30MailFrom: (v) => { if (!/^[^\s@]+@[^\s@]+$/.test(v)) throw bad("Sender must be an e-mail address"); return v; },
  V30SmtpHost: (v) => { if (!/^[A-Za-z0-9.-]{1,255}$/.test(v)) throw bad("SMTP host is invalid"); return v; },
  V30SmtpPort: (v) => int(v, 1, 65535),
  V30MailDomains: (v) => String(v || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean).join(","),
};

export const DOC_TYPES = {
  "test-results": "Test results / test evidence",
  "uat": "UAT sign-off",
  "release-notes": "Release notes",
  "change-request": "Change request / CAB approval",
  "security": "Security assessment",
  "post-deploy": "Post-deployment verification",
  "other": "Other",
};

function bad(m) { const e = new Error(m); e.status = 400; return e; }
function oneOf(v, list) { v = String(v ?? "").trim(); if (!list.includes(v)) throw bad(`Value must be one of ${list.join(", ")}`); return v; }
function int(v, min, max) { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw bad(`Value must be a whole number ${min}-${max}`); return String(n); }
function maxLen(v, n) { v = String(v ?? "").trim(); if (v.length > n) throw bad(`Value is too long (max ${n})`); return v; }

let cache = null, cacheAt = 0;

export async function getV30Settings({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cacheAt < 15000) return cache;
  const rows = await db.rows(`SELECT SettingKey, SettingValue FROM dbo.tbl_Setting WHERE SettingKey LIKE N'V30%'`);
  const out = { ...V30_DEFAULTS };
  for (const r of rows) if (r.SettingKey in V30_DEFAULTS && r.SettingValue != null) out[r.SettingKey] = String(r.SettingValue);
  cache = out; cacheAt = Date.now();
  return out;
}

export function cleanSettings(body) {
  const out = {};
  for (const [k, rule] of Object.entries(RULES)) {
    if (!(k in (body || {}))) continue;
    try { out[k] = rule(String(body[k] ?? "").trim()); }
    catch (e) { e.message = `${k}: ${e.message}`; throw e; }
  }
  return out;
}

export async function saveSettings(values, user) {
  for (const [k, v] of Object.entries(values)) {
    await db.query(
      `MERGE dbo.tbl_Setting AS t
       USING (SELECT @k AS SettingKey) AS s ON t.SettingKey = s.SettingKey
       WHEN MATCHED THEN UPDATE SET SettingValue = @v, UpdatedBy = @by, UpdatedAt = SYSDATETIME()
       WHEN NOT MATCHED THEN INSERT (SettingKey, SettingValue, UpdatedBy, UpdatedAt) VALUES (@k, @v, @by, SYSDATETIME());`,
      { k, v, by: user.empid || user.userid }
    );
  }
  cache = null;
}

export const num = (s, k) => Number(s[k] ?? V30_DEFAULTS[k]);
export const on = (s, k) => String(s[k] ?? V30_DEFAULTS[k]) === "1";
