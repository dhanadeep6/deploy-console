import { unseal } from '../services/crypto.service.js'
import { repoPathOn } from "../services/repo-path.js";
import fs from "node:fs/promises";
import path from "node:path";
import { db, getSetting } from "../database/connection.js";
import { config } from "../config.js";
import { registerWorkflow } from "../services/jobs.service.js";
import { decrypt } from "../services/crypto.service.js";
import {
  runAgentScript, robocopy, syncAgentScripts, checkAdminShare, toUnc, winJoin,
} from "../services/exec.service.js";

/* ------------------------------------------------------------------ helpers */
export async function loadServer(id) {
  const s = await db.one(`SELECT * FROM dbo.tbl_Server WHERE ServerId = @id`, { id });
  if (!s) throw new Error(`Server ${id} not found`);
  return s;
}
const splitList = (v) => String(v || "").split(/[;,\n]/).map((x) => x.trim()).filter(Boolean);
const safeName = (v) => String(v).replace(/[^A-Za-z0-9._-]/g, "_");
const SKIP_DIRS = [".git", "node_modules", ".venv", "venv", "__pycache__", ".deploy"];

async function requireReady(server, ctx) {
  if (!server.IsActive) throw new Error(`Server ${server.ServerName} is disabled`);
  if (server.Status !== "Ready") {
    ctx.log(`Warning: server ${server.ServerName} status is '${server.Status}'. Run "Set up server" if this step fails.`, "warn");
  }
}

function targetParams(comp, tgt, server, app, env) {
  return {
    appCode: app.AppCode,
    envName: env.EnvName,
    componentCode: comp.ComponentCode,
    runtime: comp.Runtime,
    hostingMode: comp.HostingMode,
    deployRoot: tgt.DeployRoot,
    sharedFiles: splitList(comp.SharedFiles),
    siteName: tgt.IisSiteName,
    siteBindings: tgt.SiteBindings,
    appPoolName: tgt.AppPoolName,
    bluePort: tgt.BluePort,
    greenPort: tgt.GreenPort,
    processPrefix: tgt.ProcessPrefix || `${safeName(app.AppCode)}-${safeName(env.EnvName)}-${safeName(comp.ComponentCode)}`,
    installCommand: comp.InstallCommand,
    entryPoint: comp.EntryPoint,
    startArgs: comp.StartArgs,
    healthPath: comp.HealthPath || "/",
    healthTimeoutSec: comp.HealthTimeoutSec || 90,
    envVars: tgt.EnvVarsJson ? JSON.parse(unseal(tgt.EnvVarsJson)) : {},
    switchMode: tgt.SwitchMode,
    farmName: tgt.FarmName || `fleet-${safeName(app.AppCode)}-${safeName(env.EnvName)}-${safeName(comp.ComponentCode)}`.toLowerCase(),
    webConfigPath: tgt.WebConfigPath,
    ruleName: tgt.RuleName,
    drainSeconds: tgt.DrainSeconds,
    pythonExe: server.PythonExe || "",
    pm2Home: server.Pm2Home || "",
  };
}

