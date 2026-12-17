/* Deploy Console v3.0 - release governance UI
 * Add-on for the existing single-page UI (no build step, no libraries). It does not change app.js:
 *   - adds "Release governance" links to the sidebar
 *   - handles #/v30/... pages itself (capture-phase hashchange listener)
 *   - shows the live branch / commit / version on every application page
 *   - adds the Go runtime to component forms
 *   - #/v30/approve/<token> is a standalone approval page for e-mailed links
 * API calls use the page's own base path, so it works on http://console-host:8795/ and on
 * https://deploy.example.org/deployconsole/ (IIS) alike.
 */
(() => {
  "use strict";
  if (window.__fleetV30) return;
  window.__fleetV30 = true;

  /* fleet-V30.1: other routers (app.js, application-setup.js) send unknown hashes to #/dashboard. release-governance.js is loaded
     first and wraps hashchange/popstate listeners added after it so they ignore #/v30 pages. */
  const __v30Add = window.addEventListener.bind(window);
  const __v30Remove = window.removeEventListener.bind(window);
  const __v30Wrapped = new WeakMap();
  const __v30Page = () => (location.hash || "").indexOf("#/v30/") === 0;
  window.addEventListener = function (type, fn, opts) {
    if ((type === "hashchange" || type === "popstate") && typeof fn === "function") {
      let w = __v30Wrapped.get(fn);
      if (!w) { w = function (e) { if (__v30Page()) return undefined; return fn.call(this, e); }; __v30Wrapped.set(fn, w); }
      return __v30Add(type, w, opts);
    }
    return __v30Add(type, fn, opts);
  };
  window.removeEventListener = function (type, fn, opts) { return __v30Remove(type, __v30Wrapped.get(fn) || fn, opts); };

  /* ================================================================ utilities */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const BASE = (() => { const p = location.pathname; return p.endsWith("/") ? p : p.replace(/[^/]*$/, ""); })();
  const API = (u) => `${BASE}api/v30${u}`;
  const state = { me: null, timers: [], liveCache: new Map(), docTypes: {} };

  async function api(method, url, body, opts = {}) {
    const init = { method, credentials: "same-origin", headers: {} };
    if (opts.raw) { init.body = opts.raw; init.headers["Content-Type"] = "application/octet-stream"; }
    else if (body !== undefined) { init.body = JSON.stringify(body); init.headers["Content-Type"] = "application/json"; }
    const res = await fetch(url.startsWith(`${BASE}api/`) ? url : API(url), init);
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (res.status === 401 && !opts.public) { toast("Your session has expired - sign in again", "error"); setTimeout(() => location.reload(), 1200); throw new Error("Session expired"); }
    if (!res.ok) { const e = new Error(data?.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
    return data;
  }
  function toast(msg, kind = "") {
    let box = $("#toasts");
    if (!box) { box = document.createElement("div"); box.id = "toasts"; box.className = "toast-wrap"; document.body.appendChild(box); }
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), kind === "error" ? 8000 : 4500);
  }
  const fmt = (d, withYear) => {
    if (!d) return "—";
    const x = new Date(d);
    if (Number.isNaN(x.getTime())) return "—";
    return x.toLocaleString("en-IN", { day: "2-digit", month: "short", ...(withYear ? { year: "numeric" } : {}), hour: "2-digit", minute: "2-digit", hour12: true });
  };
  const ago = (d) => {
    if (!d) return "—";
    const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
    if (s < 60) return `${Math.max(s, 0)}s ago`;
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    return `${Math.round(s / 86400)}d ago`;
  };
  const until = (d) => {
    const s = Math.round((new Date(d).getTime() - Date.now()) / 1000);
    if (s <= 0) return "expired";
    if (s < 3600) return `${Math.round(s / 60)} min left`;
    return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min left`;
  };
  const size = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);
  const pill = (s) => `<span class="pill v30s v30s-${esc(s)}">${esc(s)}</span>`;
  const tag = (t, cls = t) => `<span class="tag ${esc(cls)}">${esc(t)}</span>`;
  const short = (c, n = 8) => (c ? `<code title="${esc(c)}">${esc(String(c).substring(0, n))}</code>` : `<span class="muted">—</span>`);
  const slot = (s) => (s ? `<span class="pill nodot slot-${esc(s)}">${esc(s)}</span>` : `<span class="muted small">—</span>`);
  const qs = () => new URLSearchParams((location.hash.split("?")[1]) || "");
  const every = (fn, ms) => { const t = setInterval(fn, ms); state.timers.push(t); return t; };
  const clearTimers = () => { state.timers.forEach(clearInterval); state.timers = []; };
  const docTypeLabel = (t) => state.docTypes[t] || t;
  const extIcon = (name) => {
    const e = String(name).toLowerCase().split(".").pop();
    const c = { pdf: "#ef4444", docx: "#3b82f6", doc: "#3b82f6", xlsx: "#22c55e", xls: "#22c55e", csv: "#22c55e", pptx: "#f97316", ppt: "#f97316", png: "#a855f7", jpg: "#a855f7", jpeg: "#a855f7", zip: "#eab308", "7z": "#eab308", msg: "#0ea5e9", eml: "#0ea5e9" }[e] || "#64748b";
    return `<span class="v30-ext" style="--x:${c}">${esc(e.slice(0, 4).toUpperCase())}</span>`;
  };
  const ICON = {
    register: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16v16H4z"/><path d="M4 9h16M9 9v11"/><path d="M12.5 13.5l1.5 1.5 3-3"/></svg>',
    request: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M12 18v-6M9 15l3-3 3 3"/></svg>',
    approve: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"/><path d="M4 12h2M18 12h2M12 4v2M12 18v2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M6.3 17.7l1.4-1.4M16.3 7.7l1.4-1.4"/></svg>',
    branch: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="2.4"/><circle cx="6" cy="18" r="2.4"/><circle cx="18" cy="8" r="2.4"/><path d="M6 8.4v7.2M18 10.4c0 4-6 3.6-11 5.6"/></svg>',
    upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5M12 3v12"/></svg>',
  };
  const ico = (k, s = 15) => ICON[k].replace("<svg", `<svg width="${s}" height="${s}"`);

  /* ================================================================ modal */
  function openModal({ title, body, wide, submitLabel = "Save", onSubmit, danger, noFooter, submitClass }) {
    let root = $("#modalRoot");
    if (!root) { root = document.createElement("div"); root.id = "modalRoot"; document.body.appendChild(root); }
    const bg = document.createElement("div");
    bg.className = "modal-bg";
    bg.innerHTML = `<form class="modal ${wide ? "wide" : ""}" novalidate>
      <header><h3>${esc(title)}</h3><button type="button" class="x" data-close aria-label="Close">&times;</button></header>
      <div class="body"><div class="err-box hidden" data-err></div>${body}</div>
      ${noFooter ? "" : `<footer><button type="button" class="btn ghost" data-close>Cancel</button>
        ${onSubmit ? `<button type="submit" class="btn ${submitClass || (danger ? "danger" : "primary")}" data-submit>${esc(submitLabel)}</button>` : ""}</footer>`}
    </form>`;
    root.appendChild(bg);
    const form = $("form", bg);
    const close = () => bg.remove();
    $$("[data-close]", bg).forEach((b) => b.addEventListener("click", close));
    bg.addEventListener("mousedown", (e) => { if (e.target === bg) close(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!onSubmit) return;
      const btn = $("[data-submit]", bg), err = $("[data-err]", bg);
      err.classList.add("hidden"); btn.disabled = true;
      try { await onSubmit(form); close(); }
      catch (ex) { err.textContent = ex.message; err.classList.remove("hidden"); bg.querySelector(".modal").scrollTop = 0; }
      finally { btn.disabled = false; }
    });
    setTimeout(() => $("input:not([type=hidden]),select,textarea", form)?.focus(), 30);
    return { close, el: form };
  }

  /* ================================================================ shell integration */
  function setHeader(title, crumb = "", actions = "") {
    const t = $("#title"), c = $("#crumb"), a = $("#topActions");
    if (t) t.textContent = title;
    if (c) c.innerHTML = crumb;
    if (a) a.innerHTML = actions;
    document.title = `${title} · Deploy Console`;
  }
  const shellVisible = () => { const s = $("#shell"); return !!s && !s.classList.contains("hidden"); };

  function injectNav() {
    const nav = $("#nav");
    if (!nav || !state.me) return;
    if (nav.querySelector("[data-v30]")) { updateBadge(); return; }
    const badge = `<span class="v30-badge${state.me.pending ? "" : " hidden"}" data-v30-badge>${state.me.pending || 0}</span>`;
    const html = `<div class="sep" data-v30>Release governance</div>
      <a href="#/v30/register" data-v30>${ICON.register}<span>Release Register</span></a>
      <a href="#/v30/requests" data-v30>${ICON.request}<span>Release Requests</span></a>
      <a href="#/v30/approvals" data-v30>${ICON.approve}<span>Approvals</span>${badge}</a>`;
    const tmp = document.createElement("div");
    tmp.innerHTML = html;
    const adminSep = $$(".sep", nav).find((x) => !x.hasAttribute("data-v30"));
    [...tmp.childNodes].forEach((n) => (adminSep ? nav.insertBefore(n, adminSep) : nav.appendChild(n)));
    if (state.me.globalAdmin) {
      const a = document.createElement("a");
      a.href = "#/v30/settings"; a.setAttribute("data-v30", "");
      a.innerHTML = `${ICON.gear}<span>Approval settings</span>`;
      nav.appendChild(a);
    }
    markNav();
  }
  function markNav() {
    const h = location.hash || "";
    if (!h.startsWith("#/v30/")) { $$("#nav a[data-v30]").forEach((a) => a.classList.remove("active")); return; }
    $$("#nav a").forEach((a) => a.classList.toggle("active", h.startsWith(a.getAttribute("href"))));
  }
  function updateBadge() {
    const b = $("[data-v30-badge]");
    if (!b || !state.me) return;
    b.textContent = state.me.pending || 0;
    b.classList.toggle("hidden", !state.me.pending);
  }
  let loadingMe = null;
  async function loadMe() {
    if (loadingMe) return loadingMe;
    loadingMe = (async () => {
      try {
        state.me = await api("GET", "/me");
        state.docTypes = state.me.docTypes || {};
        injectNav();
      } catch { state.me = null; }
      finally { loadingMe = null; }
    })();
    return loadingMe;
  }

  /* ================================================================ router (capture phase, runs before app.js) */
  const ROUTES = [
    [/^#\/v30\/register/, viewRegister],
    [/^#\/v30\/requests\/new/, viewNewRequest],
    [/^#\/v30\/requests\/(\d+)\/edit/, viewEditRequest],
    [/^#\/v30\/requests\/(\d+)/, viewRequest],
    [/^#\/v30\/requests/, viewRequests],
    [/^#\/v30\/approvals/, viewApprovals],
    [/^#\/v30\/settings/, viewSettings],
  ];
  /* fleet-V30.1 router: own listeners use the original addEventListener; bounce-back kept as a safety net */
  const nav = { v30Hash: null, v30At: 0, clickHref: null, clickAt: 0 };
  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest("a[href^='#/']");
    if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const href = a.getAttribute("href");
    nav.clickHref = href; nav.clickAt = Date.now();
    if (!href.startsWith("#/v30/")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (location.hash === href) route(); else location.hash = href;
  }, true);
  __v30Add("hashchange", (e) => {
    const h = location.hash || "";
    if (h.startsWith("#/v30/approve/")) { e.stopImmediatePropagation(); standalone(h.split("/")[3] || ""); return; }
    if (h.startsWith("#/v30/")) { e.stopImmediatePropagation(); nav.v30Hash = h; nav.v30At = Date.now(); route(); return; }
    const bounced = h === "#/dashboard" && nav.v30Hash && Date.now() - nav.v30At < 2500 &&
      !(nav.clickHref === "#/dashboard" && Date.now() - nav.clickAt < 2500);
    if (bounced) {
      e.stopImmediatePropagation();
      console.warn("[v30] another router redirected " + nav.v30Hash + " to #/dashboard - restored");
      history.replaceState(null, "", location.pathname + location.search + nav.v30Hash);
      nav.v30At = Date.now();
      route();
      return;
    }
    nav.v30Hash = null;
    clearTimers();
    markNav();
  }, true);

  async function route() {
    const h = location.hash || "";
    if (h.startsWith("#/v30/")) { nav.v30Hash = h; nav.v30At = Date.now(); }
    if (!shellVisible() || !state.me) { sessionStorage.setItem("v30.deeplink", h); return; }
    clearTimers();
    const mr = $("#modalRoot"); if (mr) mr.innerHTML = "";
    markNav();
    const view = $("#view");
    if (!view) return;
    view.innerHTML = `<div class="empty"><span class="spin"></span></div>`;
    for (const [re, fn] of ROUTES) {
      const m = h.match(re);
      if (m) {
        try { await fn(view, ...m.slice(1)); }
        catch (e) { view.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; }
        return;
      }
    }
    location.hash = "#/v30/register";
  }

  /* ================================================================ Release Register (new dashboard) */
  async function viewRegister(view) {
    setHeader("Release Register", "Production versions, approvals and their evidence",
      `<a class="btn" id="v30Csv" href="${API("/register.csv")}">Export CSV</a><a class="btn primary" href="#/v30/requests/new">${ico("request")} New release request</a>`);
    const d = await api("GET", "/register");
    const s = d.stats || {};
    const avg = s.AvgApprovalMin == null ? "—" : s.AvgApprovalMin < 90 ? `${Math.round(s.AvgApprovalMin)} min` : `${(s.AvgApprovalMin / 60).toFixed(1)} h`;
    const byApp = {};
    d.live.forEach((r) => (byApp[r.AppName] ||= []).push(r));
    view.innerHTML = `
      ${!state.me.enforce ? `<div class="warn-box" style="margin-bottom:16px"><b>Approval enforcement is off.</b> Production can still be deployed directly. ${state.me.globalAdmin ? `<a href="#/v30/settings">Turn it on in Approval settings</a> after checking the approvers.` : "A global admin can turn it on."}</div>` : ""}
      <div class="grid v30-kpis">
        ${kpi("Deployed to production", s.Deployed30 ?? 0, "last 30 days", "var(--ok)")}
        ${kpi("Waiting for approval", s.Pending ?? 0, "pending requests", "var(--warn)")}
        ${kpi("Approved, not deployed", s.ReadyToDeploy ?? 0, "ready to deploy", "var(--info)")}
        ${kpi("Rejected / failed", s.RejectedFailed30 ?? 0, "last 30 days", "var(--err)")}
        ${kpi("Average approval time", avg, "submit → final approval", "var(--accent2, #7c5cff)")}
      </div>
      <div class="card" style="margin-top:16px"><h3><span>Live in production</span><span class="tiny muted">what is running now, per component</span></h3>
        ${Object.keys(byApp).length ? `<div class="tablewrap"><table class="t"><thead><tr><th>Application</th><th>Component</th><th>Server</th><th>Version</th><th>Branch · commit</th><th>Slot</th><th>Deployed</th><th>Request · evidence</th></tr></thead><tbody>
        ${Object.entries(byApp).map(([name, rows]) => rows.map((r, i) => `<tr>
          <td>${i === 0 ? `<a href="#/apps/${r.AppId}"><b>${esc(name)}</b></a><div class="tiny muted">${esc(r.AppCode)}${r.EnvName !== "production" ? " · " + esc(r.EnvName) : ""}</div>` : ""}</td>
          <td>${esc(r.ComponentCode)} ${tag(r.Runtime)}</td>
          <td class="small">${esc(r.TargetServer || "")}</td>
          <td>${r.VersionLabel ? `<b class="v30-ver">${esc(r.VersionLabel)}</b>` : `<span class="muted small">not recorded</span>`}</td>
          <td class="small">${r.Branch ? `${ico("branch", 12)} <code>${esc(r.Branch)}</code> ${short(r.CommitHash)}` : `<span class="muted">—</span>`}${r.CommitMismatch ? ` <span class="tag prod" title="Built commit differs from the approved commit">commit differs</span>` : ""}</td>
          <td>${slot(r.ActiveSlot)}</td>
          <td class="small">${fmt(r.DeployedAt, true)}<div class="tiny muted">${esc(r.DeployedBy || "")}</div></td>
          <td>${r.RequestNo ? `<a href="#/v30/requests/${r.ReleaseRequestId}">${esc(r.RequestNo)}</a> <span class="tiny muted">· ${r.DocCount} doc${r.DocCount === 1 ? "" : "s"}</span>` : r.ReleaseId ? `<span class="tag" title="Deployed without a release request (before v3.0 or while enforcement was off)">no request</span>` : `<span class="muted small">never deployed</span>`}</td>
        </tr>`).join("")).join("")}</tbody></table></div>` : `<div class="empty">No production targets configured yet.</div>`}
      </div>
      <div class="card"><h3><span>Release history</span></h3>
        <div class="row v30-filters">
          <input type="text" id="rgQ" placeholder="Search request, version, commit, branch…" style="width:260px" />
          <select id="rgStatus" style="width:auto"><option value="">All statuses</option>${["Deployed", "Approved", "Pending", "Deploying", "Failed", "Rejected", "Expired", "Cancelled", "Draft"].map((x) => `<option>${x}</option>`).join("")}</select>
          <input type="date" id="rgFrom" style="width:auto" title="From" /><input type="date" id="rgTo" style="width:auto" title="To" />
          <button class="btn" id="rgGo" type="button">Search</button><span class="spacer"></span><span class="small muted" id="rgInfo"></span>
        </div>
        <div class="tablewrap" style="margin-top:10px"><table class="t v30-reg"><thead><tr><th></th><th>Request</th><th>Application</th><th>Version</th><th>Components</th><th>Branch · commit</th><th>Status</th><th>Approved by</th><th>Deployed</th><th>Evidence</th></tr></thead><tbody id="rgRows"></tbody></table></div>
        <div class="row between" style="margin-top:12px"><span></span><div class="row"><button class="btn sm" id="rgPrev" type="button">‹ Prev</button><button class="btn sm" id="rgNext" type="button">Next ›</button></div></div>
      </div>`;
    let page = 1;
    const load = async () => {
      const p = new URLSearchParams({ page, size: 25 });
      [["q", "#rgQ"], ["status", "#rgStatus"], ["from", "#rgFrom"], ["to", "#rgTo"]].forEach(([k, sel]) => { const v = $(sel).value; if (v) p.set(k, v); });
      $("#v30Csv").href = API(`/register.csv?${p}`);
      const out = await api("GET", `/register/list?${p}`);
      $("#rgInfo").textContent = `${out.total} request${out.total === 1 ? "" : "s"}`;
      $("#rgPrev").disabled = page <= 1;
      $("#rgNext").disabled = page * out.size >= out.total;
      $("#rgRows").innerHTML = out.rows.map((r) => {
        const appr = (r.approvals || []).filter((a) => a.Decision === "Approved");
        return `<tr class="click" data-exp="${r.RequestId}">
          <td><span class="v30-caret">›</span></td>
          <td><a href="#/v30/requests/${r.RequestId}"><b>${esc(r.RequestNo)}</b></a><div class="tiny muted">${fmt(r.RequestedAt, true)}</div></td>
          <td>${esc(r.AppName)}<div class="tiny muted">${esc(r.EnvName)}</div></td>
          <td><b class="v30-ver">${esc(r.VersionLabel)}</b></td>
          <td class="small">${esc(r.Components)}</td>
          <td class="small"><code>${esc(r.Branch)}</code> ${short(r.DeployedCommit || r.CommitHash)}${r.CommitMismatch ? ` <span class="tag prod">differs</span>` : ""}</td>
          <td>${pill(r.Status)}${r.Status === "Pending" ? `<div class="tiny muted">level ${r.CurrentLevel}/${r.TotalLevels}</div>` : ""}</td>
          <td class="small">${appr.length ? appr.map((a) => esc(a.DecidedByName || a.ApproverEmail || a.ApproverEmpId)).join(", ") : `<span class="muted">—</span>`}</td>
          <td class="small">${r.DeployedAt ? fmt(r.DeployedAt, true) : "—"}${r.JobId ? `<div class="tiny"><a href="#/jobs/${r.JobId}">job #${r.JobId}</a></div>` : ""}</td>
          <td>${r.DocCount ? `<span class="tag">${r.DocCount} file${r.DocCount === 1 ? "" : "s"}</span>` : `<span class="tag prod">none</span>`}</td>
        </tr>
        <tr class="hidden v30-detail" data-det="${r.RequestId}"><td></td><td colspan="9">${regDetail(r)}</td></tr>`;
      }).join("") || `<tr><td colspan="10" class="empty">No release requests match</td></tr>`;
      $$("[data-exp]", view).forEach((tr) => tr.addEventListener("click", (e) => {
        if (e.target.closest("a")) return;
        const det = $(`[data-det="${tr.dataset.exp}"]`, view);
        det.classList.toggle("hidden");
        tr.classList.toggle("open", !det.classList.contains("hidden"));
      }));
    };
    $("#rgGo").addEventListener("click", () => { page = 1; load(); });
    $("#rgQ").addEventListener("keydown", (e) => { if (e.key === "Enter") { page = 1; load(); } });
    $("#rgPrev").addEventListener("click", () => { page--; load(); });
    $("#rgNext").addEventListener("click", () => { page++; load(); });
    await load();
  }
  const kpi = (l, v, sub, c) => `<div class="card stat" style="--c:${c}"><div class="l">${esc(l)}</div><div class="v">${esc(v)}</div><div class="tiny muted">${esc(sub)}</div></div>`;
  function regDetail(r) {
    const docs = r.documents || [];
    const appr = r.approvals || [];
    return `<div class="v30-detail-grid">
      <div><div class="v30-label">Evidence documents</div>${docs.length ? `<ul class="v30-doclist">${docs.map((d) => `<li>${extIcon(d.OriginalName)}
        <div><a href="${API(`/requests/${r.RequestId}/documents/${d.DocId}`)}" target="_blank" rel="noopener">${esc(d.OriginalName)}</a>
        <div class="tiny muted">${esc(docTypeLabel(d.DocType))}${d.Stage === "post" ? " · post-deployment" : ""} · ${size(d.SizeBytes)} · ${esc(d.UploadedName || "")} · ${fmt(d.UploadedAt, true)} · sha256 <code>${esc(String(d.Sha256).slice(0, 12))}…</code></div></div></li>`).join("")}</ul>` : `<div class="muted small">No documents</div>`}</div>
      <div><div class="v30-label">Approval chain</div>${appr.length ? `<ul class="v30-mini-chain">${appr.map((a) => `<li>${pill(a.Decision || "Waiting")} <span class="small">L${a.ApprovalLevel} · ${esc(a.DecidedByName || a.ApproverEmail || a.ApproverEmpId)}</span>
        <span class="tiny muted">${a.DecisionAt ? fmt(a.DecisionAt, true) : ""}${a.DecisionComment ? " · " + esc(a.DecisionComment) : ""}</span></li>`).join("")}</ul>` : `<div class="muted small">Not submitted</div>`}</div>
    </div>`;
  }

  /* ================================================================ Release Requests list */
  async function viewRequests(view) {
    setHeader("Release Requests", "Every push to production goes through an approved request",
      `<a class="btn primary" href="#/v30/requests/new">${ico("request")} New release request</a>`);
    const q = qs();
    view.innerHTML = `<div class="card"><div class="row v30-filters">
        <select id="rqStatus" style="width:auto"><option value="">All statuses</option>${["Draft", "Pending", "Approved", "Deploying", "Deployed", "Failed", "Rejected", "Expired", "Cancelled"].map((x) => `<option ${q.get("status") === x ? "selected" : ""}>${x}</option>`).join("")}</select>
        <input type="text" id="rqQ" placeholder="Search…" style="width:220px" value="${esc(q.get("q") || "")}" />
        <label class="check small"><input type="checkbox" id="rqMine" ${q.get("mine") === "1" ? "checked" : ""}/> Only mine</label>
        <span class="spacer"></span><span class="tiny muted">auto-refresh 15s</span></div></div>
      <div class="card"><div class="tablewrap"><table class="t"><thead><tr><th>Request</th><th>Application</th><th>Version</th><th>Components</th><th>Status</th><th>Risk</th><th>Requested</th><th>Evidence</th></tr></thead><tbody id="rqRows"></tbody></table></div></div>`;
    const load = async () => {
      const p = new URLSearchParams({ size: 100 });
      if ($("#rqStatus").value) p.set("status", $("#rqStatus").value);
      if ($("#rqQ").value.trim()) p.set("q", $("#rqQ").value.trim());
      if ($("#rqMine").checked) p.set("mine", "1");
      const out = await api("GET", `/requests?${p}`);
      $("#rqRows").innerHTML = out.rows.map((r) => `<tr class="click" data-open="${r.RequestId}">
        <td><b>${esc(r.RequestNo)}</b><div class="tiny muted">${esc(r.Title)}</div></td>
        <td>${esc(r.AppName)}<div class="tiny muted">${esc(r.EnvName)}</div></td>
        <td><b class="v30-ver">${esc(r.VersionLabel)}</b></td>
        <td class="small">${esc(r.Components)}</td>
        <td>${pill(r.Status)}${r.Status === "Pending" ? `<div class="tiny muted">level ${r.CurrentLevel} of ${r.TotalLevels}</div>` : ""}${r.Status === "Approved" && r.ApprovedUntil ? `<div class="tiny muted">${until(r.ApprovedUntil)}</div>` : ""}</td>
        <td>${riskTag(r.RiskLevel)}</td>
        <td class="small">${esc(r.RequestedName || r.RequestedBy)}<div class="tiny muted">${ago(r.RequestedAt)}</div></td>
        <td>${r.DocCount ? tag(`${r.DocCount} file${r.DocCount === 1 ? "" : "s"}`, "") : tag("none", "prod")}</td></tr>`).join("") || `<tr><td colspan="8" class="empty">No release requests yet. Create one to push an application to production.</td></tr>`;
      $$("[data-open]", view).forEach((tr) => tr.addEventListener("click", () => (location.hash = `#/v30/requests/${tr.dataset.open}`)));
    };
    ["#rqStatus", "#rqMine"].forEach((s) => $(s).addEventListener("change", load));
    $("#rqQ").addEventListener("keydown", (e) => { if (e.key === "Enter") load(); });
    await load();
    every(() => location.hash.startsWith("#/v30/requests") && !$(".modal-bg") && load().catch(() => {}), 15000);
  }
  const riskTag = (r) => `<span class="tag v30-risk-${esc(r)}">${esc(r)}</span>`;

  /* ================================================================ New / edit request */
  async function viewNewRequest(view) { return requestForm(view, null); }
  async function viewEditRequest(view, id) { return requestForm(view, Number(id)); }

  async function requestForm(view, id) {
    const existing = id ? (await api("GET", `/requests/${id}`)).request : null;
    if (existing && existing.Status !== "Draft") { location.hash = `#/v30/requests/${id}`; return; }
    setHeader(existing ? `Edit ${existing.RequestNo}` : "New release request",
      `<a href="#/v30/requests">Release Requests</a> / ${existing ? esc(existing.RequestNo) : "new"}`);
    const apps = await api("GET", "/form/apps");
    if (!apps.length) {
      view.innerHTML = `<div class="warn-box">You need <code>Deployment:&lt;app&gt;</code> / Admin on an application that has a production environment to raise a release request.</div>`;
      return;
    }
    const q = qs();
    view.innerHTML = `<form id="rqForm" class="grid v30-form-grid" novalidate>
      <div>
        <div class="card"><h3>1. What goes to production</h3>
          <div class="form-grid">
            <div class="field"><label>Application *</label><select name="appId" id="fApp" ${existing ? "disabled" : ""}>${apps.map((a) => `<option value="${a.AppId}">${esc(a.DisplayName)} (${esc(a.AppCode)})</option>`).join("")}</select></div>
            <div class="field"><label>Production environment *</label><select name="envId" id="fEnv" ${existing ? "disabled" : ""}></select></div>
          </div>
          <div id="fFlow"></div>
          <div class="field"><label>Components *</label><div id="fComps" class="grid g2"></div></div>
          <div class="field" id="fPromoteBox"><label>Promote what was tested</label><select id="fPromote"><option value="">— choose a staging / test release to copy branch and commit —</option></select>
            <div class="help">Fills branch and commit from what is live on a non-production environment, so the approved commit is the tested one.</div></div>
          <div class="form-grid">
            <div class="field"><label>Branch *</label><input type="text" name="branch" id="fBranch" /></div>
            <div class="field"><label>Commit <span id="fCommitReq"></span></label><input type="text" name="commit" id="fCommit" placeholder="tested commit hash (recommended)" /></div>
            <div class="field"><label>Version *</label><input type="text" name="versionLabel" placeholder="v1.4.2" /><div class="help">Shown on the application page and in the Release Register</div></div>
            <div class="field"><label>Risk *</label><select name="riskLevel"><option>Low</option><option>Medium</option><option>High</option></select></div>
            <div class="field full"><label>Title *</label><input type="text" name="title" placeholder="Short description, e.g. Policy module – approval chain fix" /></div>
          </div>
        </div>
        <div class="card"><h3>2. Change and test evidence</h3>
          <div class="field"><label>What changes *</label><textarea name="changeSummary" placeholder="Features, fixes, database scripts, configuration changes…"></textarea></div>
          <div class="field"><label>How it was tested and the result *</label><textarea name="testSummary" placeholder="Unit tests (coverage), UAT by whom and when, staging checks, known issues…"></textarea>
            <div class="help">Attach the proof (test report, UAT sign-off, screenshots) on the next page.</div></div>
          <div class="field"><label>Rollback plan <span class="tiny muted">(required for High risk)</span></label><textarea name="rollbackPlan" placeholder="Rollback in Deploy Console to the previous blue/green slot. Database: …"></textarea></div>
          <div class="form-grid"><div class="field"><label>Planned deployment time</label><input type="datetime-local" name="plannedAt" /></div></div>
        </div>
        <details class="card v30-adv"><summary>Advanced deploy options</summary>
          <div class="form-grid" style="margin-top:12px">
            <div class="field"><label>Source server (build)</label><select name="sourceServerId" id="fSrc"></select></div>
            <div class="field"><label>Target server (deploy)</label><select name="targetServerId" id="fTgt"></select></div>
            <div class="field"><label>Git sync on source</label><select name="syncMode"><option value="pull">pull – fetch + fast-forward</option><option value="reset">reset – hard reset to origin</option><option value="none">none – working tree as it is</option></select></div>
            <div class="field"><label>&nbsp;</label><label class="check"><input type="checkbox" name="skipBuild" /> Skip build command</label></div>
          </div>
        </details>
      </div>
      <div>
        <div class="card v30-sticky"><h3>How approval works</h3>
          <div class="steps small">
            <div class="step"><span class="n">1</span>Save as draft and attach the test evidence</div>
            <div class="step"><span class="n">2</span>Submit – approvers come from <code>local approval assignments</code>, level by level (sno)</div>
            <div class="step"><span class="n">3</span>Each approver gets a personal e-mail link (token) and signs in with their own account</div>
            <div class="step"><span class="n">4</span>When every level approves, you deploy from the request – blue/green, zero downtime</div>
            <div class="step"><span class="n">5</span>Version, approvals and documents are kept in the Release Register</div>
          </div>
          <div class="err-box hidden" id="fErr" style="margin-top:12px"></div>
          <button class="btn primary" type="submit" id="fSave" style="margin-top:12px;width:100%;justify-content:center">${existing ? "Save changes" : "Save draft and add evidence →"}</button>
        </div>
      </div>
    </form>`;
    const form = $("#rqForm");
    const appSel = $("#fApp"), envSel = $("#fEnv");
    let detail = null;
    if (existing) appSel.value = existing.AppId; else if (q.get("app")) appSel.value = q.get("app");
    const loadApp = async () => {
      detail = await api("GET", `/form/apps/${appSel.value}`);
      const prod = detail.envs.filter((e) => e.IsProduction);
      envSel.innerHTML = prod.map((e) => `<option value="${e.EnvId}">${esc(e.EnvName)}</option>`).join("") || `<option value="">No production environment</option>`;
      if (existing) envSel.value = existing.EnvId; else if (q.get("env") && prod.some((e) => String(e.EnvId) === q.get("env"))) envSel.value = q.get("env");
      const srvOpts = (def) => `<option value="">Environment default (${esc(def || "—")})</option>` + detail.servers.map((s) => `<option value="${s.ServerId}">${esc(s.ServerName)} (${esc(s.HostName)})${s.Status !== "Ready" ? " · " + esc(s.Status) : ""}</option>`).join("");
      const cands = detail.candidates;
      $("#fPromote").innerHTML = `<option value="">— choose a staging / test release to copy branch and commit —</option>` +
        cands.map((c, i) => `<option value="${i}">${esc(c.EnvName)} · ${esc(c.ComponentCode)} · ${esc(c.Branch || "?")} @ ${esc(String(c.CommitHash || "").slice(0, 8))} · ${fmt(c.DeployedAt)}</option>`).join("");
      $("#fPromoteBox").classList.toggle("hidden", !cands.length);
      loadEnv(srvOpts);
    };
    const loadEnv = (srvOpts) => {
      const env = detail.envs.find((e) => String(e.EnvId) === envSel.value);
      if (!env) { $("#fFlow").innerHTML = `<div class="warn-box">This application has no production environment.</div>`; $("#fComps").innerHTML = ""; return; }
      $("#fFlow").innerHTML = `<div class="info-box flow" style="margin-bottom:12px"><b>${esc(env.SourceServerName)}</b><span class="arrow">──▶</span><b>${esc(env.TargetServerName)}</b><span class="muted">· default branch</span><code>${esc(env.Branch)}</code>${tag("PRODUCTION", "prod")}</div>`;
      const chosen = existing ? String(existing.ComponentIds).split(",") : null;
      $("#fComps").innerHTML = detail.comps.map((c) => {
        const t = detail.targets.find((x) => x.ComponentId === c.ComponentId && x.EnvId === env.EnvId);
        const on = t && (!chosen || chosen.includes(String(c.ComponentId)));
        return `<label class="choice ${t ? "" : "muted"} ${on ? "on" : ""}"><input type="checkbox" value="${c.ComponentId}" ${on ? "checked" : ""} ${t ? "" : "disabled"} />
          <div><div><b>${esc(c.ComponentCode)}</b> ${tag(c.Kind)} ${tag(c.Runtime)}</div><div class="tiny muted">${t ? `live slot: ${esc(t.ActiveSlot || "none")}` : "no production target configured"}</div></div></label>`;
      }).join("") || `<div class="warn-box">No components.</div>`;
      $$("#fComps input").forEach((i) => i.addEventListener("change", () => i.closest(".choice").classList.toggle("on", i.checked)));
      if (srvOpts) { $("#fSrc").innerHTML = srvOpts(env.SourceServerName); $("#fTgt").innerHTML = srvOpts(env.TargetServerName); }
      if (!existing && !$("#fBranch").value) $("#fBranch").value = env.Branch;
    };
    appSel.addEventListener("change", () => { $("#fBranch").value = ""; loadApp(); });
    envSel.addEventListener("change", () => loadEnv());
    $("#fPromote").addEventListener("change", (e) => {
      const c = detail.candidates[Number(e.target.value)];
      if (!c) return;
      $("#fBranch").value = c.Branch || "";
      $("#fCommit").value = c.CommitHash || "";
      toast(`Branch and commit copied from ${c.EnvName} (${c.ComponentCode})`, "ok");
    });
    await loadApp();
    if (state.me && existing) {
      const set = (n, v) => { const el = form.elements[n]; if (!el) return; if (el.type === "checkbox") el.checked = !!v; else el.value = v ?? ""; };
      set("branch", existing.Branch); set("commit", existing.CommitHash); set("versionLabel", existing.VersionLabel); set("riskLevel", existing.RiskLevel);
      set("title", existing.Title); set("changeSummary", existing.ChangeSummary); set("testSummary", existing.TestSummary); set("rollbackPlan", existing.RollbackPlan);
      set("syncMode", existing.SyncMode); set("skipBuild", existing.SkipBuild); set("sourceServerId", existing.SourceServerId || ""); set("targetServerId", existing.TargetServerId || "");
      if (existing.PlannedAt) { const d = new Date(existing.PlannedAt); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); set("plannedAt", d.toISOString().slice(0, 16)); }
    } else {
      form.elements.rollbackPlan.value = "Roll back in the Deploy Console (Applications → Overview → Rollback) to the previous blue/green slot.";
    }
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = $("#fErr"); err.classList.add("hidden");
      const btn = $("#fSave"); btn.disabled = true;
      const v = Object.fromEntries(["branch", "commit", "versionLabel", "riskLevel", "title", "changeSummary", "testSummary", "rollbackPlan", "plannedAt", "sourceServerId", "targetServerId", "syncMode"].map((n) => [n, form.elements[n].value]));
      v.skipBuild = form.elements.skipBuild.checked;
      v.plannedAt = v.plannedAt ? new Date(v.plannedAt).toISOString() : null;
      v.componentIds = $$("#fComps input:checked").map((i) => Number(i.value));
      v.appId = Number(appSel.value); v.envId = Number(envSel.value);
      try {
        if (existing) { await api("PUT", `/requests/${existing.RequestId}`, v); toast("Saved", "ok"); location.hash = `#/v30/requests/${existing.RequestId}`; }
        else { const r = await api("POST", "/requests", v); toast(`${r.RequestNo} saved as draft - now attach the evidence`, "ok"); location.hash = `#/v30/requests/${r.RequestId}`; }
      } catch (ex) { err.textContent = ex.message; err.classList.remove("hidden"); err.scrollIntoView({ block: "nearest" }); }
      finally { btn.disabled = false; }
    });
  }

  /* ================================================================ Request detail */
  async function viewRequest(view, id) {
    const d = await api("GET", `/requests/${id}`);
    const { request: r, approvals, documents, events, can, settings } = d;
    state.docTypes = d.docTypes || state.docTypes;
    const actions = [
      can.edit ? `<a class="btn" href="#/v30/requests/${r.RequestId}/edit">Edit</a>` : "",
      can.clone ? `<button class="btn" id="aClone" type="button">Clone as new request</button>` : "",
      can.cancel ? `<button class="btn danger" id="aCancel" type="button">Cancel request</button>` : "",
    ].join("");
    setHeader(`${r.RequestNo} · ${r.VersionLabel}`, `<a href="#/v30/requests">Release Requests</a> / ${esc(r.AppName)}`, actions);
    const levels = groupLevels(approvals, r.TotalLevels);
    const preDocs = documents.filter((x) => x.Stage === "pre"), postDocs = documents.filter((x) => x.Stage === "post");
    const missingTypes = settings.requiredDocTypes.filter((t) => !preDocs.some((x) => x.DocType === t));
    const readyToSubmit = preDocs.length >= settings.minDocs && !missingTypes.length && (!settings.requireCommit || r.CommitHash);
    view.innerHTML = `
      ${banner(r, can, settings, readyToSubmit, missingTypes, preDocs.length)}
      <div class="grid v30-detail-layout">
        <div>
          <div class="card"><h3><span>${esc(r.Title)}</span>${pill(r.Status)}</h3>
            <div class="kv v30-kv">
              <div>Application</div><div><a href="#/apps/${r.AppId}">${esc(r.AppName)}</a> <span class="muted">(${esc(r.AppCode)})</span></div>
              <div>Environment</div><div>${esc(r.EnvName)} ${tag("PRODUCTION", "prod")} <span class="flow small" style="display:inline-flex">${esc(r.SourceServerName || "")} <span class="arrow">──▶</span> ${esc(r.TargetServerName || "")}</span></div>
              <div>Version</div><div><b class="v30-ver">${esc(r.VersionLabel)}</b></div>
              <div>Components</div><div>${String(r.Components).split(",").map((c) => tag(c, "")).join(" ")}</div>
              <div>Branch · commit</div><div>${ico("branch", 12)} <code>${esc(r.Branch)}</code> ${r.CommitHash ? short(r.CommitHash, 12) : `<span class="muted small">latest of branch at deploy time</span>`}</div>
              ${r.DeployedCommit ? `<div>Commit deployed</div><div>${short(r.DeployedCommit, 12)} ${r.CommitMismatch ? `<span class="tag prod">differs from requested</span>` : `<span class="tag" style="color:var(--ok)">matches</span>`}</div>` : ""}
              <div>Risk</div><div>${riskTag(r.RiskLevel)}</div>
              <div>Planned</div><div>${r.PlannedAt ? fmt(r.PlannedAt, true) : "—"}</div>
              <div>Requested by</div><div>${esc(r.RequestedName || r.RequestedBy)} <span class="muted">(${esc(r.RequestedBy)})</span> · ${fmt(r.RequestedAt, true)}</div>
              ${r.JobId ? `<div>Deploy job</div><div><a href="#/jobs/${r.JobId}">#${r.JobId}</a>${r.DeployAttempts > 1 ? ` <span class="tiny muted">(${r.DeployAttempts} attempts)</span>` : ""}</div>` : ""}
              ${r.DeployedAt ? `<div>Deployed</div><div>${fmt(r.DeployedAt, true)}</div>` : ""}
              ${r.SyncMode !== "pull" || r.SkipBuild ? `<div>Deploy options</div><div class="small">sync <code>${esc(r.SyncMode)}</code>${r.SkipBuild ? " · build skipped" : ""}</div>` : ""}
            </div>
          </div>
          <div class="card"><h3>Change</h3><div class="v30-text">${esc(r.ChangeSummary)}</div>
            <h3 style="margin-top:16px">Testing and result</h3><div class="v30-text">${esc(r.TestSummary)}</div>
            ${r.RollbackPlan ? `<h3 style="margin-top:16px">Rollback plan</h3><div class="v30-text">${esc(r.RollbackPlan)}</div>` : ""}
          </div>
          <div class="card" id="docCard"><h3><span>Evidence documents <span class="tiny muted">(${preDocs.length})</span></span>
            ${settings.minDocs || settings.requiredDocTypes.length ? `<span class="tiny muted">required: ${settings.minDocs} file${settings.minDocs === 1 ? "" : "s"}${settings.requiredDocTypes.length ? " incl. " + settings.requiredDocTypes.map(docTypeLabel).map(esc).join(", ") : ""}</span>` : ""}</h3>
            ${docTable(r, preDocs, can.removeDocs)}
            ${can.addDocs ? uploader("pre") : ""}
            ${(postDocs.length || can.addPostDocs) ? `<h3 style="margin-top:18px"><span>Post-deployment verification <span class="tiny muted">(${postDocs.length})</span></span></h3>${docTable(r, postDocs, false)}${can.addPostDocs ? uploader("post") : ""}` : ""}
          </div>
        </div>
        <div>
          <div class="card"><h3><span>Approval</span>${r.TotalLevels ? `<span class="tiny muted">${r.ApprovalMode === "all" ? "all approvers per level" : "one approver per level"}</span>` : ""}</h3>
            ${levels.length ? levels.map((lv) => levelBox(lv, r)).join("") : `<div class="muted small">Approvers are taken from <code>local approval assignments</code> when the request is submitted.</div>`}
            ${can.decide ? `<div class="v30-decide"><div class="field"><label>Comment <span class="tiny muted">(required to reject)</span></label><textarea id="dComment" placeholder="Optional note for the requester"></textarea></div>
              <div class="row"><button class="btn v30-ok" id="dApprove" type="button">Approve level ${r.CurrentLevel}</button><button class="btn danger" id="dReject" type="button">Reject</button></div></div>` : ""}
            ${can.remind ? `<button class="btn sm" id="aRemind" type="button" style="margin-top:10px">Re-send approval e-mails (new links)</button>` : ""}
          </div>
          <div class="card"><h3>Timeline</h3><ul class="v30-timeline">${events.slice().reverse().map((e) => `<li class="v30-ev v30-ev-${esc(e.EventType)}">
            <div class="small"><b>${esc(evLabel(e.EventType))}</b> <span class="tiny muted">${fmt(e.EventTime, true)} · ${esc(e.ActorName || e.Actor || "")}</span></div>
            ${e.Details ? `<div class="tiny muted">${esc(e.Details)}</div>` : ""}</li>`).join("")}</ul></div>
        </div>
      </div>`;

    $$("[data-verify]", view).forEach((b) => b.addEventListener("click", async () => {
      try { const x = await api("GET", `/requests/${r.RequestId}/documents/${b.dataset.verify}/verify`); toast(x.ok ? "Checksum OK - the file is unchanged since upload" : "Checksum does NOT match - the stored file was changed or is missing", x.ok ? "ok" : "error"); }
      catch (e) { toast(e.message, "error"); }
    }));
    $$("[data-deldoc]", view).forEach((b) => b.addEventListener("click", async () => {
      if (!(await confirmBox("Remove document", `Remove <b>${esc(b.dataset.name)}</b> from this draft?`, "Remove"))) return;
      try { await api("DELETE", `/requests/${r.RequestId}/documents/${b.dataset.deldoc}`); toast("Removed", "ok"); route(); } catch (e) { toast(e.message, "error"); }
    }));
    $$(".v30-upload", view).forEach((box) => wireUploader(box, r));
    $("#aSubmit")?.addEventListener("click", async () => {
      if (!(await confirmBox("Submit for approval", `Submit <b>${esc(r.RequestNo)}</b>? The evidence is locked (you can still add files, not remove them) and the first approval level is e-mailed.`, "Submit", false))) return;
      try { const x = await api("POST", `/requests/${r.RequestId}/submit`); toast(`Submitted - ${x.levels} approval level${x.levels === 1 ? "" : "s"}, ${x.notified} approver${x.notified === 1 ? "" : "s"} e-mailed`, "ok"); route(); }
      catch (e) { toast(e.message, "error"); }
    });
    $("#aRemind")?.addEventListener("click", async () => {
      try { const x = await api("POST", `/requests/${r.RequestId}/remind`); toast(`${x.mailed} approver(s) e-mailed with new links`, "ok"); route(); } catch (e) { toast(e.message, "error"); }
    });
    $("#aCancel")?.addEventListener("click", () => openModal({
      title: `Cancel ${r.RequestNo}`, danger: true, submitLabel: "Cancel request",
      body: `<div class="field"><label>Reason</label><textarea name="note" placeholder="Why is this release not going ahead?"></textarea></div>`,
      onSubmit: async (f) => { await api("POST", `/requests/${r.RequestId}/cancel`, { note: f.elements.note.value }); toast("Request cancelled", "ok"); route(); },
    }));
    $("#aClone")?.addEventListener("click", async () => {
      try { const x = await api("POST", `/requests/${r.RequestId}/clone`); toast(`${x.RequestNo} created with the same details and evidence`, "ok"); location.hash = `#/v30/requests/${x.RequestId}`; } catch (e) { toast(e.message, "error"); }
    });
    $("#aDeploy")?.addEventListener("click", () => openModal({
      title: `Deploy ${r.VersionLabel} to production`, submitLabel: "Start deployment", submitClass: "primary",
      body: `<div class="info-box small" style="margin-bottom:12px">${esc(r.AppName)} · ${esc(r.Components)} · <code>${esc(r.Branch)}</code>${r.CommitHash ? " @ " + esc(String(r.CommitHash).slice(0, 10)) : ""}<br/>
        Runs the normal blue/green deployment. If anything fails before the traffic switch, the live version is not touched and you can retry while the approval is valid (${esc(until(r.ApprovedUntil))}).</div>
        <div class="field"><label>Type the app code <code>${esc(r.AppCode)}</code> to confirm</label><input type="text" name="confirm" autocomplete="off" /></div>`,
      onSubmit: async (f) => { const x = await api("POST", `/requests/${r.RequestId}/deploy`, { confirm: f.elements.confirm.value.trim() }); toast(`Deployment job #${x.jobId} started`, "ok"); location.hash = `#/jobs/${x.jobId}`; },
    }));
    const decideNow = async (decision) => {
      const comment = $("#dComment").value.trim();
      if (decision === "Rejected" && comment.length < 3) { toast("Give a reason when rejecting", "error"); $("#dComment").focus(); return; }
      if (!(await confirmBox(decision === "Approved" ? "Approve" : "Reject", `${decision === "Approved" ? "Approve" : "Reject"} level ${r.CurrentLevel} of <b>${esc(r.RequestNo)}</b> (${esc(r.AppName)} ${esc(r.VersionLabel)})?`, decision === "Approved" ? "Approve" : "Reject", decision !== "Approved"))) return;
      try { const x = await api("POST", `/requests/${r.RequestId}/decide`, { decision, comment }); toast(x.outcome === "approved" ? (x.jobId ? "Approved - deployment job #" + x.jobId + " started" : "Approved - the request is ready to deploy") : x.outcome === "rejected" ? "Rejected" : "Your approval was recorded", "ok"); await loadMe(); route(); }
      catch (e) { toast(e.message, "error"); }
    };
    $("#dApprove")?.addEventListener("click", () => decideNow("Approved"));
    $("#dReject")?.addEventListener("click", () => decideNow("Rejected"));
    if (["Pending", "Deploying"].includes(r.Status)) every(async () => {
      if (!location.hash.startsWith(`#/v30/requests/${r.RequestId}`) || $(".modal-bg") || document.activeElement?.tagName === "TEXTAREA") return;
      const n = await api("GET", `/requests/${r.RequestId}`).catch(() => null);
      if (n && (n.request.Status !== r.Status || n.request.CurrentLevel !== r.CurrentLevel || n.events.length !== events.length)) route();
    }, 10000);
  }

  function banner(r, can, settings, ready, missingTypes, docCount) {
    if (r.Status === "Draft") {
      const items = [];
      if (docCount < settings.minDocs) items.push(`attach at least ${settings.minDocs} evidence document${settings.minDocs === 1 ? "" : "s"}`);
      if (missingTypes.length) items.push(`add: ${missingTypes.map(docTypeLabel).map(esc).join(", ")}`);
      if (settings.requireCommit && !r.CommitHash) items.push("enter the tested commit (Edit)");
      return `<div class="v30-banner ${ready ? "ok" : "warn"}"><div><b>Draft.</b> ${ready ? "Everything needed is attached - submit it for approval." : `Before submitting: ${items.join(" · ")}.`}</div>
        ${can.submit ? `<button class="btn primary" id="aSubmit" type="button" ${ready ? "" : "disabled"}>Submit for approval</button>` : ""}</div>`;
    }
    if (r.Status === "Pending") return `<div class="v30-banner info"><div><b>Waiting for approval</b> – level ${r.CurrentLevel} of ${r.TotalLevels}. Approvers were e-mailed a personal link.${can.decide ? " <b>It is your turn to decide.</b>" : ""}</div></div>`;
    if (r.Status === "Approved") return `<div class="v30-banner ok"><div><b>Approved.</b> Deploy before ${fmt(r.ApprovedUntil, true)} <span class="muted">(${esc(until(r.ApprovedUntil))})</span>.</div>${can.deploy ? `<button class="btn primary" id="aDeploy" type="button">🚀 Deploy to production</button>` : ""}</div>`;
    if (r.Status === "Deploying") return `<div class="v30-banner info"><div><b>Deploying</b> – <a href="#/jobs/${r.JobId}">follow job #${r.JobId}</a>. This page updates when it finishes.</div></div>`;
    if (r.Status === "Deployed") return `<div class="v30-banner ok"><div><b>Live in production</b> since ${fmt(r.DeployedAt, true)}.${r.CommitMismatch ? ` <span class="tag prod">The built commit differs from the requested commit</span>` : ""} Add post-deployment verification below.</div></div>`;
    if (r.Status === "Failed") return `<div class="v30-banner bad"><div><b>Deployment failed</b> (<a href="#/jobs/${r.JobId}">job #${r.JobId}</a>). The live version was not switched unless the log says otherwise. ${r.ApprovedUntil ? `You can retry until ${fmt(r.ApprovedUntil, true)}.` : ""}</div>${can.deploy ? `<button class="btn primary" id="aDeploy" type="button">Retry deployment</button>` : ""}</div>`;
    if (r.Status === "Rejected") return `<div class="v30-banner bad"><div><b>Rejected.</b> See the approval comments. Clone the request to fix and submit again.</div></div>`;
    if (r.Status === "Expired") return `<div class="v30-banner bad"><div><b>Expired.</b> The approval was not used in time. Clone the request to submit again.</div></div>`;
    if (r.Status === "Cancelled") return `<div class="v30-banner"><div><b>Cancelled.</b> ${esc(r.ClosedNote || "")}</div></div>`;
    return "";
  }
  function groupLevels(approvals, total) {
    const out = [];
    for (let i = 1; i <= (total || 0); i++) out.push({ level: i, rows: approvals.filter((a) => a.ApprovalLevel === i) });
    return out;
  }
  function levelBox(lv, r) {
    const decided = lv.rows.find((a) => a.Decision === "Rejected") ? "Rejected" : lv.rows.some((a) => a.Decision === "Approved") && (r.ApprovalMode !== "all" || lv.rows.every((a) => a.Decision === "Approved" || a.Decision === "Skipped")) ? "Approved" : null;
    const current = r.Status === "Pending" && r.CurrentLevel === lv.level;
    const st = decided || (current ? "Waiting" : r.Status === "Pending" && lv.level > r.CurrentLevel ? "Queued" : r.Status === "Pending" ? "Waiting" : "Closed");
    return `<div class="v30-level ${current ? "current" : ""} v30-level-${esc(st)}">
      <div class="row between"><b class="small">Level ${lv.level}</b>${pill(st)}</div>
      ${lv.rows.map((a) => `<div class="v30-approver">
        <div class="v30-avatar">${esc((a.ApproverEmail || a.ApproverEmpId || "?").slice(0, 1).toUpperCase())}</div>
        <div style="flex:1;min-width:0"><div class="small"><b>${esc(nameFrom(a.ApproverEmail) || a.ApproverEmpId)}</b> <span class="tiny muted">${esc(a.ApproverEmpId)}</span></div>
          <div class="tiny muted">${esc(a.ApproverDesg || "")}${a.ApproverDesg && a.ApproverEmail ? " · " : ""}${esc(a.ApproverEmail || "no e-mail")}</div>
          ${a.Decision ? `<div class="tiny">${a.Decision === "Skipped" ? `<span class="muted">${esc(a.DecisionComment || "not needed")}</span>` : `${a.Decision === "Approved" ? "✔" : "✖"} ${esc(a.Decision)} ${fmt(a.DecisionAt, true)} via ${esc(a.DecisionVia || "")}${a.DecisionComment ? ` – “${esc(a.DecisionComment)}”` : ""}`}</div>`
            : current && a.NotifiedAt ? `<div class="tiny muted">e-mailed ${ago(a.NotifiedAt)} · link ${a.TokenExpiresAt ? until(a.TokenExpiresAt) : "—"}</div>` : ""}
        </div>${a.Decision && a.Decision !== "Skipped" ? pill(a.Decision) : ""}</div>`).join("")}
    </div>`;
  }
  const nameFrom = (email) => String(email || "").split("@")[0].split(/[._-]+/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1).toLowerCase()).join(" ");
  const EV = { CREATED: "Created", UPDATED: "Edited", DOC_ADDED: "Document added", DOC_REMOVED: "Document removed", SUBMITTED: "Submitted for approval", NOTIFIED: "Approvers e-mailed",
    APPROVED: "Approved", REJECTED: "Rejected", LEVEL_COMPLETE: "Level complete", FULLY_APPROVED: "Fully approved", CANCELLED: "Cancelled", DEPLOY_STARTED: "Deployment started",
    DEPLOYED: "Deployed", DEPLOY_FAILED: "Deployment failed", EXPIRED: "Expired", CLOSED: "Closed", MAIL_ERROR: "E-mail problem", CLONED: "Cloned" };
  const evLabel = (t) => EV[t] || t;

  function docTable(r, docs, canRemove) {
    if (!docs.length) return `<div class="muted small" style="margin-bottom:10px">No documents yet.</div>`;
    return `<ul class="v30-doclist big">${docs.map((d) => `<li>${extIcon(d.OriginalName)}
      <div style="flex:1;min-width:0"><a href="${API(`/requests/${r.RequestId}/documents/${d.DocId}`)}" target="_blank" rel="noopener"><b>${esc(d.OriginalName)}</b></a>
        <div class="tiny muted">${esc(docTypeLabel(d.DocType))} · ${size(d.SizeBytes)} · ${esc(d.UploadedName || d.UploadedBy)} · ${fmt(d.UploadedAt, true)}${d.Notes ? " · " + esc(d.Notes) : ""}</div>
        <div class="tiny muted">SHA-256 <code class="v30-sha" title="${esc(d.Sha256)}">${esc(d.Sha256)}</code></div></div>
      <div class="row" style="gap:6px"><a class="btn sm" href="${API(`/requests/${r.RequestId}/documents/${d.DocId}?download=1`)}">Download</a>
        <button class="btn sm" type="button" data-verify="${d.DocId}" title="Re-calculate the checksum on the server">Verify</button>
        ${canRemove ? `<button class="btn sm danger" type="button" data-deldoc="${d.DocId}" data-name="${esc(d.OriginalName)}">Remove</button>` : ""}</div></li>`).join("")}</ul>`;
  }
  function uploader(stage) {
    const types = Object.entries(state.docTypes).filter(([k]) => (stage === "post" ? ["post-deploy", "test-results", "other"].includes(k) : k !== "post-deploy"));
    return `<div class="v30-upload" data-stage="${stage}">
      <div class="v30-drop" tabindex="0">${ico("upload", 22)}<div><b>Drop files here</b> or <u>browse</u><div class="tiny muted">PDF, Word, Excel, PowerPoint, images, text, zip, msg · max size from settings</div></div>
        <input type="file" multiple hidden /></div>
      <div class="form-grid" style="margin-top:10px">
        <div class="field"><label>Document type</label><select data-type>${types.map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join("")}</select></div>
        <div class="field"><label>Note (optional)</label><input type="text" data-notes placeholder="e.g. UAT by Finance team on 14 Dec" /></div>
      </div><div class="small muted" data-progress></div></div>`;
  }
  function wireUploader(box, r) {
    const drop = $(".v30-drop", box), input = $("input[type=file]", box), progress = $("[data-progress]", box);
    const send = async (files) => {
      const list = Array.from(files || []);
      if (!list.length) return;
      let ok = 0;
      for (const [i, f] of list.entries()) {
        progress.textContent = `Uploading ${i + 1} of ${list.length}: ${f.name}…`;
        try {
          const p = new URLSearchParams({ name: f.name, docType: $("[data-type]", box).value, stage: box.dataset.stage, notes: $("[data-notes]", box).value });
          await api("POST", `/requests/${r.RequestId}/documents?${p}`, undefined, { raw: f });
          ok++;
        } catch (e) { toast(`${f.name}: ${e.message}`, "error"); }
      }
      progress.textContent = "";
      if (ok) { toast(`${ok} document${ok === 1 ? "" : "s"} uploaded`, "ok"); route(); }
    };
    drop.addEventListener("click", () => input.click());
    drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
    input.addEventListener("change", () => send(input.files));
    ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", (e) => send(e.dataTransfer?.files));
  }
  function confirmBox(title, html, label = "Confirm", danger = true) {
    return new Promise((resolve) => {
      let done = false;
      const m = openModal({ title, body: `<p>${html}</p>`, submitLabel: label, danger, onSubmit: async () => { done = true; resolve(true); } });
      $$("[data-close]", m.el).forEach((b) => b.addEventListener("click", () => { if (!done) resolve(false); }));
    });
  }

  /* ================================================================ Approvals inbox */
  async function viewApprovals(view) {
    setHeader("Approvals", "Production releases waiting for you");
    const d = await api("GET", "/approvals");
    if (state.me) { state.me.pending = d.pending.length; updateBadge(); }
    view.innerHTML = `
      <div class="card"><h3><span>Waiting for your decision <span class="tiny muted">(${d.pending.length})</span></span></h3>
        ${d.pending.length ? `<div class="grid g2">${d.pending.map((r) => `<a class="card v30-appr-card" href="#/v30/requests/${r.RequestId}" style="color:inherit">
          <div class="row between"><b>${esc(r.AppName)} <span class="v30-ver">${esc(r.VersionLabel)}</span></b>${riskTag(r.RiskLevel)}</div>
          <div class="small">${esc(r.Title)}</div>
          <div class="tiny muted" style="margin-top:6px">${esc(r.RequestNo)} · ${esc(r.Components)} · level ${r.ApprovalLevel} of ${r.TotalLevels}</div>
          <div class="tiny muted">from ${esc(r.RequestedName || r.RequestedBy)} · submitted ${ago(r.SubmittedAt)} · ${r.DocCount} document${r.DocCount === 1 ? "" : "s"}${r.PlannedAt ? " · planned " + fmt(r.PlannedAt) : ""}</div>
          <div style="margin-top:10px"><span class="btn sm primary">Review →</span></div></a>`).join("")}</div>`
        : `<div class="empty">Nothing is waiting for you.</div>`}
      </div>
      <div class="card"><h3>Your recent decisions</h3>
        <table class="t"><thead><tr><th>Request</th><th>Application</th><th>Version</th><th>Your decision</th><th>When</th><th>Request status</th></tr></thead><tbody>
        ${d.recent.map((x) => `<tr class="click" data-open="${x.RequestId}"><td>${esc(x.RequestNo)}</td><td>${esc(x.AppName)}</td><td>${esc(x.VersionLabel)}</td>
          <td>${pill(x.Decision)} <span class="tiny muted">L${x.ApprovalLevel}</span>${x.DecisionComment ? `<div class="tiny muted">${esc(x.DecisionComment)}</div>` : ""}</td><td class="small">${fmt(x.DecisionAt, true)}</td><td>${pill(x.Status)}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">No decisions yet</td></tr>`}
        </tbody></table></div>`;
    $$("[data-open]", view).forEach((tr) => tr.addEventListener("click", () => (location.hash = `#/v30/requests/${tr.dataset.open}`)));
  }

  /* ================================================================ Approval settings (global admin) */
  async function viewSettings(view) {
    setHeader("Approval settings", "Production approvals, evidence rules and e-mail");
    if (!state.me?.globalAdmin) { view.innerHTML = `<div class="err-box">Global admin (Deployment:all / Admin) required</div>`; return; }
    const d = await api("GET", "/settings");
    const v = d.values;
    const ok = (b, t, f) => `<div class="v30-check ${b ? "ok" : "bad"}">${b ? "✔" : "✖"} ${b ? t : f}</div>`;
    view.innerHTML = `<div class="grid g2">
      <div>
        <div class="card"><h3>Status</h3>
          ${ok(d.schema?.ok, "Database tables for v3.0 are present", "Run database/sql-server/05-release-governance.sql")}
          ${ok(d.guard?.installed, "Approval guard is installed in the job engine", "Guard missing - run apply-v30.mjs --apply and restart")}
          ${ok(v.V30ApprovalEnforce === "1", "Enforcement is ON - production needs an approved request", "Enforcement is OFF - production can be deployed directly")}
          ${ok(!!v.V30PublicUrl, `E-mail links use ${esc(d.publicUrl)}`, `Public URL not set - links use ${esc(d.publicUrl)}`)}
        </div>
        <form class="card" id="setForm"><h3>Approvers (local approval assignments)</h3>
          <div class="info-box small" style="margin-bottom:12px">Read-only. Rows with <code>isactive = 1</code> and <code>appn</code> = the value below are the default approvers. Rows with <code>appn = &lt;value&gt;:&lt;AppCode&gt;</code> replace them for that one application. <b>sno</b> is the level order (same sno = same level).</div>
          <div class="form-grid">
            ${fld("V30ApproverAppn", "appn value", v)}
            ${fld("V30ApproverCategory", "Catgry filter (optional)", v)}${fld("V30ApproverType", "type filter (optional)", v)}
            ${sel("V30ApprovalMode", "Per level", v, [["any", "One approver per level is enough"], ["all", "Every approver of the level"]])}
            ${sel("V30AllowSelfApproval", "Requester may approve own request", v, [["0", "No (recommended)"], ["1", "Yes"]])}
            ${sel("V30SingleApprover", "Approval levels", v, [["1", "One level - the first approver decides"], ["0", "One level per sno"]])}${sel("V30AutoDeploy", "After approval", v, [["1", "Deploy to production automatically"], ["0", "Requester clicks Deploy"]])}${fld("V30TokenHours", "E-mail link valid (hours)", v, "number")}${fld("V30ApprovalValidHours", "Approval valid for deploy (hours)", v, "number")}
          </div>
          <h3 style="margin-top:6px">Evidence</h3>
          <div class="form-grid">
            ${fld("V30MinEvidenceDocs", "Minimum documents", v, "number")}${fld("V30MaxDocMB", "Max size per file (MB)", v, "number")}
            ${fld("V30RequiredDocTypes", "Required types (comma list)", v, "text", Object.keys(d.docTypes).join(", "))}
            ${sel("V30RequireCommit", "Commit hash mandatory", v, [["0", "No - latest of the branch is allowed"], ["1", "Yes"]])}
          </div>
          <h3 style="margin-top:6px">E-mail</h3>
          <div class="form-grid">
            ${sel("V30MailMode", "Mode", v, [["live", "Live"], ["redirect", "Redirect all to test recipient"], ["off", "Off"]])}${fld("V30MailTestTo", "Test recipient", v)}
            ${fld("V30MailFrom", "From", v)}${fld("V30SmtpHost", "SMTP relay", v)}${fld("V30SmtpPort", "Port", v, "number")}${fld("V30MailDomains", "Allowed recipient domains", v)}
            <div class="field full"><label>Public URL used in e-mail links</label><input type="text" name="V30PublicUrl" value="${esc(v.V30PublicUrl)}" placeholder="https://deploy.example.org/deployconsole/" /></div>
          </div>
          <h3 style="margin-top:6px">Enforcement</h3>
          ${sel("V30ApprovalEnforce", "Production deployments", v, [["0", "Allowed directly (off)"], ["1", "Only from an approved release request (on)"]], true)}
          <div class="row"><button class="btn primary" type="submit">Save settings</button><span class="tiny muted">Every change is written to the audit log.</span></div>
        </form>
      </div>
      <div>
        <div class="card"><h3>Preview approvers for an application</h3>
          <div class="row"><input type="text" id="pvApp" placeholder="App code, e.g. portal" style="width:200px" /><input type="text" id="pvReq" placeholder="Requester emp id (optional)" style="width:190px" /><button class="btn" type="button" id="pvGo">Preview</button></div>
          <div id="pvOut" style="margin-top:12px"></div></div>
        <div class="card"><h3>Approval assignments</h3><a class="btn" href="#/reviewers">Manage reviewers</a><div id="pxOut"><button class="btn sm" type="button" id="pxGo">Load overview</button></div></div>
        <div class="card"><h3>Test e-mail</h3>
          <div class="row"><input type="text" id="tmTo" placeholder="recipient@example.org" value="${esc(v.V30MailTestTo)}" style="width:260px" /><button class="btn" type="button" id="tmGo">Send test</button></div>
          <div class="tiny muted" style="margin-top:6px">Uses the saved SMTP settings. Save first if you changed them.</div><div id="tmOut" class="small" style="margin-top:8px"></div></div>
      </div></div>`;
    $("#setForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = Object.fromEntries($$("[name]", e.target).map((el) => [el.name, el.value]));
      if (body.V30ApprovalEnforce === "1" && v.V30ApprovalEnforce !== "1" &&
        !(await confirmBox("Turn on enforcement", "From now on <b>every production deployment</b> must come from an approved release request. Direct deploys to production will be refused. Continue?", "Turn on", false))) return;
      try { const x = await api("PUT", "/settings", body); toast(x.changed.length ? `Saved: ${x.changed.join(", ")}` : "No changes", "ok"); await loadMe(); route(); } catch (ex) { toast(ex.message, "error"); }
    });
    $("#pvGo").addEventListener("click", async () => {
      const out = $("#pvOut");
      out.innerHTML = `<span class="spin"></span>`;
      try {
        const p = new URLSearchParams({ appCode: $("#pvApp").value.trim() });
        if ($("#pvReq").value.trim()) p.set("requester", $("#pvReq").value.trim());
        const x = await api("GET", `/settings/approvers?${p}`);
        out.innerHTML = x.levels.length ? `<div class="tiny muted" style="margin-bottom:8px">Source rows: <code>appn = ${esc(x.source)}</code>${x.removedRequester ? " · requester removed" : ""}${x.emptyLevels.length ? ` · <span style="color:var(--err)">level(s) with sno ${x.emptyLevels.join(", ")} would be empty → submit blocked</span>` : ""}</div>` +
          x.levels.map((l) => `<div class="v30-level"><b class="small">Level ${l.level}</b> <span class="tiny muted">sno ${esc(l.sno)}</span>${l.approvers.map((a) => `<div class="v30-approver"><div class="v30-avatar">${esc((a.email || a.empid).slice(0, 1).toUpperCase())}</div><div><div class="small"><b>${esc(a.name || a.empid)}</b> <span class="tiny muted">${esc(a.empid)}</span></div><div class="tiny muted">${esc([a.desg, a.dept, a.category].filter(Boolean).join(" · "))} · ${esc(a.email || "NO E-MAIL")}</div></div></div>`).join("")}</div>`).join("")
          : `<div class="warn-box">No approvers found. Check appn / Catgry / type, or add rows to approval assignments.</div>`;
      } catch (e) { out.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; }
    });
    $("#pxGo").addEventListener("click", async () => {
      const out = $("#pxOut");
      out.innerHTML = `<span class="spin"></span>`;
      try {
        const rows = await api("GET", "/settings/ApprovalDirectory");
        out.innerHTML = `<div class="tablewrap"><table class="t small"><thead><tr><th>appn</th><th>Catgry</th><th>type</th><th>active / total</th></tr></thead><tbody>${rows.map((x) => `<tr><td><code>${esc(x.appn)}</code></td><td>${esc(x.Catgry || "")}</td><td>${esc(x.type || "")}</td><td>${x.RowsActive} / ${x.RowsTotal}</td></tr>`).join("")}</tbody></table></div>`;
      } catch (e) { out.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; }
    });
    $("#tmGo").addEventListener("click", async () => {
      const out = $("#tmOut");
      out.textContent = "Sending…";
      try { const x = await api("POST", "/settings/test-mail", { to: $("#tmTo").value.trim() }); out.innerHTML = x.sent.length ? `<span style="color:var(--ok)">Sent to ${esc(x.sent.join(", "))} (${esc(x.mode)} mode)</span>` : `<span style="color:var(--warn)">Not sent: ${esc((x.skipped || []).join("; ") || x.error || "")}</span>`; }
      catch (e) { out.innerHTML = `<span style="color:var(--err)">${esc(e.message)}</span>`; }
    });
  }
  const fld = (n, l, v, type = "text", help) => `<div class="field"><label>${esc(l)}</label><input type="${type}" name="${n}" value="${esc(v[n])}" />${help ? `<div class="help">${esc(help)}</div>` : ""}</div>`;
  const sel = (n, l, v, opts, full) => `<div class="field ${full ? "full" : ""}"><label>${esc(l)}</label><select name="${n}">${opts.map(([o, t]) => `<option value="${esc(o)}" ${String(v[n]) === o ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>`;

  /* ================================================================ application page: live branch / version */
  async function enhanceAppPage() {
    const m = (location.hash || "").match(/^#\/apps\/(\d+)/);
    const view = $("#view");
    if (!m || !view || !state.me || view.querySelector("[data-v30-live]") || !view.querySelector(".tabs")) return;
    const card = document.createElement("div");
    card.className = "card v30-live";
    card.setAttribute("data-v30-live", m[1]);
    card.innerHTML = `<h3><span>${ico("branch")} Currently live</span><span class="spin"></span></h3>`;
    view.insertBefore(card, view.firstChild);
    try {
      const key = m[1];
      let d = state.liveCache.get(key);
      if (!d || Date.now() - d.at > 20000) { d = { at: Date.now(), data: await api("GET", `/apps/${key}/live`) }; state.liveCache.set(key, d); }
      const { rows, open, canAdmin } = d.data;
      const byEnv = {};
      rows.forEach((x) => (byEnv[x.EnvName] ||= { prod: x.IsProduction, rows: [] }).rows.push(x));
      card.innerHTML = `<h3><span>${ico("branch")} Currently live</span>
          <span class="row" style="gap:6px">${open.map((o) => `<a class="tag" href="#/v30/requests/${o.RequestId}">${esc(o.RequestNo)} ${esc(o.VersionLabel)} · ${esc(o.Status)}${o.Status === "Pending" ? ` L${o.CurrentLevel}/${o.TotalLevels}` : ""}</a>`).join("")}
          ${canAdmin ? `<a class="btn sm primary" href="#/v30/requests/new?app=${key}">Request production release</a>` : ""}</span></h3>
        ${Object.keys(byEnv).length ? `<div class="v30-live-grid">${Object.entries(byEnv).map(([env, g]) => `<div class="v30-live-env ${g.prod ? "prod" : ""}">
          <div class="row between"><b>${esc(env)}</b>${g.prod ? tag("PRODUCTION", "prod") : ""}</div>
          ${g.rows.map((x) => `<div class="v30-live-row">
            <div class="small"><b>${esc(x.ComponentCode)}</b> ${tag(x.Runtime)} <span class="tiny muted">${esc(x.TargetServer || "")}</span></div>
            ${x.ReleaseId ? `<div class="v30-live-ver">${x.VersionLabel ? `<span class="v30-ver">${esc(x.VersionLabel)}</span>` : ""}
                ${ico("branch", 12)} <code>${esc(x.Branch || "?")}</code> ${short(x.CommitHash)} ${slot(x.ActiveSlot)}${x.Port ? `<span class="tiny muted">:${x.Port}</span>` : ""}</div>
              <div class="tiny muted">deployed ${fmt(x.DeployedAt, true)} by ${esc(x.DeployedBy || "")}${x.RequestNo ? ` · <a href="#/v30/requests/${x.ReleaseRequestId}">${esc(x.RequestNo)}</a>` : ""}${x.JobId ? ` · <a href="#/jobs/${x.JobId}">job #${x.JobId}</a>` : ""}${x.ReleaseStatus && x.ReleaseStatus !== "Active" ? ` · ${esc(x.ReleaseStatus)}` : ""}</div>`
              : x.ActiveSlot ? `<div class="tiny muted">slot ${esc(x.ActiveSlot)} is live, but no release record is linked (rolled back or deployed outside the console)</div>`
              : `<div class="tiny muted">not deployed yet</div>`}
          </div>`).join("")}</div>`).join("")}</div>` : `<div class="muted small">No deploy targets configured.</div>`}`;
    } catch (e) { card.innerHTML = `<h3>Currently live</h3><div class="err-box">${esc(e.message)}</div>`; }
  }

  async function enhanceJobPage() {
    const m = (location.hash || "").match(/^#\/jobs\/(\d+)/);
    const view = $("#view");
    if (!m || !view || !state.me || view.querySelector("[data-v30-job]") || !view.querySelector("#jobHead")) return;
    const mark = document.createElement("div");
    mark.setAttribute("data-v30-job", m[1]);
    view.insertBefore(mark, view.firstChild);
    try {
      const { request } = await api("GET", `/jobs/${m[1]}/request`);
      if (request) mark.innerHTML = `<div class="info-box" style="margin-bottom:14px">This deployment belongs to release request <a href="#/v30/requests/${request.RequestId}"><b>${esc(request.RequestNo)}</b></a> · version <b>${esc(request.VersionLabel)}</b> · ${esc(request.Status)}</div>`;
    } catch { /* ignore */ }
  }

  function enhanceDeployPage() {
    if (!(location.hash || "").startsWith("#/deploy") || !state.me?.enforce) return;
    const envSel = $("#dEnv");
    if (!envSel || envSel.dataset.v30) return;
    envSel.dataset.v30 = "1";
    const upd = () => {
      let box = $("#v30DeployHint");
      const prod = /PRODUCTION/i.test(envSel.selectedOptions[0]?.textContent || "");
      if (!prod) { box?.remove(); return; }
      if (!box) { box = document.createElement("div"); box.id = "v30DeployHint"; box.className = "warn-box"; box.style.margin = "10px 0"; (envSel.closest(".form-grid") || envSel.parentElement).after(box); }
      const app = $("#dApp")?.value || "";
      box.innerHTML = `<b>Production needs an approved release request.</b> A direct deploy to this environment will be refused. <a href="#/v30/requests/new?app=${esc(app)}&env=${esc(envSel.value)}">Create a release request →</a>`;
    };
    envSel.addEventListener("change", upd);
    $("#dApp")?.addEventListener("change", () => setTimeout(upd, 400));
    upd();
  }

  /* ---------- Go runtime in component forms ---------- */
  function enhanceRuntimeSelects(root = document) {
    $$("select[name=Runtime]", root).forEach((s) => {
      if (s.dataset.v30go) return;
      s.dataset.v30go = "1";
      const vals = Array.from(s.options).map((o) => o.value);
      if (!vals.includes("node") || vals.includes("go")) return;
      const o = document.createElement("option");
      o.value = "go"; o.textContent = "Go (compiled binary)";
      s.appendChild(o);
      // editing an existing component: app.js cannot pre-select "go", so look the runtime up
      const title = s.closest(".modal")?.querySelector("header h3")?.textContent || "";
      const am = (location.hash || "").match(/^#\/apps\/(\d+)/);
      if (am && /^Edit component /.test(title)) {
        const code = title.replace(/^Edit component /, "").trim();
        api("GET", `/apps/${am[1]}/components`).then((list) => {
          const c = list.find((x) => x.ComponentCode === code);
          if (c && c.Runtime === "go") { s.value = "go"; s.dispatchEvent(new Event("change")); }
        }).catch(() => {});
      }
      const help = document.createElement("div");
      help.className = "help v30-go-help hidden";
      help.innerHTML = `Go: build on the source server, ship only the binary. Build command <code>go build -trimpath -o dist\\app.exe .</code> · Build output folder <code>dist</code> · Entry point <code>app.exe</code>. The app must listen on the <code>PORT</code> environment variable. Hosting must be <b>Service</b>.`;
      s.after(help);
      const toggle = () => help.classList.toggle("hidden", s.value !== "go");
      s.addEventListener("change", toggle);
      toggle();
    });
  }

  /* ================================================================ standalone approval page (#/v30/approve/<token>) */
  async function standalone(token) {
    document.body.classList.add("v30-standalone");
    let root = $("#v30Approve");
    if (!root) { root = document.createElement("div"); root.id = "v30Approve"; document.body.appendChild(root); }
    root.innerHTML = `<div class="v30-sa-wrap"><div class="v30-sa-card"><div class="empty"><span class="spin"></span></div></div></div>`;
    const card = $(".v30-sa-card", root);
    const head = (sub) => `<div class="v30-sa-head"><div class="brand-logo">DC</div><div><div class="v30-sa-title">Deploy Console</div><div class="tiny muted">${esc(sub)}</div></div></div>`;
    const P = (u) => `${BASE}api/v30/public/approval/${encodeURIComponent(token)}${u}`;
    let data;
    try { data = await api("GET", P(""), undefined, { public: true }); }
    catch (e) { card.innerHTML = head("Release approval") + `<div class="err-box">${esc(e.message)}</div>${consoleLink()}`; return; }
    const render = () => {
      if (data.needLogin) {
        card.innerHTML = head("Production release approval") + `
          <div class="v30-sa-sum"><div class="small muted">${esc(data.requestNo)} · level ${data.level} of ${data.totalLevels}</div>
            <div class="v30-sa-app">${esc(data.appName)} <span class="v30-ver">${esc(data.versionLabel)}</span></div><div class="small muted">${esc(data.envName)} · ${pill(data.status)}</div></div>
          ${data.decided ? `<div class="info-box">You already ${esc(String(data.decided).toLowerCase())} this request.</div>` : ""}
          ${data.tokenExpired && !data.decided ? `<div class="warn-box">This link has expired. Ask the requester to re-send it, or approve inside the Deploy Console (Approvals).</div>` : ""}
          <form id="saLogin" autocomplete="on">
            <div class="small" style="margin:14px 0 10px">Sign in with <b>your own local account</b>${data.approverHint ? ` (this link was sent to ${esc(data.approverHint)})` : ""}.</div>
            <div class="err-box hidden" id="saErr"></div>
            <div class="field"><label for="saU">User name</label><input id="saU" type="text" autocomplete="username" required /></div>
            <div class="field"><label for="saOtp">Authenticator code (if enabled)</label><input id="saOtp" autocomplete="one-time-code" maxlength="6" /></div><div class="field"><label for="saP">Password</label><input id="saP" type="password" autocomplete="current-password" required /></div>
            <button class="btn primary" type="submit" style="width:100%;justify-content:center" id="saBtn">Sign in and review</button>
          </form>${consoleLink()}`;
        $("#saLogin").addEventListener("submit", async (e) => {
          e.preventDefault();
          const btn = $("#saBtn"), err = $("#saErr");
          err.classList.add("hidden"); btn.disabled = true; btn.innerHTML = `<span class="spin"></span> Signing in…`;
          try { data = await api("POST", P("/login"), { username: $("#saU").value, password: $("#saP").value, otp: $("#saOtp").value }, { public: true }); render(); }
          catch (ex) { err.textContent = ex.message; err.classList.remove("hidden"); btn.disabled = false; btn.textContent = "Sign in and review"; }
        });
        setTimeout(() => $("#saU")?.focus(), 50);
        return;
      }
      const r = data.request;
      const docs = data.documents || [];
      card.classList.add("wide");
      card.innerHTML = head(`Signed in as ${data.me?.name || data.me?.empid}`) + `
        <div class="v30-sa-sum"><div class="small muted">${esc(r.RequestNo)} · approval level ${data.level} of ${data.totalLevels}</div>
          <div class="v30-sa-app">${esc(r.AppName)} <span class="v30-ver">${esc(r.VersionLabel)}</span> ${pill(data.status)}</div>
          <div class="small">${esc(r.Title)}</div></div>
        <div class="kv v30-kv" style="margin-top:12px">
          <div>Environment</div><div>${esc(r.EnvName)} → ${esc(r.TargetServerName || "")}</div>
          <div>Components</div><div>${esc(r.Components)}</div>
          <div>Branch · commit</div><div><code>${esc(r.Branch)}</code> ${r.CommitHash ? short(r.CommitHash, 12) : `<span class="muted small">latest of branch</span>`}</div>
          <div>Risk</div><div>${riskTag(r.RiskLevel)}</div>
          <div>Planned</div><div>${r.PlannedAt ? fmt(r.PlannedAt, true) : "—"}</div>
          <div>Requested by</div><div>${esc(r.RequestedName || r.RequestedBy)} · ${fmt(r.SubmittedAt, true)}</div>
        </div>
        <h4>What changes</h4><div class="v30-text">${esc(r.ChangeSummary)}</div>
        <h4>Testing and result</h4><div class="v30-text">${esc(r.TestSummary)}</div>
        ${r.RollbackPlan ? `<h4>Rollback plan</h4><div class="v30-text">${esc(r.RollbackPlan)}</div>` : ""}
        <h4>Evidence (${docs.length})</h4>
        ${docs.length ? `<ul class="v30-doclist">${docs.map((d) => `<li>${extIcon(d.OriginalName)}<div><a href="${P(`/documents/${d.DocId}`)}" target="_blank" rel="noopener">${esc(d.OriginalName)}</a>
          <div class="tiny muted">${esc((data.docTypes || {})[d.DocType] || d.DocType)} · ${size(d.SizeBytes)} · ${esc(d.UploadedName || "")} · ${fmt(d.UploadedAt, true)}</div></div></li>`).join("")}</ul>` : `<div class="warn-box">No documents attached.</div>`}
        <h4>Approval chain</h4>
        <ul class="v30-mini-chain">${(data.approvals || []).map((a) => `<li>${pill(a.Decision || (a.ApprovalLevel === r.CurrentLevel && data.status === "Pending" ? "Waiting" : "Queued"))} <span class="small">L${a.ApprovalLevel} · ${esc(a.DecidedByName || nameFrom(a.ApproverEmail) || "")}</span> <span class="tiny muted">${esc(a.ApproverDesg || "")}${a.DecisionAt ? " · " + fmt(a.DecisionAt, true) : ""}${a.DecisionComment && a.Decision !== "Skipped" ? " · “" + esc(a.DecisionComment) + "”" : ""}</span></li>`).join("")}</ul>
        ${data.canDecide ? `<div class="v30-decide"><div class="field"><label>Comment <span class="tiny muted">(required to reject)</span></label><textarea id="saC" placeholder="Optional note for the requester"></textarea></div>
          <div class="err-box hidden" id="saErr2"></div>
          <div class="row"><button class="btn v30-ok" type="button" id="saA">Approve</button><button class="btn danger" type="button" id="saR">Reject</button></div></div>`
          : `<div class="info-box" style="margin-top:14px">${data.decided ? `You ${esc(String(data.decided).toLowerCase())} this request.` : data.tokenExpired ? "This link has expired. Ask the requester to re-send it." : data.status !== "Pending" ? `This request is ${esc(data.status)} - no decision is needed.` : "This level is not waiting for you."}</div>`}
        ${consoleLink()}`;
      const go = async (decision) => {
        const c = $("#saC").value.trim(), err = $("#saErr2");
        err.classList.add("hidden");
        if (decision === "Rejected" && c.length < 3) { err.textContent = "Give a reason when rejecting"; err.classList.remove("hidden"); return; }
        $("#saA").disabled = $("#saR").disabled = true;
        try {
          const x = await api("POST", P("/decide"), { decision, comment: c }, { public: true });
          card.innerHTML = head("Release approval") + `<div class="v30-sa-done ${decision === "Approved" ? "ok" : "bad"}"><div class="v30-sa-icon">${decision === "Approved" ? "✔" : "✖"}</div>
            <div><b>${decision === "Approved" ? "Approved" : "Rejected"}</b> – ${esc(r.RequestNo)} ${esc(r.AppName)} ${esc(r.VersionLabel)}</div>
            <div class="small muted">${(x.outcome === "approved" && x.jobId) ? "Approved. Deployment to production started (job #" + x.jobId + ")." : x.outcome === "approved" ? "All levels are complete. The requester has been told it is ready to deploy." : x.outcome === "next" ? "The next approval level has been notified." : x.outcome === "rejected" ? "The requester has been notified." : "Your decision was recorded."}</div></div>${consoleLink()}`;
          api("POST", P("/logout"), {}, { public: true }).catch(() => {});
        } catch (ex) { err.textContent = ex.message; err.classList.remove("hidden"); $("#saA").disabled = $("#saR").disabled = false; }
      };
      $("#saA")?.addEventListener("click", () => go("Approved"));
      $("#saR")?.addEventListener("click", () => go("Rejected"));
    };
    render();
  }
  const consoleLink = () => `<div class="tiny muted" style="margin-top:16px;text-align:center"><a href="${esc(BASE)}#/v30/approvals" data-v30-leave>Open the Deploy Console</a></div>`;
  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-v30-leave]");
    if (!a) return;
    e.preventDefault();
    sessionStorage.setItem("v30.deeplink", "#/v30/approvals");
    location.replace(`${BASE}#/dashboard`);
    location.reload();
  });

  /* ================================================================ boot */
  const initial = location.hash || "";
  if (initial.startsWith("#/v30/approve/")) {
    standalone(initial.split("/")[3] || "");
  } else if (initial.startsWith("#/v30/")) {
    sessionStorage.setItem("v30.deeplink", initial);
    history.replaceState(null, "", `${location.pathname}${location.search}#/dashboard`);
  }

  let scheduled = false;
  const tick = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(async () => {
      scheduled = false;
      if (document.body.classList.contains("v30-standalone")) return;
      if (!shellVisible()) { state.me = null; return; }
      if (!state.me) {
        await loadMe();
        const pending = sessionStorage.getItem("v30.deeplink");
        if (state.me && pending) { sessionStorage.removeItem("v30.deeplink"); location.hash = pending; return; }
      }
      injectNav();
      enhanceAppPage();
      enhanceJobPage();
      enhanceDeployPage();
      enhanceRuntimeSelects();
    });
  };
  new MutationObserver(tick).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  tick();
  setInterval(async () => {
    if (!state.me || !shellVisible()) return;
    try { const m = await api("GET", "/me"); state.me = { ...state.me, ...m }; updateBadge(); } catch { /* ignore */ }
  }, 60000);
})();
