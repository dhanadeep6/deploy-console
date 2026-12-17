import { encrypt as seal, unseal } from '../services/crypto.service.js'
/**
 * Job engine - persistent queue in tbl_Job, steps in tbl_JobStep, live log lines in tbl_JobLog.
 * Jobs declare lock keys; two jobs sharing a key never run at the same time
 * (e.g. two deploys to the same component target, or a bootstrap and a deploy on the same server).
 */
import { db } from "../database/connection.js";

const MAX_CONCURRENT = 4;
const running = new Map();   // jobId -> { locks }
const heldLocks = new Set();
const workflows = {};
let pumping = false;

export function registerWorkflow(type, fn, lockKeysFn) {
  workflows[type] = { fn, lockKeysFn };
}

export async function recoverInterruptedJobs() {
  await db.query(
    `UPDATE dbo.tbl_Job SET Status = N'Interrupted', EndedAt = SYSDATETIME(),
            ErrorMessage = N'Console restarted while job was running'
      WHERE Status IN (N'Running')`
  );
  await db.query(
    `UPDATE dbo.tbl_JobStep SET Status = N'Failed', EndedAt = SYSDATETIME() WHERE Status = N'Running'`
  );
  setTimeout(pump, 2000).unref();
}

export async function createJob({ type, title, appId, envId, sourceServerId, targetServerId, branch, components, params, user }) {
  for (const __g of __v30JobGuards) await __g({ type, title, appId, envId, sourceServerId, targetServerId, branch, components, params, user }); // fleet-V30-GUARD
  if (!workflows[type]) throw new Error(`Unknown job type ${type}`);
  const r = await db.one(
    `INSERT INTO dbo.tbl_Job (JobType, Title, AppId, EnvId, SourceServerId, TargetServerId, Branch, Components, ParamsJson, RequestedBy, RequestedName)
     OUTPUT INSERTED.JobId
     VALUES (@t, @title, @app, @env, @src, @tgt, @br, @comp, @p, @by, @name)`,
    {
      t: type, title, app: appId ?? null, env: envId ?? null, src: sourceServerId ?? null, tgt: targetServerId ?? null,
      br: branch ?? null, comp: components ?? null, p: seal(JSON.stringify(params || {})),
      by: user.empid || user.userid, name: user.name || user.userid,
    }
  );
  setImmediate(pump);
  return Number(r.JobId);
}

export async function requestCancel(jobId) {
  await db.query(
    `UPDATE dbo.tbl_Job SET CancelRequested = 1,
            Status = CASE WHEN Status = N'Queued' THEN N'Cancelled' ELSE Status END,
            EndedAt = CASE WHEN Status = N'Queued' THEN SYSDATETIME() ELSE EndedAt END
      WHERE JobId = @id`,
    { id: jobId }
  );
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    if (running.size >= MAX_CONCURRENT) return;
    const queued = await db.rows(`SELECT TOP 20 * FROM dbo.tbl_Job WHERE Status = N'Queued' ORDER BY JobId`);
    for (const job of queued) {
      if (running.size >= MAX_CONCURRENT) break;
      if (running.has(Number(job.JobId))) continue;
      const wf = workflows[job.JobType];
      if (!wf) continue;
      const params = JSON.parse(unseal(job.ParamsJson) || "{}");
      const locks = (await wf.lockKeysFn?.(params, job)) || [];
      if (locks.some((k) => heldLocks.has(k))) continue; // wait for lock
      locks.forEach((k) => heldLocks.add(k));
      running.set(Number(job.JobId), { locks });
      execute(job, params, wf).finally(() => {
        locks.forEach((k) => heldLocks.delete(k));
        running.delete(Number(job.JobId));
        setImmediate(pump);
      });
    }
  } catch (e) {
    console.error("Job pump error:", e.message);
  } finally {
    pumping = false;
  }
}
setInterval(pump, 5000).unref();

async function execute(job, params, wf) {
  const jobId = Number(job.JobId);
  const ctx = new JobContext(jobId, job);
  await db.query(`UPDATE dbo.tbl_Job SET Status = N'Running', StartedAt = SYSDATETIME() WHERE JobId = @id`, { id: jobId });
  ctx.log(`Job #${jobId} ${job.JobType} started - requested by ${job.RequestedName || job.RequestedBy}`);
  try {
    const result = await wf.fn(ctx, params, job);
    await ctx.flush();
    await db.query(
      `UPDATE dbo.tbl_Job SET Status = N'Succeeded', EndedAt = SYSDATETIME(), ResultJson = @r, CommitHash = COALESCE(@c, CommitHash)
        WHERE JobId = @id`,
      { id: jobId, r: JSON.stringify(result || {}), c: result?.commit || null }
    );
    ctx.log(`Job #${jobId} completed successfully`);
  } catch (e) {
    const cancelled = await ctx.isCancelled();
    ctx.log(`${cancelled ? "Cancelled" : "FAILED"}: ${e.message}`, "error");
    await db.query(
      `UPDATE dbo.tbl_Job SET Status = @s, EndedAt = SYSDATETIME(), ErrorMessage = @m WHERE JobId = @id`,
      { id: jobId, s: cancelled ? "Cancelled" : "Failed", m: String(e.message).substring(0, 2000) }
    );
  } finally {
    await ctx.flush();
    ctx.stop();
  }
}

