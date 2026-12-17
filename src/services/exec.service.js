/**
 * Execution layer
 *  - Remote scripts run through PsExec as the console account (service-user) - no passwords stored
 *    unless "PsExecUser" is set in Settings (needed only when the remote script needs network
 *    credentials, e.g. git fetch with Windows Credential Manager).
 *  - All file movement is done by the console host over admin shares (\\host\D$\...) with robocopy.
 *    This avoids the Kerberos double-hop problem: a PsExec session on server 1 cannot read server 2.
 *  - Script parameters are passed as a JSON file, never on the command line (no quoting problems).
 */
import { spawn } from "node:child_process";
import { spawn as cp_spawn } from "node:child_process";
import { readFileSync as require_fs_sync_impl } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { config } from "../config.js";
import { getSetting } from "../database/connection.js";
import { decrypt } from "./crypto.service.js";

const SHORT_HOST = os.hostname().split(".")[0].toLowerCase();

export function isLocalHost(host) {
  const h = String(host || "").split(".")[0].toLowerCase();
  return h === SHORT_HOST || h === "localhost" || h === "127" || host === "127.0.0.1";
}

/** D:\DeployAgent\jobs  ->  \\HOST\D$\DeployAgent\jobs */
export function toUnc(host, localPath) {
  const p = String(localPath).replace(/\//g, "\\");
  const m = p.match(/^([A-Za-z]):\\?(.*)$/);
  if (!m) throw new Error(`Path must be absolute with a drive letter: ${localPath}`);
  return `\\\\${host}\\${m[1].toUpperCase()}$\\${m[2]}`.replace(/\\+$/, "");
}

export const winJoin = (...parts) =>
  parts.filter((x) => x !== undefined && x !== null && x !== "")
    .map((x, i) => (i === 0 ? String(x).replace(/[\\/]+$/, "") : String(x).replace(/^[\\/]+|[\\/]+$/g, "")))
    .join("\\");

/** v2.6.4: environment for local agent scripts = the console's environment WITHOUT the variables from .env */
let cleanEnvCache = null;
function scriptEnv() {
  if (cleanEnvCache) return cleanEnvCache;
  const env = { ...process.env };
  try {
    const text = require_fs_sync(path.join(config.paths.root, ".env"));
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*=/);
      if (m && !/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|COMSPEC|PM2_HOME)$/i.test(m[1])) delete env[m[1]];
    }
  } catch { /* no .env - use the environment as it is */ }
  return (cleanEnvCache = env);
}
function require_fs_sync(p) { return require_fs_sync_impl(p, "utf8"); }

/** Spawn a process and stream lines. Resolves { code }. */
export function runProcess(cmd, args, { onLine, timeoutMs = 30 * 60 * 1000, cwd, shouldCancel, env } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return reject(e);
    }
    let finished = false;
    const buf = { out: "", err: "" };
    const flush = (kind, chunk, final = false) => {
      buf[kind] += chunk;
      const parts = buf[kind].split(/\r?\n/);
      buf[kind] = final ? "" : parts.pop();
      for (const line of parts) if (line.trim()) onLine?.(line, kind === "err" ? "warn" : "info");
    };
    child.stdout.on("data", (d) => flush("out", d.toString("utf8")));
    child.stderr.on("data", (d) => flush("err", d.toString("utf8")));
    const timer = setTimeout(() => {
      if (!finished) {
        onLine?.(`Timed out after ${Math.round(timeoutMs / 1000)}s - killing process`, "error");
        try { spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {}); } catch {}
        try { child.kill(); } catch {}
        setTimeout(() => finish(-1), 5000);
      }
    }, timeoutMs);
    const cancelPoll = shouldCancel
      ? setInterval(async () => {
          if (!finished && (await shouldCancel())) {
            onLine?.("Cancel requested - stopping process", "warn");
            try { child.kill(); } catch {}
          }
        }, 3000)
      : null;
    child.on("error", (e) => {
      finished = true; clearTimeout(timer); if (cancelPoll) clearInterval(cancelPoll);
      reject(e);
    });
    // v2.6.1: a grandchild that inherited stdout (e.g. a PM2 daemon) can keep the pipe open forever, so
    // "close" never fires. Finish 3 s after the process itself exits, and kill the whole tree on timeout.
    let done = false;
    const finish = (code) => {
      if (done) return; done = true;
      finished = true; clearTimeout(timer); if (cancelPoll) clearInterval(cancelPoll);
      flush("out", "\n", true); flush("err", "\n", true);
      try { child.stdout.destroy(); child.stderr.destroy(); } catch {}
      resolve({ code: code ?? -1 });
    };
    child.on("close", (code) => finish(code));
    child.on("exit", (code) => setTimeout(() => finish(code), 3000));
  });
}

async function psexecArgs(host) {
  const exe = await getSetting("PsExecPath", path.join(config.paths.root, "tools", "PsExec64.exe"));
  const user = (await getSetting("PsExecUser", "")) || "";
  const passEnc = (await getSetting("PsExecPasswordEnc", "")) || "";
  const args = [`\\\\${host}`, "-accepteula", "-nobanner", "-h"];
  if (user) {
    args.push("-u", user);
    if (passEnc) args.push("-p", decrypt(passEnc));
  }
  return { exe, args };
}

