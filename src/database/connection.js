import sql from "mssql";
import { config } from "../config.js";

const base = () => ({
  server: config.sql.server,
  port: config.sql.port,
  user: config.sql.user,
  password: config.sql.password,
  options: {
    instanceName: config.sql.port ? undefined : config.sql.instance,
    encrypt: config.sql.encrypt,
    trustServerCertificate: config.sql.trustCert,
    enableArithAbort: true,
    useUTC: false, // v2.3: DATETIME2 columns hold server local time
  },
  pool: { max: 20, min: 1, idleTimeoutMillis: 30000 },
  requestTimeout: 60000,
  connectionTimeout: 15000,
});

let appPool, accessPool, inventory;

export async function initDb() {
  if (config.sqlite) {
    inventory = (await import('./sqlite.js')).openInventory()
    return
  }
  appPool = await new sql.ConnectionPool({ ...base(), database: config.sql.appDb }).connect();
  accessPool = await new sql.ConnectionPool({ ...base(), database: config.sql.accessDb }).connect();
  appPool.on("error", (e) => console.error("App DB pool error:", e.message));
  accessPool.on("error", (e) => console.error("Access DB pool error:", e.message));
}

/** Run a parameterised query. params = { name: value } or { name: [sql.Type, value] } */
async function run(pool, text, params = {}) {
  if (inventory) return inventory.query(text,params)
  const req = pool.request();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) req.input(k, v[0], v[1]);
    else req.input(k, v === undefined ? null : v);
  }
  return req.query(text);
}

export const db = {
  sql,
  query: (text, params) => run(appPool, text, params),
  rows: async (text, params) => (await run(appPool, text, params)).recordset,
  one: async (text, params) => (await run(appPool, text, params)).recordset?.[0] || null,
  access: (text, params) => run(accessPool, text, params),
  /** Execute fn(tx-bound query) inside a transaction */
  close: () => inventory?.close(),
  sqlite: config.sqlite,
  async tx(fn) {
    if (inventory) return inventory.tx(fn)
    const t = new sql.Transaction(appPool);
    await t.begin();
    try {
      const q = (text, params = {}) => {
        const r = new sql.Request(t);
        for (const [k, v] of Object.entries(params)) r.input(k, v === undefined ? null : v);
        return r.query(text);
      };
      const out = await fn(q);
      await t.commit();
      return out;
    } catch (e) {
      try { await t.rollback(); } catch {}
      throw e;
    }
  },
};

export async function getSetting(key, fallback = null) {
  const r = await db.one("SELECT SettingValue FROM dbo.tbl_Setting WHERE SettingKey=@k", { k: key });
  return r?.SettingValue ?? fallback;
}
