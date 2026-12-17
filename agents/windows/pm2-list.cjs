// Deploy Console - read the PM2 process list without the pm2 CLI. Never starts a PM2 daemon.
//   node pm2-list.cjs <pm2 module dir> <output file>
"use strict";
const fs = require("fs"), net = require("net"), path = require("path");
const [, , pm2Dir, outFile] = process.argv;
let done = false;
const out = (o) => { if (done) return; done = true; try { fs.writeFileSync(outFile, JSON.stringify(o)); } catch (e) { process.stderr.write(String(e)); } setTimeout(() => process.exit(0), 50); };
setTimeout(() => out({ state: "timeout", list: [], error: "PM2 did not answer within 20 s" }), 20000).unref();
let pipe = "\\\\.\\pipe\\rpc.sock";
try { const c = require(path.join(pm2Dir, "constants")); if (c && c.DAEMON_RPC_PORT) pipe = c.DAEMON_RPC_PORT; } catch { /* default */ }
const probe = net.connect(pipe);
probe.setTimeout(5000);
probe.on("timeout", () => { probe.destroy(); out({ state: "error", list: [], error: "PM2 pipe did not answer" }); });
probe.on("error", (e) => {
  if (e.code === "ENOENT" || e.code === "ECONNREFUSED") return out({ state: "not running", list: [] });
  if (e.code === "EPERM" || e.code === "EACCES") return out({ state: "other account", list: [], error: "A PM2 daemon is running under another Windows account (or elevation level) - this account cannot read it" });
  out({ state: "error", list: [], error: `${e.code || ""} ${e.message}` });
});
probe.on("connect", () => {
  probe.destroy();
  let pm2;
  try { pm2 = require(pm2Dir); } catch (e) { return out({ state: "error", list: [], error: "Cannot load pm2 module: " + e.message }); }
  pm2.connect(false, (err) => {
    if (err) return out({ state: "error", list: [], error: "pm2.connect: " + err.message });
    pm2.list((err2, list) => {
      try { pm2.disconnect(); } catch { /* ignore */ }
      if (err2) return out({ state: "error", list: [], error: "pm2.list: " + err2.message });
      out({ state: "running", list: (list || []).map((p) => {
        const e = p.pm2_env || {};
        return { name: p.name, pmId: p.pm_id, pid: p.pid, status: e.status, cpu: p.monit ? p.monit.cpu : null,
          memMB: p.monit ? Math.round((p.monit.memory / 1048576) * 10) / 10 : null, restarts: e.restart_time,
          uptime: e.pm_uptime || null, cwd: e.pm_cwd, outLog: e.pm_out_log_path, errLog: e.pm_err_log_path, script: e.pm_exec_path };
      }) });
    });
  });
});