/**
 * Run an agent script on a server.
 * server: row from tbl_Server; script: file name in agents/windows; params: object
 * Returns parsed result json written by the script.
 */
export async function runAgentScript(server, script, params, opts = {}) {
  let { jobId = "adhoc", tag, log, shouldCancel } = opts;
  const lines = [];
  const userLog = log;
  log = (l, lvl) => { lines.push(l); if (lines.length > 200) lines.shift(); userLog?.(l, lvl); };
  const agentRoot = server.AgentRoot;
  const fileName = `${tag || script.replace(/\.ps1$/i, "")}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.params.json`;
  const localParams = winJoin(agentRoot, "jobs", String(jobId), fileName);
  const uncDir = toUnc(server.HostName, winJoin(agentRoot, "jobs", String(jobId)));
  const uncParams = winJoin(uncDir, fileName);
  const uncResult = `${uncParams}.result.json`;

  await fs.mkdir(uncDir, { recursive: true });
  await fs.writeFile(uncParams, JSON.stringify({ ...params, jobId }, null, 2), "utf8");

  const scriptPath = winJoin(agentRoot, "scripts", script);
  const psArgs = ["-NoProfile", "-NonInteractive", "-InputFormat", "None", "-ExecutionPolicy", "Bypass",
    "-File", scriptPath, "-ParamsFile", localParams];
  const timeoutSec = Number(opts.timeoutSec) || Number(await getSetting("PsExecTimeoutSec", "1800"));

  let res;
  // v2.6.5: the console's own server also goes through PsExec (clean session like every other server).
  // Direct run only when PsExec is missing / cannot connect, or when fleet_LOCAL_DIRECT=1 is set.
  let runLocal = isLocalHost(server.HostName) && process.env.fleet_LOCAL_DIRECT === "1";
  if (isLocalHost(server.HostName) && !runLocal) {
    const { exe, args } = await psexecArgs(server.HostName);
    try { await fs.access(exe); } catch { runLocal = true; log(`PsExec not found at ${exe} - running locally`, "warn"); }
    if (!runLocal) {
      log(`[psexec \\\\${server.HostName} (this server)] powershell ${script}`, "cmd");
      res = await runProcess(exe, [...args, "powershell.exe", ...psArgs], {
        onLine: (l, lvl) => { if (/^(Connecting|Starting|Copying|PsExec|powershell\.exe exited)/i.test(l)) return log(l, "info"); log(l, lvl); },
        timeoutMs: timeoutSec * 1000, shouldCancel,
      });
      if ([5, 6, 53, 1311, 1326].includes(res.code)) { log(`PsExec to this server failed (code ${res.code}) - running locally instead`, "warn"); runLocal = true; res = undefined; }
    }
  }
  if (res) {
    /* already run through PsExec */
  } else if (runLocal || isLocalHost(server.HostName)) {
    log(`[local] powershell ${script}`, "cmd");
    res = await runLocalPowerShell(psArgs, { onLine: log, timeoutMs: timeoutSec * 1000, shouldCancel, env: freshEnv()});
  } else {
    const { exe, args } = await psexecArgs(server.HostName);
    log(`[psexec \\\\${server.HostName}] powershell ${script}`, "cmd");
    res = await runProcess(exe, [...args, "powershell.exe", ...psArgs], {
      onLine: (l, lvl) => {
        // PsExec prints its own status lines on stderr - keep them as info
        if (/^(Connecting|Starting|Copying|PsExec|powershell\.exe exited)/i.test(l)) return log(l, "info");
        log(l, lvl);
      },
      timeoutMs: timeoutSec * 1000,
      shouldCancel,
    });
  }

  let result = null;
  try {
    result = JSON.parse((await fs.readFile(uncResult, "utf8")).replace(/^\uFEFF/, ""));
  } catch {
    /* script crashed before writing result */
  }
  // params may contain secrets (certificate password) - always remove
  await fs.rm(uncParams, { force: true }).catch(() => {});
  await fs.rm(uncResult, { force: true }).catch(() => {});

  if (res.code !== 0 || !result || result.ok === false) {
    const tail = lines.filter((l) => /error|fatal|denied|cannot|failed/i.test(l)).slice(-3).join(" | ");
    const msg = result?.error || `${script} exited with code ${res.code}${tail ? ": " + tail : ""}`;
    if (res.code === 6 || res.code === 1326 || res.code === 5) {
      throw new Error(`${msg} (PsExec could not connect/authenticate to ${server.HostName} - check admin share, firewall, service-user rights)`);
    }
    throw new Error(msg);
  }
  return result;
}

/**
 * robocopy wrapper. mode: "mirror" (/MIR) | "copy" (/E)
 * robocopy exit codes 0-7 = success, >= 8 = failure.
 */
