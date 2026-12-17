// Prints one PM2 process (by name) as compact JSON, or nothing if not found.
// Used instead of PowerShell ConvertFrom-Json, which fails on username/USERNAME keys.
const { execSync } = require('child_process');
const name = process.argv[2];
let list = [];
try {
  const raw = execSync('pm2 jlist', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  list = JSON.parse(raw.slice(raw.indexOf('[')));
} catch (e) { process.exit(0); }
const p = list.find(x => x.name === name);
if (p) {
  console.log(JSON.stringify({
    name: p.name,
    pid: p.pid,
    pm2_env: { status: p.pm2_env.status, restart_time: p.pm2_env.restart_time, pm_cwd: p.pm2_env.pm_cwd }
  }));
}