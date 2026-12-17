// npm run check  -> verifies .env, both databases, access table, PsExec and folders
import fs from "node:fs";
import { config } from "../src/config.js";
import { initDb, db, getSetting } from "../src/database/connection.js";

const ok = (m) => console.log("  \u2714", m);
const bad = (m) => { console.log("  \u2716", m); process.exitCode = 1; };

console.log("Deploy Console - self check\n");
try {
  await initDb();
  if (db.sqlite) {
    const check = await db.one('PRAGMA quick_check')
    if (check.quick_check !== 'ok') bad('SQLite consistency check failed')
    else ok('SQLite inventory and local authentication')
    db.close()
  } else {
    ok(`SQL connected: ${config.sql.server}\\${config.sql.instance || ""}`);
    const t = await db.one(`SELECT COUNT(*) n FROM sys.tables WHERE name IN ('tbl_Server','tbl_App','tbl_Job','tbl_AuditLog','tbl_Setting')`);
    t.n === 5 ? ok(`${config.sql.appDb} schema present`) : bad(`${config.sql.appDb} schema incomplete - run database/sql-server/01-schema.sql`);
    const a = await db.access(`SELECT COUNT(*) n FROM dbo.ConsoleAccess WHERE APPN LIKE @p AND STS = 1`, { p: `${config.accessPrefix}:%` });
    ok(`${config.sql.accessDb}.dbo.ConsoleAccess readable - ${a.recordset[0].n} active ${config.accessPrefix}:* rows`);
    const ps = await getSetting("PsExecPath");
    fs.existsSync(ps) ? ok(`PsExec found: ${ps}`) : bad(`PsExec not found at ${ps} - copy PsExec64.exe there or change Settings`);
  }
} catch (e) {
  bad(`Database: ${e.message}`);
}
fs.existsSync(config.paths.agentScripts) ? ok("agents/windows folder present") : bad("agents/windows folder missing");


process.exit();
