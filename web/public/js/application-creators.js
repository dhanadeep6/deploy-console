/* Deploy Console v2.10 - application admins create applications; global admins allow more (per project code or user). Plain JS, after application-removal.js.
 *  - Applications page: "+ New application" for an eligible admin (else a short note);
 *    "Application creators" for global admins: Applications page button AND sidebar entry (Administration)
 *  - New-application form: code fixed to a granted code, or free to choose when an allowance applies       */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }) : "");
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
  const onAppsList = () => /^#\/apps\/?(\?.*)?$/.test(location.hash);

  let cache = null, cachedAt = 0, inflight = null;
  const standing = (force) => {
    if (!force && cache && Date.now() - cachedAt < 15000) return Promise.resolve(cache);
    if (!inflight) inflight = api("GET", "/api/v28/can-create").then((s) => { cache = s; cachedAt = Date.now(); return s; }).catch(() => null).finally(() => { inflight = null; });
    return inflight;
  };
  window.addEventListener("hashchange", () => { cache = null; });

  if (!$("#vx28-style")) {
    const st = document.createElement("style");
    st.id = "vx28-style";
    st.textContent = `.vx28-note { font-size: 12.5px; color: var(--muted); max-width: 360px; line-height: 1.4; text-align: right; }
      .vx28-info { margin-bottom: 14px; }
      .vx28-t { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 12px; }
      .vx28-t th { text-align: left; font-size: 11.5px; color: var(--muted); padding: 6px 8px; border-bottom: 1px solid var(--line); }
      .vx28-t td { padding: 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
      .vx28-add { display: grid; grid-template-columns: 150px minmax(170px, 1.3fr) 80px minmax(150px, 1fr) auto; gap: 10px; align-items: end; }
      .vx28-add label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); min-width: 0; }
      .vx28-add input, .vx28-add select { width: 100%; box-sizing: border-box; }
      @media (max-width: 760px) { .vx28-add { grid-template-columns: 1fr; } }`;
    document.head.appendChild(st);
  }

  /* ---------------------------------------------------------------- Application creators (global admin) */
  function openCreators() {
    if ($("#vx28Modal")) return;
    const bg = document.createElement("div");
    bg.className = "modal-bg"; bg.id = "vx28Modal";
    bg.innerHTML = `<div class="modal wide" style="width:960px;max-width:100%"><header><h3>Application creators</h3><button type="button" class="x" data-x aria-label="Close">&times;</button></header>
      <div class="body"><p class="small muted" style="margin:0 0 12px">Allow a <b>project</b> (everyone who is Admin of that project code, i.e. has a <code>Deployment:&lt;code&gt;</code> Admin row) or a <b>single user</b> to create more applications.
        The allowance is shared by the project. The creator chooses a new application code; the new application belongs to the project, so every Admin of the project becomes Admin of it.</p>
        <form class="vx28-add" id="vx28Form" autocomplete="off">
          <label>Allow<select id="vx28Kind"><option value="project">Project code</option><option value="user">Single user</option></select></label>
          <label><span id="vx28KeyLabel">Project code</span><input type="text" id="vx28Key" list="vx28Sug" placeholder="e.g. demo" required /><datalist id="vx28Sug"></datalist></label>
          <label>More<input type="number" id="vx28N" min="1" max="20" value="1" /></label>
          <label>Note (optional)<input type="text" id="vx28Note" maxlength="300" placeholder="Why" /></label>
          <button type="submit" class="btn primary" id="vx28Go">Allow</button></form>
        <div class="err-box hidden" id="vx28Err" style="margin-top:10px"></div>
        <div id="vx28List"><div class="small muted" style="margin-top:14px"><span class="spin"></span> Loading…</div></div></div></div>`;
    ($("#modalRoot") || document.body).appendChild(bg);
    const close = () => bg.remove();
    $$("[data-x]", bg).forEach((b) => b.addEventListener("click", close));
    bg.addEventListener("mousedown", (e) => { if (e.target === bg) close(); });
    const err = (m) => { const box = $("#vx28Err", bg); box.textContent = m || ""; box.classList.toggle("hidden", !m); };
    let data = null;
    const fillSuggestions = () => {
      const kind = $("#vx28Kind", bg).value;
      $("#vx28KeyLabel", bg).textContent = kind === "project" ? "Project code" : "Employee / Username";
      $("#vx28Key", bg).placeholder = kind === "project" ? "e.g. demo" : "e.g. operator01";
      $("#vx28Sug", bg).innerHTML = !data ? "" : kind === "project"
        ? data.projects.map((x) => `<option value="${esc(x.AppCode)}">${esc(x.DisplayName || "")}${x.removed ? " (removed)" : ""}</option>`).join("")
        : data.suggestions.map((x) => `<option value="${esc(x.EmpId)}">${esc(x.UserName || "")}</option>`).join("");
    };
    $("#vx28Kind", bg).addEventListener("change", fillSuggestions);
    const load = async () => {
      try {
        data = await api("GET", "/api/v28/creators");
        fillSuggestions();
        $("#vx28List", bg).innerHTML = data.creators.length ? `<table class="vx28-t"><thead><tr><th>Who</th><th>Can create now</th><th>Created</th><th>Applications</th><th></th></tr></thead><tbody>
          ${data.creators.map((c) => `<tr><td><span class="tag ${c.Kind === "project" ? "frontend" : ""}">${c.Kind === "project" ? "Project" : "User"}</span> <b>${esc(c.EmpId)}</b><div class="small muted">${esc(c.DisplayName || "")}</div></td>
            <td><b>${c.Remaining}</b> more${c.Note ? `<div class="small muted">${esc(c.Note)}</div>` : ""}<div class="small muted">granted ${esc(fmt(c.GrantedAt))}${c.GrantedBy ? " by " + esc(c.GrantedBy) : ""}</div></td>
            <td>${c.Used}</td><td class="small">${c.apps.map((a) => `${esc(a.DisplayName || a.AppCode)}${a.removed ? ' <span class="muted">(removed)</span>' : ""}`).join("<br>") || '<span class="muted">none yet</span>'}</td>
            <td style="white-space:nowrap"><button type="button" class="btn sm" data-add="${esc(c.EmpId)}" data-kind="${esc(c.Kind)}">+1 more</button> <button type="button" class="btn sm danger" data-zero="${esc(c.EmpId)}" data-kind="${esc(c.Kind)}" ${c.Remaining ? "" : "disabled"}>Remove allowance</button></td></tr>`).join("")}</tbody></table>`
          : `<div class="small muted" style="margin-top:14px">No allowances yet. Choose a project code above (for example <b>demo</b>) and click Allow.</div>`;
        $$("[data-add]", bg).forEach((b) => b.addEventListener("click", () => act({ kind: b.dataset.kind, key: b.dataset.add, add: 1 }, `${b.dataset.add} can create one more application`)));
        $$("[data-zero]", bg).forEach((b) => b.addEventListener("click", () => act({ kind: b.dataset.kind, key: b.dataset.zero, remaining: 0 }, `Allowance of ${b.dataset.zero} removed`)));
      } catch (e) { $("#vx28List", bg).innerHTML = `<div class="err-box">${esc(e.message)}</div>`; }
    };
    const act = async (body, okMsg) => {
      err("");
      try {
        const r = await api("POST", "/api/v28/creators", body);
        toast(okMsg, "ok");
        if (body.kind === "project" && r.knownProject === false) toast(`Note: no application named '${body.key}' exists in the console yet - fine if it is a project code in the access table.`);
        await load();
      } catch (e) { err(e.message); }
    };
    $("#vx28Form", bg).addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("#vx28Go", bg); btn.disabled = true;
      const key = $("#vx28Key", bg).value.trim(), n = Number($("#vx28N", bg).value) || 1, kind = $("#vx28Kind", bg).value;
      await act({ kind, key, add: n, note: $("#vx28Note", bg).value.trim() || undefined }, `${kind === "project" ? "Project " : ""}${key} can create ${n} more application${n > 1 ? "s" : ""}`);
      $("#vx28Key", bg).value = ""; $("#vx28Note", bg).value = ""; btn.disabled = false;
    });
    load();
  }

  /* ---------------------------------------------------------------- applications page buttons */
  /* sidebar entry under Administration (global admins) */
  let navBusy = false;
  async function navEntry() {
    if (navBusy || $("#vx28Nav")) return;
    const settings = $('.nav a[href="#/settings"]');
    if (!settings) return;
    navBusy = true;
    try {
      const s = await standing();
      if (!s || !s.global || $("#vx28Nav")) return;
      const a = document.createElement("a");
      a.id = "vx28Nav"; a.setAttribute("role", "button"); a.tabIndex = 0; a.style.cursor = "pointer";
      a.className = settings.className.replace(/\bactive\b/g, "").trim();
      a.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></svg><span>Application creators</span>`;
      a.addEventListener("click", (e) => { e.preventDefault(); openCreators(); });
      a.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openCreators(); } });
      settings.after(a);
    } finally { navBusy = false; }
  }

  let busy = false;
  async function listPage() {
    if (!onAppsList() || busy) return;
    const top = $("#topActions");
    if (!top || $("#vx28Creators", top) || $("#vx28Note", top) || $("#newApp", top)) return;
    busy = true;
    try {
      const s = await standing();
      const topNow = $("#topActions");
      if (!s || !onAppsList() || !topNow || $("#vx28Creators", topNow) || $("#vx28Note", topNow) || $("#newApp", topNow)) return;
      if (s.global) {
        const b = document.createElement("button");
        b.type = "button"; b.id = "vx28Creators"; b.className = "btn"; b.textContent = "Application creators";
        b.title = "Allow users to create more applications";
        b.addEventListener("click", openCreators);
        topNow.appendChild(b);
        return;
      }
      if (s.can) {
        const b = document.createElement("button");
        b.type = "button"; b.id = "newApp"; b.className = "btn primary"; b.textContent = "+ New application";
        b.title = s.anyCode ? `You can create ${s.remaining} more application(s)` : `You can create one application (code: ${s.codes.join(", ")})`;
        topNow.appendChild(b);
      } else if ((s.adminCodes && s.adminCodes.length) || s.message) {
        topNow.insertAdjacentHTML("beforeend", `<span class="vx28-note" id="vx28Note">${esc(s.message)}</span>`);
      }
    } finally { busy = false; }
  }

  /* ---------------------------------------------------------------- new-application form */
  async function formPage() {
    const form = $("#wz");
    if (!form || form.dataset.vx28) return;
    form.dataset.vx28 = "1";
    const s = await standing(true);
    if (!s || s.global || !s.can) return;
    const input = form.elements.namedItem("app.AppCode");
    if (!input) return;
    let hint;
    if (s.anyCode) {
      if (s.codes.length) {
        const dl = document.createElement("datalist"); dl.id = "vx28Codes";
        dl.innerHTML = s.codes.map((c) => `<option value="${esc(c)}">`).join("");
        form.appendChild(dl); input.setAttribute("list", "vx28Codes");
      }
      input.placeholder = "new code, e.g. demo2";
      const who = s.grantKind === "project" ? `Your project <b>${esc(s.grantKey)}</b> can` : "You can";
      const owner = s.grantKind === "project" ? `The new application belongs to project <b>${esc(s.grantKey)}</b>: every Admin of that project becomes Admin of it.` : "You become Admin of what you create.";
      hint = `${who} create <b>${s.remaining}</b> more application${s.remaining > 1 ? "s" : ""}. Choose a <b>new</b> application code (lower case letters, numbers, - . _): a removed application keeps its code reserved. ${s.codes.length ? `A code granted to you (<b>${s.codes.map(esc).join(", ")}</b>) does not use up the allowance.` : ""} ${owner} Use folders of your own for the repository and each deploy target, and a URL path of your own for a frontend.`;
    } else if (s.codes.length === 1) {
      input.value = s.codes[0]; input.readOnly = true;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      hint = `You can create <b>one</b> application, using the code <b>${esc(s.codes[0])}</b> a global admin granted to you. Use folders of your own for the repository and for each deploy target, and a URL path of your own for a frontend.`;
    } else {
      const dl = document.createElement("datalist"); dl.id = "vx28Codes";
      dl.innerHTML = s.codes.map((c) => `<option value="${esc(c)}">`).join("");
      form.appendChild(dl); input.setAttribute("list", "vx28Codes");
      hint = `You can create <b>one</b> application, using one of your codes: <b>${s.codes.map(esc).join(", ")}</b>.`;
    }
    const html = `<div class="info-box vx28-info small">${hint}</div>`;
    const anchor = $("#wzErr", form);
    if (anchor) anchor.insertAdjacentHTML("afterend", html); else form.insertAdjacentHTML("afterbegin", html);
  }

  let pending = false;
  const tick = () => {
    if (pending) return; pending = true;
    requestAnimationFrame(() => { pending = false; try { navEntry(); listPage(); formPage(); } catch (e) { console.error("v2.9", e); } });
  };
  new MutationObserver(tick).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("hashchange", tick);
  tick();
})();
