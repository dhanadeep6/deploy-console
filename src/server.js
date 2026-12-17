import './features/linux/cloud.js'
import { pushHook, startContainerQueue } from './features/linux/containers.js'
import { wrap } from './middleware/auth.js'
import { chatHandler } from './features/linux/inference.js'
import { linux } from './features/linux/routes.js'
import { authorizeLinux } from './features/linux/permissions.js'
import { mountAgents } from './routes/agents.routes.js'
import express from "express";
import cookieParser from "cookie-parser";
import path from "node:path";
import { config } from "./config.js";
import { initDb, db } from "./database/connection.js";
import os from "node:os";
import { requireAuth } from "./middleware/auth.js";
import { recoverInterruptedJobs, purgeOldLogs } from "./services/jobs.service.js";
import "./workflows/deployment.js";
import "./workflows/git-config-control.js";
import applicationSetupRoutes, { initializeApplicationSetup } from "./features/application-setup/routes.js";
import gitBranchesRoutes from "./features/git-branches/routes.js";
import serverDiagnosticsRoutes from "./features/server-diagnostics/routes.js";
import authRoutes from "./routes/auth.routes.js";
import serverRoutes from "./routes/servers.routes.js";
import appRoutes from "./routes/apps.routes.js";
import deployRoutes from "./routes/deploy.routes.js";
import jobRoutes from "./routes/jobs.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import dashboardRoutes from "./routes/dashboard.routes.js";
import gitRoutes from "./routes/git.routes.js";
import configRoutes from "./routes/config.routes.js";
import monitorRoutes from "./routes/monitor.routes.js";
import { startMonitor } from "./services/monitor.service.js";
import applicationRemovalRoutes from "./features/application-removal/routes.js";
import applicationCreatorsRoutes from "./features/application-creators/routes.js";
import { releaseRouter, publicApprovalRouter } from "./features/release-governance/routes.js"; // fleet-V30

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", ["loopback"].concat(String(process.env.TRUST_PROXY || "").split(",").map((s) => s.trim()).filter(Boolean)).join(", "));   // v2.12: add the IIS server with TRUST_PROXY in .env
app.use('/hooks/github',express.json({limit:'2mb',verify(req,res,buf){req.rawBody=buf}}))
app.post('/hooks/github/:id',wrap(pushHook))
app.use(express.json({ limit: "15mb" })); // certificate upload is base64 JSON
app.use(cookieParser());
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  next();
});

async function mountRoutes() {
  app.post('/v1/chat/completions',chatHandler())
  const agents = await mountAgents(app)
  app.locals.agents = agents

  /* fleet-V30-START - release governance (approvals, evidence, register) */
  app.use("/api/v30/public", publicApprovalRouter);
  app.use("/api/v30", requireAuth, releaseRouter);
  /* fleet-V30-END */
  app.use("/api/auth", authRoutes);
  app.use("/api/linux",requireAuth,authorizeLinux,linux);
  app.use("/api", requireAuth, applicationCreatorsRoutes);
  app.use("/api", requireAuth, applicationRemovalRoutes);
  app.use("/api", requireAuth, serverDiagnosticsRoutes);
  app.use("/api", requireAuth, gitBranchesRoutes);
  app.use("/api", requireAuth, applicationSetupRoutes);
  app.use("/api/servers", requireAuth, serverRoutes);
  app.use("/api/apps", requireAuth, appRoutes);
  app.use("/api/dashboard", requireAuth, dashboardRoutes);
  app.use("/api/jobs", requireAuth, jobRoutes);
  app.use("/api/admin", requireAuth, adminRoutes);
  app.use("/api/git", requireAuth, gitRoutes);
  app.use("/api/config", requireAuth, configRoutes);
  app.use("/api", requireAuth, monitorRoutes);
  app.use("/api", requireAuth, deployRoutes);

  app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
  app.use(express.static(config.paths.publicDir, { index: "index.html", maxAge: 0 }));
  app.get("*", (req, res) => res.sendFile(path.join(config.paths.publicDir, "index.html")));

  // central error handler
  app.use((err, req, res, _next) => {
    const status = err.status || (err.number === 2627 || err.number === 2601 ? 409 : 500);
    const msg = status >= 500 ? "Console operation failed. Check the server log." : status === 409 && err.number ? "A record with the same unique name already exists" : err.message;
    if (status >= 500) console.error(req.method, req.path.split("/")[1], err.code || status);
    res.status(status).json({ error: msg || "Server error" });
  });
}

export async function start() {
  try {
    await initDb();
    await mountRoutes();
    const host = os.hostname().split('.')[0].toLowerCase();
    if (!config.sqlite && process.platform === 'win32' && /^[a-z0-9][a-z0-9-]*$/.test(host)) {
      try {
        await db.tx(async (q) => {
          await q(`IF NOT EXISTS (
            SELECT 1 FROM dbo.tbl_Server WITH (UPDLOCK, HOLDLOCK)
              WHERE LOWER(LEFT(HostName, CHARINDEX('.', HostName + '.') - 1)) = @host
          ) AND NOT EXISTS (
            SELECT 1 FROM dbo.tbl_Server WITH (UPDLOCK, HOLDLOCK) WHERE ServerName = N'console-host'
          )
          BEGIN
            INSERT dbo.tbl_Server (ServerName, HostName, Description, CreatedBy)
            VALUES (N'console-host', @host, N'Local Deploy Console host; capabilities not yet checked', N'system');
          END`, { host });
        });
      } catch (e) { console.warn('Local server registration failed:', e.message); }
    }
    await recoverInterruptedJobs();
    await purgeOldLogs();
    startMonitor();
    await startContainerQueue()
    await initializeApplicationSetup();
    return app.listen(config.port, config.host, () =>
      console.log(`Deploy Console listening on http://${config.host}:${config.port}`));
  } catch (e) {
    console.error("Startup failed:", e.message);
    throw e;
  }
}
if (import.meta.main) await start()
