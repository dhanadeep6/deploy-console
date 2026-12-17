/* Deploy Console - single page UI (no build step, no external libraries) */
(() => {
  "use strict";

  /* ================================================================ utilities */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const state = { user: null, timers: [], servers: [] };

  /* v2.6.9: a GET that returns after the page changed is dropped, so old pages never write into the new one */
  async function api(method, url, body) {


    if (
      window.location.pathname.startsWith("/deployconsole/") &&
      url.startsWith("/api/")
    ) {
      url = "/deployconsole" + url;
    }

    const startedOn = location.hash;
    const result = await apiCall(method, url, body);
    if (String(method).toUpperCase() === "GET" && location.hash !== startedOn) return new Promise(() => {});
    return result;
  }
  async function apiCall(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (res.status === 401 && !url.startsWith("/api/auth/login")) { showLogin(); throw new Error("Session expired"); }
    if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
    return data;
  }

  function toast(msg, kind = "") {
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    $("#toasts").appendChild(el);
    setTimeout(() => el.remove(), kind === "error" ? 7000 : 4000);
  }

  const fmt = (d) => {
    if (!d) return "—";
    const x = new Date(d);
    return x.toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  };
  const ago = (d) => {
    if (!d) return "—";
    const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    return `${Math.round(s / 86400)}d ago`;
  };
  const dur = (a, b) => {
    if (!a) return "—";
    const s = Math.max(0, Math.round(((b ? new Date(b) : new Date()) - new Date(a)) / 1000));
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  };
  const pill = (s) => `<span class="pill s-${esc(s)}">${esc(s)}</span>`;
  const slot = (s) => (s ? `<span class="pill nodot slot-${esc(s)}">${esc(s)}</span>` : `<span class="muted small">—</span>`);
  const tag = (t, cls = t) => `<span class="tag ${esc(cls)}">${esc(t)}</span>`;
  const short = (c) => (c ? `<code title="${esc(c)}">${esc(String(c).substring(0, 8))}</code>` : "—");
  const isGA = () => !!state.user?.access?.globalAdmin;
  const canAdmin = (code) => isGA() || state.user?.access?.apps?.[String(code).toLowerCase()] === "Admin";
  const every = (fn, ms) => { const t = setInterval(fn, ms); state.timers.push(t); return t; };
  const qs = () => new URLSearchParams((location.hash.split("?")[1]) || "");

  const ICON = {
    dash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>',
    rocket: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1z"/><path d="M12 15l-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z"/></svg>',
    apps: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 16V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7z"/><path d="M3.3 7L12 12l8.7-5M12 22V12"/></svg>',
    server: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="7" rx="2"/><rect x="2" y="14" width="20" height="7" rx="2"/><path d="M6 6.5h.01M6 17.5h.01"/></svg>',
    jobs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
    cert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    audit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 13h6M9 17h6"/></svg>',
    pulse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>',
    net: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M12 7.5v4M12 11.5l-6 5M12 11.5l6 5"/></svg>',
    logs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  };

  /* ================================================================ modal + forms */
  function openModal({ title, body, wide, submitLabel = "Save", onSubmit, danger, noFooter }) {
    const root = $("#modalRoot");
    const bg = document.createElement("div");
    bg.className = "modal-bg";
    bg.innerHTML = `<form class="modal ${wide ? "wide" : ""}" novalidate>
      <header><h3>${esc(title)}</h3><button type="button" class="x" data-close>&times;</button></header>
      <div class="body"><div class="err-box hidden" data-err></div>${body}</div>
      ${noFooter ? "" : `<footer><button type="button" class="btn ghost" data-close>Cancel</button>
        ${onSubmit ? `<button type="submit" class="btn ${danger ? "danger" : "primary"}" data-submit>${esc(submitLabel)}</button>` : ""}</footer>`}
    </form>`;
    root.appendChild(bg);
    const form = $("form", bg);
    const close = () => bg.remove();
    $$("[data-close]", bg).forEach((b) => b.addEventListener("click", close));
    bg.addEventListener("mousedown", (e) => { if (e.target === bg) close(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!onSubmit) return;
      const btn = $("[data-submit]", bg);
      const err = $("[data-err]", bg);
      err.classList.add("hidden");
      btn.disabled = true;
      try {
        await onSubmit(collect(form), form);
        close();
      } catch (ex) {
        err.textContent = ex.message;
        err.classList.remove("hidden");
        bg.querySelector(".modal").scrollTop = 0;
      } finally { btn.disabled = false; }
    });
    setTimeout(() => $("input:not([type=hidden]),select,textarea", form)?.focus(), 30);
    return { close, el: form };
  }

  function collect(form) {
    const out = {};
    $$("[name]", form).forEach((el) => {
      if (el.type === "checkbox") out[el.name] = el.checked;
      else if (el.type === "number") out[el.name] = el.value === "" ? null : Number(el.value);
      else if (el.type === "radio") { if (el.checked) out[el.name] = el.value; }
      else if (el.type !== "file") out[el.name] = el.value;
    });
    return out;
  }

  /** defs: [{ name, label, type, options:[[v,l]], help, full, placeholder, required }] */
  function fields(defs, v = {}) {
    return `<div class="form-grid">${defs.map((d) => {
      if (d.type === "html") return `<div class="full">${d.html}</div>`;
      const val = v[d.name] ?? d.value ?? "";
      const cls = `field ${d.full || d.type === "textarea" ? "full" : ""}`;
      const help = d.help ? `<div class="help">${d.help}</div>` : "";
      const req = d.required ? " required" : "";
      if (d.type === "checkbox") {
        return `<div class="${cls}"><label class="check"><input type="checkbox" name="${d.name}" ${val === true || val === 1 || (val === "" && d.value) ? "checked" : ""}/> ${esc(d.label)}</label>${help}</div>`;
      }
      let input;
      if (d.type === "select") {
        input = `<select name="${d.name}"${req}>${d.options.map(([o, l]) => `<option value="${esc(o)}" ${String(o) === String(val) ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
      } else if (d.type === "textarea") {
        input = `<textarea name="${d.name}" placeholder="${esc(d.placeholder || "")}"${req}>${esc(val)}</textarea>`;
      } else {
        input = `<input type="${d.type || "text"}" name="${d.name}" value="${esc(val)}" placeholder="${esc(d.placeholder || "")}"${req} ${d.readonly ? "readonly" : ""}/>`;
      }
      return `<div class="${cls}"><label>${esc(d.label)}${d.required ? " *" : ""}</label>${input}${help}</div>`;
    }).join("")}</div>`;
  }

  function confirmBox(title, text, label = "Confirm", danger = true) {
    return new Promise((resolve) => {
      const m = openModal({ title, body: `<p>${text}</p>`, submitLabel: label, danger, onSubmit: async () => resolve(true) });
      $$("[data-close]", m.el).forEach((b) => b.addEventListener("click", () => resolve(false)));
    });
  }

  /* ================================================================ auth + shell */
  function showLogin() {
    state.user = null;
    $("#shell").classList.add("hidden");
    $("#login").classList.remove("hidden");
    $("#lu").focus();
  }

  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#loginBtn"), err = $("#loginErr");
    err.classList.add("hidden");
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Signing in…';
    try {
      const r = await api("POST", "/api/auth/login", { username: $("#lu").value, password: $("#lp").value, otp: $("#otp").value });
      $("#lp").value = ""; $("#otp").value = "";
      startApp(r.user);
    } catch (ex) {
      err.textContent = ex.message; err.classList.remove("hidden");
    } finally { btn.disabled = false; btn.textContent = "Sign in"; }
  });

  $("#logoutBtn").addEventListener("click", async () => {
    try { await api("POST", "/api/auth/logout"); } catch { /* ignore */ }
    showLogin();
  });

  function startApp(user) {
    state.user = user;
    $("#login").classList.add("hidden");
    $("#shell").classList.remove("hidden");
    $("#meName").textContent = user.name || user.userid;
    const a = user.access;
    const role = a.globalAdmin ? "Global admin" : a.globalView ? "Viewer (all apps)" :
      Object.entries(a.apps).map(([k, v]) => `${k}: ${v}`).join(", ");
    $("#meRole").textContent = `${user.empid || user.userid} · ${role}`;
    renderNav();
    if (!location.hash || location.hash === "#/") location.hash = "#/dashboard"; else route();
  }

  const user = () => state.user;
  const canPlatform=key=>isGA()||user()?.access?.platform?.includes(key)
  function renderNav() {
    const items = [
      ["#/dashboard", "Dashboard", ICON.dash],
      ["#/deploy", "Deploy / Move", ICON.rocket],
      ["#/apps", "Applications", ICON.apps],
      ["#/servers", "Servers", ICON.server],
      ...(canPlatform("cloud")||canPlatform("monitor")?[["#/infrastructure","Linux & cloud",ICON.server]]:[]),
      ...(canPlatform("containers")?[["#/containers","Containers",ICON.apps]]:[]),
      ...(canPlatform("inference")?[["#/inference","AI inference",ICON.pulse]]:[]),
      ...(user().access.globalView || isGA() ? [["#/agents","Agents & Docker",ICON.net]] : []),
      ["#/jobs", "Jobs & Deploy logs", ICON.jobs],
      ["#/monitor", "Monitoring", ICON.pulse],
      ["#/gateway", "Gateway", ICON.net],
      ...(user().access.globalAdmin || user().access.globalView ? [["#/logs", "Server logs", ICON.logs]] : []),
    ];
    const admin = [["#/users","Users & roles",ICON.gear],["#/reviewers","Reviewers",ICON.audit],["#/certs", "Certificates", ICON.cert], ["#/audit", "Audit Log", ICON.audit], ["#/settings", "Settings", ICON.gear]];
    $("#nav").innerHTML = items.map(([h, l, i]) => `<a href="${h}">${i}<span>${l}</span></a>`).join("") +
      (isGA() ? `<div class="sep">Administration</div>` + admin.map(([h, l, i]) => `<a href="${h}">${i}<span>${l}</span></a>`).join("") : "");
  }

  function setHeader(title, crumb = "", actions = "") {
    $("#title").textContent = title;
    $("#crumb").innerHTML = crumb;
    $("#topActions").innerHTML = actions;
    document.title = `${title} · Deploy Console`;
  }

  /* ================================================================ router */
  const infra = window.infrastructure({canPlatform,api,esc,fields,openModal,toast,route,isGA,setHeader})
  const routes = [
    [/^#\/infrastructure/,infra.render],
    [/^#\/inference/,infra.inference],
    [/^#\/containers/,infra.containers],
    [/^#\/reviewers/,infra.reviewers],
    [/^#\/users/,infra.users],
    [/^#\/dashboard/, viewDashboard],
    [/^#\/deploy/, viewDeploy],
    [/^#\/apps\/(\d+)/, viewApp],
    [/^#\/apps/, viewApps],
    [/^#\/agents/, viewAgents],
    [/^#\/servers/, viewServers],
    [/^#\/jobs\/(\d+)/, viewJob],
    [/^#\/jobs/, viewJobs],
    [/^#\/monitor/, viewMonitor],
    [/^#\/gateway/, viewGateway],
    [/^#\/logs/, viewServerLogs],
    [/^#\/certs/, viewCerts],
    [/^#\/audit/, viewAudit],
    [/^#\/settings/, viewSettings],
  ];

  async function route() {
    const routeGen = (state.routeGen = (state.routeGen || 0) + 1);
    if (!state.user) return;
    state.timers.forEach(clearInterval); state.timers = [];
    $("#modalRoot").innerHTML = "";
    const h = location.hash || "#/dashboard";
    $$("#nav a").forEach((a) => a.classList.toggle("active", h.startsWith(a.getAttribute("href"))));
    const view = $("#view");
    view.innerHTML = `<div class="empty"><span class="spin"></span></div>`;
    for (const [re, fn] of routes) {
      const m = h.match(re);
      if (m) {
        try { await fn(view, ...m.slice(1)); } catch (e) { if (routeGen === state.routeGen && view.isConnected) view.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; else console.warn("ignored error from a previous page:", e.message); }
        return;
      }
    }
    location.hash = "#/dashboard";
  }
  window.addEventListener("hashchange", route);

  async function loadServers() {
    state.servers = await api("GET", "/api/servers");
    return state.servers;
  }
  const serverOpts = (blank) => [...(blank ? [["", blank]] : []), ...state.servers.filter((s) => s.IsActive).map((s) => [s.ServerId, `${s.ServerName} (${s.HostName})${s.Status !== "Ready" ? " · " + s.Status : ""}`])];

  /* ================================================================ dashboard */
  async function viewAgents(view) {
    setHeader("Agents & Docker", "Outbound deployment agents", '<a class="btn" href="#/servers">Servers</a>');
    async function refresh() {
      const {targets,jobs,engine} = await api("GET","/api/agents");
      view.innerHTML = `
        <div class="card"><div class="row between"><h3>Connected hosts · ${targets.filter(t=>t.online).length} / ${targets.length}</h3><span class="tag">${esc(engine)}</span></div>
        <p class="muted">Actions run under the account on each host. A host can run Docker Compose, Go, Node.js or Python recipes.</p>
        <details><summary>Register a host</summary><p>Review the recipes in <code>examples/recipes.json</code>. Keep only the actions required for this host. Run the following on the console and restart it.</p>
        <pre>npm run register -- web-01 https://deploy.example.org examples/recipes.json</pre>
        <p>Securely copy <code>agents/agent.js</code> and <code>data/agent-web-01.json</code> to the host. Rename the JSON file to <code>agent.json</code> and run <code>node agent.js</code>.</p></details></div>
        <div class="grid g2" style="margin:16px 0">${targets.map(t=>`
          <article class="card srv"><div class="row between"><strong class="name">${esc(t.name)}</strong>${pill(t.online?"Ready":"Offline")}</div>
          <p class="muted">Last poll · ${t.lastSeen?fmt(new Date(t.lastSeen).toISOString()):"Waiting for connection"}</p>
          <div class="row">${t.actions.map(a=>`<button class="btn sm primary" data-host="${esc(t.name)}" data-run="${esc(a)}" ${isGA()?"":"disabled"}>${esc(a)}</button>`).join("")}</div></article>`).join("")}</div>
        <div class="card"><h3>Agent activity</h3><div class="tablewrap"><table class="t"><thead><tr><th>Queued</th><th>Host</th><th>Action</th><th>Operator</th><th>Status</th><th></th></tr></thead>
        <tbody>${jobs.map(j=>`<tr><td>${fmt(j.created)}</td><td>${esc(j.target)}</td><td>${esc(j.action)}</td><td>${esc(j.actor)}</td><td>${pill(j.status[0].toUpperCase()+j.status.slice(1))}</td><td>${isGA()&&j.status==="queued"?`<button class="btn sm" data-host="${esc(j.target)}" data-cancel="${esc(j.id)}">Cancel</button>`:""}</td></tr>`).join("")||'<tr><td colspan="6" class="empty">No agent jobs yet</td></tr>'}</tbody></table></div></div>`;
      $$("[data-host]",view).forEach(b=>b.onclick=async()=>{
        const {host:target,run:action,cancel:id}=b.dataset;
        if (!confirm((id?"Cancel job":"Queue "+action)+" on "+target+"?")) return;
        b.disabled=true;
        try { await api("POST","/api/agents/"+(id?"cancel":"queue"),{target,action,id}); await refresh(); }
        catch(e){toast(e.message,"error");b.disabled=false}
      });
    }
    await refresh();
    every(()=>{if(!document.hidden && !$("details[open]",view)) refresh().catch(e=>toast(e.message,"error"))},8000)
  }

  async function viewDashboard(view) {
    setHeader("Dashboard", "Overview", `${isGA()?'<a class="btn" href="#/servers?add=1">+ Add server</a><a class="btn" href="#/apps">Applications</a>':""}<a class="btn primary" href="#/deploy">${ICON.rocket.replace("<svg", '<svg width="15" height="15"')} New deployment</a>`);
    const [d,agents] = await Promise.all([api("GET","/api/dashboard"),user().access.globalView || isGA() ? api("GET","/api/agents").catch(()=>null) : null]);
    const s = d.stats || {};
    const byApp = {};
    d.live.forEach((r) => { (byApp[r.DisplayName] ||= []).push(r); });
    view.innerHTML = `
      ${agents?`<div class="card row between" style="margin-bottom:16px"><div class="row"><strong>${d.servers.length} inventory servers</strong><span class="muted">·</span><a href="#/agents">${agents.targets.filter(t=>t.online).length} of ${agents.targets.length} agents online</a><span class="tag">${esc(agents.engine)}</span></div>
      <a href="#/agents">${agents.jobs.length?`Latest agent job · ${esc(agents.jobs[0].target)} / ${esc(agents.jobs[0].action)} · ${esc(agents.jobs[0].status)}`:"Connect a deployment agent"} →</a></div>`:""}
      ${s.OpenAlerts ? `<a class="alert-banner" href="#/monitor"><b><svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>${s.OpenAlerts} open alert${s.OpenAlerts > 1 ? "s" : ""}</b><span>Something is down or needs attention – open Monitoring</span></a>` : ""}
      <div class="grid g4">
        <div class="card stat" style="--c:var(--accent)"><div class="l">Applications</div><div class="v">${s.Apps ?? 0}</div></div>
        <div class="card stat" style="--c:var(--info)"><div class="l">Running / queued jobs</div><div class="v">${s.ActiveJobs ?? 0}</div></div>
        <div class="card stat" style="--c:var(--ok)"><div class="l">Successful deploys (7 days)</div><div class="v">${s.Deploys7d ?? 0}</div></div>
        <div class="card stat" style="--c:var(--err)"><div class="l">Failed jobs (7 days)</div><div class="v">${s.Failed7d ?? 0}</div></div>
      </div>
      <div class="grid g2" style="margin-top:16px">
        <div class="card"><h3>Servers <a class="small" href="#/servers">Manage →</a></h3>
          <div class="grid g2">${d.servers.map((x) => `<div class="card" style="padding:12px 14px;background:var(--bg2)">
            <div class="row between"><b>${esc(x.ServerName)}</b>${pill(x.IsActive ? x.Status : "Disabled")}</div>
            <div class="small muted mono">${esc(x.HostName)}</div>
            <div class="tiny muted">Last setup: ${fmt(x.LastBootstrapAt)}</div></div>`).join("") || `<div class="empty">No servers yet</div>`}</div>
        </div>
        <div class="card"><h3>Recent jobs <a class="small" href="#/jobs">All jobs →</a></h3>
          <table class="t"><tbody>${d.jobs.map((j) => `<tr class="click" data-job="${j.JobId}">
            <td>${pill(j.Status)}</td><td><div>${esc(j.Title)}</div><div class="tiny muted">#${j.JobId} · ${esc(j.RequestedName)} · ${ago(j.RequestedAt)}</div></td></tr>`).join("") || `<tr><td class="empty">No jobs yet</td></tr>`}</tbody></table>
        </div>
      </div>
      <div class="card" style="margin-top:16px"><h3>Live releases</h3>
        ${Object.keys(byApp).length ? `<div class="tablewrap"><table class="t"><thead><tr><th>Application</th><th>Environment</th><th>Component</th><th>Server</th><th>Live slot</th><th>Commit</th><th>Deployed</th><th></th></tr></thead><tbody>
        ${Object.entries(byApp).map(([name, rows]) => rows.map((r, i) => `<tr>
          <td>${i === 0 ? `<a href="#/apps/${r.AppId}"><b>${esc(name)}</b></a>` : ""}</td>
          <td>${esc(r.EnvName)} ${r.IsProduction ? tag("PROD", "prod") : ""}</td>
          <td>${esc(r.ComponentCode)} ${tag(r.Runtime)}</td>
          <td>${esc(r.TargetServer)}</td><td>${slot(r.ActiveSlot)} ${r.Port ? `<span class="tiny muted">:${r.Port}</span>` : ""}</td>
          <td>${short(r.CommitHash)}</td><td class="small">${fmt(r.DeployedAt)}</td>
          <td>${canAdmin(r.AppCode) ? `<a class="btn sm" href="#/deploy?app=${r.AppId}">Deploy</a>` : ""}</td></tr>`).join("")).join("")}
        </tbody></table></div>` : `<div class="empty">No deployment targets configured yet. Add servers, then an application with components and environments.</div>`}
      </div>`;
    $$("[data-job]", view).forEach((tr) => tr.addEventListener("click", () => (location.hash = `#/jobs/${tr.dataset.job}`)));
    every(async () => { if (location.hash.startsWith("#/dashboard") && !$(".modal-bg")) { /* light refresh */ const n = await api("GET", "/api/dashboard"); if (n.stats.ActiveJobs !== s.ActiveJobs) route(); } }, 8000);
  }

  /* ================================================================ deploy + move */
  async function viewDeploy(view) {
    setHeader("Deploy / Move code", "Blue/green, zero downtime");
    const [apps] = await Promise.all([api("GET", "/api/apps"), loadServers()]);
    const adminApps = apps.filter((a) => a.canAdmin && a.IsActive);
    const q = qs();
    const tab = q.get("tab") || "deploy";
    view.innerHTML = `
      <div class="tabs"><a data-tab="deploy" class="${tab === "deploy" ? "active" : ""}">Deploy</a><a data-tab="move" class="${tab === "move" ? "active" : ""}">Move code between servers</a>${isGA()?'<a href="#/agents">Agent / Docker</a>':""}</div>
      <div id="tabBody"></div>`;
    $$("[data-tab]", view).forEach((a) => a.addEventListener("click", () => (location.hash = `#/deploy?tab=${a.dataset.tab}`)));
    if (!adminApps.length && isGA()) {
      $("#tabBody").innerHTML = `<div class="info-box">No active applications are configured. <a href="#/apps">Go to Applications</a> to register or enable one, then configure its components, environment and targets.</div>`;
      return;
    }
    if (!adminApps.length) {
      $("#tabBody").innerHTML = `<div class="warn-box">You do not have admin rights on any application. Ask for <code>Deployment:&lt;app&gt;</code> / Admin in ConsoleAccess.</div>`;
      return;
    }
    if (tab === "move") return renderMove($("#tabBody"), adminApps, q);
    return renderDeploy($("#tabBody"), adminApps, q);
  }

  async function renderDeploy(box, apps, q) {
    box.innerHTML = `<div class="grid" style="grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)">
      <div class="card"><h3>1. Application & environment</h3>
        <div class="form-grid">
          <div class="field"><label>Application</label><select id="dApp">${apps.map((a) => `<option value="${a.AppId}">${esc(a.DisplayName)} (${esc(a.AppCode)})</option>`).join("")}</select></div>
          <div class="field"><label>Environment</label><select id="dEnv"></select></div>
        </div>
        <div id="dFlow"></div>
        <h3 style="margin-top:18px">2. What to deploy</h3>
        <div id="dComps" class="grid g2"></div>
        <h3 style="margin-top:18px">3. Options</h3>
        <div class="form-grid">
          <div class="field"><label>Source server (get & build code)</label><select id="dSrc"></select><div class="help">Default comes from the environment. Any server → any server.</div></div>
          <div class="field"><label>Target server (deploy to)</label><select id="dTgt"></select></div>
          <div class="field"><label>Branch</label><input type="text" id="dBranch" /></div>
          <div class="field"><label>Commit or tag (optional)</label><input type="text" id="dCommit" placeholder="latest of branch" list="dTags" /><datalist id="dTags"></datalist><div class="help">Deploy an exact commit or a release tag (e.g. v1.4.0)</div></div>
          <div class="field"><label>Git sync on source</label><select id="dSync">
            <option value="pull">pull – fetch + fast-forward (default)</option>
            <option value="reset">reset – hard reset to origin (discard local changes)</option>
            <option value="none">none – use working tree as it is</option></select></div>
          <div class="field"><label>&nbsp;</label><label class="check"><input type="checkbox" id="dSkip" /> Skip build command</label></div>
        </div>
        <div id="dProd"></div>
        <div class="row" style="margin-top:8px"><button class="btn primary" id="dGo">${ICON.rocket.replace("<svg", '<svg width="15" height="15"')} Start deployment</button></div>
      </div>
      <div class="card"><h3>How this deploy runs</h3>
        <div class="steps small">
          <div class="step"><span class="n">1</span>Scripts synced from the console to source & target</div>
          <div class="step"><span class="n">2</span>Source: git sync → build → package (per component)</div>
          <div class="step"><span class="n">3</span>Console copies packages source → target (robocopy over admin share)</div>
          <div class="step"><span class="n">4</span>Target: release goes into the idle slot (blue/green)</div>
          <div class="step"><span class="n">5</span>Backend: install deps → start on idle port → health check</div>
          <div class="step"><span class="n">6</span>Traffic switch (ARR farm / IIS path) – old slot drained, kept for rollback</div>
        </div>
        <p class="small muted">If anything fails before the switch, the live slot is never touched. Backends deploy before frontends.</p>
      </div></div>`;

    let detail = null;
    const appSel = $("#dApp"), envSel = $("#dEnv");
    if (q.get("app")) appSel.value = q.get("app");
    const srvOpts = (def) => [["", `Environment default (${def || "—"})`], ...serverOpts().filter(([v]) => v !== "")].map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("");

    async function loadApp() {
      detail = await api("GET", `/api/apps/${appSel.value}`);
      const envs = detail.environments.filter((e) => e.IsActive);
      envSel.innerHTML = envs.map((e) => `<option value="${e.EnvId}">${esc(e.EnvName)}${e.IsProduction ? " (PRODUCTION)" : ""}</option>`).join("") || `<option value="">No environments</option>`;
      if (q.get("env") && envs.some((e) => String(e.EnvId) === q.get("env"))) envSel.value = q.get("env");
      loadEnv();
    }
    function loadEnv() {
      const env = detail.environments.find((e) => String(e.EnvId) === envSel.value);
      if (!env) { $("#dFlow").innerHTML = `<div class="warn-box">Add an environment for this app first (Applications → Environments).</div>`; $("#dComps").innerHTML = ""; return; }
      $("#dFlow").innerHTML = `<div class="info-box flow"><b>${esc(env.SourceServerName)}</b><span class="arrow">──▶</span><b>${esc(env.TargetServerName)}</b><span class="muted">· branch</span><code>${esc(env.Branch)}</code>${env.IsProduction ? tag("PRODUCTION", "prod") : ""}</div>`;
      $("#dSrc").innerHTML = srvOpts(env.SourceServerName);
      $("#dTgt").innerHTML = srvOpts(env.TargetServerName);
      $("#dBranch").value = env.Branch;
      const comps = detail.components.filter((c) => c.IsActive);
      $("#dComps").innerHTML = comps.map((c) => {
        const t = detail.targets.find((x) => x.ComponentId === c.ComponentId && x.EnvId === env.EnvId && x.IsActive);
        return `<label class="choice ${t ? "" : "muted"}"><input type="checkbox" value="${c.ComponentId}" ${t ? "checked" : "disabled"} />
          <div><div><b>${esc(c.ComponentCode)}</b> ${tag(c.Kind)} ${tag(c.Runtime)} ${tag(c.HostingMode, "")}</div>
          <div class="tiny muted">${t ? `Live: ${t.ActiveSlot || "none"} ${t.ActiveCommit ? "· " + String(t.ActiveCommit).substring(0, 8) : ""} · ${esc(t.DeployRoot)}` : "No deploy target for this environment – configure it in the app"}</div></div></label>`;
      }).join("") || `<div class="warn-box">No components – add frontend/backend in the app.</div>`;
      $$("#dComps .choice input").forEach((i) => { const upd = () => i.closest(".choice").classList.toggle("on", i.checked); i.addEventListener("change", upd); upd(); });
      $("#dProd").innerHTML = env.IsProduction ? `<div class="field"><label>Production: type <code>${esc(detail.app.AppCode)}</code> to confirm</label><input type="text" id="dConfirm" autocomplete="off" /></div>` : "";
    }
    appSel.addEventListener("change", () => { loadApp(); loadTags(); });
    envSel.addEventListener("change", loadEnv);
    const loadTags = () => api("GET", `/api/git/${appSel.value}/releases`).then((rs) => { $("#dTags").innerHTML = rs.filter((x) => !x.IsDeleted).map((x) => `<option value="${esc(x.TagName)}">${esc(x.Title || "")}</option>`).join(""); }).catch(() => {});
    await loadApp();
    loadTags();
    if (q.get("ref")) { $("#dCommit").value = q.get("ref"); $("#dSync").value = "pull"; }

    $("#dGo").addEventListener("click", async () => {
      const componentIds = $$("#dComps input:checked").map((i) => Number(i.value));
      const btn = $("#dGo");
      btn.disabled = true;
      try {
        const r = await api("POST", "/api/deploy", {
          appId: Number(appSel.value), envId: Number(envSel.value), componentIds,
          sourceServerId: $("#dSrc").value || null, targetServerId: $("#dTgt").value || null,
          branch: $("#dBranch").value, commit: $("#dCommit").value, syncMode: $("#dSync").value,
          skipBuild: $("#dSkip").checked, confirm: $("#dConfirm")?.value,
        });
        toast(`Deployment job #${r.jobId} queued`, "ok");
        location.hash = `#/jobs/${r.jobId}`;
      } catch (e) { toast(e.message, "error"); } finally { btn.disabled = false; }
    });
  }

  function renderMove(box, apps, q) {
    box.innerHTML = `<div class="grid g2"><div class="card"><h3>Copy a repository from one server to another</h3>
      ${fields([
        { name: "appId", label: "Application", type: "select", options: apps.map((a) => [a.AppId, `${a.DisplayName} (${a.RepoFolder})`]), full: true },
        { name: "sourceServerId", label: "From server", type: "select", options: serverOpts("Select…"), required: true },
        { name: "targetServerId", label: "To server", type: "select", options: serverOpts("Select…"), required: true },
        { name: "branch", label: "Branch (optional)", placeholder: "current branch" },
        { name: "syncMode", label: "Git sync on source first", type: "select", options: [["none", "none – copy as it is"], ["pull", "pull"], ["reset", "reset to origin"]] },
        { name: "destPath", label: "Destination path on target", placeholder: "default: <target git root>\\<repo folder>", full: true, help: "Absolute path, e.g. D:\\git repos\\fleet-sample" },
        { name: "includeGit", label: "Include .git folder (target becomes a full repository)", type: "checkbox", value: true, full: true },
        { name: "mirror", label: "Mirror (delete files on target that are not in source)", type: "checkbox", full: true },
      ], { appId: q.get("app") || "" })}
      <button class="btn primary" id="mGo">Start move</button></div>
      <div class="card"><h3>Notes</h3><ul class="small muted">
        <li>The console pulls the snapshot from the source admin share and writes it to the target admin share – no server-to-server credentials needed.</li>
        <li><code>node_modules</code>, <code>.venv</code> and <code>__pycache__</code> are never copied.</li>
        <li>Use this to seed a new server (e.g. build-host → web-host) before configuring it as a deploy source.</li></ul></div></div>`;
    $("#mGo").addEventListener("click", async () => {
      const v = collect(box);
      try {
        const r = await api("POST", "/api/move", { ...v, appId: Number(v.appId), sourceServerId: Number(v.sourceServerId), targetServerId: Number(v.targetServerId) });
        toast(`Move job #${r.jobId} queued`, "ok");
        location.hash = `#/jobs/${r.jobId}`;
      } catch (e) { toast(e.message, "error"); }
    });
  }

  /* ================================================================ applications */
  const APP_FIELDS = (isNew) => [
    { name: "AppCode", label: "App code", required: true, readonly: !isNew && !isGA(), help: "Used in access rows: <code>Deployment:&lt;code&gt;</code>. Letters, numbers, . _ -" },
    { name: "DisplayName", label: "Display name", required: true },
    { name: "RepoFolder", label: "Repo folder", required: true, help: "Folder name under the server git root (D:\\git repos\\<b>folder</b>)" },
    { name: "RepoUrl", label: "Git remote URL", help: "Optional – used to clone when the folder is missing" },
    { name: "Description", label: "Description", type: "textarea", full: true },
  ];

  async function viewApps(view) {
    setHeader("Applications", "Apps, components, environments", isGA() ? `<button class="btn primary" id="newApp">+ New application</button>` : "");
    const apps = await api("GET", "/api/apps");
    view.innerHTML = apps.length ? `<div class="grid g3">${apps.map((a) => `
      <a class="card" href="#/apps/${a.AppId}" style="color:inherit">
        <div class="row between"><b style="font-size:15px">${esc(a.DisplayName)}</b>${a.canAdmin ? tag("Admin") : tag("View")}</div>
        <div class="small muted mono">${esc(a.AppCode)} · ${esc(a.RepoFolder)}</div>
        <div class="row" style="margin-top:10px">${tag(`${a.ComponentCount} components`, "")} ${tag(`${a.EnvCount} environments`, "")} ${a.IsActive ? "" : tag("inactive", "prod")}</div>
        <div class="tiny muted" style="margin-top:8px">Last job: ${a.LastJobStatus ? pill(a.LastJobStatus) + " " + ago(a.LastJobAt) : "—"}</div>
      </a>`).join("")}</div>` : `<div class="card empty">No applications${isGA() ? ' yet. <a href="#/servers?add=1">Add a server</a> first, then choose New application.' : ' visible to you.'}</div>`;
    $("#newApp")?.addEventListener("click", () => openModal({
      title: "New application", body: fields(APP_FIELDS(true)), submitLabel: "Create",
      onSubmit: async (v) => { const r = await api("POST", "/api/apps", v); toast("Application created", "ok"); location.hash = `#/apps/${r.AppId}`; },
    }));
  }

  const COMPONENT_FIELDS = [
    { name: "ComponentCode", label: "Component code", required: true, help: "e.g. frontend, backend, api" },
    { name: "Kind", label: "Kind", type: "select", options: [["frontend", "Frontend"], ["backend", "Backend"]] },
    { name: "Runtime", label: "Runtime", type: "select", options: [["node", "Node.js"], ["python", "Python"]] },
    { name: "HostingMode", label: "Hosting", type: "select", options: [["iis-static", "IIS static files (built SPA)"], ["service", "Service under PM2 (port based)"]] },
    { name: "SourceSubdir", label: "Folder inside repo", placeholder: ".", help: "e.g. sample-frontend or backend" },
    { name: "BuildOutputDir", label: "Build output folder", placeholder: "dist", help: "IIS static: dist / build. Service: leave empty to ship the folder" },
    { name: "BuildCommand", label: "Build command (runs on SOURCE)", full: true, placeholder: "npm ci && npm run build", help: "Leave empty when nothing needs building" },
    { name: "InstallCommand", label: "Install command (runs on TARGET in the new slot)", full: true, placeholder: "default: npm ci --omit=dev  |  python: pip install -r requirements.txt in .venv" },
    { name: "EntryPoint", label: "Entry point (service)", placeholder: "server.js | app.py", help: "Node: script file. Python: script or empty when using -m" },
    { name: "StartArgs", label: "Start arguments (service)", placeholder: "-m uvicorn main:app --host 127.0.0.1 --port {port}", help: "<code>{port}</code> and <code>{slot}</code> are replaced. PORT env var is always set." },
    { name: "HealthPath", label: "Health path", placeholder: "/", help: "Any HTTP answer below 500 = healthy" },
    { name: "HealthTimeoutSec", label: "Health timeout (s)", type: "number", value: 90 },
    { name: "SharedFiles", label: "Shared files (kept across releases)", placeholder: ".env;web.config", help: "Stored once in <deployRoot>\\shared and copied into every release" },
    { name: "ExcludeList", label: "Exclude from package", placeholder: "logs;uploads;*.log" },
    { name: "LogPaths", label: "Log files (log viewer)", full: true, placeholder: "logs\\app.log;logs", help: "Relative to the live release folder, or absolute. A folder shows its newest file. PM2 and IIS logs are added automatically." },
  ];

  const ENV_FIELDS = () => [
    { name: "EnvName", label: "Environment name", required: true, placeholder: "staging | production" },
    { name: "Branch", label: "Branch", required: true, value: "main" },
    { name: "SourceServerId", label: "Source server (code + build)", type: "select", options: serverOpts("Select…"), required: true },
    { name: "TargetServerId", label: "Target server (deploy)", type: "select", options: serverOpts("Select…"), required: true },
    { name: "IsProduction", label: "Production (asks for confirmation before deploy)", type: "checkbox", full: true },
  ];

  function targetFields(comp, env, app, t) {
    const prefix = `${app.AppCode}-${env.EnvName}-${comp.ComponentCode}`;
    if (comp.HostingMode === "iis-static") {
      return [
        { type: "html", html: `<div class="info-box small">IIS static: the site's physical path is switched between <code>&lt;DeployRoot&gt;\\blue</code> and <code>\\green</code>. Put web.config (URL rewrite / API proxy rules) in <code>&lt;DeployRoot&gt;\\shared</code> – it is copied into every release.</div><br/>` },
        { name: "DeployRoot", label: "Deploy root", required: true, full: true, placeholder: `D:\\Sites\\${prefix}` },
        { name: "IisSiteName", label: "IIS site name", required: true },
        { name: "AppPoolName", label: "App pool (only for new site)" },
        { name: "SiteBindings", label: "Bindings to create site if missing", full: true, placeholder: "http/*:8080:", help: "Leave empty if the site already exists" },
      ];
    }
    const farm = (t?.FarmName || `fleet-${prefix}`).toLowerCase();
    return [
      { type: "html", html: `<div class="info-box small">Service: blue runs on BluePort, green on GreenPort. After the health check, traffic is switched.<br/><b>arr-farm</b> (recommended): the console points ARR farm <code>${esc(farm)}</code> at the new port. In the site that receives traffic add a rewrite rule with action <code>http://${esc(farm)}/{R:1}</code> (once, in shared web.config).<br/><b>webconfig-rule</b>: the console edits host:port in a named rule of a web.config.</div><br/>` },
      { name: "DeployRoot", label: "Deploy root", required: true, full: true, placeholder: `D:\\Apps\\${prefix}` },
      { name: "BluePort", label: "Blue port", type: "number", required: true },
      { name: "GreenPort", label: "Green port", type: "number", required: true },
      { name: "ProcessPrefix", label: "PM2 name prefix", placeholder: prefix, help: "Processes: <prefix>-blue / <prefix>-green" },
      { name: "DrainSeconds", label: "Drain seconds", type: "number", value: 30, help: "Old slot stopped after this. -1 = keep running" },
      { name: "SwitchMode", label: "Traffic switch", type: "select", options: [["arr-farm", "ARR web farm (recommended)"], ["webconfig-rule", "Rewrite rule in a web.config"], ["none", "None (no proxy)"]] },
      { name: "FarmName", label: "ARR farm name", placeholder: farm },
      { name: "WebConfigPath", label: "web.config path (rule mode)", placeholder: "D:\\Sites\\app\\shared\\web.config" },
      { name: "RuleName", label: "Rule name (rule mode)", placeholder: "api-proxy" },
      { name: "EnvVarsJson", label: "Environment variables (JSON)", type: "textarea", placeholder: '{"NODE_ENV":"production"}', help: "Injected into the process. {port} and {slot} are replaced. Secrets are better kept in shared .env" },
    ];
  }

  async function viewApp(view, appId) {
    await loadServers();
    const d = await api("GET", `/api/apps/${appId}`);
    const { app, components, environments, targets, releases } = d;
    const admin = app.canAdmin;
    const tab = qs().get("tab") || "overview";
    setHeader(app.DisplayName, `<a href="#/apps">Applications</a> / ${esc(app.AppCode)}`,
      admin ? `<button class="btn" id="editApp">Edit</button><a class="btn primary" href="#/deploy?app=${app.AppId}">Deploy</a>` : "");
    const tabs = [["overview", "Overview"], ["components", `Components (${components.length})`], ["envs", `Environments (${environments.length})`], ["targets", "Deploy targets"],
      ["git", "Git"], ["gitrel", "Releases & tags"], ...(admin ? [["config", "Config (.env)"]] : []), ["logs", "Logs"], ["deploylogs", "Deploy logs"], ["releases", "Deploy history"], ["history", "History"]];
    view.innerHTML = `<div class="tabs">${tabs.map(([k, l]) => `<a href="#/apps/${app.AppId}?tab=${k}" class="${tab === k ? "active" : ""}">${l}</a>`).join("")}</div><div id="appBody"></div>`;
    const body = $("#appBody");
    const tgtFor = (c, e) => targets.find((t) => t.ComponentId === c.ComponentId && t.EnvId === e.EnvId);

    if (tab === "overview") {
      body.innerHTML = `<div class="card small muted" style="margin-bottom:16px">Repo folder <code>${esc(app.RepoFolder)}</code> ${app.RepoUrl ? `· remote <code>${esc(app.RepoUrl)}</code>` : ""} ${app.Description ? `<br/>${esc(app.Description)}` : ""}</div>` +
        (environments.map((e) => `<div class="card"><h3><span>${esc(e.EnvName)} ${e.IsProduction ? tag("PRODUCTION", "prod") : ""} ${e.IsActive ? "" : tag("inactive")}</span>
          <span class="flow"><b>${esc(e.SourceServerName)}</b><span class="arrow">──▶</span><b>${esc(e.TargetServerName)}</b> <code>${esc(e.Branch)}</code></span></h3>
          <table class="t"><thead><tr><th>Component</th><th>Live slot</th><th>Commit</th><th>Deployed</th><th>Deploy root</th><th></th></tr></thead><tbody>
          ${components.filter((c) => c.IsActive).map((c) => { const t = tgtFor(c, e); return `<tr>
            <td><b>${esc(c.ComponentCode)}</b> ${tag(c.Kind)} ${tag(c.Runtime)}</td>
            <td>${t ? slot(t.ActiveSlot) + (t.ActivePort ? ` <span class="tiny muted">:${t.ActivePort}</span>` : "") : `<span class="muted small">not configured</span>`}</td>
            <td>${short(t?.ActiveCommit)}</td><td class="small">${fmt(t?.ActiveDeployedAt)}</td><td class="small mono">${esc(t?.DeployRoot || "")}</td>
            <td>${admin && t?.ActiveSlot ? `<button class="btn sm danger" data-rollback="${t.TargetId}" data-label="${esc(c.ComponentCode)} (${esc(e.EnvName)})">Rollback</button>` : ""}</td></tr>`; }).join("")}
          </tbody></table></div>`).join("") || `<div class="card empty">No environments yet.</div>`);
      $$("[data-rollback]", body).forEach((b) => b.addEventListener("click", async () => {
        if (!(await confirmBox("Roll back", `Switch <b>${esc(b.dataset.label)}</b> back to its previous slot? The previous release is restarted (if needed), health-checked, then traffic is switched.`, "Roll back"))) return;
        try { const r = await api("POST", "/api/rollback", { targetId: Number(b.dataset.rollback) }); location.hash = `#/jobs/${r.jobId}`; } catch (e) { toast(e.message, "error"); }
      }));
    }

    if (tab === "components") {
      body.innerHTML = `<div class="card"><h3>Components ${admin ? `<button class="btn sm primary" id="addComp">+ Add component</button>` : ""}</h3>
        <div class="tablewrap"><table class="t"><thead><tr><th>Code</th><th>Type</th><th>Folder</th><th>Build (source)</th><th>Start (target)</th><th>Health</th><th></th></tr></thead><tbody>
        ${components.map((c) => `<tr><td><b>${esc(c.ComponentCode)}</b> ${c.IsActive ? "" : tag("inactive", "prod")}</td>
          <td>${tag(c.Kind)} ${tag(c.Runtime)}<div class="tiny muted">${esc(c.HostingMode)}</div></td>
          <td class="mono small">${esc(c.SourceSubdir)}${c.BuildOutputDir ? ` → ${esc(c.BuildOutputDir)}` : ""}</td>
          <td class="mono small">${esc(c.BuildCommand || "—")}</td>
          <td class="mono small">${c.HostingMode === "service" ? esc([c.EntryPoint, c.StartArgs].filter(Boolean).join(" ") || "server.js") : "IIS"}</td>
          <td class="mono small">${c.HostingMode === "service" ? esc(c.HealthPath || "/") : "—"}</td>
          <td>${admin ? `<button class="btn sm" data-edit-comp="${c.ComponentId}">Edit</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">No components</td></tr>`}
        </tbody></table></div></div>`;
      const compModal = (c) => openModal({
        title: c ? `Edit component ${c.ComponentCode}` : "Add component", wide: true,
        body: fields([...COMPONENT_FIELDS, ...(c ? [{ name: "IsActive", label: "Active", type: "checkbox", full: true }] : [])], c || { HealthTimeoutSec: 90, HealthPath: "/", SourceSubdir: "." }),
        onSubmit: async (v) => {
          if (c) await api("PUT", `/api/apps/${app.AppId}/components/${c.ComponentId}`, v);
          else await api("POST", `/api/apps/${app.AppId}/components`, v);
          toast("Component saved", "ok"); route();
        },
      });
      $("#addComp")?.addEventListener("click", () => compModal(null));
      $$("[data-edit-comp]", body).forEach((b) => b.addEventListener("click", () => compModal(components.find((c) => c.ComponentId === Number(b.dataset.editComp)))));
    }

    if (tab === "envs") {
      body.innerHTML = `<div class="card"><h3>Environments ${admin ? `<button class="btn sm primary" id="addEnv">+ Add environment</button>` : ""}</h3>
        <table class="t"><thead><tr><th>Name</th><th>Source → Target</th><th>Branch</th><th>Status</th><th></th></tr></thead><tbody>
        ${environments.map((e) => `<tr><td><b>${esc(e.EnvName)}</b> ${e.IsProduction ? tag("PRODUCTION", "prod") : ""}</td>
          <td><span class="flow">${esc(e.SourceServerName)} <span class="arrow">──▶</span> ${esc(e.TargetServerName)}</span></td>
          <td><code>${esc(e.Branch)}</code></td><td>${e.IsActive ? pill("Active") : pill("Disabled")}</td>
          <td>${admin ? `<button class="btn sm" data-edit-env="${e.EnvId}">Edit</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">No environments</td></tr>`}
        </tbody></table></div>`;
      const envModal = (e) => openModal({
        title: e ? `Edit environment ${e.EnvName}` : "Add environment",
        body: fields([...ENV_FIELDS(), ...(e ? [{ name: "IsActive", label: "Active", type: "checkbox", full: true }] : [])], e || {}),
        onSubmit: async (v) => {
          v.SourceServerId = Number(v.SourceServerId); v.TargetServerId = Number(v.TargetServerId);
          if (e) await api("PUT", `/api/apps/${app.AppId}/environments/${e.EnvId}`, v);
          else await api("POST", `/api/apps/${app.AppId}/environments`, v);
          toast("Environment saved", "ok"); route();
        },
      });
      $("#addEnv")?.addEventListener("click", () => envModal(null));
      $$("[data-edit-env]", body).forEach((b) => b.addEventListener("click", () => envModal(environments.find((x) => x.EnvId === Number(b.dataset.editEnv)))));
    }

    if (tab === "targets") {
      const comps = components.filter((c) => c.IsActive);
      body.innerHTML = comps.length && environments.length ? `<div class="card"><h3>Where each component is deployed, per environment</h3>
        <div class="tablewrap"><table class="t"><thead><tr><th>Component</th>${environments.map((e) => `<th>${esc(e.EnvName)} <span class="tiny muted">→ ${esc(e.TargetServerName)}</span></th>`).join("")}</tr></thead><tbody>
        ${comps.map((c) => `<tr><td><b>${esc(c.ComponentCode)}</b><div>${tag(c.Runtime)} ${tag(c.HostingMode, "")}</div></td>
          ${environments.map((e) => { const t = tgtFor(c, e); return `<td>${t ? `<div class="mono tiny">${esc(t.DeployRoot)}</div>
            <div class="tiny muted">${c.HostingMode === "service" ? `blue :${t.BluePort} · green :${t.GreenPort} · ${esc(t.SwitchMode)}` : `site ${esc(t.IisSiteName)}`}</div>
            <div style="margin-top:4px">${slot(t.ActiveSlot)}</div>` : `<span class="muted small">Not configured</span>`}
            ${admin ? `<div style="margin-top:6px"><button class="btn sm" data-tgt="${c.ComponentId}:${e.EnvId}">${t ? "Edit" : "Configure"}</button>${t ? ` <a class="btn sm" href="#/apps/${app.AppId}?tab=config&target=${t.TargetId}">.env / config</a>` : ""}</div>` : ""}
            ${t ? `<div style="margin-top:6px"><a class="btn sm" href="#/apps/${app.AppId}?tab=logs&target=${t.TargetId}">Logs</a></div>` : ""}</td>`; }).join("")}</tr>`).join("")}
        </tbody></table></div></div>` : `<div class="card empty">Add at least one component and one environment first.</div>`;
      $$("[data-tgt]", body).forEach((b) => b.addEventListener("click", () => {
        const [cid, eid] = b.dataset.tgt.split(":").map(Number);
        const c = components.find((x) => x.ComponentId === cid), e = environments.find((x) => x.EnvId === eid);
        const t = tgtFor(c, e);
        openModal({
          title: `${c.ComponentCode} → ${e.EnvName} (${e.TargetServerName})`, wide: true,
          body: fields(targetFields(c, e, app, t), t ? { ...t, EnvVarsJson: t.EnvVarsJson || "" } : { DrainSeconds: 30, SwitchMode: "arr-farm" }),
          onSubmit: async (v) => { await api("PUT", `/api/apps/${app.AppId}/targets`, { ...v, ComponentId: cid, EnvId: eid }); toast("Deploy target saved", "ok"); route(); },
        });
      }));
    }

    if (tab === "releases") {
      body.innerHTML = `<div class="card"><div class="tablewrap"><table class="t"><thead><tr><th>#</th><th>Environment</th><th>Component</th><th>Slot</th><th>Branch / commit</th><th>Status</th><th>By</th><th>When</th><th>Job</th></tr></thead><tbody>
        ${releases.map((r) => `<tr><td>${r.ReleaseId}</td><td>${esc(r.EnvName)}</td><td>${esc(r.ComponentCode)}</td><td>${slot(r.Slot === "-" ? null : r.Slot)}${r.Port ? ` <span class="tiny muted">:${r.Port}</span>` : ""}</td>
          <td><code>${esc(r.Branch || "")}</code> ${short(r.CommitHash)}</td><td>${pill(r.Status)}</td><td>${esc(r.DeployedBy)}</td><td class="small">${fmt(r.DeployedAt)}</td>
          <td><a href="#/jobs/${r.JobId}">#${r.JobId}</a></td></tr>`).join("") || `<tr><td colspan="9" class="empty">No releases yet</td></tr>`}
        </tbody></table></div></div>`;
    }

    if (tab === "git") await renderGitTab(body, app, environments);
    if (tab === "gitrel") await renderGitReleases(body, app, environments);
    if (tab === "config") await renderConfigTab(body, app, components, environments, targets.filter((t) => t.IsActive));
    if (tab === "logs") await renderTargetLogs(body, app, components, environments, targets.filter((t) => t.IsActive));
    if (tab === "deploylogs") await renderDeployLogs(body, app);
    if (tab === "history") await renderHistory(body, app);

    $("#editApp")?.addEventListener("click", () => openModal({
      title: `Edit ${app.DisplayName}`, body: fields([...APP_FIELDS(false), { name: "IsActive", label: "Active", type: "checkbox", full: true }], app),
      onSubmit: async (v) => { await api("PUT", `/api/apps/${app.AppId}`, v); toast("Application saved", "ok"); route(); },
    }));
  }

  /* ================================================================ servers */
  const SERVER_FIELDS = [
    { name: "ServerName", label: "Display name", required: true, placeholder: "web-host" },
    { name: "HostName", label: "Host name", required: true, placeholder: "web-host", help: "Name used for PsExec and \\\\host\\D$ admin share" },
    { name: "GitRoot", label: "Git root", placeholder: "D:\\git repos" },
    { name: "AgentRoot", label: "Agent root", placeholder: "D:\\DeployAgent", help: "Scripts, packages and job files" },
    { name: "Pm2Home", label: "PM2_HOME (optional)", placeholder: "C:\\pm2", help: "Set if PM2 on this server uses a fixed home" },
    { name: "PythonExe", label: "Python executable (optional)", placeholder: "C:\\Python312\\python.exe" },
    { name: "Description", label: "Description", full: true },
  ];

  async function viewServers(view) {
    setHeader("Servers", "Build sources and deploy targets", isGA() ? `<a class="btn" href="#/infrastructure">Linux / SSH</a><button class="btn primary" id="addSrv">+ Add server</button>` : "");
    const list = await loadServers();
    const check = (ok, label) => `<span class="tag" style="color:${ok ? "var(--ok)" : "var(--err)"}">${ok ? "✔" : "✖"} ${label}</span>`;
    view.innerHTML = list.length ? `<div class="grid g2">${list.map((s) => {
      const f = s.Facts || {};
      return `<div class="card srv">
        <div class="row between"><span class="name">${esc(s.ServerName)}</span>${pill(s.IsActive ? s.Status : "Disabled")}</div>
        <div class="kv"><div>Host</div><div class="mono">${esc(s.HostName)}</div><div>Git root</div><div class="mono">${esc(s.GitRoot)}</div>
          <div>Agent root</div><div class="mono">${esc(s.AgentRoot)}</div><div>Last setup</div><div>${fmt(s.LastBootstrapAt)} ${s.LastBootstrapJob ? `<a href="#/jobs/${s.LastBootstrapJob}">job #${s.LastBootstrapJob}</a>` : ""}</div>
          ${s.Description ? `<div>Notes</div><div>${esc(s.Description)}</div>` : ""}</div>
        ${s.Facts ? `<div class="row" style="margin-top:6px">${check(f.git, "git")} ${check(f.iis && f.appcmd, "IIS")} ${check(f.urlRewrite, "URL Rewrite")} ${check(f.arr, "ARR")} ${check(f.node, "node " + (f.node || ""))} ${check(f.pm2, "pm2 " + (f.pm2 || ""))} ${check(f.python, f.python || "python")} ${f.freeGB != null ? tag(`${f.freeGB} GB free`, "") : ""}</div>
          ${(f.warnings || []).length ? `<div class="tiny" style="color:var(--warn)">${f.warnings.map(esc).join("<br/>")}</div>` : ""}` : `<div class="tiny muted">Not set up yet – click “Set up server”.</div>`}
        ${isGA() ? `<div class="row" style="margin-top:8px">
          <button class="btn sm primary" data-boot="${s.ServerId}" ${s.IsActive ? "" : "disabled"}>${s.Status === "Ready" ? "Re-check" : "Set up server"}</button>
          <button class="btn sm" data-edit="${s.ServerId}">Edit</button>
          <button class="btn sm" data-toggle="${s.ServerId}" data-active="${s.IsActive ? 0 : 1}">${s.IsActive ? "Disable" : "Enable"}</button>
          <button class="btn sm danger" data-del="${s.ServerId}">Delete</button></div>` : ""}
      </div>`; }).join("")}</div>` : `<div class="card empty">No inventory servers yet. Add a Windows build or deployment host above, or <a href="#/agents">manage outbound agents</a>.</div>`;

    $("#addSrv")?.addEventListener("click", () => openModal({
      title: "Add server",
      body: fields([...SERVER_FIELDS, { name: "bootstrapNow", label: "Set up the server right away (folders, scripts, git/IIS/ARR/PM2/Python checks)", type: "checkbox", value: false, full: true }],
        { GitRoot: "D:\\git repos", AgentRoot: "D:\\DeployAgent" }),
      onSubmit: async (v) => { const r = await api("POST", "/api/servers", v); toast("Server added", "ok"); if (r.jobId) location.hash = `#/jobs/${r.jobId}`; else route(); },
    }));
    if (qs().get("add")==="1" && isGA()) {
      history.replaceState(null,"","#/servers");
      $("#addSrv")?.click();
    }
    $$("[data-boot]", view).forEach((b) => b.addEventListener("click", async () => {
      try { const r = await api("POST", `/api/servers/${b.dataset.boot}/bootstrap`, { installPm2: true, enableArrProxy: true }); location.hash = `#/jobs/${r.jobId}`; } catch (e) { toast(e.message, "error"); }
    }));
    $$("[data-edit]", view).forEach((b) => b.addEventListener("click", () => {
      const s = list.find((x) => x.ServerId === Number(b.dataset.edit));
      openModal({ title: `Edit ${s.ServerName}`, body: fields(SERVER_FIELDS, s) + `<div class="warn-box small">Changing host or folders resets status to “New” – run Set up again.</div>`,
        onSubmit: async (v) => { await api("PUT", `/api/servers/${s.ServerId}`, v); toast("Server saved", "ok"); route(); } });
    }));
    $$("[data-toggle]", view).forEach((b) => b.addEventListener("click", async () => {
      try { await api("POST", `/api/servers/${b.dataset.toggle}/active`, { active: b.dataset.active === "1" }); route(); } catch (e) { toast(e.message, "error"); }
    }));
    $$("[data-del]", view).forEach((b) => b.addEventListener("click", async () => {
      if (!(await confirmBox("Delete server", "Delete this server from the console? Files on the server are not touched.", "Delete"))) return;
      try { await api("DELETE", `/api/servers/${b.dataset.del}`); toast("Server deleted", "ok"); route(); } catch (e) { toast(e.message, "error"); }
    }));
  }

  /* ================================================================ jobs */
  async function viewJobs(view) {
    setHeader("Jobs & Logs", "Every deployment, rollback, move, setup and certificate job");
    const apps = await api("GET", "/api/apps");
    const q = qs();
    view.innerHTML = `<div class="card"><div class="row">
        <select id="fStatus" style="width:auto"><option value="">All statuses</option>${["Queued", "Running", "Succeeded", "Failed", "Cancelled", "Interrupted"].map((s) => `<option ${q.get("status") === s ? "selected" : ""}>${s}</option>`).join("")}</select>
        <select id="fType" style="width:auto"><option value="">All types</option>${["DEPLOY", "ROLLBACK", "MOVE", "GIT", "CONFIG_APPLY", "CONTROL", "BOOTSTRAP", "CERT_INSTALL"].map((s) => `<option ${q.get("type") === s ? "selected" : ""}>${s}</option>`).join("")}</select>
        <select id="fApp" style="width:auto"><option value="">All applications</option>${apps.map((a) => `<option value="${a.AppId}" ${q.get("app") === String(a.AppId) ? "selected" : ""}>${esc(a.DisplayName)}</option>`).join("")}</select>
        <span class="spacer"></span><span class="tiny muted">auto-refresh 5s</span></div></div>
      <div class="card"><div class="tablewrap"><table class="t"><thead><tr><th>#</th><th>Status</th><th>Job</th><th>Route</th><th>Commit</th><th>Requested</th><th>Duration</th></tr></thead><tbody id="jobRows"></tbody></table></div></div>`;
    const load = async () => {
      const p = new URLSearchParams();
      if ($("#fStatus").value) p.set("status", $("#fStatus").value);
      if ($("#fType").value) p.set("type", $("#fType").value);
      if ($("#fApp").value) p.set("appId", $("#fApp").value);
      const rows = await api("GET", `/api/jobs?${p}`);
      $("#jobRows").innerHTML = rows.map((j) => `<tr class="click" data-job="${j.JobId}"><td>${j.JobId}</td><td>${pill(j.Status)}</td>
        <td><div>${esc(j.Title)}</div><div class="tiny muted">${esc(j.JobType)}${j.EnvName ? " · " + esc(j.EnvName) : ""}${j.Branch ? " · " + esc(j.Branch) : ""}</div></td>
        <td class="small">${j.SourceServer ? esc(j.SourceServer) + " → " : ""}${esc(j.TargetServer || "")}</td><td>${short(j.CommitHash)}</td>
        <td class="small">${esc(j.RequestedName)}<div class="tiny muted">${fmt(j.RequestedAt)}</div></td><td class="small">${dur(j.StartedAt, j.EndedAt)}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">No jobs</td></tr>`;
      $$("[data-job]").forEach((tr) => tr.addEventListener("click", () => (location.hash = `#/jobs/${tr.dataset.job}`)));
    };
    ["#fStatus", "#fType", "#fApp"].forEach((s) => $(s).addEventListener("change", load));
    await load();
    every(() => location.hash.startsWith("#/jobs") && load().catch(() => {}), 5000);
  }

  async function viewJob(view, id) {
    let job = await api("GET", `/api/jobs/${id}`);
    let lastLog = 0;
    setHeader(`Job #${job.JobId}`, `<a href="#/jobs">Jobs</a> / ${esc(job.JobType)}`);
    view.innerHTML = `<div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,2.2fr)">
      <div><div class="card" id="jobHead"></div><div class="card"><h3>Steps</h3><div class="steps" id="jobSteps"></div></div><div class="card hidden" id="jobResult"></div></div>
      <div class="card"><h3>Live log <span class="row"><label class="check small" style="padding:0"><input type="checkbox" id="follow" checked/> follow</label><a class="btn sm" href="/api/jobs/${id}/logs.txt"><svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>Download</a></span></h3><div class="console" id="console"></div></div></div>`;

    const renderHead = () => {
      const running = ["Queued", "Running"].includes(job.Status);
      const canCancel = running && (isGA() || (job.AppCode && canAdmin(job.AppCode)) || job.RequestedBy === (state.user.empid || state.user.userid));
      $("#jobHead").innerHTML = `<div class="row between"><b>${esc(job.Title)}</b>${pill(job.Status)}</div>
        <div class="kv" style="margin-top:10px">
          ${job.AppName ? `<div>Application</div><div><a href="#/apps/${job.AppId}">${esc(job.AppName)}</a></div>` : ""}
          ${job.EnvName ? `<div>Environment</div><div>${esc(job.EnvName)}</div>` : ""}
          ${job.SourceServer || job.TargetServer ? `<div>Route</div><div class="flow">${esc(job.SourceServer || "")}${job.SourceServer ? ' <span class="arrow">──▶</span> ' : ""}${esc(job.TargetServer || "")}</div>` : ""}
          ${job.Branch ? `<div>Branch</div><div><code>${esc(job.Branch)}</code></div>` : ""}
          ${job.CommitHash ? `<div>Commit</div><div>${short(job.CommitHash)}</div>` : ""}
          ${job.Components ? `<div>Components</div><div>${esc(job.Components)}</div>` : ""}
          <div>Requested by</div><div>${esc(job.RequestedName)} (${esc(job.RequestedBy)})</div>
          <div>Requested</div><div>${fmt(job.RequestedAt)}</div><div>Duration</div><div>${dur(job.StartedAt, job.EndedAt)}</div></div>
        ${job.ErrorMessage ? `<div class="err-box" style="margin-top:12px">${esc(job.ErrorMessage)}</div>` : ""}
        ${canCancel ? `<button class="btn sm danger" id="cancelJob" style="margin-top:10px">${job.CancelRequested ? "Cancelling…" : "Cancel job"}</button>` : ""}`;
      $("#cancelJob")?.addEventListener("click", async () => {
        if (!(await confirmBox("Cancel job", "Stop this job? A deploy that has not switched traffic leaves the live slot untouched.", "Cancel job"))) return;
        try { await api("POST", `/api/jobs/${job.JobId}/cancel`); toast("Cancel requested"); } catch (e) { toast(e.message, "error"); }
      });
      $("#jobSteps").innerHTML = job.steps.map((s) => `<div class="step ${esc(s.Status)}"><span class="n">${s.Seq}</span>
        <div style="flex:1"><div>${esc(s.StepName)}</div><div class="tiny muted">${esc(s.ServerName || "")} ${s.StartedAt ? "· " + dur(s.StartedAt, s.EndedAt) : ""}</div></div>${pill(s.Status)}</div>`).join("") || `<div class="muted small">Waiting to start…</div>`;
      if (job.result && !running) {
        $("#jobResult").classList.remove("hidden");
        $("#jobResult").innerHTML = `<h3>Result</h3><pre class="console" style="height:auto;max-height:300px">${esc(JSON.stringify(job.result, null, 2))}</pre>`;
      }
    };
    const pullLogs = async () => {
      const r = await api("GET", `/api/jobs/${id}/logs?after=${lastLog}`);
      if (r.logs.length) {
        const c = $("#console");
        const frag = document.createDocumentFragment();
        r.logs.forEach((l) => {
          const s = document.createElement("span");
          s.className = `ln ${l.Lvl}`;
          s.innerHTML = `<span class="t">${new Date(l.LogTime).toLocaleTimeString()}</span>${esc(l.Line)}`;
          frag.appendChild(s);
          lastLog = l.LogId;
        });
        c.appendChild(frag);
        if ($("#follow").checked) c.scrollTop = c.scrollHeight;
      }
      return r.status;
    };
    renderHead();
    await pullLogs();
    let tick = 0;
    const timer = every(async () => {
      if (!location.hash.startsWith(`#/jobs/${id}`)) return;
      try {
        const st = await pullLogs();
        tick++;
        if (st !== job.Status || tick % 3 === 0) { job = await api("GET", `/api/jobs/${id}`); renderHead(); }
        if (!["Queued", "Running"].includes(st)) { await pullLogs(); job = await api("GET", `/api/jobs/${id}`); renderHead(); clearInterval(timer); }
      } catch { /* keep polling */ }
    }, 1500);
  }

  /* ================================================================ certificates */
  async function viewCerts(view) {
    setHeader("Certificates", "Upload once, install & bind on any server", `<button class="btn primary" id="upCert">+ Upload PFX</button>`);
    await loadServers();
    const { certs, installs } = await api("GET", "/api/admin/certs");
    view.innerHTML = `<div class="card"><div class="tablewrap"><table class="t"><thead><tr><th>Name</th><th>Subject</th><th>Thumbprint</th><th>Expires</th><th>Status</th><th></th></tr></thead><tbody>
      ${certs.map((c) => { const exp = c.ExpiresOn ? new Date(c.ExpiresOn) : null; const soon = exp && exp - Date.now() < 30 * 864e5;
        return `<tr><td><b>${esc(c.CertName)}</b><div class="tiny muted">${esc(c.Notes || "")}</div></td><td class="small">${esc(c.Subject || "— (known after first install)")}</td>
        <td class="mono tiny">${esc(c.Thumbprint || "")}</td><td class="small" style="${soon ? "color:var(--err)" : ""}">${exp ? exp.toLocaleDateString() : "—"}</td>
        <td>${pill(c.IsActive ? "Active" : "Disabled")}</td>
        <td class="row"><button class="btn sm primary" data-inst="${c.CertId}" ${c.IsActive ? "" : "disabled"}>Install on server</button>
          <button class="btn sm" data-ctog="${c.CertId}" data-active="${c.IsActive ? 0 : 1}">${c.IsActive ? "Disable" : "Enable"}</button></td></tr>`; }).join("") || `<tr><td colspan="6" class="empty">No certificates uploaded</td></tr>`}
      </tbody></table></div></div>
      <div class="card"><h3>Installations</h3><table class="t"><thead><tr><th>Certificate</th><th>Server</th><th>Binding</th><th>By</th><th>When</th><th>Job</th></tr></thead><tbody>
      ${installs.map((i) => `<tr><td>${esc(certs.find((c) => c.CertId === i.CertId)?.CertName || i.CertId)}</td><td>${esc(i.ServerName)}</td>
        <td class="small">${i.BoundSite ? `${esc(i.BoundSite)} · https/${i.BoundPort} ${esc(i.BoundHost || "")}` : "store only"}</td><td>${esc(i.InstalledBy)}</td><td class="small">${fmt(i.InstalledAt)}</td>
        <td>${i.JobId ? `<a href="#/jobs/${i.JobId}">#${i.JobId}</a>` : ""}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">Nothing installed yet</td></tr>`}</tbody></table></div>`;

    $("#upCert").addEventListener("click", () => openModal({
      title: "Upload certificate (PFX)",
      body: fields([{ name: "CertName", label: "Name", required: true, placeholder: "fleet-wildcard-2027" }, { name: "Password", label: "PFX password", type: "password" },
        { type: "html", html: `<div class="field"><label>PFX file *</label><input type="file" id="pfxFile" accept=".pfx,.p12" /></div>` },
        { name: "Notes", label: "Notes", full: true }]) + `<div class="info-box small">The PFX is stored in the console's <code>certs</code> folder; the password is encrypted (AES-256) in the database.</div>`,
      submitLabel: "Upload",
      onSubmit: async (v) => {
        const f = $("#pfxFile").files[0];
        if (!f) throw new Error("Choose a .pfx file");
        const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
        await api("POST", "/api/admin/certs", { ...v, FileName: f.name, PfxBase64: b64 });
        toast("Certificate uploaded", "ok"); route();
      },
    }));
    $$("[data-inst]", view).forEach((b) => b.addEventListener("click", () => openModal({
      title: "Install certificate",
      body: fields([{ name: "serverId", label: "Server", type: "select", options: serverOpts("Select…"), required: true, full: true },
        { name: "siteName", label: "Bind to IIS site (optional)", placeholder: "leave empty = import only" },
        { name: "hostName", label: "Host name (SNI, optional)", placeholder: "deploy.example.org" },
        { name: "port", label: "HTTPS port", type: "number", value: 443 }]),
      submitLabel: "Install",
      onSubmit: async (v) => { const r = await api("POST", `/api/admin/certs/${b.dataset.inst}/install`, { ...v, serverId: Number(v.serverId) }); location.hash = `#/jobs/${r.jobId}`; },
    })));
    $$("[data-ctog]", view).forEach((b) => b.addEventListener("click", async () => {
      await api("POST", `/api/admin/certs/${b.dataset.ctog}/active`, { active: b.dataset.active === "1" }); route();
    }));
  }

  /* ================================================================ audit */
  async function viewAudit(view) {
    setHeader("Audit Log", "Every user action is recorded");
    let page = 1;
    view.innerHTML = `<div class="card"><div class="row">
      <input type="text" id="aUser" placeholder="Emp ID / user / name" style="width:180px" />
      <select id="aAction" style="width:auto"><option value="">All actions</option></select>
      <input type="text" id="aApp" placeholder="App code" style="width:120px" />
      <input type="date" id="aFrom" style="width:auto" /><input type="date" id="aTo" style="width:auto" />
      <input type="text" id="aText" placeholder="Search details / entity id" style="width:200px" />
      <button class="btn" id="aGo">Search</button></div></div>
      <div class="card"><div class="tablewrap"><table class="t"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>App</th><th>Entity</th><th>Outcome</th><th>IP</th><th>Details</th></tr></thead><tbody id="aRows"></tbody></table></div>
      <div class="row between" style="margin-top:12px"><span class="small muted" id="aInfo"></span><div class="row"><button class="btn sm" id="aPrev">‹ Prev</button><button class="btn sm" id="aNext">Next ›</button></div></div></div>`;
    let first = true, rowsCache = [];
    const load = async () => {
      const p = new URLSearchParams({ page, size: 100 });
      const add = (k, s) => { if ($(s).value) p.set(k, $(s).value); };
      add("user", "#aUser"); add("action", "#aAction"); add("app", "#aApp"); add("from", "#aFrom"); add("to", "#aTo"); add("text", "#aText");
      const r = await api("GET", `/api/admin/audit?${p}`);
      rowsCache = r.rows;
      if (first) { $("#aAction").innerHTML += r.actions.map((a) => `<option>${esc(a)}</option>`).join(""); first = false; }
      $("#aRows").innerHTML = r.rows.map((x, i) => `<tr><td class="small" style="white-space:nowrap">${new Date(x.AuditTime).toLocaleString()}</td>
        <td class="small">${esc(x.UserName || x.UserId || "")}<div class="tiny muted">${esc(x.EmpId || "")}</div></td><td><code>${esc(x.Action)}</code></td>
        <td>${esc(x.AppCode || "")}</td><td class="small">${esc(x.EntityType || "")} ${esc(x.EntityId || "")}</td>
        <td>${pill(x.Outcome === "Success" ? "Succeeded" : "Failed").replace(/>(Succeeded|Failed)</, `>${esc(x.Outcome)}<`)}</td><td class="mono tiny">${esc(x.ClientIp || "")}</td>
        <td>${x.Details ? `<button class="btn sm" data-det="${i}">View</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="8" class="empty">No records</td></tr>`;
      $("#aInfo").textContent = `${r.total} records · page ${r.page} of ${Math.max(1, Math.ceil(r.total / r.size))}`;
      $("#aPrev").disabled = page <= 1; $("#aNext").disabled = page * r.size >= r.total;
      $$("[data-det]").forEach((b) => b.addEventListener("click", () => {
        let d = rowsCache[Number(b.dataset.det)].Details;
        try { d = JSON.stringify(JSON.parse(d), null, 2); } catch { /* raw */ }
        openModal({ title: "Audit details", body: `<pre class="console" style="height:auto;max-height:60vh">${esc(d)}</pre>`, noFooter: true });
      }));
    };
    $("#aGo").addEventListener("click", () => { page = 1; load(); });
    $("#aPrev").addEventListener("click", () => { page--; load(); });
    $("#aNext").addEventListener("click", () => { page++; load(); });
    await load();
  }

  /* ================================================================ settings */
  async function viewSettings(view) {
    const {engine} = await api("GET","/api/agents");
    setHeader("Settings", "Console configuration · "+engine);
    const rows = await api("GET", "/api/admin/settings");
    const val = Object.fromEntries(rows.map((r) => [r.SettingKey, r.SettingValue]));
    const desc = Object.fromEntries(rows.map((r) => [r.SettingKey, r.Description]));
    view.innerHTML = `<div class="grid g2"><div class="card"><h3>General</h3><form id="setForm">
      ${fields([
        { name: "PsExecPath", label: "PsExec path", full: true, help: esc(desc.PsExecPath || "") },
        { name: "PsExecTimeoutSec", label: "Remote script timeout (s)" },
        { name: "KeepPackages", label: "Packages to keep per app" },
        { name: "DefaultGitRoot", label: "Default git root" },
        { name: "DefaultAgentRoot", label: "Default agent root" },
        { name: "LogRetentionDays", label: "Job log retention (days)" },
        { name: "MonitorIntervalMin", label: "Monitoring interval (minutes, 0 = off)" },
        { name: "DiskWarnGB", label: "Disk warning below (GB)" },
        { name: "LogTailKB", label: "Log viewer default tail (KB)" },
      ], val)}
      <h3 style="margin-top:8px">PsExec run-as (optional)</h3>
      <div class="info-box small" style="margin-bottom:12px">Empty = PsExec uses the console's own account. Set a user only if remote scripts need network credentials (e.g. <code>git fetch</code> using Windows Credential Manager).</div>
      ${fields([{ name: "PsExecUser", label: "User (DOMAIN\\user)" }, { name: "PsExecPassword", label: "Password", type: "password", placeholder: val.PsExecPasswordEnc ? "•••••••• (unchanged)" : "" }], { PsExecUser: val.PsExecUser || "" })}
      <button class="btn primary" type="submit">Save settings</button></form></div>
      ${engine==="SQLite"?`<div class="card"><h3>Local access</h3>
        <p>Create accounts on the console host. Each command generates a unique password.</p>
        <pre>npm run account -- operator admin
npm run account -- observer viewer</pre>
        <p>Admins manage all servers, actions and applications. Viewers can inspect applications and job history. Application creators can be granted additional permissions.</p>
        <h3>Deployment agents</h3><p>For hosts with independent user accounts, configure an outbound agent with approved actions.</p>
        <a class="btn" href="#/agents">Agents &amp; Docker →</a></div>`:`
      <div class="card"><h3>Access rules (DeployConsole.dbo.ConsoleAccess)</h3><table class="t small"><thead><tr><th>APPN</th><th>ROLE</th><th>Gives</th></tr></thead><tbody>
        <tr><td><code>Deployment:all</code></td><td>Admin</td><td>Everything: servers, certificates, settings, audit, all apps</td></tr>
        <tr><td><code>Deployment:all</code></td><td>User</td><td>Read-only view of every app, job and log</td></tr>
        <tr><td><code>Deployment:&lt;app&gt;</code></td><td>Admin</td><td>Configure, deploy, roll back and move that app only</td></tr>
        <tr><td><code>Deployment:&lt;app&gt;</code></td><td>User</td><td>Read-only view of that app</td></tr></tbody></table>
        <p class="small muted">Only rows with <code>STS = 1</code> count. Changes apply within one minute (no re-login needed).</p></div>`}</div>`;
    $("#setForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const v = collect($("#setForm"));
      if (!v.PsExecPassword) delete v.PsExecPassword;
      try { await api("PUT", "/api/admin/settings", v); toast("Settings saved", "ok"); route(); } catch (ex) { toast(ex.message, "error"); }
    });
  }

  /* ================================================================ v2.1 shared widgets */
  const sev = (s) => `<span class="pill ${s === "critical" ? "s-Failed" : s === "warn" ? "s-New" : "s-Succeeded"}">${esc(s)}</span>`;
  const bar = (pct, warn) => `<div class="bar"><span style="width:${Math.max(0, Math.min(100, pct || 0))}%;background:${warn ? "var(--err)" : "var(--accent)"}"></span></div>`;
  const jobStarted = (r, msg) => { toast(`${msg} – job #${r.jobId}`, "ok"); location.hash = `#/jobs/${r.jobId}`; };

  /** Line diff (LCS) -> [{t:' '|'+'|'-', l}] */
  function lineDiff(a, b) {
    const A = a.split(/\r?\n/), B = b.split(/\r?\n/);
    if (A.length * B.length > 4e6) return [{ t: " ", l: "(files too large to diff)" }];
    const n = A.length, m = B.length, w = m + 1;
    const L = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      L[i * w + j] = A[i] === B[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    const out = []; let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { out.push({ t: " ", l: A[i] }); i++; j++; }
      else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) out.push({ t: "-", l: A[i++] });
      else out.push({ t: "+", l: B[j++] });
    }
    while (i < n) out.push({ t: "-", l: A[i++] });
    while (j < m) out.push({ t: "+", l: B[j++] });
    return out;
  }
  const diffHtml = (d, ctx = 3) => {
    const keep = d.map((x, i) => x.t !== " " || d.slice(Math.max(0, i - ctx), i + ctx + 1).some((y) => y.t !== " "));
    let html = "", skipped = false;
    d.forEach((x, i) => {
      if (!keep[i]) { if (!skipped) html += `<span class="ln dim">  …</span>`; skipped = true; return; }
      skipped = false;
      html += `<span class="ln ${x.t === "+" ? "add" : x.t === "-" ? "del" : ""}">${x.t} ${esc(x.l)}</span>`;
    });
    return html || `<span class="ln dim">No differences</span>`;
  };
  const gitDiffHtml = (lines) => (lines || []).map((l) => `<span class="ln ${/^\+(?!\+\+)/.test(l) ? "add" : /^-(?!--)/.test(l) ? "del" : /^@@/.test(l) ? "cmd" : /^(diff|index|commit|Author|Date)/.test(l) ? "dim" : ""}">${esc(l)}</span>`).join("");
  const maskEnv = (txt) => txt.split(/\r?\n/).map((l) => (/^\s*#/.test(l) || !l.includes("=") ? l : l.replace(/=(.*)$/, (m, v) => "=" + (v ? "•".repeat(Math.min(v.length, 12)) : "")))).join("\n");

  /**
   * Log viewer widget. opts: { sourcesUrl, readUrl, initialSource }
   */
  async function logViewer(box, opts) {
    const sources = await api("GET", opts.sourcesUrl);
    if (!sources.length) { box.innerHTML = `<div class="empty">No log sources found. Refresh monitoring for this server so the console learns PM2 / IIS log locations.</div>`; return; }
    const groups = [...new Set(sources.map((s) => s.group))];
    box.innerHTML = `<div class="row" style="margin-bottom:10px">
        <select class="lv-src" style="width:auto;max-width:420px">${groups.map((g) => `<optgroup label="${esc(g)}">${sources.filter((s) => s.group === g).map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join("")}</optgroup>`).join("")}</select>
        <select class="lv-lvl" style="width:auto"><option value="">All lines</option><option value="warn">Warnings + errors</option><option value="error">Errors only</option></select>
        <input type="text" class="lv-filter" placeholder="Filter text…" style="width:180px" />
        <select class="lv-kb" style="width:auto"><option value="64">Last 64 KB</option><option value="256">Last 256 KB</option><option value="1024">Last 1 MB</option></select>
        <label class="check small"><input type="checkbox" class="lv-follow" checked /> Live follow</label>
        <button class="btn sm lv-reload" type="button">Reload</button><button class="btn sm lv-clear" type="button">Clear</button>
      </div><div class="tiny muted lv-info" style="margin-bottom:6px"></div><div class="console lv-out" style="height:560px"></div>`;
    const q = (c) => $(c, box);
    if (opts.initialSource && sources.some((s) => s.id === opts.initialSource)) q(".lv-src").value = opts.initialSource;
    let offset = null, gen = 0;
    const color = (l) => (/\b(error|exception|fatal|traceback|failed)\b/i.test(l) ? "error" : /\bwarn(ing)?\b/i.test(l) ? "warn" : "");
    const read = async (fresh) => {
      const my = gen;
      const p = new URLSearchParams({ source: q(".lv-src").value, maxKB: q(".lv-kb").value });
      if (q(".lv-filter").value) p.set("filter", q(".lv-filter").value);
      if (q(".lv-lvl").value) p.set("level", q(".lv-lvl").value);
      if (!fresh && offset != null) p.set("offset", offset);
      const r = await api("GET", `${opts.readUrl}?${p}`);
      if (my !== gen) return;
      const out = q(".lv-out");
      if (fresh) out.innerHTML = "";
      if (!r.exists) { out.innerHTML = `<span class="ln dim">File does not exist yet: ${esc(r.path)}</span>`; offset = null; q(".lv-info").textContent = ""; return; }
      if (r.rotated) out.innerHTML += `<span class="ln warn">— log file rotated —</span>`;
      const atBottom = out.scrollTop + out.clientHeight >= out.scrollHeight - 30;
      out.insertAdjacentHTML("beforeend", r.lines.map((l) => `<span class="ln ${color(l)}">${esc(l)}</span>`).join(""));
      while (out.childElementCount > 5000) out.firstElementChild.remove();
      if (fresh || atBottom) out.scrollTop = out.scrollHeight;
      offset = r.nextOffset;
      q(".lv-info").textContent = `${r.path}${r.file && !String(r.path).endsWith(r.file) ? "\\" + r.file : ""} · ${(r.size / 1024).toFixed(1)} KB · modified ${fmt(r.modified)}${r.note ? " · " + r.note : ""}`;
    };
    const reload = () => { gen++; offset = null; read(true).catch((e) => (q(".lv-out").innerHTML = `<span class="ln error">${esc(e.message)}</span>`)); };
    [".lv-src", ".lv-lvl", ".lv-kb"].forEach((c) => q(c).addEventListener("change", reload));
    let ft; q(".lv-filter").addEventListener("input", () => { clearTimeout(ft); ft = setTimeout(reload, 400); });
    q(".lv-reload").addEventListener("click", reload);
    q(".lv-clear").addEventListener("click", () => (q(".lv-out").innerHTML = ""));
    reload();
    every(() => { if (box.isConnected && q(".lv-follow").checked && offset != null) read(false).catch(() => {}); }, 2500);
  }

  /* ================================================================ app tab: git */
  async function renderGitTab(body, app, environments) {
    const admin = app.canAdmin;
    const srcIds = [...new Set(environments.map((e) => e.SourceServerId))];
    const opts = state.servers.filter((s) => s.IsActive).sort((a, b) => (srcIds.includes(b.ServerId) ? 1 : 0) - (srcIds.includes(a.ServerId) ? 1 : 0));
    const sel = qs().get("server") || (srcIds[0] ? String(srcIds[0]) : String(opts[0]?.ServerId || ""));
    body.innerHTML = `<div class="card"><div class="row">
        <label class="small muted">Repository on</label>
        <select id="gSrv" style="width:auto">${opts.map((s) => `<option value="${s.ServerId}" ${String(s.ServerId) === sel ? "selected" : ""}>${esc(s.ServerName)}${srcIds.includes(s.ServerId) ? " (deploy source)" : ""}</option>`).join("")}</select>
        <span class="spacer"></span>
        ${admin ? `<button class="btn sm" data-ga="fetch">Fetch</button><button class="btn sm" data-ga="pull">Pull</button><button class="btn sm" data-ga="push">Push</button><button class="btn sm primary" id="gNewBr">+ Branch</button><button class="btn sm primary" id="gNewTag">+ Release / tag</button>` : `<span class="tag">view only</span>`}
      </div></div><div id="gBody"><div class="empty"><span class="spin"></span> Reading repository (runs git on the server)…</div></div>`;
    $("#gSrv").addEventListener("change", () => (location.hash = `#/apps/${app.AppId}?tab=git&server=${$("#gSrv").value}`));
    const serverId = Number($("#gSrv").value);
    const act = async (action, extra = {}, msg) => {
      try { jobStarted(await api("POST", `/api/git/${app.AppId}/action`, { serverId, action, ...extra }), msg || `git ${action} started`); } catch (e) { toast(e.message, "error"); }
    };
    $$("[data-ga]", body).forEach((b) => b.addEventListener("click", () => act(b.dataset.ga)));
    let info;
    try { info = await api("GET", `/api/git/${app.AppId}/info?serverId=${serverId}`); }
    catch (e) {
      $("#gBody").innerHTML = `<div class="err-box">${esc(e.message)}</div>${admin && app.RepoUrl ? `<button class="btn primary" id="gClone">Clone ${esc(app.RepoUrl)} here</button>` : ""}`;
      $("#gClone")?.addEventListener("click", () => act("clone", {}, "Clone started"));
      return;
    }
    const local = info.branches.filter((b) => !b.remote), remote = info.branches.filter((b) => b.remote);
    const tagsByCommit = {};
    info.tags.forEach((t) => (tagsByCommit[t.commit] ||= []).push(t.name));
    $("#gBody").innerHTML = `
      <div class="grid g4">
        <div class="card stat"><div class="l">Current branch</div><div class="v" style="font-size:20px">${esc(info.current)}</div></div>
        <div class="card stat"><div class="l">HEAD</div><div class="v" style="font-size:20px">${short(info.head)}</div></div>
        <div class="card stat" style="--c:var(--warn)"><div class="l">Ahead / behind upstream</div><div class="v" style="font-size:20px">${info.ahead ?? "–"} / ${info.behind ?? "–"}</div></div>
        <div class="card stat" style="--c:${info.changes.length ? "var(--warn)" : "var(--ok)"}"><div class="l">Uncommitted changes</div><div class="v" style="font-size:20px">${info.changes.length}</div></div>
      </div>
      <div class="tiny muted" style="margin:8px 2px">${esc(info.repoPath)} · ${info.remotes.map(esc).join(" · ")}</div>
      <div class="grid g2" style="margin-top:8px">
        <div class="card"><h3>Branches</h3><div class="tablewrap" style="max-height:420px;overflow:auto"><table class="t"><thead><tr><th>Branch</th><th>Last commit</th><th></th></tr></thead><tbody>
          ${[...local, ...remote].map((b) => `<tr><td>${b.name === info.current ? '<svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>' : ""}<b>${esc(b.name)}</b>${b.remote ? " " + tag("remote") : ""}<div class="tiny muted">${esc(b.upstream || "")} ${esc(b.track || "")}</div></td>
            <td class="small">${short(b.commit)} ${esc(b.subject)}<div class="tiny muted">${esc(b.author)} · ${fmt(b.date)}</div></td>
            <td style="white-space:nowrap">${admin && b.name !== info.current ? `<button class="btn sm" data-co="${esc(b.name)}">Checkout</button>${!b.remote ? ` <button class="btn sm" data-merge="${esc(b.name)}">Merge</button> <button class="btn sm danger" data-delbr="${esc(b.name)}">Delete</button>` : ""}` : ""}</td></tr>`).join("")}
        </tbody></table></div></div>
        <div class="card"><h3>Working tree changes</h3>
          ${info.changes.length ? `<div style="max-height:260px;overflow:auto"><table class="t"><tbody>${info.changes.map((c, i) => `<tr>
              <td style="width:28px">${admin ? `<input type="checkbox" class="gFile" value="${i}" checked />` : ""}</td>
              <td><code>${esc(c.x + c.y)}</code></td><td class="mono small">${esc(c.path)}</td><td><button class="btn sm" data-diff="${i}">Diff</button></td></tr>`).join("")}</tbody></table></div>
            ${admin ? `<div class="field" style="margin-top:10px"><label>Commit message</label><textarea id="gMsg" style="min-height:60px" placeholder="What changed and why"></textarea></div>
              <div class="row"><label class="check small"><input type="checkbox" id="gPush" checked /> Push after commit</label><span class="spacer"></span><button class="btn primary" id="gCommit">Commit selected</button></div>
              <div class="tiny muted">Author: ${esc(state.user.name)} ${state.user.email ? "&lt;" + esc(state.user.email) + "&gt;" : ""}</div>` : ""}`
          : `<div class="empty">Working tree clean</div>`}
        </div>
      </div>
      <div class="grid g2">
        <div class="card"><h3>Commits on ${esc(info.current)}</h3><div style="max-height:520px;overflow:auto"><table class="t"><tbody>
          ${info.commits.map((c) => `<tr><td style="width:90px">${short(c.hash)}</td><td><div>${esc(c.subject)} ${(tagsByCommit[c.short] || []).map((t) => `<span class="tag" style="color:var(--warn)"><svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/><circle cx="7" cy="7" r="1.5"/></svg>${esc(t)}</span>`).join(" ")}</div>
            <div class="tiny muted">${esc(c.author)} · ${fmt(c.date)}</div></td>
            <td style="white-space:nowrap"><button class="btn sm" data-show="${esc(c.hash)}">View</button>${admin ? ` <button class="btn sm" data-tagc="${esc(c.hash)}">Tag</button> <button class="btn sm" data-brc="${esc(c.hash)}">Branch</button> <a class="btn sm" href="#/deploy?app=${app.AppId}&ref=${esc(c.hash)}">Deploy</a>` : ""}</td></tr>`).join("")}
        </tbody></table></div></div>
        <div class="card"><h3>Tags</h3><div style="max-height:520px;overflow:auto"><table class="t"><tbody>
          ${info.tags.map((t) => `<tr><td><b>${esc(t.name)}</b><div class="tiny muted">${short(t.commit)} · ${esc(t.tagger || "")} · ${fmt(t.date)}</div><div class="small">${esc(t.subject || "")}</div></td>
            <td style="white-space:nowrap"><button class="btn sm" data-show="${esc(t.name)}">View</button>${admin ? ` <a class="btn sm primary" href="#/deploy?app=${app.AppId}&ref=${encodeURIComponent(t.name)}">Deploy</a> <button class="btn sm danger" data-deltag="${esc(t.name)}">Delete</button>` : ""}</td></tr>`).join("") || `<tr><td class="empty">No tags</td></tr>`}
        </tbody></table></div></div>
      </div>`;

    const showDiff = async (title, url) => {
      const m = openModal({ title, wide: true, body: `<div class="console" style="height:65vh"><span class="spin"></span></div>`, noFooter: true });
      try { const r = await api("GET", url); $(".console", m.el).innerHTML = gitDiffHtml(r.diff); } catch (e) { $(".console", m.el).innerHTML = `<span class="ln error">${esc(e.message)}</span>`; }
    };
    $$("[data-diff]", body).forEach((b) => b.addEventListener("click", () => { const c = info.changes[Number(b.dataset.diff)]; showDiff(`Diff – ${c.path}`, `/api/git/${app.AppId}/diff?serverId=${serverId}&file=${encodeURIComponent(c.path)}`); }));
    $$("[data-show]", body).forEach((b) => b.addEventListener("click", () => showDiff(`Commit ${b.dataset.show}`, `/api/git/${app.AppId}/diff?serverId=${serverId}&ref=${encodeURIComponent(b.dataset.show)}`)));
    $$("[data-co]", body).forEach((b) => b.addEventListener("click", async () => {
      if (await confirmBox("Checkout branch", `Switch the working tree on <b>${esc(info.server.ServerName)}</b> to <b>${esc(b.dataset.co)}</b>?`, "Checkout", false)) act("checkout", { branch: b.dataset.co });
    }));
    $$("[data-merge]", body).forEach((b) => b.addEventListener("click", () => openModal({
      title: `Merge ${b.dataset.merge} into ${info.current}`, body: fields([{ name: "push", label: "Push after merge", type: "checkbox", value: true, full: true }]), submitLabel: "Merge",
      onSubmit: async (v) => jobStarted(await api("POST", `/api/git/${app.AppId}/action`, { serverId, action: "merge", branch: b.dataset.merge, ...v }), "Merge started"),
    })));
    $$("[data-delbr]", body).forEach((b) => b.addEventListener("click", () => openModal({
      title: `Delete branch ${b.dataset.delbr}`, danger: true, submitLabel: "Delete",
      body: fields([{ name: "force", label: "Force (delete even if not merged)", type: "checkbox", full: true }, { name: "push", label: "Also delete on remote (origin)", type: "checkbox", full: true }]),
      onSubmit: async (v) => jobStarted(await api("POST", `/api/git/${app.AppId}/action`, { serverId, action: "delete-branch", branch: b.dataset.delbr, ...v }), "Delete branch started"),
    })));
    $$("[data-deltag]", body).forEach((b) => b.addEventListener("click", () => openModal({
      title: `Delete tag ${b.dataset.deltag}`, danger: true, submitLabel: "Delete",
      body: fields([{ name: "push", label: "Also delete on remote (origin)", type: "checkbox", full: true }]),
      onSubmit: async (v) => jobStarted(await api("POST", `/api/git/${app.AppId}/action`, { serverId, action: "delete-tag", tag: b.dataset.deltag, ...v }), "Delete tag started"),
    })));
    const branchModal = (fromRef) => openModal({
      title: "Create branch", submitLabel: "Create",
      body: fields([{ name: "newBranch", label: "New branch name", required: true, placeholder: "feature/xyz" }, { name: "fromRef", label: "From", value: fromRef || info.current },
        { name: "checkout", label: "Check it out on the server", type: "checkbox", full: true }, { name: "push", label: "Push to origin (set upstream)", type: "checkbox", value: true, full: true }]),
      onSubmit: async (v) => jobStarted(await api("POST", `/api/git/${app.AppId}/action`, { serverId, action: "create-branch", ...v }), "Create branch started"),
    });
    const tagModal = (ref) => releaseModal(app, serverId, ref || info.head, info.tags[0]?.name);
    $("#gNewBr")?.addEventListener("click", () => branchModal());
    $("#gNewTag")?.addEventListener("click", () => tagModal());
    $$("[data-brc]", body).forEach((b) => b.addEventListener("click", () => branchModal(b.dataset.brc)));
    $$("[data-tagc]", body).forEach((b) => b.addEventListener("click", () => tagModal(b.dataset.tagc)));
    $("#gCommit")?.addEventListener("click", async () => {
      const files = $$(".gFile:checked").map((c) => info.changes[Number(c.value)].path);
      if (!files.length) return toast("Select at least one file", "error");
      const all = files.length === info.changes.length;
      try { jobStarted(await api("POST", `/api/git/${app.AppId}/action`, { serverId, action: "commit", message: $("#gMsg").value, files: all ? [] : files, push: $("#gPush").checked }), "Commit started"); } catch (e) { toast(e.message, "error"); }
    });
  }

  function nextVersion(last) {
    const m = String(last || "").match(/^(v?)(\d+)\.(\d+)\.(\d+)$/);
    return m ? `${m[1]}${m[2]}.${m[3]}.${Number(m[4]) + 1}` : "v1.0.0";
  }
  function releaseModal(app, serverId, ref, lastTag) {
    openModal({
      title: "Create release (annotated git tag)", wide: true, submitLabel: "Create release",
      body: fields([
        { name: "tag", label: "Tag / version", required: true, value: nextVersion(lastTag), help: "e.g. v1.4.0 – letters, numbers, . _ - /" },
        { name: "ref", label: "Commit / branch", value: ref || "HEAD" },
        { name: "title", label: "Release title", full: true, placeholder: "Short title" },
        { name: "notes", label: "Release notes", type: "textarea", full: true, placeholder: "What is in this release" },
        { name: "push", label: "Push tag to origin", type: "checkbox", value: true, full: true },
      ]),
      onSubmit: async (v) => jobStarted(await api("POST", `/api/git/${app.AppId}/action`, { serverId, action: "tag", ...v }), "Release tag started"),
    });
  }

  /* ================================================================ app tab: releases & tags */
  async function renderGitReleases(body, app, environments) {
    const rows = await api("GET", `/api/git/${app.AppId}/releases`);
    const srv = environments[0]?.SourceServerId;
    body.innerHTML = `<div class="card"><h3>Releases ${app.canAdmin && srv ? `<button class="btn sm primary" id="relNew">+ New release</button>` : ""}</h3>
      <div class="tablewrap"><table class="t"><thead><tr><th>Release</th><th>Tag</th><th>Commit</th><th>Server</th><th>Created</th><th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr style="${r.IsDeleted ? "opacity:.5" : ""}"><td><b>${esc(r.Title || r.TagName)}</b>${r.IsDeleted ? " " + tag("deleted", "prod") : ""}${r.Notes ? `<div class="small muted" style="white-space:pre-wrap;max-width:520px">${esc(r.Notes)}</div>` : ""}</td>
        <td><code>${esc(r.TagName)}</code> ${r.Pushed ? tag("pushed") : tag("local only")}</td><td>${short(r.CommitHash)}</td><td>${esc(r.ServerName)}</td>
        <td class="small">${esc(r.CreatedName)}<div class="tiny muted">${fmt(r.CreatedAt)}</div></td>
        <td style="white-space:nowrap">${r.JobId ? `<a class="btn sm" href="#/jobs/${r.JobId}">Job</a>` : ""} ${app.canAdmin && !r.IsDeleted ? `<a class="btn sm primary" href="#/deploy?app=${app.AppId}&ref=${encodeURIComponent(r.TagName)}">Deploy</a>` : ""}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">No releases yet. Create one here or from the Git tab (Tag on a commit).</td></tr>`}
      </tbody></table></div></div>`;
    $("#relNew")?.addEventListener("click", () => releaseModal(app, srv, "HEAD", rows.find((r) => !r.IsDeleted)?.TagName));
  }

  /* ================================================================ app tab: config files (.env editor) */
  async function renderConfigTab(body, app, components, environments, targets) {
    if (!app.canAdmin) { body.innerHTML = `<div class="warn-box">Configuration files contain secrets – only admins of this application can view or edit them. Change history is visible in the History tab.</div>`; return; }
    if (!targets.length) { body.innerHTML = `<div class="card empty">Configure a deploy target first (Deploy targets tab).</div>`; return; }
    const label = (t) => { const c = components.find((x) => x.ComponentId === t.ComponentId), e = environments.find((x) => x.EnvId === t.EnvId); return `${c?.ComponentCode} · ${e?.EnvName}${e?.IsProduction ? " (PRODUCTION)" : ""} · ${e?.TargetServerName}`; };
    const sel = qs().get("target") || String(targets[0].TargetId);
    body.innerHTML = `<div class="card"><div class="row"><label class="small muted">Deploy target</label>
      <select id="cfTgt" style="width:auto">${targets.map((t) => `<option value="${t.TargetId}" ${String(t.TargetId) === sel ? "selected" : ""}>${esc(label(t))}</option>`).join("")}</select>
      <span class="spacer"></span><span class="tiny muted">Files come from the component's “Shared files” list and live in &lt;DeployRoot&gt;\\shared on the target server.</span></div></div>
      <div id="cfBody"><div class="empty"><span class="spin"></span></div></div>`;
    $("#cfTgt").addEventListener("change", () => (location.hash = `#/apps/${app.AppId}?tab=config&target=${$("#cfTgt").value}`));
    const tid = Number($("#cfTgt").value);
    const [d, versions] = await Promise.all([api("GET", `/api/config/target/${tid}`), api("GET", `/api/config/target/${tid}/versions`)]);
    let fi = 0;
    const draw = () => {
      const f = d.files[fi];
      const vers = versions.filter((v) => v.FileName === f.name);
      $("#cfBody").innerHTML = `<div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr)">
        <div class="card">
          <div class="tabs" style="margin-bottom:12px">${d.files.map((x, i) => `<a data-fi="${i}" class="${i === fi ? "active" : ""}">${esc(x.name)}${x.exists ? "" : " (new)"}</a>`).join("")}</div>
          <div class="kv small" style="margin-bottom:10px"><div>Server file</div><div class="mono">${esc(d.target.ServerName)}: ${esc(d.target.DeployRoot)}\\shared\\${esc(f.name)}</div>
            <div>Status</div><div>${f.exists ? `${(f.size / 1024).toFixed(1)} KB · modified ${fmt(f.modified)}` : "does not exist yet – saving creates it"}</div></div>
          ${f.changedOnServer ? `<div class="warn-box small" style="margin-bottom:10px">This file was changed directly on the server since the last console version. It will be kept as a version automatically when you save.</div>` : ""}
          ${d.target.IsProduction ? `<div class="warn-box small" style="margin-bottom:10px">PRODUCTION – a change comment is required.</div>` : ""}
          <div class="row" style="margin-bottom:6px"><label class="check small"><input type="checkbox" id="cfMask" /> Mask values (screen sharing)</label></div>
          <textarea id="cfText" spellcheck="false" style="min-height:420px;font-size:12.5px;line-height:1.5">${esc(f.content)}</textarea>
          <pre id="cfMasked" class="console hidden" style="height:auto;min-height:420px"></pre>
          <div class="form-grid" style="margin-top:12px">
            <div class="field full"><label>Change comment${d.target.IsProduction ? " *" : ""}</label><input type="text" id="cfComment" placeholder="e.g. new SMTP host" /></div>
            <div class="field full"><label class="check"><input type="checkbox" id="cfApply" ${d.target.ActiveSlot ? "checked" : "disabled"} /> Apply to live slot now ${d.target.HostingMode === "service" ? "(restart + health check, auto-restore if unhealthy)" : "(IIS picks it up immediately)"}</label>
              <div class="help">Unticked: saved to shared only – used by the next deployment.</div></div>
          </div>
          <div class="row"><button class="btn" id="cfDiff">Preview changes</button><button class="btn ghost" id="cfReset">Discard edits</button><span class="spacer"></span><button class="btn primary" id="cfSave">Save${d.target.ActiveSlot ? " & apply" : ""}</button></div>
        </div>
        <div class="card"><h3>Version history · ${esc(f.name)}</h3>
          <div class="steps">${vers.map((v) => `<div class="step"><div style="flex:1"><div class="small"><b>#${v.VersionId}</b> ${tag(v.Source)} ${v.AppliedLive ? tag("applied live") : ""}</div>
            <div class="tiny muted">${esc(v.CreatedName || v.CreatedBy)} · ${fmt(v.CreatedAt)} · ${(v.SizeBytes / 1024).toFixed(1)} KB</div>${v.Comment ? `<div class="tiny">${esc(v.Comment)}</div>` : ""}</div>
            <div class="row" style="gap:4px"><button class="btn sm" data-vdiff="${v.VersionId}">Diff</button><button class="btn sm" data-vrest="${v.VersionId}">Restore</button></div></div>`).join("") || `<div class="muted small">No versions yet – the first save records the current server file too.</div>`}</div></div></div>`;
      $$("[data-fi]").forEach((a) => a.addEventListener("click", () => { fi = Number(a.dataset.fi); draw(); }));
      const ta = $("#cfText");
      ta.addEventListener("keydown", (e) => { if (e.key === "Tab") { e.preventDefault(); const s = ta.selectionStart; ta.setRangeText("  ", s, ta.selectionEnd, "end"); } });
      $("#cfMask").addEventListener("change", (e) => { ta.classList.toggle("hidden", e.target.checked); $("#cfMasked").classList.toggle("hidden", !e.target.checked); $("#cfMasked").textContent = maskEnv(ta.value); });
      $("#cfReset").addEventListener("click", () => (ta.value = f.content));
      $("#cfDiff").addEventListener("click", () => openModal({ title: `Changes – ${f.name}`, wide: true, noFooter: true, body: `<div class="console" style="height:60vh">${diffHtml(lineDiff(f.content, ta.value))}</div>` }));
      const save = async (force) => {
        try {
          const r = await api("POST", `/api/config/target/${tid}/save`, { fileName: f.name, content: ta.value, comment: $("#cfComment").value, applyNow: $("#cfApply").checked, baseHash: f.hash, force });
          jobStarted(r, `${f.name} saved as version #${r.versionId}`);
        } catch (e) {
          if (/changed on the server/.test(e.message)) { if (await confirmBox("File changed on server", esc(e.message) + "<br/><br/>Overwrite with your version?", "Overwrite")) save(true); }
          else toast(e.message, "error");
        }
      };
      $("#cfSave").addEventListener("click", () => save(false));
      $$("[data-vdiff]").forEach((b) => b.addEventListener("click", async () => {
        const v = await api("GET", `/api/config/version/${b.dataset.vdiff}`);
        openModal({ title: `Version #${v.VersionId} → current server file`, wide: true, noFooter: true, body: `<div class="console" style="height:60vh">${diffHtml(lineDiff(v.content, f.content))}</div>` });
      }));
      $$("[data-vrest]").forEach((b) => b.addEventListener("click", () => openModal({
        title: `Restore version #${b.dataset.vrest}`, submitLabel: "Restore",
        body: fields([{ name: "comment", label: "Comment", full: true }, { name: "applyNow", label: "Apply to live slot now", type: "checkbox", value: !!d.target.ActiveSlot, full: true }]),
        onSubmit: async (v) => jobStarted(await api("POST", `/api/config/version/${b.dataset.vrest}/restore`, v), "Restore started"),
      })));
    };
    draw();
  }

  /* ================================================================ app tabs: logs, deploy logs, history */
  async function renderTargetLogs(body, app, components, environments, targets) {
    if (!targets.length) { body.innerHTML = `<div class="card empty">No deploy targets configured.</div>`; return; }
    const sel = qs().get("target") || String(targets[0].TargetId);
    const label = (t) => { const c = components.find((x) => x.ComponentId === t.ComponentId), e = environments.find((x) => x.EnvId === t.EnvId); return `${c?.ComponentCode} · ${e?.EnvName} · ${e?.TargetServerName}`; };
    body.innerHTML = `<div class="card"><div class="row" style="margin-bottom:12px"><label class="small muted">Component</label>
      <select id="lgTgt" style="width:auto">${targets.map((t) => `<option value="${t.TargetId}" ${String(t.TargetId) === sel ? "selected" : ""}>${esc(label(t))}</option>`).join("")}</select>
      <span class="tiny muted">Add your own log files in the component's “Log files” field.</span></div><div id="lgBox"></div></div>`;
    $("#lgTgt").addEventListener("change", () => (location.hash = `#/apps/${app.AppId}?tab=logs&target=${$("#lgTgt").value}`));
    const tid = $("#lgTgt").value;
    await logViewer($("#lgBox"), { sourcesUrl: `/api/logs/target/${tid}/sources`, readUrl: `/api/logs/target/${tid}/read`, initialSource: qs().get("source") });
  }

  async function renderDeployLogs(body, app) {
    body.innerHTML = `<div class="card"><div class="row" style="margin-bottom:10px"><select id="dlType" style="width:auto"><option value="">All job types</option>${["DEPLOY", "ROLLBACK", "MOVE", "GIT", "CONFIG_APPLY", "CONTROL"].map((t) => `<option>${t}</option>`).join("")}</select><span class="tiny muted">auto-refresh 5s</span></div>
      <div class="tablewrap"><table class="t"><thead><tr><th>#</th><th>Status</th><th>Job</th><th>Route</th><th>Commit</th><th>By</th><th>Duration</th><th></th></tr></thead><tbody id="dlRows"></tbody></table></div></div>`;
    const load = async () => {
      const rows = await api("GET", `/api/jobs?appId=${app.AppId}${$("#dlType").value ? "&type=" + $("#dlType").value : ""}&limit=200`);
      $("#dlRows").innerHTML = rows.map((j) => `<tr><td><a href="#/jobs/${j.JobId}">${j.JobId}</a></td><td>${pill(j.Status)}</td><td>${esc(j.Title)}<div class="tiny muted">${esc(j.JobType)} · ${fmt(j.RequestedAt)}</div>${j.ErrorMessage ? `<div class="tiny" style="color:var(--err)">${esc(j.ErrorMessage)}</div>` : ""}</td>
        <td class="small">${j.SourceServer ? esc(j.SourceServer) + " → " : ""}${esc(j.TargetServer || "")}</td><td>${short(j.CommitHash)}</td><td class="small">${esc(j.RequestedName)}</td><td class="small">${dur(j.StartedAt, j.EndedAt)}</td>
        <td style="white-space:nowrap"><a class="btn sm" href="#/jobs/${j.JobId}">Log</a> <a class="btn sm" href="/api/jobs/${j.JobId}/logs.txt"><svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg></a></td></tr>`).join("") || `<tr><td colspan="8" class="empty">No jobs</td></tr>`;
    };
    $("#dlType").addEventListener("change", load);
    await load();
    every(() => $("#dlRows") && load().catch(() => {}), 5000);
  }

  async function renderHistory(body, app) {
    const rows = await api("GET", `/api/apps/${app.AppId}/history`);
    const summary = (x) => {
      let d = {}; try { d = JSON.parse(x.Details || "{}"); } catch { /* raw */ }
      const bits = [];
      ["file", "comment", "branch", "newBranch", "tag", "action", "server", "kind", "name", "op", "syncMode"].forEach((k) => d[k] && typeof d[k] !== "object" && bits.push(`${k}: ${d[k]}`));
      if (d.message) bits.push(`“${d.message}”`);
      return bits.join(" · ");
    };
    const icon = (a) => (/^DEPLOY/.test(a) ? '<svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15l-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z"/><path d="M5 15c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9A2.2 2.2 0 0 0 5 15z"/></svg>' : /^ROLLBACK/.test(a) ? '<svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/></svg>' : /^GIT/.test(a) ? '<svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10M18 9c0 4.5-6 3.5-11 7.6"/></svg>' : /^CONFIG/.test(a) ? '<svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/></svg>' : /^MOVE/.test(a) ? '<svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 16V4M3 8l4-4 4 4M17 8v12M21 16l-4 4-4-4"/></svg>' : /^SERVICE|CONTROL/.test(a) ? '<svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M18.4 6.6a9 9 0 1 1-12.8 0M12 2v10"/></svg>' : '<svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/></svg>');
    body.innerHTML = `<div class="card"><h3>Everything that happened to ${esc(app.DisplayName)} <span class="tiny muted">${rows.length} entries</span></h3>
      <div class="tablewrap"><table class="t"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th><th>Result</th></tr></thead><tbody>
      ${rows.map((x) => `<tr><td class="small" style="white-space:nowrap">${new Date(x.AuditTime).toLocaleString()}</td><td class="small">${esc(x.UserName || x.UserId || "")}<div class="tiny muted">${esc(x.EmpId || "")}</div></td>
        <td>${icon(x.Action)} <code>${esc(x.Action)}</code></td><td class="small">${x.JobTitle ? esc(x.JobTitle) + "<br/>" : ""}<span class="muted">${esc(summary(x))}</span></td>
        <td>${x.JobStatus ? `<a href="#/jobs/${x.EntityId}">${pill(x.JobStatus)}</a>` : esc(x.Outcome)}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">No history yet</td></tr>`}
      </tbody></table></div></div>`;
  }

  /* ================================================================ monitoring */
  async function viewMonitor(view) {
    setHeader("Monitoring", "Servers, live components and alerts", `<button class="btn primary" id="monRefresh"><svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12A9 9 0 0 1 18.5 5.8L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/></svg>Check now</button>`);
    const d = await api("GET", "/api/monitor");
    const openEv = d.events.filter((e) => !e.ResolvedAt);
    const showAll = qs().get("events") === "all";
    view.innerHTML = `
      <div class="grid g4">
        <div class="card stat" style="--c:var(--err)"><div class="l">Open alerts</div><div class="v">${openEv.length}</div></div>
        <div class="card stat" style="--c:var(--ok)"><div class="l">Components healthy</div><div class="v">${d.components.filter((c) => c.health?.ok).length} / ${d.components.filter((c) => c.ActiveSlot).length}</div></div>
        <div class="card stat"><div class="l">Servers reachable</div><div class="v">${d.servers.filter((s) => s.Reachable).length} / ${d.servers.length}</div></div>
        <div class="card stat" style="--c:var(--info)"><div class="l">PM2 processes online</div><div class="v">${d.servers.reduce((a, s) => a + s.pm2Online, 0)} / ${d.servers.reduce((a, s) => a + s.pm2Total, 0)}</div></div>
      </div>
      <div class="grid g3" style="margin-top:16px">${d.servers.map((s) => {
        const mem = s.os ? Math.round(100 - (s.os.memFreeMB / s.os.memTotalMB) * 100) : null;
        return `<div class="card"><div class="row between"><b>${esc(s.ServerName)}</b>${s.CollectedAt ? (s.Reachable ? pill("Ready") : pill("Failed")) : pill("New")}</div>
          <div class="tiny muted">${esc(s.HostName)} · checked ${ago(s.CollectedAt)}</div>
          ${s.ErrorMessage && !s.Reachable ? `<div class="err-box tiny" style="margin-top:8px">${esc(s.ErrorMessage)}</div>` : ""}
          ${s.cpuLoad != null ? `<div class="small" style="margin-top:8px">CPU ${s.cpuLoad}%</div>${bar(s.cpuLoad, s.cpuLoad > 90)}` : ""}
          ${mem != null ? `<div class="small">Memory ${mem}% of ${(s.os.memTotalMB / 1024).toFixed(1)} GB</div>${bar(mem, mem > 90)}` : ""}
          ${s.disks.map((x) => { const u = Math.round(100 - (x.freeGB / x.totalGB) * 100); return `<div class="small">Disk ${esc(x.name)}: ${x.freeGB} GB free</div>${bar(u, u > 90)}`; }).join("")}
          <div class="row" style="margin-top:8px">${tag(`PM2 ${s.pm2Online}/${s.pm2Total} online`, "")} ${tag(`IIS ${s.sitesStarted}/${s.sitesTotal} started`, "")}</div>
          <div class="row" style="margin-top:8px"><button class="btn sm" data-ref="${s.ServerId}">Check</button><a class="btn sm" href="#/gateway">Gateway</a>${isGA() || state.user.access.globalView ? `<a class="btn sm" href="#/logs?server=${s.ServerId}">Logs</a>` : ""}</div></div>`;
      }).join("") || `<div class="card empty">No Ready servers yet.</div>`}</div>
      <div class="card"><h3>Live components</h3><div class="tablewrap"><table class="t"><thead><tr><th>Application</th><th>Component</th><th>Server</th><th>Slot</th><th>Health</th><th>Process</th><th></th></tr></thead><tbody>
        ${d.components.map((c) => `<tr><td><a href="#/apps/${c.AppId}"><b>${esc(c.DisplayName)}</b></a> <span class="tiny muted">${esc(c.EnvName)}</span> ${c.IsProduction ? tag("PROD", "prod") : ""}</td>
          <td>${esc(c.ComponentCode)} ${tag(c.Runtime)}</td><td>${esc(c.ServerName)}</td><td>${slot(c.ActiveSlot)}${c.port ? ` <span class="tiny muted">:${c.port}</span>` : ""}</td>
          <td>${!c.ActiveSlot ? `<span class="muted small">not deployed</span>` : c.health ? (c.health.ok ? pill("Succeeded").replace(">Succeeded<", `>UP ${c.health.code || ""} ${c.health.ms ? c.health.ms + "ms" : ""}<`) : pill("Failed").replace(">Failed<", `>DOWN<`) + `<div class="tiny" style="color:var(--err)">${esc(c.health.error || "HTTP " + c.health.code)}</div>`) : `<span class="muted small">not checked yet</span>`}</td>
          <td class="small">${c.process ? `${esc(c.process.name)}<div class="tiny muted">${esc(c.process.status)}${c.process.cpu != null ? ` · ${c.process.cpu}% cpu · ${c.process.memMB} MB · ${c.process.restarts} restarts` : ""}</div>` : "IIS"}</td>
          <td><a class="btn sm" href="#/apps/${c.AppId}?tab=logs&target=${c.TargetId}">Logs</a></td></tr>`).join("") || `<tr><td colspan="7" class="empty">No components</td></tr>`}
      </tbody></table></div></div>
      <div class="card"><h3>Alerts & events <span class="row"><a class="btn sm ${showAll ? "" : "primary"}" href="#/monitor">Open (${openEv.length})</a><a class="btn sm ${showAll ? "primary" : ""}" href="#/monitor?events=all">All recent</a></span></h3>
        <table class="t"><thead><tr><th>Time</th><th>Severity</th><th>Event</th><th>Server / app</th><th>Status</th><th></th></tr></thead><tbody>
        ${(showAll ? d.events : openEv).map((e) => `<tr><td class="small" style="white-space:nowrap">${fmt(e.EventTime)}</td><td>${sev(e.Severity)}</td><td><code>${esc(e.Kind)}</code><div class="small">${esc(e.Message)}</div></td>
          <td class="small">${esc(e.ServerName || "")}${e.DisplayName ? " · " + esc(e.DisplayName) : ""}</td>
          <td class="small">${e.ResolvedAt ? `resolved ${fmt(e.ResolvedAt)}` : "<b style='color:var(--err)'>open</b>"}${e.AckBy ? `<div class="tiny muted">ack ${esc(e.AckBy)}</div>` : ""}</td>
          <td>${!e.ResolvedAt && !e.AckBy && (isGA() || (e.AppCode && canAdmin(e.AppCode))) ? `<button class="btn sm" data-ack="${e.EventId}">Acknowledge</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">No ${showAll ? "" : "open "}events</td></tr>`}
        </tbody></table></div>`;
    const refresh = async (serverId, btn) => {
      btn.disabled = true; btn.innerHTML = `<span class="spin"></span> Checking…`;
      try { const r = await api("POST", "/api/monitor/refresh", serverId ? { serverId } : {}); r.filter((x) => x.error).forEach((x) => toast(`${x.ServerName}: ${x.error}`, "error")); route(); } catch (e) { toast(e.message, "error"); btn.disabled = false; }
    };
    $("#monRefresh").addEventListener("click", (e) => refresh(null, e.currentTarget));
    $$("[data-ref]", view).forEach((b) => b.addEventListener("click", () => refresh(Number(b.dataset.ref), b)));
    $$("[data-ack]", view).forEach((b) => b.addEventListener("click", async () => { await api("POST", `/api/monitor/events/${b.dataset.ack}/ack`); route(); }));
    every(() => location.hash.startsWith("#/monitor") && !$(".modal-bg") && route(), 60000);
  }

  /* ================================================================ gateway */
  async function viewGateway(view) {
    setHeader("Gateway", "IIS sites, rewrite rules, ARR farms and processes – how traffic reaches each app", `<button class="btn" id="gwRefresh"><svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12A9 9 0 0 1 18.5 5.8L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/></svg>Refresh status</button>`);
    const servers = await api("GET", "/api/gateway");
    const ctl = (s, kind, name, t, ops) => (isGA() || t?.canAdmin) ? ops.map((op) => `<button class="btn sm ${op === "stop" ? "danger" : ""}" data-ctl='${esc(JSON.stringify({ serverId: s.ServerId, kind, name, op, prod: false }))}'>${op}</button>`).join(" ") : "";
    const owner = (t) => (t ? `<a href="#/apps/${t.AppId}">${esc(t.App)}</a> <span class="tiny muted">${esc(t.Component)} · ${esc(t.Env)}</span>` : `<span class="muted tiny">not managed</span>`);
    view.innerHTML = servers.map((s) => {
      const flows = [];
      s.sites.forEach((site) => site.rules.forEach((r) => {
        const farm = s.farms.find((f) => r.url && r.url.toLowerCase().includes(`//${String(f.name).toLowerCase()}/`));
        const port = farm?.servers?.[0]?.httpPort;
        const proc = farm?.target ? s.processes.find((p) => p.target?.TargetId === farm.target.TargetId && p.target.live) : null;
        if (r.type === "Rewrite" || farm) flows.push(`<div class="flow small"><b>${esc(site.name)}</b><span class="arrow">─</span><code>${esc(r.match || "")}</code><span class="arrow">──▶</span><code>${esc(r.url || "")}</code>${farm ? `<span class="arrow">──▶</span>farm <b>${esc(farm.name)}</b><span class="arrow">──▶</span>127.0.0.1:${port}${proc ? `<span class="arrow">──▶</span>${esc(proc.name)} ${slot(proc.target.slot)}` : ""}` : ""}</div>`);
      }));
      return `<div class="card"><h3><span>${esc(s.ServerName)} <span class="tiny muted">${esc(s.HostName)} · status ${ago(s.CollectedAt)}</span></span>${s.CollectedAt ? (s.Reachable ? pill("Ready") : pill("Failed")) : `<span class="tiny muted">no status yet – click Refresh</span>`}</h3>
        ${flows.length ? `<div class="info-box" style="margin-bottom:14px"><div class="small muted" style="margin-bottom:6px">Traffic routes</div>${flows.join("")}</div>` : ""}
        <h3 class="small">IIS sites</h3><div class="tablewrap"><table class="t"><thead><tr><th>Site</th><th>State</th><th>Bindings</th><th>Physical path</th><th>App pool</th><th>Owner</th><th></th></tr></thead><tbody>
          ${s.sites.map((x) => `<tr><td><b>${esc(x.name)}</b></td><td>${pill(x.state === "Started" ? "Active" : "Failed").replace(/>(Active|Failed)</, `>${esc(x.state)}<`)}</td>
            <td class="small mono">${x.bindings.map((b) => `${esc(b.protocol)} ${esc(b.info)}${b.cert ? " 🔒" : ""}`).join("<br/>")}</td><td class="tiny mono">${esc(x.physicalPath || "")}</td><td class="small">${esc(x.appPool || "")}</td>
            <td class="small">${owner(x.target)}${x.target?.ActiveSlot ? " " + slot(x.target.ActiveSlot) : ""}</td><td style="white-space:nowrap">${ctl(s, "site", x.name, x.target, ["start", "stop", "restart"])}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">No sites</td></tr>`}
        </tbody></table></div>
        <div class="grid g2" style="margin-top:12px">
          <div><h3 class="small">ARR web farms</h3><table class="t"><tbody>${s.farms.map((f) => `<tr><td><b>${esc(f.name)}</b><div class="tiny muted">${f.servers.map((x) => `${esc(x.address)}:${x.httpPort}`).join(", ")}</div></td><td class="small">${owner(f.target)}${f.target?.ActiveSlot ? " " + slot(f.target.ActiveSlot) : ""}</td></tr>`).join("") || `<tr><td class="empty">No farms</td></tr>`}</tbody></table></div>
          <div><h3 class="small">Application pools</h3><table class="t"><tbody>${s.appPools.map((p) => `<tr><td>${esc(p.name)}<div class="tiny muted">${esc(p.runtime || "no managed code")} · ${esc(p.identity)}</div></td><td>${esc(p.state)}</td><td style="white-space:nowrap">${isGA() ? ctl(s, "apppool", p.name, null, ["recycle", "start", "stop"]) : ""}</td></tr>`).join("") || `<tr><td class="empty">No pools</td></tr>`}</tbody></table></div>
        </div>
        <h3 class="small" style="margin-top:12px">PM2 processes</h3><div class="tablewrap"><table class="t"><thead><tr><th>Process</th><th>Status</th><th>CPU / memory</th><th>Restarts</th><th>Started</th><th>Owner</th><th></th></tr></thead><tbody>
          ${s.processes.map((p) => `<tr><td><b>${esc(p.name)}</b><div class="tiny muted mono">${esc(p.cwd || "")}</div></td><td>${pill(p.status === "online" ? "Active" : "Failed").replace(/>(Active|Failed)</, `>${esc(p.status)}<`)}</td>
            <td class="small">${p.cpu ?? 0}% · ${p.memMB ?? 0} MB</td><td>${p.restarts ?? 0}</td><td class="small">${fmt(p.startedAt)}</td>
            <td class="small">${owner(p.target)}${p.target?.slot ? ` ${slot(p.target.slot)}${p.target.live ? " <b>LIVE</b>" : ""}` : ""}</td>
            <td style="white-space:nowrap">${ctl(s, "pm2", p.name, p.target, p.status === "online" ? ["restart", "stop"] : ["start"])} ${isGA() || state.user.access.globalView ? `<a class="btn sm" href="#/logs?server=${s.ServerId}&source=${encodeURIComponent("pm2:" + p.name + ":out")}">Logs</a>` : p.target ? `<a class="btn sm" href="#/apps/${p.target.AppId}?tab=logs&target=${p.target.TargetId}">Logs</a>` : ""}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">No PM2 processes</td></tr>`}
        </tbody></table></div>
        ${s.globalRules.length ? `<h3 class="small" style="margin-top:12px">Global rewrite rules</h3><table class="t small"><tbody>${s.globalRules.map((r) => `<tr><td>${esc(r.name)}</td><td><code>${esc(r.match || "")}</code></td><td><code>${esc(r.url || "")}</code></td></tr>`).join("")}</tbody></table>` : ""}
      </div>`;
    }).join("") || `<div class="card empty">No servers.</div>`;
    $("#gwRefresh").addEventListener("click", async (e) => { e.currentTarget.disabled = true; e.currentTarget.innerHTML = `<span class="spin"></span> Refreshing…`; try { await api("POST", "/api/monitor/refresh", {}); } catch (x) { toast(x.message, "error"); } route(); });
    $$("[data-ctl]", view).forEach((b) => b.addEventListener("click", async () => {
      const p = JSON.parse(b.dataset.ctl);
      const stop = p.op === "stop";
      openModal({
        title: `${p.op} ${p.kind} ${p.name}`, danger: stop, submitLabel: p.op,
        body: `<p>${stop ? "This interrupts traffic served by this resource." : "The resource is restarted; services are health-checked afterwards."}</p>${stop ? fields([{ name: "confirm", label: `Type ${p.name} to confirm (required for production)`, full: true }]) : ""}`,
        onSubmit: async (v) => jobStarted(await api("POST", "/api/control", { ...p, confirm: v.confirm }), `${p.op} started`),
      });
    }));
  }

  /* ================================================================ server logs */
  async function viewServerLogs(view) {
    setHeader("Server logs", "PM2, IIS and agent logs of every server (read over the admin share)");
    if (!(isGA() || state.user.access.globalView)) { view.innerHTML = `<div class="warn-box">Server logs need Deployment:all access. Use the Logs tab of an application.</div>`; return; }
    await loadServers();
    const sel = qs().get("server") || String(state.servers.find((s) => s.IsActive)?.ServerId || "");
    view.innerHTML = `<div class="card"><div class="row" style="margin-bottom:12px"><label class="small muted">Server</label>
      <select id="slSrv" style="width:auto">${state.servers.filter((s) => s.IsActive).map((s) => `<option value="${s.ServerId}" ${String(s.ServerId) === sel ? "selected" : ""}>${esc(s.ServerName)}</option>`).join("")}</select></div><div id="slBox"></div></div>`;
    $("#slSrv").addEventListener("change", () => (location.hash = `#/logs?server=${$("#slSrv").value}`));
    if (sel) await logViewer($("#slBox"), { sourcesUrl: `/api/logs/server/${sel}/sources`, readUrl: `/api/logs/server/${sel}/read`, initialSource: qs().get("source") });
  }

  /* ================================================================ boot */
  (async () => {
    try { const r = await api("GET", "/api/auth/me"); startApp(r.user); } catch { showLogin(); }
  })();
})();
