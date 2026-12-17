/* Deploy Console v3.0 - e-mail
 * Minimal SMTP client (plain SMTP, no login) for a configured SMTP relay:25.
 * No npm dependency. Templates follow the portal convention:
 *   Green approved / Red rejected / Blue information / Orange action required / Purple in progress
 *   Subjects: [ACTION REQUIRED] ... | [INFORMATION] ...
 */
import net from "node:net";
import os from "node:os";
import crypto from "node:crypto";

export const COLORS = {
  approved: "#16a34a", rejected: "#dc2626", information: "#0ea5e9", actionRequired: "#f59e0b", inProgress: "#8b5cf6",
};
export const SUBJECT_TAG = { action: "[ACTION REQUIRED]", info: "[INFORMATION]" };

/* ------------------------------------------------------------------ SMTP */
function smtpSession({ host, port, timeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    sock.setEncoding("utf8");
    sock.setTimeout(timeoutMs, () => { sock.destroy(new Error(`SMTP timeout talking to ${host}:${port}`)); });
    let buf = "";
    let waiter = null;
    const lines = [];
    const replies = [];                                  // complete replies not yet read
    const deliver = (r) => { if (waiter) { const w = waiter; waiter = null; w(r); } else replies.push(r); };
    sock.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        lines.push(line);
        if (/^\d{3}( |$)/.test(line)) {                // last line of a reply
          const all = lines.splice(0);
          deliver({ code: Number(line.slice(0, 3)), text: all.join("\n") });
        }
      }
    });
    sock.on("close", () => deliver({ code: 0, text: "connection closed by server" }));
    const read = () => (replies.length ? Promise.resolve(replies.shift()) : new Promise((res) => { waiter = res; }));
    const send = async (cmd, expect) => {
      if (cmd != null) sock.write(cmd + "\r\n");
      const r = await read();
      if (expect && !expect.includes(r.code)) {
        const e = new Error(`SMTP ${cmd ? cmd.split(" ")[0] : "greeting"} failed: ${r.text}`);
        e.smtpCode = r.code;
        throw e;
      }
      return r;
    };
    sock.once("connect", () => resolve({ send, sock, close: () => { try { sock.end(); } catch {} } }));
    sock.on("error", (e) => { deliver({ code: 0, text: e.message }); reject(e); });
  });
}

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const encHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const wrap76 = (s) => s.replace(/.{1,76}/g, "$&\r\n");

