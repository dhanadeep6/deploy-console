import { encrypt as seal, unseal } from '../services/crypto.service.js'
/** Whitelisted field definitions + generic insert/update helpers */
import { db } from "../database/connection.js";

export const FIELDS = {
  server: {
    ServerName: { req: true, max: 100 }, HostName: { req: true, max: 255 }, Description: { max: 500 },
    GitRoot: { max: 400, path: true }, AgentRoot: { max: 400, path: true }, Pm2Home: { max: 400, path: true }, PythonExe: { max: 400, path: true },
  },
  app: {
    AppCode: { req: true, max: 60, code: true }, DisplayName: { req: true, max: 150 }, RepoUrl: { max: 500 },
    RepoFolder: { req: true, max: 200 }, Description: { max: 1000 },
  },
  component: {
    ComponentCode: { req: true, max: 60, code: true }, Kind: { req: true, oneOf: ["frontend", "backend"] },
    Runtime: { req: true, oneOf: ["node", "python", "go"] }, HostingMode: { req: true, oneOf: ["iis-static", "service"] },
    SourceSubdir: { max: 300 }, BuildCommand: { max: 1000 }, BuildOutputDir: { max: 300 }, InstallCommand: { max: 1000 },
    EntryPoint: { max: 300 }, StartArgs: { max: 1000 }, HealthPath: { max: 300 }, HealthTimeoutSec: { int: true },
    ExcludeList: { max: 1000 }, SharedFiles: { max: 1000 }, LogPaths: { max: 1000 },
  },
  environment: {
    EnvName: { req: true, max: 40, code: true }, SourceServerId: { req: true, int: true }, TargetServerId: { req: true, int: true },
    Branch: { req: true, max: 150 }, IsProduction: { bool: true },
  },
  target: {
    DeployRoot: { req: true, max: 400, path: true }, IisSiteName: { max: 200 }, SiteBindings: { max: 500 }, AppPoolName: { max: 200 },
    BluePort: { int: true }, GreenPort: { int: true }, ProcessPrefix: { max: 150, code: true },
    SwitchMode: { oneOf: ["arr-farm", "webconfig-rule", "none"] }, FarmName: { max: 200 }, WebConfigPath: { max: 400, path: true },
    RuleName: { max: 200 }, EnvVarsJson: { json: true }, DrainSeconds: { int: true },
  },
};

export class ValidationError extends Error { constructor(m) { super(m); this.status = 400; } }

export function clean(kind, body, { partial = false } = {}) {
  const defs = FIELDS[kind];
  const out = {};
  for (const [k, d] of Object.entries(defs)) {
    if (!(k in (body || {}))) {
      if (d.req && !partial) throw new ValidationError(`${k} is required`);
      continue;
    }
    let v = body[k];
    if (v === "" || v === undefined) v = null;
    if (v === null) {
      if (d.req) throw new ValidationError(`${k} is required`);
      out[k] = null; continue;
    }
    if (d.int) {
      const n = Number(v);
      if (!Number.isInteger(n)) throw new ValidationError(`${k} must be a whole number`);
      v = n;
    } else if (d.bool) {
      v = v === true || v === 1 || v === "1" || v === "true";
    } else if (d.json) {
      const s = typeof v === "string" ? v : JSON.stringify(v);
      try { const o = JSON.parse(s); if (typeof o !== "object" || Array.isArray(o)) throw 0; } catch { throw new ValidationError(`${k} must be a JSON object like {"KEY":"value"}`); }
      v = s;
    } else {
      v = String(v).trim();
      if (d.max && v.length > d.max) throw new ValidationError(`${k} is too long (max ${d.max})`);
      if (d.oneOf && !d.oneOf.includes(v)) throw new ValidationError(`${k} must be one of ${d.oneOf.join(", ")}`);
      if (d.code && !/^[A-Za-z0-9._-]+$/.test(v)) throw new ValidationError(`${k} may contain only letters, numbers, . _ -`);
      if (d.path && !/^[A-Za-z]:\\/.test(v)) throw new ValidationError(`${k} must be an absolute Windows path like D:\\folder`);
    }
    out[k] = k==="EnvVarsJson" && v ? seal(v) : v;
  }
  return out;
}

export async function insertRow(table, idCol, data, user) {
  const cols = Object.keys(data);
  const params = {};
  cols.forEach((c) => (params[c] = data[c]));
  params.__by = user.empid || user.userid;
  const r = await db.one(
    `INSERT INTO dbo.${table} (${cols.join(", ")}, CreatedBy) OUTPUT INSERTED.${idCol}
     VALUES (${cols.map((c) => "@" + c).join(", ")}, @__by)`,
    params
  );
  return r[idCol];
}

export async function updateRow(table, idCol, id, data, user) {
  const cols = Object.keys(data);
  if (!cols.length) return;
  const params = { __id: id, __by: user.empid || user.userid };
  cols.forEach((c) => (params[c] = data[c]));
  await db.query(
    `UPDATE dbo.${table} SET ${cols.map((c) => `${c} = @${c}`).join(", ")}, UpdatedBy = @__by, UpdatedAt = SYSDATETIME()
      WHERE ${idCol} = @__id`,
    params
  );
}