/* ------------------------------------------------------------------ BOOTSTRAP */
registerWorkflow(
  "BOOTSTRAP",
  async (ctx, p) => {
    const server = await loadServer(p.serverId);
    let facts = null;
    try {
      await ctx.step("Check admin share access", server.ServerName, async () => {
        const root = await checkAdminShare(server);
        ctx.log(`Admin share reachable: ${root}`);
      });
      await ctx.step("Create agent folders", server.ServerName, async () => {
        for (const sub of ["scripts", "jobs", "packages", "incoming", "logs"]) {
          const d = toUnc(server.HostName, winJoin(server.AgentRoot, sub));
          await fs.mkdir(d, { recursive: true });
          ctx.log(`  ok ${d}`);
        }
        const g = toUnc(server.HostName, server.GitRoot);
        await fs.mkdir(g, { recursive: true });
        ctx.log(`  ok ${g}`);
      });
      await ctx.step("Copy deployment scripts", server.ServerName, () => syncAgentScripts(server, ctx.log));
      facts = await ctx.step("Configure server (git, IIS, ARR, PM2, Python)", server.ServerName, () =>
        runAgentScript(server, "Bootstrap-Server.ps1", {
          gitRoot: server.GitRoot,
          agentRoot: server.AgentRoot,
          pm2Home: server.Pm2Home || "",
          pythonExe: server.PythonExe || "",
          installPm2: p.installPm2 !== false,
          enableArrProxy: p.enableArrProxy !== false,
        }, { jobId: ctx.jobId, tag: "bootstrap", log: ctx.log, shouldCancel: ctx.shouldCancel })
      );
      const status = facts.ready ? "Ready" : "Failed";
      await db.query(
        `UPDATE dbo.tbl_Server SET Status = @s, FactsJson = @f, LastBootstrapAt = SYSDATETIME(), LastBootstrapJob = @j WHERE ServerId = @id`,
        { s: status, f: JSON.stringify(facts), j: ctx.jobId, id: server.ServerId }
      );
      if (!facts.ready) throw new Error(`Server not ready: ${(facts.missing || []).join(", ")}`);
      return { server: server.ServerName, facts };
    } catch (e) {
      if (!facts) {
        await db.query(`UPDATE dbo.tbl_Server SET Status = N'Failed', LastBootstrapJob = @j WHERE ServerId = @id`, { j: ctx.jobId, id: server.ServerId });
      }
      throw e;
    }
  },
  (p) => [`server:${p.serverId}`]
);

/* ------------------------------------------------------------------ DEPLOY */
async function loadDeployModel(p) {
  const app = await db.one(`SELECT * FROM dbo.tbl_App WHERE AppId = @id`, { id: p.appId });
  if (!app) throw new Error("Application not found");
  const env = await db.one(`SELECT * FROM dbo.tbl_AppEnvironment WHERE EnvId = @id AND AppId = @a`, { id: p.envId, a: p.appId });
  if (!env) throw new Error("Environment not found");
  const comps = await db.rows(
    `SELECT c.*, t.TargetId, t.DeployRoot, t.IisSiteName, t.SiteBindings, t.AppPoolName, t.BluePort, t.GreenPort,
            t.ProcessPrefix, t.SwitchMode, t.FarmName, t.WebConfigPath, t.RuleName, t.EnvVarsJson, t.DrainSeconds, t.ActiveSlot
       FROM dbo.tbl_AppComponent c
       LEFT JOIN dbo.tbl_ComponentTarget t ON t.ComponentId = c.ComponentId AND t.EnvId = @env AND t.IsActive = 1
      WHERE c.AppId = @app AND c.IsActive = 1`,
    { app: p.appId, env: p.envId }
  );
  const selected = comps.filter((c) => (p.componentIds || []).map(Number).includes(c.ComponentId));
  if (!selected.length) throw new Error("No components selected");
  for (const c of selected) if (!c.TargetId) throw new Error(`Component '${c.ComponentCode}' has no deploy target configured for '${env.EnvName}'`);
  // backend first, then frontend - new API is live before the UI that calls it
  selected.sort((a, b) => (a.Kind === b.Kind ? 0 : a.Kind === "backend" ? -1 : 1));
  return { app, env, selected };
}

