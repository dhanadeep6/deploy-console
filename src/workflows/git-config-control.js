import { repoPathOn } from "../services/repo-path.js";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { db } from "../database/connection.js";
import { registerWorkflow } from "../services/jobs.service.js";
import { decrypt } from "../services/crypto.service.js";
import { runAgentScript, syncAgentScripts, toUnc, winJoin } from "../services/exec.service.js";
import { loadTargetFull, processPrefix, livePort } from "../services/lookup.service.js";
import { collectServer } from "../services/monitor.service.js";
import { loadServer } from "./deployment.js";

/* ------------------------------------------------------------------ GIT */
registerWorkflow(
  "GIT",
  async (ctx, p) => {
    const app = await db.one(`SELECT * FROM dbo.tbl_App WHERE AppId = @id`, { id: p.appId });
    const server = await loadServer(p.serverId);
    await ctx.step("Sync deployment scripts", server.ServerName, () => syncAgentScripts(server, ctx.log));
    const out = await ctx.step(`git ${p.action}`, server.ServerName, () =>
      runAgentScript(server, "Git-Ops.ps1", {
        ...p.args,
        action: p.action,
        repoPath: repoPathOn(server, app.RepoFolder),
        repoUrl: app.RepoUrl || "",
        authorName: p.authorName || "",
        authorEmail: p.authorEmail || "",
      }, { jobId: ctx.jobId, tag: "git", log: ctx.log, shouldCancel: ctx.shouldCancel })
    );
    if (p.action === "tag" && p.release) {
      await db.query(
        `INSERT INTO dbo.tbl_GitRelease (AppId, ServerId, TagName, CommitHash, Title, Notes, Pushed, JobId, CreatedBy, CreatedName)
         VALUES (@a, @s, @tag, @c, @title, @notes, @pushed, @j, @by, @name)`,
        { a: app.AppId, s: server.ServerId, tag: p.args.tag, c: out.commit || null, title: p.release.title || p.args.tag,
          notes: p.release.notes || null, pushed: !!out.pushed, j: ctx.jobId, by: ctx.job.RequestedBy, name: ctx.job.RequestedName });
    }
    if (p.action === "delete-tag") {
      await db.query(`UPDATE dbo.tbl_GitRelease SET IsDeleted = 1 WHERE AppId = @a AND TagName = @t`, { a: app.AppId, t: p.args.tag });
    }
    return { ...out, server: server.ServerName };
  },
  (p) => [`repo:${p.serverId}:${p.appId}`]
);

/* ------------------------------------------------------------------ CONFIG_APPLY */
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