export async function robocopy(src, dst, { mode = "copy", excludeDirs = [], excludeFiles = [], log, shouldCancel } = {}) {
  const args = [src, dst, mode === "mirror" ? "/MIR" : "/E", "/MT:16", "/R:2", "/W:2", "/NP", "/NFL", "/NDL", "/NJH", "/XJ"];
  if (excludeDirs.length) args.push("/XD", ...excludeDirs);
  if (excludeFiles.length) args.push("/XF", ...excludeFiles);
  log?.(`robocopy "${src}" "${dst}" ${mode === "mirror" ? "/MIR" : "/E"}`, "cmd");
  const { code } = await runProcess("robocopy.exe", args, { onLine: (l) => log?.(`  ${l.trim()}`, "info"), shouldCancel });
  if (code >= 8) throw new Error(`robocopy failed with exit code ${code}`);
  return code;
}

/** Copy agents/windows folder to \\host\<AgentRoot>\scripts (mirror => always the console's version) */
export async function syncAgentScripts(server, log) {
  const dst = toUnc(server.HostName, winJoin(server.AgentRoot, "scripts"));
  await fs.mkdir(dst, { recursive: true });
  await robocopy(config.paths.agentScripts, dst, { mode: "mirror", log });
}

/** True if the admin share of a server is reachable */
export async function checkAdminShare(server) {
  const root = toUnc(server.HostName, server.AgentRoot.substring(0, 3)); // \\host\D$
  await fs.access(root);
  return root;
}

/** Sync scripts at most every 10 minutes per server (for quick read calls) */
const scriptSync = new Map();
export async function ensureScripts(server, log) {
  const last = scriptSync.get(server.ServerId) || 0;
  if (Date.now() - last < 10 * 60 * 1000) return;
  await syncAgentScripts(server, log || (() => {}));
  scriptSync.set(server.ServerId, Date.now());
}


/* v2.6.6: fresh environment for local agent scripts (only standard Windows variables, PS 5.1 module path) */
function freshEnv() {
  const keep = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "Path", "COMPUTERNAME", "USERNAME", "USERDOMAIN",
    "USERDNSDOMAIN", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles",
    "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "PUBLIC",
    "ALLUSERSPROFILE", "TEMP", "TMP", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER", "OS", "PM2_HOME", "PM2_BIN"];
  const env = {};
  for (const k of keep) { const v = process.env[k]; if (v !== undefined && v !== "") env[k] = v; }
  if (!env.Path && process.env.PATH) env.PATH = process.env.PATH;
  const sr = env.SystemRoot || "C:\\Windows", pf = env.ProgramFiles || "C:\\Program Files";
  env.PSModulePath = [pf + "\\WindowsPowerShell\\Modules", sr + "\\system32\\WindowsPowerShell\\v1.0\\Modules"].join(";");
  return env;
}


/* v2.6.7: local PowerShell run for the console's own server - same method as Test-ConsoleSpawn.cjs */
function localEnv() {
  const keep = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "Path", "PATH", "COMPUTERNAME", "USERNAME", "USERDOMAIN",
    "USERDNSDOMAIN", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles",
    "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "PUBLIC",
    "ALLUSERSPROFILE", "TEMP", "TMP", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER", "OS", "PM2_HOME", "PM2_BIN"];
  const env = {};
  for (const k of keep) { const v = process.env[k]; if (v !== undefined && v !== "") env[k] = v; }
  const sr = env.SystemRoot || "C:\\Windows", pf = env.ProgramFiles || "C:\\Program Files";
  env.PSModulePath = pf + "\\WindowsPowerShell\\Modules;" + sr + "\\system32\\WindowsPowerShell\\v1.0\\Modules";
  return env;
}
function runLocalPowerShell(psArgs, { onLine, timeoutMs = 30 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const exe = (process.env.SystemRoot || "C:\\Windows") + "\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    let child, done = false;
    const finish = (code, why) => {
      if (done) return; done = true; clearTimeout(timer);
      if (why) onLine?.(why, code === 0 ? "info" : "error");
      try { child.stdout.destroy(); child.stderr.destroy(); } catch {}
      resolve({ code: code ?? -1 });
    };
    try {
      child = cp_spawn(exe, psArgs, { env: localEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) { onLine?.("local start failed: " + e.message, "error"); return resolve({ code: -1 }); }
    onLine?.(`[local v2.6.7] started PID ${child.pid}`, "info");
    const buf = { out: "", err: "" };
    const feed = (k, d) => { buf[k] += d.toString("utf8"); const parts = buf[k].split(/\r?\n/); buf[k] = parts.pop(); for (const l of parts) if (l.trim()) onLine?.(l, k === "err" ? "warn" : "info"); };
    child.stdout.on("data", (d) => feed("out", d));
    child.stderr.on("data", (d) => feed("err", d));
    child.on("error", (e) => finish(-1, "local run error: " + e.message));
    child.on("exit", (code) => setTimeout(() => finish(code, `[local v2.6.7] exit ${code} after ${Math.round((Date.now() - t0) / 1000)} s`), 1500));
    const timer = setTimeout(() => {
      onLine?.(`[local v2.6.7] no exit after ${Math.round(timeoutMs / 1000)} s - stopping PID ${child.pid}`, "error");
      try { cp_spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {}); } catch {}
      setTimeout(() => finish(-1), 3000);
    }, timeoutMs);
  });
}