registerWorkflow(
  "DEPLOY",
  async (ctx, p) => {
    const { app, env, selected } = await loadDeployModel(p);
    const source = await loadServer(p.sourceServerId || env.SourceServerId);
    const target = await loadServer(p.targetServerId || env.TargetServerId);
    const branch = p.branch || env.Branch;
    await requireReady(source, ctx);
    await requireReady(target, ctx);
    ctx.log(`${app.DisplayName} → ${env.EnvName} | ${source.ServerName} → ${target.ServerName} | branch ${branch} | ${selected.map((c) => c.ComponentCode).join(", ")}`);

    await ctx.step("Sync deployment scripts", `${source.ServerName}, ${target.ServerName}`, async () => {
      await syncAgentScripts(source, ctx.log);
      if (target.ServerId !== source.ServerId) await syncAgentScripts(target, ctx.log);
    });

    const pkgRoot = winJoin(source.AgentRoot, "packages", safeName(app.AppCode), String(ctx.jobId));
    const keepPackages = Number(await getSetting("KeepPackages", "5"));
    const prep = await ctx.step(`Get code & build (${branch})`, source.ServerName, () =>
      runAgentScript(source, "Prepare-Source.ps1", {
        mode: "deploy",
        repoPath: repoPathOn(source, app.RepoFolder),
        repoUrl: app.RepoUrl || "",
        branch,
        commit: p.commit || "",
        syncMode: p.syncMode || "pull",
        packageRoot: pkgRoot,
        keepPackages,
        components: selected.map((c) => ({
          code: c.ComponentCode,
          hostingMode: c.HostingMode,
          runtime: c.Runtime,
          subdir: c.SourceSubdir || ".",
          buildCommand: p.skipBuild ? "" : c.BuildCommand || "",
          buildOutputDir: c.BuildOutputDir || "",
          exclude: splitList(c.ExcludeList),
        })),
      }, { jobId: ctx.jobId, tag: "prepare", log: ctx.log, shouldCancel: ctx.shouldCancel })
    );
    ctx.log(`Commit ${prep.commit} (${prep.commitMessage || ""})`);
    await db.query(`UPDATE dbo.tbl_Job SET CommitHash = @c WHERE JobId = @j`, { c: prep.commit, j: ctx.jobId });

    const results = [];
    for (const c of selected) {
      const incomingLocal = winJoin(target.AgentRoot, "incoming", safeName(app.AppCode), String(ctx.jobId), safeName(c.ComponentCode));
      await ctx.step(`Transfer ${c.ComponentCode}`, `${source.ServerName} → ${target.ServerName}`, async () => {
        const src = toUnc(source.HostName, winJoin(pkgRoot, safeName(c.ComponentCode)));
        const dst = toUnc(target.HostName, incomingLocal);
        await fs.mkdir(dst, { recursive: true });
        await robocopy(src, dst, { mode: "mirror", log: ctx.log, shouldCancel: ctx.shouldCancel });
      });

      const tp = targetParams(c, c, target, app, env);
      const script = c.HostingMode === "iis-static" ? "Deploy-Static.ps1" : "Deploy-Service.ps1";
      let out;
      try {
        out = await ctx.step(`Deploy ${c.ComponentCode} (blue/green)`, target.ServerName, () =>
          runAgentScript(target, script, {
            ...tp,
            incomingPath: incomingLocal,
            release: { jobId: ctx.jobId, commit: prep.commit, branch, by: ctx.job.RequestedBy },
          }, { jobId: ctx.jobId, tag: `deploy-${safeName(c.ComponentCode)}`, log: ctx.log, shouldCancel: ctx.shouldCancel })
        );
      } catch (e) {
        await db.query(
          `INSERT INTO dbo.tbl_Release (TargetId, JobId, Branch, CommitHash, Slot, Port, Status, DeployedBy)
           VALUES (@t, @j, @b, @c, N'-', NULL, N'Failed', @by)`,
          { t: c.TargetId, j: ctx.jobId, b: branch, c: prep.commit, by: ctx.job.RequestedBy }
        );
        throw e;
      }

      await db.tx(async (q) => {
        await q(`UPDATE dbo.tbl_Release SET Status = N'Previous' WHERE TargetId = @t AND Status = N'Active'`, { t: c.TargetId });
        const rel = await q(
          `INSERT INTO dbo.tbl_Release (TargetId, JobId, Branch, CommitHash, Slot, Port, Status, DeployedBy)
           OUTPUT INSERTED.ReleaseId VALUES (@t, @j, @b, @c, @s, @port, N'Active', @by)`,
          { t: c.TargetId, j: ctx.jobId, b: branch, c: prep.commit, s: out.activeSlot, port: out.port || null, by: ctx.job.RequestedBy }
        );
        await q(`UPDATE dbo.tbl_ComponentTarget SET ActiveSlot = @s, ActiveReleaseId = @r WHERE TargetId = @t`,
          { s: out.activeSlot, r: rel.recordset[0].ReleaseId, t: c.TargetId });
      });
      results.push({ component: c.ComponentCode, ...out });
      ctx.log(`✔ ${c.ComponentCode} live on slot ${out.activeSlot}${out.port ? ` (port ${out.port})` : ""}`);
    }

    await ctx.step("Clean up", target.ServerName, async () => {
      const inc = toUnc(target.HostName, winJoin(target.AgentRoot, "incoming", safeName(app.AppCode), String(ctx.jobId)));
      await fs.rm(inc, { recursive: true, force: true }).catch((e) => ctx.log(`cleanup: ${e.message}`, "warn"));
      ctx.log("Incoming files removed");
    });
    return { commit: prep.commit, branch, source: source.ServerName, target: target.ServerName, components: results };
  },
  async (p) => {
    const tg = await db.rows(
      `SELECT TargetId FROM dbo.tbl_ComponentTarget WHERE EnvId = @e AND ComponentId IN (SELECT value FROM STRING_SPLIT(@ids, ','))`,
      { e: p.envId, ids: (p.componentIds || []).join(",") }
    );
    const env = await db.one(`SELECT SourceServerId FROM dbo.tbl_AppEnvironment WHERE EnvId = @e`, { e: p.envId });
    const src = p.sourceServerId || env?.SourceServerId;
    return [`app:${p.appId}:env:${p.envId}`, `repo:${src}:${p.appId}`, ...tg.map((t) => `target:${t.TargetId}`)];
  }
);

