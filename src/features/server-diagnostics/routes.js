/** Deploy Console v2.5 - read-only server notes for the Monitoring page (warnings from Get-Status). */
import { Router } from "express";
import { db } from "../../database/connection.js";
import { wrap } from "../../middleware/auth.js";

const r = Router();
r.get("/v25/server-notes", wrap(async (req, res) => {
  const rows = await db.rows(
    `SELECT s.ServerId, s.ServerName, st.CollectedAt, st.Reachable, st.ErrorMessage, st.StatusJson
       FROM dbo.tbl_Server s LEFT JOIN dbo.tbl_ServerStatus st ON st.ServerId = s.ServerId WHERE s.IsActive = 1`);
  res.json(rows.map((x) => {
    let s = null; try { s = x.StatusJson ? JSON.parse(x.StatusJson) : null; } catch { /* ignore */ }
    let error = x.ErrorMessage || null;
    if (error && /exited with code -1\b/.test(error)) error += " - the status script was stopped or ended before reporting a result. Open the newest Get-Status log in <AgentRoot>\\logs on this server to see the last step.";
    return { ServerId: x.ServerId, ServerName: x.ServerName, reachable: !!x.Reachable, error,
      warnings: s?.warnings || [], pm2State: s?.pm2State || null, iis: s?.iis || null, isAdmin: s?.isAdmin ?? null, scriptVersion: s?.scriptVersion || "older",
      health: (s?.health || []).length };
  }));
}));
export default r;
