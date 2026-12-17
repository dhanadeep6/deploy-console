/** Shared lookups used by git / config / logs / monitor features */
import { db } from "../database/connection.js";

export const safeName = (v) => String(v).replace(/[^A-Za-z0-9._-]/g, "_");
export const splitList = (v) => String(v || "").split(/[;,\n]/).map((x) => x.trim()).filter(Boolean);

export const processPrefix = (t) =>
  t.ProcessPrefix || `${safeName(t.AppCode)}-${safeName(t.EnvName)}-${safeName(t.ComponentCode)}`;
export const farmName = (t) =>
  (t.FarmName || `fleet-${safeName(t.AppCode)}-${safeName(t.EnvName)}-${safeName(t.ComponentCode)}`).toLowerCase();

const TARGET_SQL = `
  SELECT t.*, c.ComponentCode, c.Kind, c.Runtime, c.HostingMode, c.SharedFiles, c.HealthPath, c.HealthTimeoutSec, c.LogPaths,
         e.EnvName, e.IsProduction, e.TargetServerId, e.SourceServerId, a.AppId, a.AppCode, a.DisplayName,
         s.ServerName, s.HostName, s.AgentRoot, s.Pm2Home, s.GitRoot, r.Port AS ActivePort
    FROM dbo.tbl_ComponentTarget t
    JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
    JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
    JOIN dbo.tbl_App a ON a.AppId = c.AppId
    JOIN dbo.tbl_Server s ON s.ServerId = e.TargetServerId
    LEFT JOIN dbo.tbl_Release r ON r.ReleaseId = t.ActiveReleaseId`;

export async function loadTargetFull(targetId) {
  return db.one(`${TARGET_SQL} WHERE t.TargetId = @id`, { id: Number(targetId) });
}

export async function targetsOnServer(serverId) {
  return db.rows(`${TARGET_SQL} WHERE e.TargetServerId = @s AND t.IsActive = 1 AND c.IsActive = 1 AND e.IsActive = 1 AND a.IsActive = 1`, { s: serverId });
}

export async function allActiveTargets() {
  return db.rows(`${TARGET_SQL} WHERE t.IsActive = 1 AND c.IsActive = 1 AND e.IsActive = 1 AND a.IsActive = 1`);
}

export async function latestStatus(serverId) {
  const r = await db.one(`SELECT * FROM dbo.tbl_ServerStatus WHERE ServerId = @s`, { s: serverId });
  if (!r) return null;
  return { ...r, status: r.StatusJson ? JSON.parse(r.StatusJson) : null, StatusJson: undefined };
}

/** port the live slot listens on (release row, else blue/green config) */
export function livePort(t) {
  if (t.ActivePort) return t.ActivePort;
  if (t.ActiveSlot === "blue") return t.BluePort;
  if (t.ActiveSlot === "green") return t.GreenPort;
  return null;
}