async function writeUnc(file, content) {
  await fs.mkdir(path.win32.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${Date.now()}`;
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, file);
}

async function restartService(ctx, t, server) {
  const name = `${processPrefix(t)}-${t.ActiveSlot}`;
  await runAgentScript(server, "Service-Control.ps1", {
    kind: "pm2", name, op: "restart", pm2Home: server.Pm2Home || "",
    healthPort: livePort(t), healthPath: t.HealthPath || "/", healthTimeoutSec: t.HealthTimeoutSec || 90,
  }, { jobId: ctx.jobId, tag: "restart", log: ctx.log, shouldCancel: ctx.shouldCancel });
}

registerWorkflow(
  "CONFIG_APPLY",
  async (ctx, p) => {
    const t = await loadTargetFull(p.targetId);
    if (!t) throw new Error("Deploy target not found");
    const server = await loadServer(t.TargetServerId);
    const v = await db.one(`SELECT * FROM dbo.tbl_ConfigFileVersion WHERE VersionId = @v AND TargetId = @t`, { v: p.versionId, t: t.TargetId });
    if (!v) throw new Error("Config version not found");
    const content = decrypt(v.ContentEnc);
    const sharedFile = toUnc(server.HostName, winJoin(t.DeployRoot, "shared", v.FileName));
    const liveFile = t.ActiveSlot ? toUnc(server.HostName, winJoin(t.DeployRoot, t.ActiveSlot, v.FileName)) : null;
    const prevShared = await fs.readFile(sharedFile, "utf8").catch(() => null);
    const prevLive = liveFile ? await fs.readFile(liveFile, "utf8").catch(() => null) : null;

    await ctx.step(`Write shared\\${v.FileName}`, server.ServerName, async () => {
      await writeUnc(sharedFile, content);
      ctx.log(`Saved ${winJoin(t.DeployRoot, "shared", v.FileName)} (${Buffer.byteLength(content)} bytes, sha ${sha(content).substring(0, 12)})`);
      ctx.log("Every future release of this component receives this file.");
    });

    let applied = false;
    if (p.applyNow && liveFile) {
      if (t.HostingMode === "service") await ctx.step("Sync deployment scripts", server.ServerName, () => syncAgentScripts(server, ctx.log));
      try {
        await ctx.step(`Apply to live slot (${t.ActiveSlot})`, server.ServerName, async () => {
          await writeUnc(liveFile, content);
          ctx.log(`Copied into ${winJoin(t.DeployRoot, t.ActiveSlot, v.FileName)}`);
          if (t.HostingMode === "service") {
            ctx.log("Restarting live process and waiting for health check…");
            await restartService(ctx, t, server);
          } else {
            ctx.log("IIS picks up the change automatically.");
          }
        });
        applied = true;
      } catch (e) {
        await ctx.step("Restore previous file (apply failed)", server.ServerName, async () => {
          if (prevShared != null) await writeUnc(sharedFile, prevShared); else await fs.rm(sharedFile, { force: true });
          if (prevLive != null) await writeUnc(liveFile, prevLive); else await fs.rm(liveFile, { force: true });
          ctx.log("Previous content restored", "warn");
          if (t.HostingMode === "service") await restartService(ctx, t, server).catch((x) => ctx.log(`Restart after restore failed: ${x.message}`, "error"));
        });
        throw new Error(`New config was not healthy and has been rolled back: ${e.message}`);
      }
    } else if (p.applyNow) {
      ctx.log("Component has no live release yet - file will be used by the first deploy.", "warn");
    }
    await db.query(`UPDATE dbo.tbl_ConfigFileVersion SET AppliedLive = @a, JobId = @j WHERE VersionId = @v`, { a: applied, j: ctx.jobId, v: v.VersionId });
    return { file: v.FileName, versionId: v.VersionId, appliedLive: applied };
  },
  (p) => [`target:${p.targetId}`]
);

/* ------------------------------------------------------------------ CONTROL */
registerWorkflow(
  "CONTROL",
  async (ctx, p) => {
    const server = await loadServer(p.serverId);
    await ctx.step("Sync deployment scripts", server.ServerName, () => syncAgentScripts(server, ctx.log));
    const params = { kind: p.kind, name: p.name, op: p.op, pm2Home: server.Pm2Home || "" };
    if (p.targetId && p.kind === "pm2" && p.op !== "stop") {
      const t = await loadTargetFull(p.targetId);
      const slot = p.name.endsWith("-blue") ? "blue" : p.name.endsWith("-green") ? "green" : null;
      if (t && slot) {
        params.healthPort = slot === "blue" ? t.BluePort : t.GreenPort;
        params.healthPath = t.HealthPath || "/";
        params.healthTimeoutSec = t.HealthTimeoutSec || 90;
      }
    }
    await ctx.step(`${p.op} ${p.kind} '${p.name}'`, server.ServerName, () =>
      runAgentScript(server, "Service-Control.ps1", params, { jobId: ctx.jobId, tag: "control", log: ctx.log, shouldCancel: ctx.shouldCancel })
    );
    await ctx.step("Refresh status", server.ServerName, () => collectServer(server, { log: () => {} }));
    return { server: server.ServerName, ...p };
  },
  (p) => [`control:${p.serverId}:${p.kind}:${p.name}`]
);
