// Deploy Console v2.3 - prints `pm2 jlist` as JSON that Windows PowerShell 5.1 can parse.
//   node pm2-jlist.js          -> full list (array)
//   node pm2-jlist.js <name>   -> that one process (object), or nothing if not found
// Runs PM2 through node directly (never pm2.cmd) and removes case-duplicate keys
// such as username/USERNAME, which ConvertFrom-Json rejects.
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const candidates = [
  process.env.PM2_BIN,
  process.env.APPDATA && path.join(process.env.APPDATA, 'npm', 'node_modules', 'pm2', 'bin', 'pm2'),
].filter(Boolean);
const bin = candidates.find((p) => fs.existsSync(p));
if (!bin) process.exit(2);

let raw;
try {
  raw = execFileSync(process.execPath, [bin, 'jlist'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 512 * 1024 * 1024, windowsHide: true,
  });
} catch (e) { process.exit(3); }

const start = raw.indexOf('[');
if (start < 0) process.exit(4);
let list;
try { list = JSON.parse(raw.slice(start)); } catch (e) { process.exit(5); }

function dedupe(v) {
  if (Array.isArray(v)) return v.map(dedupe);
  if (v && typeof v === 'object') {
    const seen = new Set();
    const out = {};
    for (const k of Object.keys(v)) {
      const lk = k.toLowerCase();
      if (seen.has(lk)) continue;
      seen.add(lk);
      out[k] = dedupe(v[k]);
    }
    return out;
  }
  return v;
}

const name = process.argv[2];
if (name) {
  const p = list.find((x) => x.name === name);
  if (p) process.stdout.write(JSON.stringify(dedupe(p)));
} else {
  process.stdout.write(JSON.stringify(dedupe(list)));
}