/* ------------------------------------------------------------------ ROLLBACK */
registerWorkflow(
  "ROLLBACK",
  async (ctx, p) => {
    const row = await db.one(
      `SELECT t.*, c.ComponentCode, c.Kind, c.Runtime, c.HostingMode, c.SharedFiles, c.InstallCommand, c.EntryPoint, c.StartArgs,
              c.HealthPath, c.HealthTimeoutSec, e.EnvName, e.TargetServerId, a.AppCode, a.DisplayName
         FROM dbo.tbl_ComponentTarget t
         JOIN dbo.tbl_AppComponent c ON c.ComponentId = t.ComponentId
         JOIN dbo.tbl_AppEnvironment e ON e.EnvId = t.EnvId
         JOIN dbo.tbl_App a ON a.AppId = c.AppId
        WHERE t.TargetId = @id`,
      { id: p.targetId }
    );
    if (!row) throw new Error("Deploy target not found");
    const target = await loadServer(p.targetServerId || row.TargetServerId);
    await ctx.step("Sync deployment scripts", target.ServerName, () => syncAgentScripts(target, ctx.log));
    const tp = targetParams(row, row, target, { AppCode: row.AppCode }, { EnvName: row.EnvName });
    const out = await ctx.step(`Roll back ${row.ComponentCode}`, target.ServerName, () =>
      runAgentScript(target, "Rollback.ps1", tp, { jobId: ctx.jobId, tag: "rollback", log: ctx.log, shouldCancel: ctx.shouldCancel })
    );
    await db.tx(async (q) => {
      await q(`UPDATE dbo.tbl_Release SET Status = N'RolledBack' WHERE TargetId = @t AND Status = N'Active'`, { t: row.TargetId });
      const prev = await q(
        `SELECT TOP 1 ReleaseId FROM dbo.tbl_Release WHERE TargetId = @t AND Status = N'Previous' AND Slot = @s ORDER BY ReleaseId DESC`,
        { t: row.TargetId, s: out.activeSlot }
      );
      const relId = prev.recordset[0]?.ReleaseId || null;
      if (relId) await q(`UPDATE dbo.tbl_Release SET Status = N'Active' WHERE ReleaseId = @r`, { r: relId });
      await q(`UPDATE dbo.tbl_ComponentTarget SET ActiveSlot = @s, ActiveReleaseId = @r WHERE TargetId = @t`,
        { s: out.activeSlot, r: relId, t: row.TargetId });
    });
    return { component: row.ComponentCode, ...out };
  },
  (p) => [`target:${p.targetId}`]
);