export class JobContext {
  constructor(jobId, job) {
    this.jobId = jobId;
    this.job = job;
    this.seq = 0;
    this.stepId = null;
    this.buffer = [];
    this.timer = setInterval(() => this.flush(), 700);
    this.log = this.log.bind(this);
    this.shouldCancel = () => this.isCancelled();
  }

  stop() { clearInterval(this.timer); }

  log(line, lvl = "info") {
    const text = String(line ?? "").replace(/\u001b\[[0-9;]*m/g, "");
    for (const l of text.split(/\r?\n/)) {
      if (l.trim() === "") continue;
      this.buffer.push({ stepId: this.stepId, lvl, line: l.substring(0, 3990) });
    }
  }

  async flush() {
    if (!this.buffer.length || this.flushing) return;
    this.flushing = true;
    const batch = this.buffer.splice(0, 200);
    try {
      const params = { j: this.jobId };
      const values = batch.map((b, i) => {
        params[`s${i}`] = b.stepId; params[`v${i}`] = b.lvl; params[`l${i}`] = b.line;
        return `(@j, @s${i}, @v${i}, @l${i})`;
      });
      await db.query(`INSERT INTO dbo.tbl_JobLog (JobId, StepId, Lvl, Line) VALUES ${values.join(",")}`, params);
    } catch (e) {
      console.error(`Job ${this.jobId} log flush failed:`, e.message);
    } finally {
      this.flushing = false;
      if (this.buffer.length) setImmediate(() => this.flush());
    }
  }

  async isCancelled() {
    const r = await db.one(`SELECT CancelRequested FROM dbo.tbl_Job WHERE JobId = @id`, { id: this.jobId });
    return !!r?.CancelRequested;
  }

  async checkCancel() {
    if (await this.isCancelled()) throw new Error("Job cancelled by user");
  }

  /** Run a named step. Failure marks the step failed and rethrows. */
  async step(name, serverName, fn) {
    await this.checkCancel();
    this.seq += 1;
    const r = await db.one(
      `INSERT INTO dbo.tbl_JobStep (JobId, Seq, StepName, ServerName, Status, StartedAt)
       OUTPUT INSERTED.StepId VALUES (@j, @s, @n, @srv, N'Running', SYSDATETIME())`,
      { j: this.jobId, s: this.seq, n: name, srv: serverName || null }
    );
    this.stepId = Number(r.StepId);
    this.log(`▶ ${name}${serverName ? ` [${serverName}]` : ""}`);
    try {
      const out = await fn();
      await this.flush();
      await db.query(`UPDATE dbo.tbl_JobStep SET Status = N'Succeeded', EndedAt = SYSDATETIME() WHERE StepId = @id`, { id: this.stepId });
      return out;
    } catch (e) {
      this.log(`✖ ${name}: ${e.message}`, "error");
      await this.flush();
      await db.query(`UPDATE dbo.tbl_JobStep SET Status = N'Failed', EndedAt = SYSDATETIME() WHERE StepId = @id`, { id: this.stepId });
      throw e;
    }
  }
}

export async function purgeOldLogs() {
  try {
    const r = await db.one(`SELECT SettingValue FROM dbo.tbl_Setting WHERE SettingKey = N'LogRetentionDays'`);
    const days = Number(r?.SettingValue || 180);
    await db.query(
      `DELETE l FROM dbo.tbl_JobLog l JOIN dbo.tbl_Job j ON j.JobId = l.JobId
        WHERE j.RequestedAt < DATEADD(DAY, -@d, SYSDATETIME())`,
      { d: days }
    );
  } catch (e) {
    console.error("Log purge failed:", e.message);
  }
}


/* fleet-V30-GUARD-START - production approval guard (see src/features/release-governance/service.js) */
const __v30JobGuards = [];
export function addJobGuard(fn) { if (typeof fn === "function") __v30JobGuards.push(fn); }
/* fleet-V30-GUARD-END */
