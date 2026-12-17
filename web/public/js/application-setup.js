/* Deploy Console v2.2 UI additions (loaded after app.js, no build step) */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let me = null;

  async function api(method, url, body) {

    if (
      window.location.pathname.startsWith("/deployconsole/") &&
      url.startsWith("/api/")
    ) {
      url = "/deployconsole" + url;
    }

    const res = await fetch(url, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
    return data;
  }
  const getMe = async () => (me ||= (await api("GET", "/api/auth/me")).user);
  function toast(msg, kind = "") {
    const box = $("#toasts"); if (!box) return alert(msg);
    const el = document.createElement("div"); el.className = `toast ${kind}`; el.textContent = msg; box.appendChild(el);
    setTimeout(() => el.remove(), kind === "error" ? 8000 : 4500);
  }
  function modal(title, bodyHtml, { wide = true, footer = "" } = {}) {
    const bg = document.createElement("div");
    bg.className = "modal-bg";
    bg.innerHTML = `<div class="modal ${wide ? "wide" : ""}" style="${wide ? "width:1080px" : ""}"><header><h3>${esc(title)}</h3><button type="button" class="x" data-x>&times;</button></header>
      <div class="body">${bodyHtml}</div>${footer ? `<footer>${footer}</footer>` : ""}</div>`;
    $("#modalRoot").appendChild(bg);
    const close = () => bg.remove();
    $$("[data-x]", bg).forEach((b) => b.addEventListener("click", close));
    return { el: bg, close };
  }
  const STATUS = { ok: ["✔", "var(--ok)"], warn: ["⚠", "var(--warn)"], fail: ["✖", "var(--err)"] };

  /* ================================================================ preflight result */
  function preflightHtml(r) {
    const part = (p) => `<div class="card" style="margin:0"><h3><span>${p.role === "source" ? "Source (code is here)" : "Target (code goes here)"} · ${esc(p.server)}</span>
        ${p.reachable ? "" : `<span class="pill s-Failed">unreachable</span>`}</h3>
      <table class="t"><tbody>${p.results.map((x) => `<tr><td style="width:26px;color:${STATUS[x.status]?.[1]};font-weight:700">${STATUS[x.status]?.[0] || "?"}</td>
        <td><b>${esc(x.group)}</b> · ${esc(x.name)}<div class="small muted">${esc(x.detail || "")}</div>${x.fix && x.status !== "ok" ? `<div class="tiny" style="color:var(--warn)">Fix: ${esc(x.fix)}</div>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
    const s = r.summary;
    return `<div class="${r.ready ? "info-box" : "warn-box"}" style="margin-bottom:12px"><b>${r.ready ? "Ready to deploy" : "Not ready yet"}</b> – ${s.ok} ok, ${s.warn} warnings, ${s.fail} problems.
      ${r.ready ? "" : " Each problem shows what to do. Everything that passed is ready; fix only the red items."}</div>
      <div class="grid g2">${part(r.source)}${part(r.target)}</div>`;
  }
  async function showPreflight(body) {
    const m = modal("Server readiness check", `<div class="empty"><span class="spin"></span> Checking both servers (read-only)…</div>`);
    try { $(".body", m.el).innerHTML = preflightHtml(await api("POST", "/api/v22/preflight", body)); }
    catch (e) { $(".body", m.el).innerHTML = `<div class="err-box">${esc(e.message)}</div>`; }
  }

  /* ================================================================ add-application wizard */
  const COMP_DEFAULTS = {
    backend: { ComponentCode: "backend", Kind: "backend", Runtime: "node", HostingMode: "service", SourceSubdir: "backend", EntryPoint: "src/server.js",
      StartArgs: "", BuildCommand: "", BuildOutputDir: "", InstallCommand: "", HealthPath: "/api/health", HealthTimeoutSec: 90, SharedFiles: ".env", LogPaths: "logs", ExcludeList: "logs;uploads" },
    frontend: { ComponentCode: "frontend", Kind: "frontend", Runtime: "node", HostingMode: "iis-static", SourceSubdir: "frontend", BuildCommand: "npm ci && npm run build",
      BuildOutputDir: "dist", SharedFiles: "web.config", HealthPath: "/", HealthTimeoutSec: 60 },
  };
  const ENVS = [{ key: "production", label: "Production", prod: true, on: true }, { key: "staging", label: "Staging", prod: false, on: false }];

  const inp = (name, label, value = "", opts = {}) => `<div class="field ${opts.full ? "full" : ""}" ${opts.show ? `data-show="${opts.show}"` : ""}><label>${esc(label)}${opts.req ? " *" : ""}</label>
    ${opts.select ? `<select name="${name}">${opts.select.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`
      : `<input type="${opts.type || "text"}" name="${name}" value="${esc(value)}" placeholder="${esc(opts.ph || "")}" ${opts.auto ? `data-auto="${opts.auto}"` : ""}/>`}
    ${opts.help ? `<div class="help">${opts.help}</div>` : ""}</div>`;
  const chk = (name, label, on) => `<label class="check"><input type="checkbox" name="${name}" ${on ? "checked" : ""}/> ${label}</label>`;
  const section = (n, title, inner, sub = "") => `<div class="card" style="margin-bottom:14px"><h3><span><span class="pill nodot" style="margin-right:8px">${n}</span>${esc(title)}</span><span class="tiny muted">${sub}</span></h3>${inner}</div>`;

  async function openWizard() {
    const servers = (await api("GET", "/api/servers")).filter((s) => s.IsActive);
    if (!servers.length) return toast("Add a server first (Servers → Add server)", "error");
    const srvOpts = servers.map((s) => [s.ServerId, `${s.ServerName} (${s.HostName})${s.Status === "Ready" ? "" : " · " + s.Status}`]);
    const sourceHost = servers.find((s) => /console-host/i.test(s.ServerName)) || servers[0];
    const productionHost = servers.find((s) => /web-host|prod/i.test(s.ServerName)) || servers[0];

    const compBlock = (k) => {
      const d = COMP_DEFAULTS[k];
      const p = `comp.${k}.`;
      return `<div class="card" style="background:var(--bg2);margin:0" data-comp="${k}">
        <div class="row between">${chk(`${p}enabled`, `<b>${k === "backend" ? "Backend (API service)" : "Frontend (built web app on IIS)"}</b>`, true)}</div>
        <div class="form-grid" data-body style="margin-top:8px">
          ${inp(p + "SourceSubdir", "Folder inside repo", d.SourceSubdir, { help: "e.g. sample-backend · use . for repo root" })}
          ${inp(p + "Runtime", "Runtime", d.Runtime, { select: [["node", "Node.js"], ["python", "Python"]] })}
          ${k === "backend" ? `
            ${inp(p + "EntryPoint", "Entry file", d.EntryPoint, { help: "Node: src/server.js · Python: app.py (or empty + start args)" })}
            ${inp(p + "StartArgs", "Start arguments", "", { ph: "-m uvicorn main:app --host 127.0.0.1 --port {port}", help: "{port} is replaced; PORT env var is always set" })}
            ${inp(p + "HealthPath", "Health check path", d.HealthPath, { help: "Must answer without login (any HTTP < 500)" })}
            ${inp(p + "HealthTimeoutSec", "Health timeout (s)", d.HealthTimeoutSec, { type: "number" })}
            ${inp(p + "InstallCommand", "Install command on target", "", { ph: "default: npm ci --omit=dev · python: pip install -r requirements.txt" })}
            ${inp(p + "BuildCommand", "Build command on source", "", { ph: "empty = nothing to build" })}
            ${inp(p + "SharedFiles", "Config files kept across releases", d.SharedFiles, { help: "Edited in the Config (.env) tab" })}
            ${inp(p + "LogPaths", "Log files / folders", d.LogPaths)}
            ${inp(p + "ExcludeList", "Do not ship", d.ExcludeList)}` : `
            ${inp(p + "StaticMode", "Frontend type", "build", { select: [["build", "Build from source"], ["prebuilt", "Prebuilt static (no build)"]] })}
            ${inp(p + "BuildCommand", "Build command on source", d.BuildCommand)}
            ${inp(p + "BuildOutputDir", "Build output folder", d.BuildOutputDir, { select: [["dist", "dist (Vite)"], ["build", "build (CRA)"], ["out", "out"], ["public", "public"], [".", ". (component folder itself)"]] })}
            ${inp(p + "SharedFiles", "Config files kept across releases", d.SharedFiles, { help: "web.config with SPA / API rewrite rules" })}`}
        </div></div>`;
    };

    const envBlock = (e) => {
      const p = `env.${e.key}.`;
      return `<div class="card" style="background:var(--bg2);margin:0 0 12px" data-env="${e.key}">
        <div class="row between">${chk(`${p}enabled`, `<b>${e.label}</b>`, e.on)}<span class="row">
          <button type="button" class="btn sm" data-ports="${e.key}">Suggest free ports</button>
          <button type="button" class="btn sm primary" data-check="${e.key}">Check servers</button></span></div>
        <div data-body style="margin-top:8px">
          <div class="form-grid">
            ${inp(p + "TargetServerId", "Deploy to server", (e.prod ? productionHost : sourceHost).ServerId, { select: srvOpts, help: "Where this environment runs" })}
            ${inp(p + "Branch", "Release branch", e.prod ? "main" : "develop")}
          </div>
          <div data-for="backend"><div class="small muted" style="margin:6px 0">Backend · zero-downtime gateway</div><div class="form-grid">
            ${inp(p + "backend.GatewayPort", "Gateway port (public API)", "", { type: "number", help: "Clients / IIS always call this port" })}
            ${inp(p + "backend.Workers", "Workers per slot", 2, { type: "number", help: "PM2 cluster workers (Node). ~200 MB each; both slots run during a switch" })}
            ${inp(p + "backend.BluePort", "Blue port", "", { type: "number" })}
            ${inp(p + "backend.GreenPort", "Green port", "", { type: "number" })}
            ${inp(p + "backend.DrainSeconds", "Keep old version running after switch (s)", 60, { type: "number", help: "In-flight requests finish on the old version" })}
            ${inp(p + "backend.GatewayBind", "Gateway listens on", "127.0.0.1", { select: [["127.0.0.1", "This server only (IIS in front) – recommended"], ["0.0.0.0", "All network interfaces"]] })}
            ${inp(p + "backend.Protocol", "Backend protocol", "http", { select: [["http", "HTTP"], ["https", "HTTPS (gateway serves it with your certificate)"]], help: "Needs Traffic switch = Gateway" })}
            ${inp(p + "backend.CertFile", "Certificate file (fullchain.pem) on the target server", "", { ph: "D:\\DeployAgent\\certs\\fullchain.pem", show: "cert" })}
            ${inp(p + "backend.KeyFile", "Key file (.key) on the target server", "", { ph: "D:\\DeployAgent\\certs\\privkey.key", show: "cert" })}
            ${inp(p + "backend.SwitchMode", "Traffic switch", "gateway", { select: [["gateway", "Gateway (zero downtime, recommended)"], ["arr-farm", "IIS ARR web farm"], ["none", "None"]] })}
            ${inp(p + "backend.DeployRoot", "Deploy folder", "", { auto: `D:\\Apps\\{code}-${e.key}-backend` })}
            ${inp(p + "backend.EnvVarsJson", "Extra environment variables (JSON)", "", { ph: '{"NODE_ENV":"production"}', full: true })}
          </div></div>
          <div data-for="frontend"><div class="small muted" style="margin:6px 0">Frontend · IIS blue/green</div><div class="form-grid">
            ${inp(p + "frontend.IisSiteName", "IIS site", "Default Web Site")}
            ${inp(p + "frontend.UrlPath", "URL path", "", { auto: e.prod ? "/{code}" : "/{code}-staging", help: "Users open https://host<b>/path</b>/ – created as an IIS application" })}
            ${inp(p + "frontend.DeployRoot", "Deploy folder", "", { auto: `D:\\Sites\\{code}-${e.key}-frontend` })}
            ${inp(p + "frontend.AppPoolName", "App pool (optional)", "", { ph: "created if missing" })}
            ${inp(p + "frontend.SiteBindings", "Bindings (only to create a new site)", "", { ph: "https/*:443:host", full: true })}
          </div></div>
        </div></div>`;
    };

    const html = `<form id="wz" autocomplete="off" novalidate>
      <div class="err-box hidden" id="wzErr"></div>
      ${section(1, "Application", `<div class="form-grid">
        ${inp("app.AppCode", "Application ID", "", { req: true, ph: "travel-portal", help: "Lower case, numbers, - . _ · used in Deployment:&lt;id&gt; access rows" })}
        ${inp("app.DisplayName", "Display name", "", { req: true, ph: "Travel Portal" })}
        ${inp("app.Description", "Description", "", { full: true })}</div>`)}
      ${section(2, "Where the code is", `<div class="form-grid">
        ${inp("sourceServerId", "Source server (code lives / is built here)", sourceHost.ServerId, { select: srvOpts })}
        ${inp("app.RepoFolder", "Repository folder", "", { req: true, auto: "{code}", help: "Full path where the code is (e.g. D:\\Applications\\SampleApp\\SampleApp_Prod) – or just a folder name under the server's git root" })}
        ${inp("app.RepoUrl", "Git remote URL (optional)", "", { help: "Used to clone if the folder is missing and to push tags" })}
        ${inp("app.RemoteName", "Git remote name", "origin")}
        </div>
        <div class="row"><button type="button" class="btn sm" id="wzRepo">Check repository</button><span class="small muted" id="wzRepoOut"></span></div>
        <div class="card" style="background:var(--bg2);margin:10px 0 0"><div class="form-grid">
          <div class="field full">${chk("git.init", "<b>Set up git if missing</b> – git init (or clone), .gitignore, first commit, remote, push", false)}</div>
          ${inp("git.tag", "First release tag", "v1.0.0")}
          ${inp("git.tagTitle", "Release title", "Initial release")}
          <div class="field">${chk("git.push", "Push branch and tag to the remote", true)}</div>
          <div class="field"><label class="small muted">.gitignore presets</label><div class="row">${chk("git.preset.node", "Node", true)}${chk("git.preset.python", "Python", false)}</div></div>
        </div></div>`, "Folder, remote and git setup")}
      ${section(3, "What to deploy", `<div class="grid g2">${compBlock("backend")}${compBlock("frontend")}</div>`, "Untick what this app does not have")}
      ${section(4, "Where it runs", ENVS.map(envBlock).join(""), "Each environment = target server + ports + IIS path")}
      ${section(5, "Zero-downtime flow", `<div class="small muted">Backend: new version starts on the idle blue/green port → health check → gateway sends <b>new</b> requests to it →
        old version keeps running for the drain time so requests already in progress finish → old version stopped (kept for instant rollback).
        Frontend: files copied to the idle folder → IIS path switched in one step. If anything fails before the switch, the live version is untouched.</div>`)}
    </form>`;
    const m = modal("Add application", html, { footer: `<button type="button" class="btn ghost" data-x>Cancel</button><button type="button" class="btn primary" id="wzSave">Create application</button>` });
    $$("[data-x]", m.el).forEach((b) => b.addEventListener("click", m.close));
    const form = $("#wz", m.el);
    const val = (n) => { const el = form.elements.namedItem(n); return !el ? "" : el.type === "checkbox" ? el.checked : el.value.trim(); };
    const num = (n) => { const v = val(n); return v === "" ? null : Number(v); };

    // auto-fill dependent fields until the user edits them
    $$("[data-auto]", form).forEach((el) => el.addEventListener("input", () => (el.dataset.touched = "1")));
    const autoFill = () => {
      const code = val("app.AppCode").toLowerCase();
      $$("[data-auto]", form).forEach((el) => { if (!el.dataset.touched) el.value = code ? el.dataset.auto.replace(/\{code\}/g, code) : ""; });
    };
    form.elements.namedItem("app.AppCode").addEventListener("input", autoFill);
    // enable/disable blocks
    const refresh = () => {
      for (const k of ["backend", "frontend"]) {
        const on = val(`comp.${k}.enabled`);
        $(`[data-comp="${k}"] [data-body]`, form).style.opacity = on ? 1 : 0.35;
        $$(`[data-for="${k}"]`, form).forEach((d) => d.classList.toggle("hidden", !on));
      }
      for (const e of ENVS) $(`[data-env="${e.key}"] [data-body]`, form).classList.toggle("hidden", !val(`env.${e.key}.enabled`));
    };
    const certToggle = () => {
  for (const e of ENVS) {
    const on = val(`env.${e.key}.backend.Protocol`) === "https";
    $$(`[data-env="${e.key}"] [data-show="cert"]`, form).forEach((d) => d.classList.toggle("hidden", !on));
  }
};
form.addEventListener("change", () => { refresh(); certToggle(); }); refresh(); certToggle();

    // v2.13: keep the existing built-frontend form, but offer a safe prebuilt mode.
      const modeEl = form.elements.namedItem("comp.frontend.StaticMode");
      const buildEl = form.elements.namedItem("comp.frontend.BuildCommand");
      const outputEl = form.elements.namedItem("comp.frontend.BuildOutputDir");
      const updateStaticMode = () => {
        const prebuilt = modeEl?.value === "prebuilt";
        if (buildEl) {
          if (prebuilt && !buildEl.dataset.v213saved) buildEl.dataset.v213saved = buildEl.value;
          if (prebuilt) buildEl.value = "";
          else if (buildEl.dataset.v213saved !== undefined) { buildEl.value = buildEl.dataset.v213saved; delete buildEl.dataset.v213saved; }
          buildEl.disabled = prebuilt;
        }
        if (outputEl) {
          if (prebuilt && !outputEl.dataset.v213saved) outputEl.dataset.v213saved = outputEl.value;
          if (prebuilt) outputEl.value = ".";
          else if (outputEl.dataset.v213saved !== undefined) { outputEl.value = outputEl.dataset.v213saved; delete outputEl.dataset.v213saved; }
          outputEl.disabled = prebuilt;
        }
      };
      modeEl?.addEventListener("change", updateStaticMode);
      updateStaticMode();
      const collect = () => {
      const code = val("app.AppCode").toLowerCase();
      const components = [];
      for (const k of ["backend", "frontend"]) {
        if (!val(`comp.${k}.enabled`)) continue;
        const d = COMP_DEFAULTS[k], p = `comp.${k}.`;
        const c = { ComponentCode: d.ComponentCode, Kind: d.Kind, HostingMode: d.HostingMode, Runtime: val(p + "Runtime"), SourceSubdir: val(p + "SourceSubdir") || ".",
          BuildCommand: val(p + "BuildCommand"), SharedFiles: val(p + "SharedFiles"), HealthPath: d.HealthPath, HealthTimeoutSec: d.HealthTimeoutSec };
        if (k === "backend") Object.assign(c, { EntryPoint: val(p + "EntryPoint"), StartArgs: val(p + "StartArgs"), HealthPath: val(p + "HealthPath") || "/",
          HealthTimeoutSec: num(p + "HealthTimeoutSec") || 90, InstallCommand: val(p + "InstallCommand"), LogPaths: val(p + "LogPaths"), ExcludeList: val(p + "ExcludeList") });
        else {
          const prebuilt = val(p + "StaticMode") === "prebuilt";
          c.BuildCommand = prebuilt ? "" : c.BuildCommand;
          c.BuildOutputDir = prebuilt ? "." : val(p + "BuildOutputDir");
        }
        components.push(c);
      }
      const environments = [];
      for (const e of ENVS) {
        if (!val(`env.${e.key}.enabled`)) continue;
        const p = `env.${e.key}.`;
        const targets = {};
        if (val("comp.backend.enabled")) targets.backend = { DeployRoot: val(p + "backend.DeployRoot"), GatewayPort: num(p + "backend.GatewayPort"), BluePort: num(p + "backend.BluePort"),
          GreenPort: num(p + "backend.GreenPort"), Workers: num(p + "backend.Workers"), DrainSeconds: num(p + "backend.DrainSeconds"), GatewayBind: val(p + "backend.GatewayBind"),
          SwitchMode: val(p + "backend.SwitchMode"), Protocol: val(p + "backend.Protocol") || "http", CertFile: val(p + "backend.CertFile") || null, KeyFile: val(p + "backend.KeyFile") || null, EnvVarsJson: val(p + "backend.EnvVarsJson") || null };
        if (val("comp.frontend.enabled")) targets.frontend = { DeployRoot: val(p + "frontend.DeployRoot"), IisSiteName: val(p + "frontend.IisSiteName"),
          UrlPath: val(p + "frontend.UrlPath"), AppPoolName: val(p + "frontend.AppPoolName"), SiteBindings: val(p + "frontend.SiteBindings") };
        environments.push({ key: e.key, EnvName: e.key, Branch: val(p + "Branch"), TargetServerId: Number(val(p + "TargetServerId")), IsProduction: e.prod, targets });
      }
      const presets = ["node", "python"].filter((x) => val(`git.preset.${x}`));
      return {
        app: { AppCode: code, DisplayName: val("app.DisplayName"), Description: val("app.Description"), RepoFolder: val("app.RepoFolder"), RepoUrl: val("app.RepoUrl"), RemoteName: val("app.RemoteName") || "origin" },
        sourceServerId: Number(val("sourceServerId")), components, environments,
        git: { init: val("git.init"), tag: val("git.tag"), tagTitle: val("git.tagTitle"), push: val("git.push"), presets },
      };
    };

    $("#wzRepo", m.el).addEventListener("click", async () => {
      const out = $("#wzRepoOut", m.el); out.innerHTML = `<span class="spin"></span> checking…`;
      try {
        const r = await api("POST", "/api/v22/repo-check", { serverId: Number(val("sourceServerId")), repoFolder: val("app.RepoFolder") });
        if (!r.exists) { out.innerHTML = `<span style="color:var(--warn)">Folder ${esc(r.path)} does not exist on ${esc(r.server)}${val("app.RepoUrl") ? " – it will be cloned" : " – create it / move code first, or set a remote URL"}.</span>`; form.elements.namedItem("git.init").checked = !!val("app.RepoUrl"); }
        else if (!r.isGit) { out.innerHTML = `<span style="color:var(--warn)">${esc(r.path)} exists but has <b>no git</b> – “Set up git” is ticked for you.</span>`; form.elements.namedItem("git.init").checked = true; }
        else { out.innerHTML = `<span style="color:var(--ok)">Git repo ✔ branch <b>${esc(r.branch)}</b>, ${r.commits} commits${r.tags?.length ? ", latest tag " + esc(r.tags[0]) : ""}${r.remotes?.length ? "" : " · no remote"}</span>`; form.elements.namedItem("git.init").checked = false; }
      } catch (e) { out.innerHTML = `<span style="color:var(--err)">${esc(e.message)}</span>`; }
    });

    // v2.2.1: ports are filled automatically (free in the console AND not listening on the server)
    const portInputs = (k) => ["GatewayPort", "BluePort", "GreenPort"].map((n) => form.elements.namedItem(`env.${k}.backend.${n}`));
    $$('input[type=number][name$="Port"]', form).forEach((i) => i.addEventListener("input", () => (i.dataset.userPort = "1")));
    const autoPorts = async (k, force) => {
      if (!val("comp.backend.enabled") || !val(`env.${k}.enabled`)) return;
      const ins = portInputs(k);
      if (ins.some((i) => !i)) return;
      if (!force && ins.some((i) => i.value || i.dataset.userPort)) return;
      const btn = $(`[data-ports="${k}"]`, m.el);
      const label = btn ? btn.textContent : "";
      if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spin"></span> Checking ports…`; }
      try {
        const reserve = ENVS.filter((e) => e.key !== k).flatMap((e) => portInputs(e.key).map((i) => i && i.value)).filter(Boolean).join(",");
        const r = await api("GET", `/api/v22/suggest-ports?serverId=${val(`env.${k}.TargetServerId`)}&reserve=${reserve}`);
        const s = (Array.isArray(r) ? r : (r && r.suggestions) || [])[0];
        if (!s) { toast("No free port block found", "error"); return; }
        [s.gateway, s.blue, s.green].forEach((v, i) => { ins[i].value = v; delete ins[i].dataset.userPort; });
        toast(`${k}: gateway ${s.gateway}, blue ${s.blue}, green ${s.green}` +
          (r.checkedLive ? ` – not used on the server (${r.listening} listening ports checked)` : ` – server could not be scanned (${r.liveError}). Run Check servers.`),
          r.checkedLive ? "ok" : "error");
      } catch (e) { toast(e.message, "error"); }
      finally { if (btn) { btn.disabled = false; btn.textContent = label; } }
    };
    $$("[data-ports]", m.el).forEach((b) => b.addEventListener("click", () => autoPorts(b.dataset.ports, true)));
    form.addEventListener("change", (e) => {
      const mm = String(e.target.name || "").match(/^env\.(\w+)\.(TargetServerId|enabled)$/);
      if (mm) autoPorts(mm[1], mm[2] === "TargetServerId" && !portInputs(mm[1]).some((i) => i && i.dataset.userPort));
      if (e.target.name === "comp.backend.enabled") (async () => { for (const en of ENVS) await autoPorts(en.key, false); })();
    });
    (async () => { for (const en of ENVS) await autoPorts(en.key, false); })();

    $$("[data-check]", m.el).forEach((b) => b.addEventListener("click", () => {
      const d = collect(), env = d.environments.find((x) => x.key === b.dataset.check);
      if (!env) return toast("Enable this environment first", "error");
      if (!d.app.RepoFolder) return toast("Enter the repository folder first", "error");
      showPreflight({ draft: { appCode: d.app.AppCode || "new", envName: env.EnvName, repoFolder: d.app.RepoFolder, repoUrl: d.app.RepoUrl, branch: env.Branch,
        sourceServerId: d.sourceServerId, targetServerId: env.TargetServerId,
        components: d.components.map((c) => ({ ...c, target: env.targets[c.ComponentCode] })) } });
    }));

    $("#wzSave", m.el).addEventListener("click", async (ev) => {
      const btn = ev.currentTarget, err = $("#wzErr", m.el);
      err.classList.add("hidden"); btn.disabled = true;
      try {
        const r = await api("POST", "/api/v22/apps", collect());
        m.close();
        (r.warnings || []).forEach((w) => toast(w, "error"));
        toast("Application created", "ok");
        location.hash = r.jobId ? `#/jobs/${r.jobId}` : `#/apps/${r.AppId}`;
      } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); $(".modal", m.el).scrollTop = 0; }
      finally { btn.disabled = false; }
    });
  }

  // replace the v2.1 "New application" button (capture phase runs before app.js handler)
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("#newApp");
    if (!b) return;
    e.preventDefault(); e.stopImmediatePropagation();
    openWizard().catch((x) => toast(x.message, "error"));
  }, true);

  /* ================================================================ page enhancers */
  function enhanceDeploy() {
    const go = $("#dGo");
    if (!go || $("#v22Check")) return;
    const b = document.createElement("button");
    b.type = "button"; b.id = "v22Check"; b.className = "btn"; b.textContent = "Check servers";
    b.title = "Checks the source and target server for everything this deployment needs";
    go.parentElement.insertBefore(b, go);
    b.addEventListener("click", () => showPreflight({
      appId: Number($("#dApp")?.value), envId: Number($("#dEnv")?.value),
      componentIds: $$("#dComps input:checked").map((i) => Number(i.value)),
      sourceServerId: Number($("#dSrc")?.value) || null, targetServerId: Number($("#dTgt")?.value) || null, branch: $("#dBranch")?.value,
    }));
  }

  async function enhanceServers() {
    const view = $("#view");
    if (!location.hash.startsWith("#/servers") || !view || $("#v22Scripts") || !$(".srv, .empty", view)) return;
    const u = await getMe().catch(() => null);
    if (!u || !(u.access.globalAdmin || u.access.globalView)) return;
    const card = document.createElement("div");
    card.id = "v22Scripts"; card.className = "card"; card.style.marginBottom = "16px";
    card.innerHTML = `<h3>Deployment scripts on servers <span class="spin"></span></h3>`;
    view.prepend(card);
    const load = async () => {
      try {
        const d = await api("GET", "/api/v22/scripts");
        const label = { current: ["Up to date", "s-Succeeded"], outdated: ["Outdated", "s-New"], missing: ["Not installed", "s-New"], unreachable: ["Unreachable", "s-Failed"], disabled: ["Disabled", "s-Disabled"] };
        const stale = d.servers.filter((s) => ["outdated", "missing"].includes(s.state));
        card.innerHTML = `<h3><span>Deployment scripts · console version <code>${esc(d.consoleVersion)}</code></span>
          ${u.access.globalAdmin ? `<span class="row"><button class="btn sm primary" id="v22SyncStale" ${stale.length ? "" : "disabled"}>Update outdated (${stale.length})</button><button class="btn sm" id="v22SyncAll">Update all servers</button><button class="btn sm" id="v22Reload"><svg class="ico-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12A9 9 0 0 1 18.5 5.8L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/></svg></button></span>` : ""}</h3>
          <div class="tiny muted" style="margin-bottom:8px">Every deployment also updates the scripts on the servers it uses. Use this after changing scripts on the console to update every server at once – a failure on one server does not stop the others.</div>
          <table class="t"><tbody>${d.servers.map((s) => `<tr><td><b>${esc(s.ServerName)}</b> <span class="tiny muted">${esc(s.HostName)}</span></td>
            <td><span class="pill ${label[s.state][1]}">${label[s.state][0]}</span></td><td class="small mono">${esc(s.remoteVersion || "—")}</td>
            <td class="tiny muted">${s.ScriptsSyncedAt ? "synced " + new Date(s.ScriptsSyncedAt).toLocaleString() : ""}${s.error && s.state === "unreachable" ? esc(s.error) : ""}</td>
            <td>${u.access.globalAdmin && s.state !== "disabled" ? `<button class="btn sm" data-sync="${s.ServerId}">Update</button>` : ""}</td></tr>`).join("")}</tbody></table>`;
        const sync = async (ids) => { try { const r = await api("POST", "/api/v22/scripts/sync", { serverIds: ids }); location.hash = `#/jobs/${r.jobId}`; } catch (e) { toast(e.message, "error"); } };
        $("#v22SyncStale", card)?.addEventListener("click", () => sync(stale.map((s) => s.ServerId)));
        $("#v22SyncAll", card)?.addEventListener("click", () => sync([]));
        $("#v22Reload", card)?.addEventListener("click", load);
        $$("[data-sync]", card).forEach((b) => b.addEventListener("click", () => sync([Number(b.dataset.sync)])));
      } catch (e) { card.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; }
    };
    load();
  }

  // gateway / workers / url path fields inside the v2.1 "deploy target" editor
  async function enhanceTargetModal() {
    const modalEl = $$(".modal").find((m) => $("input[name=DeployRoot]", m) && !m.dataset.v22);
    if (!modalEl) return;
    modalEl.dataset.v22 = "1";
    const title = $("header h3", modalEl)?.textContent || "";
    const mt = title.match(/^(.+?) → (.+?) \(/);
    const appId = (location.hash.match(/#\/apps\/(\d+)/) || [])[1];
    let t = null;
    if (mt && appId) {
      try {
        const d = await api("GET", `/api/apps/${appId}`);
        const c = d.components.find((x) => x.ComponentCode === mt[1]), e = d.environments.find((x) => x.EnvName === mt[2]);
        if (c && e) t = d.targets.find((x) => x.ComponentId === c.ComponentId && x.EnvId === e.EnvId) || null;
      } catch { /* ignore */ }
    }
    const grid = $(".form-grid", modalEl);
    const add = (html, after) => { const w = document.createElement("div"); w.innerHTML = html; const el = w.firstElementChild; after ? after.after(el) : grid.appendChild(el); return el; };
    const sw = $("select[name=SwitchMode]", modalEl);
    if (sw) {
      if (!$("option[value=gateway]", sw)) { const o = document.createElement("option"); o.value = "gateway"; o.textContent = "Gateway – zero downtime (recommended)"; sw.prepend(o); }
      sw.value = t?.SwitchMode || "gateway";
      const field = sw.closest(".field");
      const gb = add(inp("GatewayBind", "Gateway listens on", t?.GatewayBind || "127.0.0.1", { select: [["127.0.0.1", "This server only (IIS in front)"], ["0.0.0.0", "All interfaces"]] }), field);
      const gp = add(inp("GatewayPort", "Gateway port (public API)", t?.GatewayPort ?? "", { type: "number", help: "Clients / IIS call this port; it never changes between deployments" }), field);
      add(inp("Workers", "Workers per slot", t?.Workers ?? 2, { type: "number", help: "PM2 cluster workers (Node)" }), gp);
      // fleet v2.4 https: HTTP / HTTPS (the gateway terminates TLS with your certificate; the app stays on plain HTTP on 127.0.0.1)
const prf = add(inp("Protocol", "Backend protocol", t?.Protocol || "http", { select: [["http", "HTTP"], ["https", "HTTPS (gateway serves it with your certificate)"]], help: "With HTTPS only the gateway port is encrypted; the app itself keeps running on plain HTTP on this server" }), gb);
const cff = add(inp("CertFile", "Certificate file (fullchain.pem) on the target server", t?.CertFile || "", { ph: "D:\\DeployAgent\\certs\\fullchain.pem", full: true }), prf);
const kff = add(inp("KeyFile", "Key file (.key) on the target server", t?.KeyFile || "", { ph: "D:\\DeployAgent\\certs\\privkey.key", full: true }), cff);
const isAdmin = !!((await getMe().catch(() => null))?.access?.globalAdmin);
const certBar = add(`<div class="field full"><div class="row">${t ? `<button type="button" class="btn sm" data-cert="check">Check certificate</button>${isAdmin ? `<button type="button" class="btn sm" data-cert="copy">Copy certificate files to the server…</button>` : ""}` : `<span class="small muted">Save the target first – then you can check the certificate and copy the files to the server from here.</span>`}</div><div class="small" data-cert-out style="margin-top:6px"></div></div>`, kff);
const certOut = $("[data-cert-out]", certBar);
const fld = (n) => $(`[name=${n}]`, modalEl);
const showCert = (c) => {
  certOut.innerHTML = c && c.ok
    ? `<span style="color:var(--ok)">✔ ${esc(c.subject)}</span> · valid until <b>${esc(c.validTo)}</b> (${esc(c.daysLeft)} days left)${c.daysLeft < 30 ? ` <span style="color:var(--warn)">– renew soon</span>` : ""}<div class="tiny muted">Names: ${esc((c.names || []).join(", ") || "–")} · ${esc(c.chainCerts || 1)} certificate(s) in the file</div>`
    : `<span style="color:var(--err)">✖ ${esc(c?.error || "Certificate check failed")}</span>`;
};
$("[data-cert=check]", certBar)?.addEventListener("click", async (ev) => {
  const btn = ev.currentTarget; btn.disabled = true;
  certOut.innerHTML = `<span class="spin"></span> checking on the server…`;
  try { showCert((await api("POST", `/api/v22/targets/${t.TargetId}/cert-check`, { certFile: fld("CertFile").value.trim(), keyFile: fld("KeyFile").value.trim() })).certificate); }
  catch (e) { showCert({ ok: false, error: e.message }); }
  finally { btn.disabled = false; }
});
$("[data-cert=copy]", certBar)?.addEventListener("click", () => {
  const m = modal("Copy certificate to the server", `<div class="form-grid">
      ${inp("srcCert", "Certificate file on the console server (fullchain.pem)", "", { full: true, ph: "D:\\certs\\fullchain.pem" })}
      ${inp("srcKey", "Key file on the console server (.key)", "", { full: true, ph: "D:\\certs\\wildcard.key" })}</div>
    <div class="info-box small">The pair is checked first (valid, key matches, not expired). Then both files are copied to <b>&lt;agent folder&gt;\\certs\\&lt;target&gt;</b> on the target server, that folder is restricted to SYSTEM and Administrators, and the paths are saved on this target. The key is never shown or stored in the console database.</div>
    <div class="err-box hidden" data-err></div>`,
    { wide: false, footer: `<button type="button" class="btn ghost" data-x>Cancel</button><button type="button" class="btn primary" data-go>Copy and check</button>` });
  $("[data-go]", m.el).addEventListener("click", async (ev) => {
    const btn = ev.currentTarget, err = $("[data-err]", m.el);
    err.classList.add("hidden"); btn.disabled = true;
    try {
      const r = await api("POST", `/api/v22/targets/${t.TargetId}/cert-install`, { sourceCert: $("[name=srcCert]", m.el).value.trim(), sourceKey: $("[name=srcKey]", m.el).value.trim() });
      fld("CertFile").value = r.certFile; fld("KeyFile").value = r.keyFile;
      showCert(r.info); m.close();
      toast(r.restartNeeded ? "Certificate copied. Click Restart in the Gateway bar to apply it." : "Certificate copied. Choose HTTPS and Save to use it.", "ok");
      if (r.warning) toast(r.warning, "error");
    } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); }
    finally { btn.disabled = false; }
  });
});
const toggle = () => {
  const gw = sw.value === "gateway";
  [gp, gb, prf].forEach((x) => x.classList.toggle("hidden", !gw));
  const https = gw && fld("Protocol").value === "https";
  [cff, kff, certBar].forEach((x) => x.classList.toggle("hidden", !https));
};
fld("Protocol").addEventListener("change", toggle);
      sw.addEventListener("change", toggle); toggle();
      const drain = $("input[name=DrainSeconds]", modalEl);
      if (drain && !t) drain.value = 60;
      if (t && t.SwitchMode === "gateway") {
        const bar = add(`<div class="full row" style="margin-bottom:10px"><span class="small muted">Gateway process:</span>
          <button type="button" class="btn sm" data-gw="status">Status</button><button type="button" class="btn sm" data-gw="install">Install / start</button>
          <button type="button" class="btn sm danger" data-gw="restart" title="Short interruption">Restart</button></div>`);
        $$("[data-gw]", bar).forEach((b) => b.addEventListener("click", async () => {
          try { const r = await api("POST", `/api/v22/targets/${t.TargetId}/gateway`, { op: b.dataset.gw }); location.hash = `#/jobs/${r.jobId}`; } catch (e) { toast(e.message, "error"); }
        }));
      }
    }
    const site = $("input[name=IisSiteName]", modalEl);
    if (site && !$("input[name=UrlPath]", modalEl)) add(inp("UrlPath", "URL path (optional)", t?.UrlPath || "", { ph: "/travel", help: "Deploy under https://host/travel/ as an IIS application instead of the whole site" }), site.closest(".field"));
  }

  async function enhanceGitTab() {
    const err = $("#gBody .err-box");
    if (!err || $("#v22GitInit") || !/not found/i.test(err.textContent)) return;
    const appId = Number((location.hash.match(/#\/apps\/(\d+)/) || [])[1]);
    const btn = document.createElement("button");
    btn.id = "v22GitInit"; btn.className = "btn primary"; btn.style.marginTop = "10px"; btn.textContent = "Set up git here";
    err.after(btn);
    btn.addEventListener("click", () => {
      const m = modal("Set up git", `<div class="form-grid">
          ${inp("branch", "Branch", "main")}${inp("remoteName", "Remote name", "origin")}
          ${inp("remoteUrl", "Remote URL (optional)", "", { full: true, help: "Clones if the folder is missing; otherwise added as remote" })}
          ${inp("tag", "First release tag", "v1.0.0")}${inp("tagTitle", "Release title", "Initial release")}
          <div class="field full">${chk("push", "Push branch and tag to the remote", true)}</div>
          <div class="field full row">${chk("pnode", "Node .gitignore", true)}${chk("ppy", "Python .gitignore", false)}</div></div>
          <div class="info-box small">Creates the repository (or clones it), adds a .gitignore (never tracks .env), makes the first commit, adds the remote, pushes, and creates the release tag.</div>`,
        { wide: false, footer: `<button type="button" class="btn ghost" data-x>Cancel</button><button type="button" class="btn primary" id="v22GiGo">Set up git</button>` });
      $$("[data-x]", m.el).forEach((x) => x.addEventListener("click", m.close));
      $("#v22GiGo", m.el).addEventListener("click", async () => {
        const v = (n) => { const el = $(`[name=${n}]`, m.el); return el.type === "checkbox" ? el.checked : el.value.trim(); };
        try {
          const r = await api("POST", `/api/v22/apps/${appId}/git-init`, { serverId: Number($("#gSrv")?.value), branch: v("branch"), remoteName: v("remoteName"), remoteUrl: v("remoteUrl"),
            tag: v("tag"), tagTitle: v("tagTitle"), push: v("push"), presets: [v("pnode") && "node", v("ppy") && "python"].filter(Boolean) });
          m.close(); location.hash = `#/jobs/${r.jobId}`;
        } catch (e) { toast(e.message, "error"); }
      });
    });
  }

  let pending = false;
  const tick = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      try { enhanceDeploy(); enhanceServers(); enhanceTargetModal(); enhanceGitTab(); } catch (e) { console.error("v2.2 enhancer", e); }
    });
  };
  new MutationObserver(tick).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("hashchange", () => { me = null; tick(); });
  /* sidebar version text removed */
})();