/* ------------------------------------------------------------------ MOVE (code copy server → server) */
registerWorkflow(
  "MOVE",
  async (ctx, p) => {
    const app = await db.one(`SELECT * FROM dbo.tbl_App WHERE AppId = @id`, { id: p.appId });
    if (!app) throw new Error("Application not found");
    const source = await loadServer(p.sourceServerId);
    const target = await loadServer(p.targetServerId);
    await requireReady(source, ctx);
    await requireReady(target, ctx);
    const destPath = p.destPath || repoPathOn(target, app.RepoFolder);
    await ctx.step("Sync deployment scripts", source.ServerName, () => syncAgentScripts(source, ctx.log));

    const pkgRoot = winJoin(source.AgentRoot, "packages", safeName(app.AppCode), String(ctx.jobId));
    const keepPackages = Number(await getSetting("KeepPackages", "5"));
    const prep = await ctx.step(`Snapshot repository (${p.branch || "current"})`, source.ServerName, () =>
      runAgentScript(source, "Prepare-Source.ps1", {
        mode: "snapshot",
        repoPath: repoPathOn(source, app.RepoFolder),
        repoUrl: app.RepoUrl || "",
        branch: p.branch || "",
        syncMode: p.syncMode || "none",
        packageRoot: pkgRoot,
        includeGit: p.includeGit !== false,
        keepPackages,
        components: [],
      }, { jobId: ctx.jobId, tag: "snapshot", log: ctx.log, shouldCancel: ctx.shouldCancel })
    );
    await ctx.step(`Copy to ${destPath}`, `${source.ServerName} → ${target.ServerName}`, async () => {
      const src = toUnc(source.HostName, winJoin(pkgRoot, "snapshot"));
      const dst = toUnc(target.HostName, destPath);
      await fs.mkdir(dst, { recursive: true });
      await robocopy(src, dst, {
        mode: p.mirror ? "mirror" : "copy",
        excludeDirs: p.mirror ? ["node_modules", ".venv", "venv"] : [],
        log: ctx.log, shouldCancel: ctx.shouldCancel,
      });
    });
    return { commit: prep.commit, source: source.ServerName, target: target.ServerName, destPath };
  },
  (p) => [`move:${p.targetServerId}:${p.appId}`, `repo:${p.sourceServerId}:${p.appId}`]
);

/* ------------------------------------------------------------------ CERT_INSTALL */
registerWorkflow(
  "CERT_INSTALL",
  async (ctx, p) => {
    const cert = await db.one(`SELECT * FROM dbo.tbl_Certificate WHERE CertId = @id`, { id: p.certId });
    if (!cert) throw new Error("Certificate not found");
    const server = await loadServer(p.serverId);
    await ctx.step("Sync deployment scripts", server.ServerName, () => syncAgentScripts(server, ctx.log));
    const remoteLocal = winJoin(server.AgentRoot, "jobs", String(ctx.jobId), safeName(cert.FileName));
    await ctx.step("Copy certificate", server.ServerName, async () => {
      const dst = toUnc(server.HostName, remoteLocal);
      await fs.mkdir(path.win32.dirname(dst), { recursive: true });
      await fs.copyFile(path.join(config.paths.certs, cert.FileName), dst);
      ctx.log(`Copied ${cert.FileName}`);
    });
    let out;
    try {
      out = await ctx.step(`Import${p.siteName ? " & bind to " + p.siteName : ""}`, server.ServerName, () =>
        runAgentScript(server, "Install-Certificate.ps1", {
          pfxPath: remoteLocal,
          password: cert.PasswordEnc ? decrypt(cert.PasswordEnc) : "",
          siteName: p.siteName || "",
          hostName: p.hostName || "",
          port: Number(p.port || 443),
        }, { jobId: ctx.jobId, tag: "cert", log: ctx.log, shouldCancel: ctx.shouldCancel })
      );
    } finally {
      await fs.rm(toUnc(server.HostName, remoteLocal), { force: true }).catch(() => {});
    }
    await db.query(
      `UPDATE dbo.tbl_Certificate SET Thumbprint = @t, Subject = @s, ExpiresOn = @e WHERE CertId = @id`,
      { t: out.thumbprint, s: out.subject, e: out.notAfter ? new Date(out.notAfter) : null, id: cert.CertId }
    );
    await db.query(
      `INSERT INTO dbo.tbl_ServerCertificate (CertId, ServerId, BoundSite, BoundHost, BoundPort, InstalledBy, JobId)
       VALUES (@c, @s, @site, @h, @p, @by, @j)`,
      { c: cert.CertId, s: server.ServerId, site: p.siteName || null, h: p.hostName || null, p: p.siteName ? Number(p.port || 443) : null, by: ctx.job.RequestedBy, j: ctx.jobId }
    );
    return out;
  },
  (p) => [`server:${p.serverId}:cert`]
);
