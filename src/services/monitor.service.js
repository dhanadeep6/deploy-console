/**
 * Monitoring: collects a status snapshot of every Ready server on an interval (Get-Status.ps1),
 * runs health checks of every live component ON the server, and raises / resolves events.
 */
import { db, getSetting } from "../database/connection.js";
import { runAgentScript, ensureScripts } from "./exec.service.js";
import { targetsOnServer, livePort, processPrefix } from "./lookup.service.js";

const busy = new Set();

async function raise(key, { severity, kind, serverId, appId, targetId, message }) {
  const open = await db.one(`SELECT EventId FROM dbo.tbl_MonitorEvent WHERE EventKey = @k AND ResolvedAt IS NULL`, { k: key });
  if (open) return;
  await db.query(
    `INSERT INTO dbo.tbl_MonitorEvent (EventKey, Severity, Kind, ServerId, AppId, TargetId, Message)
     VALUES (@k, @sev, @kind, @s, @a, @t, @m)`,
    { k: key, sev: severity, kind, s: serverId ?? null, a: appId ?? null, t: targetId ?? null, m: String(message).substring(0, 1000) }
  );
}

async function resolve(key, recoveryMessage, meta = {}) {
  const r = await db.query(`UPDATE dbo.tbl_MonitorEvent SET ResolvedAt = SYSDATETIME() WHERE EventKey = @k AND ResolvedAt IS NULL`, { k: key });
  if (r.rowsAffected?.[0] && recoveryMessage) {
    await db.query(
      `INSERT INTO dbo.tbl_MonitorEvent (EventKey, Severity, Kind, ServerId, AppId, TargetId, Message, ResolvedAt)
       VALUES (@k, N'info', N'RECOVERED', @s, @a, @t, @m, SYSDATETIME())`,
      { k: key + ":recovered", s: meta.serverId ?? null, a: meta.appId ?? null, t: meta.targetId ?? null, m: recoveryMessage }
    );
  }
}

export async function collectServer(server, { log } = {}) {
  if (busy.has(server.ServerId)) return { skipped: true };
  busy.add(server.ServerId);
  try {
    const targets = (await targetsOnServer(server.ServerId)).filter((t) => t.ActiveSlot);
    const healthChecks = targets.map((t) =>
      t.HostingMode === "service"
        ? { key: `target:${t.TargetId}`, port: livePort(t), path: t.HealthPath || "/" }
        : { key: `target:${t.TargetId}`, site: t.IisSiteName }
    );
    let status, error = null;
    try {
      await ensureScripts(server);
      status = await runAgentScript(server, "Get-Status.ps1", { pm2Home: server.Pm2Home || "", healthChecks }, { tag: "status", log, timeoutSec: 120 });
    } catch (e) {
      error = e.message;
    }
    const prev = await db.one(`SELECT StatusJson FROM dbo.tbl_ServerStatus WHERE ServerId = @s`, { s: server.ServerId });
    const prevStatus = prev?.StatusJson ? JSON.parse(prev.StatusJson) : null;
    await db.query(
      `MERGE dbo.tbl_ServerStatus AS t USING (SELECT @s AS ServerId) x ON t.ServerId = x.ServerId
       WHEN MATCHED THEN UPDATE SET CollectedAt = SYSDATETIME(), Reachable = @r, ErrorMessage = @e, StatusJson = COALESCE(@j, t.StatusJson)
       WHEN NOT MATCHED THEN INSERT (ServerId, CollectedAt, Reachable, ErrorMessage, StatusJson) VALUES (@s, SYSDATETIME(), @r, @e, @j);`,
      { s: server.ServerId, r: !error, e: error, j: status ? JSON.stringify(status) : null }
    );
    await evaluate(server, targets, status, prevStatus, error);
    return { status, error };
  } finally {
    busy.delete(server.ServerId);
  }
}

async function evaluate(server, targets, status, prevStatus, error) {
  const sk = `server:${server.ServerId}:unreachable`;
  if (error) {
    await raise(sk, { severity: "critical", kind: "SERVER_UNREACHABLE", serverId: server.ServerId, message: `${server.ServerName} not reachable: ${error}` });
    return;
  }
  await resolve(sk, `${server.ServerName} reachable again`, { serverId: server.ServerId });

  const warnGB = Number(await getSetting("DiskWarnGB", "10"));
  for (const d of status.disks || []) {
    const k = `server:${server.ServerId}:disk:${d.name}`;
    if (d.freeGB < warnGB) await raise(k, { severity: "warn", kind: "DISK_LOW", serverId: server.ServerId, message: `${server.ServerName} drive ${d.name}: only ${d.freeGB} GB free` });
    else await resolve(k, `${server.ServerName} drive ${d.name}: ${d.freeGB} GB free`, { serverId: server.ServerId });
  }

  for (const t of targets) {
    const key = `target:${t.TargetId}`;
    const label = `${t.DisplayName} / ${t.ComponentCode} (${t.EnvName}) on ${server.ServerName}`;
    const meta = { serverId: server.ServerId, appId: t.AppId, targetId: t.TargetId };
    const h = (status.health || []).find((x) => x.key === key);
    if (h && !h.ok) {
      await raise(`${key}:down`, { severity: "critical", kind: "COMPONENT_DOWN", ...meta, message: `${label} is DOWN (${h.error || "HTTP " + h.code})` });
    } else if (h) {
      await resolve(`${key}:down`, `${label} is UP again`, meta);
    }
    if (t.HostingMode === "service") {
      const name = `${processPrefix(t)}-${t.ActiveSlot}`;
      const p = (status.pm2 || []).find((x) => x.name === name);
      const pp = (prevStatus?.pm2 || []).find((x) => x.name === name);
      if (!p) await raise(`${key}:proc`, { severity: "critical", kind: "PROCESS_MISSING", ...meta, message: `${label}: PM2 process ${name} not found` });
      else if (p.status !== "online") await raise(`${key}:proc`, { severity: "critical", kind: "PROCESS_STOPPED", ...meta, message: `${label}: PM2 process ${name} is ${p.status}` });
      else await resolve(`${key}:proc`, `${label}: PM2 process ${name} online`, meta);
      if (p && pp && p.restarts > pp.restarts && p.pmId === pp.pmId) {
        await db.query(
          `INSERT INTO dbo.tbl_MonitorEvent (EventKey, Severity, Kind, ServerId, AppId, TargetId, Message, ResolvedAt)
           VALUES (@k, N'warn', N'PROCESS_RESTARTED', @s, @a, @t, @m, SYSDATETIME())`,
          { k: `${key}:restart:${Date.now()}`, s: server.ServerId, a: t.AppId, t: t.TargetId, m: `${label}: ${name} restarted ${p.restarts - pp.restarts} time(s) since last check` }
        );
      }
    }
  }
}

export async function collectAll() {
  const servers = await db.rows(`SELECT * FROM dbo.tbl_Server WHERE IsActive = 1 AND Status = N'Ready'`);
  await Promise.all(servers.map((s) => collectServer(s).catch((e) => console.error("monitor", s.ServerName, e.message))));
}

export function startMonitor() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const min = Number(await getSetting("MonitorIntervalMin", "5"));
      const last = Number(tick.last || 0);
      if (min > 0 && Date.now() - last >= min * 60 * 1000) { tick.last = Date.now(); await collectAll(); }
    } catch (e) { console.error("monitor tick", e.message); } finally { running = false; }
  };
  tick.last = Date.now() - 4 * 60 * 1000; // first run ~1 minute after start
  setInterval(tick, 30 * 1000).unref();
}
