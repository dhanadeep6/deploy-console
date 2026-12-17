import { db } from "../database/connection.js";
import { platformAccess } from "../features/linux/permissions.js";
import { Router } from "express";
import { authenticate } from "../auth/local-accounts.js";
import { empIdFromUser, localAccess, resolveAccess, clearAccessCache } from "../services/access.service.js";
import { audit } from "../services/audit.service.js";
import { issueSession, requireAuth, COOKIE, wrap } from "../middleware/auth.js";

const r = Router();
const attempts = new Map(); // ip|user -> { n, until }

r.post("/login", wrap(async (req, res) => {
  const username = String(req.body?.username || "").trim().replace(/^.*\\/, "");
  const password = String(req.body?.password || "");
  if (!username || !password) return res.status(400).json({ error: "Username and password are required" });

  const key = `${req.ip}|${username.toLowerCase()}`;
  const a = attempts.get(key);
  if (a && a.until > Date.now()) return res.status(429).json({ error: "Too many failed attempts - try again in a few minutes" });

  let user;
  try {
    user = await authenticate(username, password, req.body?.otp);
  } catch (e) {
    await audit(req, "LOGIN_FAILED", { outcome: "Error", details: { username, reason: e.message }, user: { userid: username } });
    return res.status(503).json({ error: e.message });
  }
  if (!user) {
    const n = (a?.n || 0) + 1;
    attempts.set(key, { n, until: n >= 5 ? Date.now() + 5 * 60 * 1000 : 0 });
    await audit(req, "LOGIN_FAILED", { outcome: "Denied", details: { username, reason: "Invalid credentials" }, user: { userid: username } });
    return res.status(401).json({ error: "Invalid username or password" });
  }
  attempts.delete(key);
  user.empid = empIdFromUser(user);
  clearAccessCache(user.empid);
  const access = db.sqlite ? await localAccess(user.role,user.empid) : await resolveAccess(user.empid, { fresh: true });
  if (!access.hasAny) {
    await audit(req, "LOGIN_DENIED", { outcome: "Denied", details: { reason: "No active Deployment:* row in ConsoleAccess" }, user });
    return res.status(403).json({ error: "You do not have access to the Deploy Console. Ask an admin to add you in ConsoleAccess." });
  }
  issueSession(res, user);
  await audit(req, "LOGIN", { user, details: { access } });
  const { userid, empid, name, email } = user;
  res.json({ user: { userid, empid, name, email, access:await platformAccess(access,userid) } });
}));

r.post("/logout", requireAuth, wrap(async (req, res) => {
  await audit(req, "LOGOUT");
  res.clearCookie(COOKIE);
  res.json({ ok: true });
}));

r.get("/me", requireAuth, wrap(async (req, res) => {
  const { userid, empid, name, email, access } = req.user;
  res.json({ user: { userid, empid, name, email, access:await platformAccess(access,userid) } });
}));

export default r;
