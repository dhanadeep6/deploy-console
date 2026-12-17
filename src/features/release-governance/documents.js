/* Deploy Console v3.0 - evidence document storage
 * Files: <console>\evidence\<year>\<RequestNo>\<timestamp>-<random>-<safe name>
 * Each file gets a SHA-256 checksum. Only document/image/archive types are accepted and the
 * first bytes must match the extension for binary formats.
 */
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { config } from "../../config.js";

export const EVIDENCE_ROOT = path.join(config.paths.state, "evidence");

const TYPES = {
  pdf: { mime: "application/pdf", inline: true, magic: (b) => b.slice(0, 4).toString("latin1") === "%PDF" },
  png: { mime: "image/png", inline: true, magic: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpg: { mime: "image/jpeg", inline: true, magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  jpeg: { mime: "image/jpeg", inline: true, magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  gif: { mime: "image/gif", inline: true, magic: (b) => b.slice(0, 3).toString("latin1") === "GIF" },
  txt: { mime: "text/plain; charset=utf-8", inline: true },
  log: { mime: "text/plain; charset=utf-8", inline: true },
  md: { mime: "text/plain; charset=utf-8", inline: true },
  csv: { mime: "text/csv; charset=utf-8" },
  json: { mime: "application/json" },
  xml: { mime: "application/xml" },
  html: { mime: "text/html" },          // always downloaded, never shown inline
  htm: { mime: "text/html" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", magic: isZip },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", magic: isZip },
  pptx: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", magic: isZip },
  doc: { mime: "application/msword", magic: isOle },
  xls: { mime: "application/vnd.ms-excel", magic: isOle },
  ppt: { mime: "application/vnd.ms-powerpoint", magic: isOle },
  msg: { mime: "application/vnd.ms-outlook", magic: isOle },
  eml: { mime: "message/rfc822" },
  zip: { mime: "application/zip", magic: isZip },
  "7z": { mime: "application/x-7z-compressed", magic: (b) => b.slice(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) },
};
function isZip(b) { return b[0] === 0x50 && b[1] === 0x4b; }
function isOle(b) { return b.slice(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])); }

export const ALLOWED_EXTENSIONS = Object.keys(TYPES);

export function extOf(name) {
  const m = String(name || "").toLowerCase().match(/\.([a-z0-9]{1,5})$/);
  return m ? m[1] : "";
}

export function safeFileName(name) {
  const base = path.basename(String(name || "file").replace(/\\/g, "/"));
  return base.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "file";
}

/** Validate an uploaded buffer. Returns { ext, mime } or throws (status 400) */
export function checkUpload(originalName, buf, maxMb) {
  const bad = (m) => { const e = new Error(m); e.status = 400; return e; };
  if (!originalName) throw bad("File name is missing");
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw bad("The file is empty");
  if (buf.length > maxMb * 1024 * 1024) throw bad(`The file is larger than ${maxMb} MB`);
  const ext = extOf(originalName);
  const t = TYPES[ext];
  if (!t) throw bad(`File type .${ext || "?"} is not allowed. Allowed: ${ALLOWED_EXTENSIONS.join(", ")}`);
  if (t.magic && !t.magic(buf)) throw bad(`The file content does not look like a .${ext} file`);
  return { ext, mime: t.mime };
}

export async function storeDocument(requestNo, originalName, buf) {
  const year = String(new Date().getFullYear());
  const folder = String(requestNo || "PRR").replace(/[^A-Za-z0-9-]/g, "_");
  const stored = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}-${safeFileName(originalName)}`;
  const rel = path.join(year, folder, stored);
  const full = path.join(EVIDENCE_ROOT, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, buf, { flag: "wx" });
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  return { rel, sha256 };
}

/** Resolve a stored relative path safely (never outside EVIDENCE_ROOT) */
export function resolveStored(rel) {
  const full = path.resolve(EVIDENCE_ROOT, String(rel || ""));
  const root = path.resolve(EVIDENCE_ROOT) + path.sep;
  if (!full.startsWith(root)) { const e = new Error("Invalid document path"); e.status = 400; throw e; }
  return full;
}

/** Stream a document with safe headers. inline only for pdf / images / plain text. */
export async function sendDocument(res, doc, { download = false } = {}) {
  const full = resolveStored(doc.StoredPath);
  let stat;
  try { stat = await fs.stat(full); }
  catch { const e = new Error("The file is missing on the server (evidence folder)"); e.status = 410; throw e; }
  const ext = extOf(doc.OriginalName);
  const t = TYPES[ext] || { mime: "application/octet-stream" };
  const inline = !download && !!t.inline;
  const ascii = safeFileName(doc.OriginalName).replace(/"/g, "");
  res.setHeader("Content-Type", t.mime);
  res.setHeader("Content-Length", stat.size);
  res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(doc.OriginalName)}`);
  res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Evidence-SHA256", doc.Sha256);
  const data = await fs.readFile(full);
  res.end(data);
}

export async function verifyChecksum(doc) {
  try {
    const data = await fs.readFile(resolveStored(doc.StoredPath));
    return crypto.createHash("sha256").update(data).digest("hex") === String(doc.Sha256).trim();
  } catch { return false; }
}