function buildMime({ from, to, subject, html, text }) {
  const boundary = "fleet-" + crypto.randomBytes(8).toString("hex");
  const domain = (from.split("@")[1] || "localhost");
  const headers = [
    `From: Deploy Console <${from}>`,
    `To: ${to.join(", ")}`,
    `Subject: ${encHeader(subject)}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    "Auto-Submitted: auto-generated",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const body = [
    `--${boundary}`, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", wrap76(b64(text || "")),
    `--${boundary}`, "Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: base64", "", wrap76(b64(html || "")),
    `--${boundary}--`, "",
  ];
  return headers.join("\r\n") + "\r\n\r\n" + body.join("\r\n");
}

/**
 * settings: V30 settings object. Returns { sent, skipped, mode, error? } and never throws
 * unless opts.throwOnError is set (used by the test e-mail button).
 */
export async function sendMail(settings, { to, subject, html, text }, opts = {}) {
  const mode = settings.V30MailMode || "live";
  const domains = String(settings.V30MailDomains || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const wanted = [...new Set((Array.isArray(to) ? to : [to]).map((x) => String(x || "").trim()).filter(Boolean))];
  const skipped = [];
  let rcpt = wanted.filter((a) => {
    const ok = /^[^\s@<>]+@[^\s@<>]+$/.test(a) && (!domains.length || domains.includes(a.split("@")[1].toLowerCase()));
    if (!ok) skipped.push(a);
    return ok;
  });
  if (mode === "off") return { sent: [], skipped: wanted, mode };
  let subj = subject;
  if (mode === "redirect") {
    if (!settings.V30MailTestTo) return { sent: [], skipped: wanted, mode, error: "Redirect mode needs V30MailTestTo" };
    html = `<div style="background:#fef3c7;border:1px solid #f59e0b;padding:8px 12px;font:13px Segoe UI,Arial;margin-bottom:10px">TEST MODE - in live mode this e-mail would go to: ${escHtml(rcpt.join(", ") || "(nobody)")}</div>` + html;
    rcpt = [settings.V30MailTestTo];
    subj = `[TEST] ${subject}`;
  }
  if (!rcpt.length) return { sent: [], skipped, mode };
  try {
    const s = await smtpSession({ host: settings.V30SmtpHost, port: Number(settings.V30SmtpPort || 25) });
    try {
      await s.send(null, [220]);
      try { await s.send(`EHLO ${os.hostname()}`, [250]); } catch { await s.send(`HELO ${os.hostname()}`, [250]); }
      await s.send(`MAIL FROM:<${settings.V30MailFrom}>`, [250]);
      const accepted = [];
      for (const r of rcpt) {
        try { await s.send(`RCPT TO:<${r}>`, [250, 251]); accepted.push(r); }
        catch (e) { skipped.push(`${r} (${e.message})`); }
      }
      if (!accepted.length) throw new Error(`Relay refused every recipient: ${skipped.join("; ")}`);
      await s.send("DATA", [354]);
      const mime = buildMime({ from: settings.V30MailFrom, to: accepted, subject: subj, html, text })
        .split("\r\n").map((l) => (l.startsWith(".") ? "." + l : l)).join("\r\n");
      await s.send(mime + "\r\n.", [250]);
      await s.send("QUIT", [221]).catch(() => {});
      return { sent: accepted, skipped, mode };
    } finally { s.close(); }
  } catch (e) {
    console.error("[v30 mail]", e.message);
    if (opts.throwOnError) throw e;
    return { sent: [], skipped, mode, error: e.message };
  }
}

/* ------------------------------------------------------------------ templates */
export function escHtml(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const fmtDate = (d) => {
  if (!d) return "—";
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return "—";
  return x.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
};

function layout({ color, badge, heading, intro, rows = [], button, note }) {
  const tr = rows.filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `<tr><td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#6b7280;width:38%;font-size:13px">${escHtml(k)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:13px">${v}</td></tr>`).join("");
  const btn = button ? `<div style="margin:22px 0 6px"><a href="${escHtml(button.href)}" style="background:${color};color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:6px;font-weight:600;font-size:14px;display:inline-block">${escHtml(button.label)}</a></div>
      <div style="font-size:11px;color:#6b7280;word-break:break-all">If the button does not work, open: ${escHtml(button.href)}</div>` : "";
  return `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:Segoe UI,Arial,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f4f6;padding:24px 0"><tr><td align="center">
  <table role="presentation" width="620" cellspacing="0" cellpadding="0" style="background:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb">
    <tr><td style="background:${color};padding:18px 24px;color:#ffffff">
      <div style="font-size:12px;letter-spacing:.06em;text-transform:uppercase;opacity:.9">Deploy Console</div>
      <div style="font-size:20px;font-weight:700;margin-top:4px">${escHtml(heading)}</div>
      <span style="display:inline-block;margin-top:8px;background:rgba(255,255,255,.22);padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600">${escHtml(badge)}</span>
    </td></tr>
    <tr><td style="padding:22px 24px;color:#111827;font-size:14px;line-height:1.55">
      ${intro}
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:14px;border:1px solid #e5e7eb;border-radius:6px;border-collapse:separate">${tr}</table>
      ${btn}
      ${note ? `<div style="margin-top:16px;font-size:12.5px;color:#374151;background:#f9fafb;border-left:3px solid ${color};padding:10px 12px">${note}</div>` : ""}
    </td></tr>
    <tr><td style="padding:14px 24px;background:#f9fafb;color:#6b7280;font-size:11.5px;border-top:1px solid #e5e7eb">
      This is an automated e-mail from the Deploy Console. Please do not reply.
    </td></tr>
  </table></td></tr></table></body></html>`;
}

const reqRows = (r) => [
  ["Request", `<b>${escHtml(r.RequestNo)}</b>`],
  ["Application", escHtml(`${r.AppName} (${r.AppCode})`)],
  ["Environment", escHtml(r.EnvName)],
  ["Version", `<b>${escHtml(r.VersionLabel)}</b>`],
  ["Components", escHtml(r.Components)],
  ["Branch / commit", escHtml(`${r.Branch}${r.CommitHash ? " @ " + String(r.CommitHash).slice(0, 10) : ""}`)],
  ["Risk", escHtml(r.RiskLevel)],
  ["Planned", r.PlannedAt ? escHtml(fmtDate(r.PlannedAt)) : ""],
  ["Requested by", escHtml(`${r.RequestedName || r.RequestedBy} (${r.RequestedBy})`)],
];
const plain = (title, r, extra = "") =>
  `${title}\n\nRequest: ${r.RequestNo}\nApplication: ${r.AppName} (${r.AppCode})\nEnvironment: ${r.EnvName}\nVersion: ${r.VersionLabel}\nComponents: ${r.Components}\nBranch: ${r.Branch}${r.CommitHash ? " @ " + r.CommitHash : ""}\nRequested by: ${r.RequestedName || r.RequestedBy}\n${extra}\n\nThis is an automated e-mail from the Deploy Console.`;

export const templates = {
  approvalNeeded: (r, { link, level, totalLevels, expiresAt, docCount }) => ({
    subject: `${SUBJECT_TAG.action} Production release approval — ${r.AppName} ${r.VersionLabel} (${r.RequestNo})`,
    html: layout({
      color: COLORS.actionRequired, badge: `Approval level ${level} of ${totalLevels}`, heading: "Production release needs your approval",
      intro: `<p style="margin:0">A production release is waiting for your decision. Review the change, the test evidence (${docCount} document${docCount === 1 ? "" : "s"}) and approve or reject it.</p>`,
      rows: [...reqRows(r), ["Change", escHtml(String(r.ChangeSummary || "").slice(0, 600))], ["Testing", escHtml(String(r.TestSummary || "").slice(0, 600))]],
      button: { href: link, label: "Review and decide" },
      note: `This personal link is valid until <b>${escHtml(fmtDate(expiresAt))}</b> and works only after you sign in with your own local account. Do not forward it.`,
    }),
    text: plain("A production release needs your approval.", r, `\nReview: ${link}\nLink valid until: ${fmtDate(expiresAt)}`),
  }),
  submitted: (r, { approvers }) => ({
    subject: `${SUBJECT_TAG.info} Release request submitted — ${r.AppName} ${r.VersionLabel} (${r.RequestNo})`,
    html: layout({ color: COLORS.information, badge: "Submitted", heading: "Your release request was submitted",
      intro: `<p style="margin:0">Approvers have been notified. You will receive an e-mail when the request is approved or rejected.</p>`,
      rows: [...reqRows(r), ["First approvers", escHtml(approvers)]] }),
    text: plain("Your release request was submitted.", r, `First approvers: ${approvers}`),
  }),
  levelApproved: (r, { by, level, totalLevels }) => ({
    subject: `${SUBJECT_TAG.info} Approval level ${level} of ${totalLevels} completed — ${r.RequestNo}`,
    html: layout({ color: COLORS.inProgress, badge: `Level ${level} of ${totalLevels} approved`, heading: "Approval in progress",
      intro: `<p style="margin:0">${escHtml(by)} approved level ${level}. The next level has been notified.</p>`, rows: reqRows(r) }),
    text: plain(`Level ${level} of ${totalLevels} approved by ${by}.`, r),
  }),
  approved: (r, { validUntil, link }) => ({
    subject: `${SUBJECT_TAG.info} Production release approved — ${r.AppName} ${r.VersionLabel} (${r.RequestNo})`,
    html: layout({ color: COLORS.approved, badge: "Approved", heading: "Release approved — ready to deploy",
      intro: `<p style="margin:0">All approval levels are complete. The release can now be deployed from the Deploy Console.</p>`,
      rows: [...reqRows(r), ["Deploy before", `<b>${escHtml(fmtDate(validUntil))}</b>`]],
      button: link ? { href: link, label: "Open the request" } : null }),
    text: plain("Your production release was approved.", r, `Deploy before: ${fmtDate(validUntil)}`),
  }),
  rejected: (r, { by, comment, link }) => ({
    subject: `${SUBJECT_TAG.info} Production release rejected — ${r.AppName} ${r.VersionLabel} (${r.RequestNo})`,
    html: layout({ color: COLORS.rejected, badge: "Rejected", heading: "Release request rejected",
      intro: `<p style="margin:0">${escHtml(by)} rejected the request.</p>`,
      rows: [...reqRows(r), ["Reason", escHtml(comment || "—")]],
      button: link ? { href: link, label: "Open the request" } : null }),
    text: plain(`Rejected by ${by}.`, r, `Reason: ${comment || "-"}`),
  }),
  deployed: (r, { jobId, by, mismatch }) => ({
    subject: `${SUBJECT_TAG.info} Deployed to production — ${r.AppName} ${r.VersionLabel} (${r.RequestNo})`,
    html: layout({ color: COLORS.approved, badge: "Deployed", heading: "Release is live in production",
      intro: `<p style="margin:0">The approved release was deployed successfully (job #${escHtml(jobId)}).</p>`,
      rows: [...reqRows(r), ["Deployed by", escHtml(by)], ["Commit built", escHtml(r.DeployedCommit || "—")]],
      note: mismatch ? "<b>Note:</b> the commit that was built differs from the commit in the request. Check the request in the Release Register." : "" }),
    text: plain(`Deployed to production (job #${jobId}).`, r, mismatch ? "WARNING: built commit differs from the requested commit." : ""),
  }),
  deployFailed: (r, { jobId, error }) => ({
    subject: `${SUBJECT_TAG.action} Production deployment failed — ${r.AppName} ${r.VersionLabel} (${r.RequestNo})`,
    html: layout({ color: COLORS.rejected, badge: "Deployment failed", heading: "Production deployment failed",
      intro: `<p style="margin:0">Job #${escHtml(jobId)} did not complete. Blue/green deployment leaves the live version untouched when a deploy fails before the traffic switch.</p>`,
      rows: [...reqRows(r), ["Error", escHtml(String(error || "").slice(0, 500))]] }),
    text: plain(`Deployment job #${jobId} failed.`, r, `Error: ${error || "-"}`),
  }),
  test: (by) => ({
    subject: `${SUBJECT_TAG.info} Deploy Console — test e-mail`,
    html: layout({ color: COLORS.information, badge: "Test", heading: "E-mail is working",
      intro: `<p style="margin:0">This test e-mail was sent from the Approval settings page by ${escHtml(by)}.</p>`, rows: [["Sent at", escHtml(fmtDate(new Date()))]] }),
    text: `E-mail is working. Sent by ${by}.`,
  }),
};
