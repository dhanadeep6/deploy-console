import { data, secret } from './auth/local-accounts.js'
import fs from 'node:fs'
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, "..");
dotenv.config({ path: path.join(ROOT_DIR, ".env") });

const bool = (v, d = false) => (v === undefined || v === "" ? d : String(v).toLowerCase() === "true");

const sqlite = !process.env.SQL_USER && !process.env.SQL_PASSWORD
if (!sqlite && (!process.env.SQL_SERVER || !process.env.SQL_USER || !process.env.SQL_PASSWORD))
  throw Error('Incomplete SQL Server configuration')
function localKey() {
  const file = path.join(data, 'session.key')
  if (!fs.existsSync(file)) fs.writeFileSync(file, secret(), {flag:'wx',mode:0o600})
  return fs.readFileSync(file,'utf8').trim()
}
export const config = {
  sqlite,
  port: Number(process.env.PORT || 8795),
  host: process.env.HOST || "127.0.0.1",
  secret: process.env.APP_SECRET_KEY || (sqlite ? localKey() : ""),
  sessionHours: Number(process.env.SESSION_HOURS || 8),
  cookieSecure: bool(process.env.COOKIE_SECURE, false),
  accessPrefix: process.env.ACCESS_APP_PREFIX || "Deployment",
  sql: {
    server: process.env.SQL_SERVER,
    instance: process.env.SQL_INSTANCE || undefined,
    port: process.env.SQL_PORT ? Number(process.env.SQL_PORT) : undefined,
    user: process.env.SQL_USER,
    password: process.env.SQL_PASSWORD,
    encrypt: bool(process.env.SQL_ENCRYPT, true),
    trustCert: bool(process.env.SQL_TRUST_SERVER_CERT, false),
    accessDb: process.env.SQL_DATABASE || "DeployConsole",
    appDb: process.env.SQL_APP_DATABASE || "DeployConsole",
  },
  paths: {
    root: ROOT_DIR,
    state: process.env.CONTAINER_STATE || ROOT_DIR,
    agentScripts: path.join(ROOT_DIR, "agents", "windows"),
    certs: path.join(process.env.CONTAINER_STATE || ROOT_DIR, "certs"),
    publicDir: path.join(ROOT_DIR, "web", "public"),
    work: path.join(process.env.CONTAINER_STATE || ROOT_DIR, "logs"),
  },
};

if (!config.secret || config.secret.length < 32) {
  console.error("FATAL: APP_SECRET_KEY must be set in .env (32+ characters).");
  process.exit(1);
}
