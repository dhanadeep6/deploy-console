/**
 * Log viewer: lists log sources for a component target or a whole server and reads them
 * directly over the admin share (\\host\C$\...) - fast, no PsExec needed.
 * Paths always come from the server-side source list; the client only sends a source id.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { toUnc, winJoin } from "./exec.service.js";
import { latestStatus, processPrefix, splitList } from "./lookup.service.js";
import { getSetting } from "../database/connection.js";

const pm2Paths = (status, server, name) => {
  const p = (status?.pm2 || []).find((x) => x.name === name);
  const home = status?.pm2Home || server.Pm2Home;
  return {
    out: p?.outLog || (home && winJoin(home, "logs", `${name}-out.log`)),
    err: p?.errLog || (home && winJoin(home, "logs", `${name}-error.log`)),
    status: p?.status || "not running",
  };
};

/** Sources for one component target */
export async function targetSources(t) {
  const st = (await latestStatus(t.TargetServerId))?.status;
  const server = { Pm2Home: t.Pm2Home };
  const out = [];
  if (t.HostingMode === "service") {
    const prefix = processPrefix(t);
    for (const slot of ["blue", "green"]) {
      const name = `${prefix}-${slot}`;
      const p = pm2Paths(st, server, name);
      const live = t.ActiveSlot === slot ? " (LIVE)" : "";
      if (p.out) out.push({ id: `pm2:${slot}:out`, group: "PM2", label: `${name} – output${live}`, path: p.out, kind: "file" });
      if (p.err) out.push({ id: `pm2:${slot}:err`, group: "PM2", label: `${name} – errors${live}`, path: p.err, kind: "file" });
    }
  }
  if (t.IisSiteName) {
    const site = (st?.sites || []).find((s) => s.name === t.IisSiteName);
    if (site?.logDir) out.push({ id: "iis", group: "IIS", label: `IIS access log – ${t.IisSiteName}`, path: site.logDir, kind: "dir" });
  }
  const slotDir = t.ActiveSlot ? winJoin(t.DeployRoot, t.ActiveSlot) : null;
  splitList(t.LogPaths).forEach((p, i) => {
    const abs = /^[A-Za-z]:\\/.test(p) ? p : slotDir ? winJoin(slotDir, p) : null;
    if (abs) out.push({ id: `custom:${i}`, group: "Application", label: p, path: abs, kind: "auto" });
  });
  out.push({ id: "state", group: "Deployment", label: "state.json (blue/green state)", path: winJoin(t.DeployRoot, "state.json"), kind: "file" });
  return out.map((s) => ({ ...s, host: t.HostName }));
}

/** Sources for a whole server (global viewers/admins) */
export async function serverSources(server) {
  const st = (await latestStatus(server.ServerId))?.status;
  const out = [];
  for (const p of st?.pm2 || []) {
    out.push({ id: `pm2:${p.name}:out`, group: "PM2", label: `${p.name} – output (${p.status})`, path: p.outLog, kind: "file" });
    out.push({ id: `pm2:${p.name}:err`, group: "PM2", label: `${p.name} – errors (${p.status})`, path: p.errLog, kind: "file" });
  }
  for (const s of st?.sites || []) {
    if (s.logDir) out.push({ id: `iis:${s.name}`, group: "IIS", label: `IIS access log – ${s.name}`, path: s.logDir, kind: "dir" });
  }
  out.push({ id: "agent", group: "Deploy agent", label: "Deploy agent logs folder", path: winJoin(server.AgentRoot, "logs"), kind: "dir" });
  return out.filter((s) => s.path).map((s) => ({ ...s, host: server.HostName }));
}

async function newestFile(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  let best = null;
  for (const e of entries) {
    if (!e.isFile()) continue;
    const st = await fs.stat(path.win32.join(dir, e.name)).catch(() => null);
    if (st && (!best || st.mtimeMs > best.mtimeMs)) best = { file: path.win32.join(dir, e.name), mtimeMs: st.mtimeMs };
  }
  return best?.file || null;
}

/**
 * Read a source. offset = byte position from a previous read (follow mode); omitted = tail.
 * filter = case-insensitive text; level = error|warn to keep only matching lines.
 */
export async function readSource(src, { offset, maxKB, filter, level } = {}) {
  let unc = toUnc(src.host, src.path);
  let st = await fs.stat(unc).catch(() => null);
  if (!st) return { exists: false, path: src.path, text: "", lines: [], size: 0, nextOffset: 0 };
  if (st.isDirectory()) {
    const f = await newestFile(unc);
    if (!f) return { exists: true, path: src.path, text: "", lines: [], size: 0, nextOffset: 0, note: "Folder is empty" };
    unc = f;
    st = await fs.stat(unc);
  }
  const tailBytes = Math.min(Math.max(Number(maxKB) || Number(await getSetting("LogTailKB", "64")), 4), 1024) * 1024;
  const size = st.size;
  let start = offset == null || offset === "" ? Math.max(0, size - tailBytes) : Number(offset);
  let rotated = false;
  if (start > size) { start = Math.max(0, size - tailBytes); rotated = true; } // file rotated / truncated
  const len = Math.min(size - start, 1024 * 1024);
  let text = "";
  if (len > 0) {
    const fh = await fs.open(unc, "r");
    try {
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, start);
      text = buf.toString("utf8");
    } finally { await fh.close(); }
  }
  let lines = text.split(/\r?\n/);
  if ((offset == null || offset === "") && start > 0) lines.shift(); // drop partial first line on tail
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (filter) { const f = String(filter).toLowerCase(); lines = lines.filter((l) => l.toLowerCase().includes(f)); }
  if (level === "error") lines = lines.filter((l) => /\b(error|err|exception|fatal|fail(ed)?|traceback|\s5\d\d\s)/i.test(l));
  if (level === "warn") lines = lines.filter((l) => /\b(warn(ing)?|error|err|exception|fatal|fail(ed)?|traceback)/i.test(l));
  return {
    exists: true, path: unc.replace(/^\\\\[^\\]+\\([A-Z])\$/i, "$1:"), file: path.win32.basename(unc),
    size, modified: st.mtime, nextOffset: start + len, rotated, lines,
  };
}
