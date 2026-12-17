/* Deploy Console v2.7 - Remove application (global admins). Plain JS, loaded after app.js / interface-and-git.js.
 *  - Application page: "Remove application" button -> preview of every server -> confirm -> job
 *  - Removed application: banner + Restore
 *  - Applications list: "Removed applications" section (history stays viewable)            */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const fmt = (d) => (d ? new Date(d).toLocaleString(undefined, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

  async function api(method, url, body) {


    if (
      window.location.pathname.startsWith("/deployconsole/") &&
      url.startsWith("/api/")
    ) {
      url = "/deployconsole" + url;
    }


    const res = await fetch(url, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
    return data;
  }
  function toast(msg, kind = "") {
    const box = $("#toasts"); if (!box) return alert(msg);
    const el = document.createElement("div"); el.className = `toast ${kind}`; el.textContent = msg; box.appendChild(el);
    setTimeout(() => el.remove(), kind === "error" ? 8000 : 4500);
  }
  let me = null;
  const isGA = async () => { try { me ||= (await api("GET", "/api/auth/me")).user; return !!me?.access?.globalAdmin; } catch { return false; } };
  const appIdFromHash = () => { const m = location.hash.match(/^#\/apps\/(\d+)/); return m ? Number(m[1]) : null; };
  const onAppsList = () => /^#\/apps\/?(\?.*)?$/.test(location.hash);

  /* ---------------------------------------------------------------- styles (work in dark and light) */
  if (!$("#vx27-style")) {
    const st = document.createElement("style");
    st.id = "vx27-style";
    st.textContent = `
      .vx27-modal { width: 860px; max-width: 100%; }
      .vx27-sec { margin: 0 0 14px; }
      .vx27-sec h4 { margin: 0 0 8px; font-size: 13px; letter-spacing: .02em; color: var(--muted); text-transform: uppercase; }
      .vx27-t { width: 100%; border-collapse: collapse; font-size: 13px; }
      .vx27-t th { text-align: left; font-size: 11.5px; color: var(--muted); padding: 6px 8px; border-bottom: 1px solid var(--line); }
      .vx27-t td { padding: 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
      .vx27-t ul { margin: 0; padding-left: 16px; }
      .vx27-t li { margin: 2px 0; }
      .vx27-gone { color: var(--muted); }
      .vx27-keep { color: var(--ok); }
      .vx27-warn { color: var(--warn); }
      .vx27-bad { color: var(--err); }
      .vx27-stays { margin: 0; padding-left: 18px; font-size: 13px; }
      .vx27-stays li { margin: 3px 0; }
      .vx27-confirm { display: flex; flex-direction: column; gap: 6px; margin-top: 10px; }
      .vx27-confirm input { max-width: 320px; }
      .vx27-loading { display: flex; align-items: center; gap: 10px; color: var(--muted); padding: 24px 0; }
      .vx27-banner { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }`;
    document.head.appendChild(st);
  }

  function modal(title, bodyHtml, footerHtml) {
    const bg = document.createElement("div");
    bg.className = "modal-bg";
    bg.innerHTML = `<form class="modal wide vx27-modal" novalidate><header><h3>${esc(title)}</h3><button type="button" class="x" data-x aria-label="Close">&times;</button></header>
      <div class="body">${bodyHtml}</div><footer>${footerHtml}</footer></form>`;
    const root = $("#modalRoot") || document.body;
    root.appendChild(bg);
    const close = () => bg.remove();
    $$("[data-x]", bg).forEach((b) => b.addEventListener("click", close));
    bg.addEventListener("mousedown", (e) => { if (e.target === bg) close(); });
    $("form", bg).addEventListener("submit", (e) => e.preventDefault());
    return { el: bg, close, body: $(".body", bg) };
  }

  /* ---------------------------------------------------------------- remove: preview + confirm */
  function itemRows(srv, deleteFiles) {
    return srv.items.map((it) => {
      const f = it.facts;
      const lines = [];
      if (!srv.reachable) lines.push(`<li class="vx27-bad">Server not reachable - cannot check or remove</li>`);
      else if (!f) lines.push(`<li class="vx27-warn">Could not be inspected${it.error ? ": " + esc(it.error) : ""}</li>`);
      else {
        if (it.kind === "service") {
          const names = arr(f.pm2);
          lines.push(names.length ? `<li>Stop and delete PM2: <code>${names.map(esc).join("</code>, <code>")}</code></li>` : `<li class="vx27-gone">No PM2 processes found (already gone)</li>`);
          if (arr(f.ports).length) lines.push(`<li class="vx27-warn">Ports in use right now: ${arr(f.ports).join(", ")}</li>`);
          if (it.switchMode === "arr-farm" && it.farmName) lines.push(`<li>Remove ARR web farm <code>${esc(it.farmName)}</code></li>`);
        } else {
          const i = f.iis || {};
          const path = String(it.urlPath || "").replace(/^\/+|\/+$/g, "");
          if (!i.site) lines.push(`<li class="vx27-gone">IIS site '${esc(it.siteName)}' not found (already gone)</li>`);
          else if (path) lines.push(i.app ? `<li>Remove IIS application <code>${esc(it.siteName)}/${esc(path)}</code></li>` : `<li class="vx27-gone">IIS application ${esc(it.siteName)}/${esc(path)} not found</li>`);
          else lines.push(`<li class="vx27-warn">IIS site '${esc(it.siteName)}' is only removed if it belongs to this application alone; otherwise it is left and only the files go</li>`);
        }
        if (f.safe === false) lines.push(`<li class="vx27-warn">Folder path <code>${esc(it.deployRoot)}</code> is not safe to delete automatically - left in place</li>`);
        else if (!f.folder) lines.push(`<li class="vx27-gone">Folder <code>${esc(it.deployRoot)}</code> not found (already gone)</li>`);
        else if (!f.managed) lines.push(`<li class="vx27-warn">Folder <code>${esc(it.deployRoot)}</code> was not created by the console (no state.json) - left in place</li>`);
        else lines.push(deleteFiles ? `<li>Delete folder <code>${esc(it.deployRoot)}</code> (shared config / .env copied to <code>${esc(srv.agentRoot)}\\removed\\</code> first)</li>` : `<li class="vx27-keep">Keep folder <code>${esc(it.deployRoot)}</code></li>`);
      }
      return `<tr><td><b>${esc(srv.server)}</b></td><td>${esc(it.component)} · ${esc(it.env)}${it.isProduction ? ' <span class="tag prod">PROD</span>' : ""}</td><td><ul>${lines.join("")}</ul></td></tr>`;
    }).join("");
  }

  function openRemove(app) {
    const m = modal(`Remove application · ${app.DisplayName}`,
      `<div class="vx27-loading"><span class="spin"></span> Checking every server this application runs on (read-only)…</div>`,
      `<button type="button" class="btn ghost" data-x>Cancel</button><button type="submit" class="btn danger" id="vx27Go" disabled>Remove application</button>`);
    const go = $("#vx27Go", m.el);
    api("GET", `/api/v27/apps/${app.AppId}/remove-plan`).then((plan) => {
      const down = plan.servers.filter((s) => !s.reachable);
      const draw = () => {
        const deleteFiles = $("#vx27Files", m.el) ? $("#vx27Files", m.el).checked : true;
        $("#vx27Rows", m.el).innerHTML = plan.servers.map((s) => itemRows(s, deleteFiles)).join("") ||
          `<tr><td colspan="3" class="vx27-gone">This application is not deployed on any server - it will only be marked as removed.</td></tr>`;
      };
      m.body.innerHTML = `
        <div class="warn-box vx27-sec">This removes <b>${esc(plan.app.DisplayName)}</b> (<code>${esc(plan.app.AppCode)}</code>) from the servers it runs on and marks it inactive in the console. It cannot be started again until it is restored and deployed.</div>
        ${down.length ? `<div class="err-box vx27-sec">${down.map((s) => `${esc(s.server)} is not reachable (${esc(s.error)}).`).join("<br/>")} Removal skips it and reports the failure - the application stays active so you can run it again once the server is back.</div>` : ""}
        <div class="vx27-sec"><h4>What will be removed</h4>
          <table class="vx27-t"><thead><tr><th style="width:120px">Server</th><th style="width:190px">Component</th><th>Action</th></tr></thead><tbody id="vx27Rows"></tbody></table></div>
        <div class="vx27-sec"><h4>What stays</h4><ul class="vx27-stays">
          ${plan.sources.map((s) => `<li><b>Source code</b> on ${esc(s.server)}: <code>${esc(s.path)}</code> - not touched</li>`).join("") || "<li><b>Source code</b> - not touched</li>"}
          <li>Deployment history, releases, git releases, jobs and logs, configuration versions</li>
          <li><b>Audit log</b> and all other records - the application is only marked inactive</li>
          <li>Certificates and the <code>Deployment:${esc(plan.app.AppCode)}</code> access rows</li></ul></div>
        <label class="check"><input type="checkbox" id="vx27Files" checked /> Delete the deployment folders on the servers <span class="muted small">(untick to only stop it and remove IIS / PM2 entries, keeping the files)</span></label>
        <div class="vx27-confirm"><label class="small muted">Type <code>${esc(plan.app.AppCode)}</code> to confirm</label><input type="text" id="vx27Confirm" autocomplete="off" spellcheck="false" /></div>
        <div class="err-box hidden" id="vx27Err" style="margin-top:12px"></div>`;
      draw();
      $("#vx27Files", m.el).addEventListener("change", draw);
      const input = $("#vx27Confirm", m.el);
      input.addEventListener("input", () => { go.disabled = input.value.trim() !== plan.app.AppCode; });
      input.focus();
      go.addEventListener("click", async () => {
        go.disabled = true; go.textContent = "Starting…";
        try {
          const r = await api("POST", `/api/v27/apps/${app.AppId}/remove`, { confirm: input.value.trim(), deleteFiles: $("#vx27Files", m.el).checked });
          m.close(); toast(`Removal started - job #${r.jobId}`, "ok"); location.hash = `#/jobs/${r.jobId}`;
        } catch (e) { const box = $("#vx27Err", m.el); box.textContent = e.message; box.classList.remove("hidden"); go.disabled = input.value.trim() !== plan.app.AppCode; go.textContent = "Remove application"; }
      });
    }).catch((e) => { m.body.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; });
  }

  function openRestore(app) {
    const m = modal(`Restore application · ${app.DisplayName}`,
      `<p>This makes <b>${esc(app.DisplayName)}</b> active again with its components, environments and deploy targets exactly as they were.</p>
       <div class="info-box">Nothing is started on the servers. Run a <b>Deploy</b> afterwards to bring it back. Config files saved at removal are in <code>&lt;agent folder&gt;\\removed\\</code> on the servers (if files were deleted).</div>
       <div class="err-box hidden" id="vx27Err" style="margin-top:12px"></div>`,
      `<button type="button" class="btn ghost" data-x>Cancel</button><button type="submit" class="btn primary" id="vx27Restore">Restore application</button>`);
    $("#vx27Restore", m.el).addEventListener("click", async (ev) => {
      ev.currentTarget.disabled = true;
      try { await api("POST", `/api/v27/apps/${app.AppId}/restore`); m.close(); toast("Application restored", "ok"); location.hash = `#/apps/${app.AppId}?tab=overview`; location.reload(); }
      catch (e) { const box = $("#vx27Err", m.el); box.textContent = e.message; box.classList.remove("hidden"); ev.currentTarget.disabled = false; }
    });
  }

  /* ---------------------------------------------------------------- application page */
  let busyApp = 0;
  async function appPage() {
    const id = appIdFromHash();
    const top = $("#topActions");
    if (!id || !top || $("#v27Remove", top) || $("#v27Restore", top) || busyApp === id) return;
    if (!(await isGA())) return;
    busyApp = id;
    try {
      const d = await api("GET", `/api/apps/${id}`);
      if (appIdFromHash() !== id || !$("#topActions") || $("#v27Remove") || $("#v27Restore")) return;
      const app = d.app;
      const topNow = $("#topActions");
      if (app.DecommissionedAt) {
        topNow.innerHTML = `<button type="button" class="btn primary" id="v27Restore">Restore application</button>`;
        $("#v27Restore").addEventListener("click", () => openRestore(app));
        const view = $("#view");
        if (view && !$("#v27Banner")) view.insertAdjacentHTML("afterbegin",
          `<div class="warn-box vx27-banner" id="v27Banner"><div><b>This application was removed</b> on ${esc(fmt(app.DecommissionedAt))}${app.DecommissionNote ? " (" + esc(app.DecommissionNote) + ")" : ""}. It is no longer running; its history, releases, logs and audit trail are kept below.</div></div>`);
      } else {
        const b = document.createElement("button");
        b.type = "button"; b.id = "v27Remove"; b.className = "btn danger"; b.textContent = "Remove application";
        b.addEventListener("click", () => openRemove(app));
        topNow.appendChild(b);
      }
    } catch { /* not allowed or gone - show nothing */ } finally { busyApp = 0; }
  }

  /* ---------------------------------------------------------------- applications list: removed section */
  let busyList = false;
  async function listPage() {
    if (!onAppsList() || busyList || $("#v27Removed")) return;
    const view = $("#view");
    if (!view || !($(".grid", view) || $(".empty", view))) return;
    if (!(await isGA())) return;
    busyList = true;
    try {
      const rows = await api("GET", "/api/v27/removed-apps");
      if (!onAppsList() || $("#v27Removed") || !rows.length) return;
      const card = document.createElement("div");
      card.id = "v27Removed"; card.className = "card"; card.style.marginTop = "20px";
      card.innerHTML = `<h3>Removed applications <span class="tiny muted">${rows.length} · inactive, history kept</span></h3>
        <table class="t"><thead><tr><th>Application</th><th>Removed</th><th>By</th><th>Source code</th><th></th></tr></thead><tbody>
        ${rows.map((a) => `<tr><td><b>${esc(a.DisplayName)}</b><div class="tiny muted mono">${esc(a.AppCode)}</div></td><td class="small">${esc(fmt(a.DecommissionedAt))}<div class="tiny muted">${esc(a.DecommissionNote || "")}</div></td>
          <td class="small">${esc(a.RemovedByName || a.DecommissionedBy || "")}</td><td class="small mono">${esc(a.RepoFolder)}</td>
          <td style="white-space:nowrap"><a class="btn sm" href="#/apps/${a.AppId}?tab=history">History</a> <button type="button" class="btn sm" data-restore="${a.AppId}">Restore</button></td></tr>`).join("")}</tbody></table>`;
      view.appendChild(card);
      $$("[data-restore]", card).forEach((b) => b.addEventListener("click", () => openRestore(rows.find((x) => x.AppId === Number(b.dataset.restore)))));
    } catch { /* ignore */ } finally { busyList = false; }
  }

  let pending = false;
  const tick = () => {
    if (pending) return; pending = true;
    requestAnimationFrame(() => { pending = false; try { appPage(); listPage(); } catch (e) { console.error("v2.7", e); } });
  };
  new MutationObserver(tick).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("hashchange", tick);
  tick();
})();
