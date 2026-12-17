/* Deploy Console v2.5 - page additions (plain JS, loaded after app.js and application-setup.js)
 *  - Brand icon in the sidebar and on the sign-in page; login show/hide password, Caps Lock hint
 *  - Colour helpers: coloured stat cards, server card state, usage bars by level, server warnings
 *  - "Git branches" tab (React page in git-branches.bundle.js, loaded on demand)
 *  - Git command console on the Git tab; push controls removed everywhere (also blocked on the server)
 *  - Deploy page accepts ?branch= */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const V = (document.currentScript && document.currentScript.src.split("?v=")[1]) || String(Date.now());
  let iconSeq = 0;
  const ICON = () => { const id = "fleetBg" + (++iconSeq); return "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><defs><linearGradient id=\"fleetFavBg\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"><stop offset=\"0\" stop-color=\"#312e81\"/><stop offset=\"1\" stop-color=\"#6366f1\"/></linearGradient></defs><rect width=\"64\" height=\"64\" rx=\"14\" fill=\"url(#fleetFavBg)\"/><path d=\"M15 46 L32 20 L49 46 Z\" fill=\"none\" stroke=\"#c7d2fe\" stroke-width=\"3\" stroke-linejoin=\"round\" opacity=\".9\"/><path d=\"M32 50 V31\" stroke=\"#fff\" stroke-width=\"4.5\" stroke-linecap=\"round\"/><path d=\"M25 37 L32 30 L39 37\" fill=\"none\" stroke=\"#fff\" stroke-width=\"4.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><circle cx=\"32\" cy=\"18\" r=\"6\" fill=\"#34d399\" stroke=\"#fff\" stroke-width=\"2.5\"/><circle cx=\"14\" cy=\"47\" r=\"5.5\" fill=\"#fff\"/><circle cx=\"50\" cy=\"47\" r=\"5.5\" fill=\"#fff\"/></svg>".replace(/fleetFavBg/g, id); };
  const hashInfo = () => {
    const m = location.hash.match(/^#\/apps\/(\d+)/);
    const q = new URLSearchParams(location.hash.split("?")[1] || "");
    return { appId: m ? Number(m[1]) : null, tab: q.get("tab") || "overview", q };
  };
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
  const appCache = new Map();
  const getApp = (id) => { if (!appCache.has(id)) appCache.set(id, api("GET", `/api/apps/${id}`).then((d) => d.app).catch(() => null)); return appCache.get(id); };
  window.addEventListener("hashchange", () => appCache.clear());


  /* ---------------------------------------------------------------- theme (dark by default) */
  const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  const getTheme = () => { try { return localStorage.getItem("fleet-theme") === "light" ? "light" : "dark"; } catch { return "dark"; } };
  function setTheme(t) {
    try { localStorage.setItem("fleet-theme", t); } catch { /* private mode */ }
    document.documentElement.dataset.theme = t;
    const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = t === "dark" ? "#0b1020" : "#2f2a8a";
    $$(".vx-seg button").forEach((b) => b.classList.toggle("on", b.dataset.theme === t));
    const tb = $("#vxThemeBtn"); if (tb) { tb.innerHTML = (t === "dark" ? SUN : MOON) + (t === "dark" ? "Light" : "Dark"); tb.title = `Switch to ${t === "dark" ? "light" : "dark"} mode`; }
  }
  document.documentElement.dataset.theme = getTheme();
  function themeControls() {
    const foot = $(".side-foot > div");
    if (foot && !$("#vxThemeBtn")) {
      const b = document.createElement("button");
      b.type = "button"; b.id = "vxThemeBtn"; b.className = "btn sm ghost vx-theme";
      b.addEventListener("click", () => setTheme(getTheme() === "dark" ? "light" : "dark"));
      foot.appendChild(b); setTheme(getTheme());
    }
    if (location.hash.startsWith("#/settings") && !$("#vxAppearance")) {
      const first = $("#view .grid") || $("#view .card");
      if (!first) return;
      const card = document.createElement("div");
      card.id = "vxAppearance"; card.className = "card"; card.style.marginBottom = "16px";
      card.innerHTML = `<h3>Appearance</h3><p class="small muted" style="margin:0 0 12px">Dark mode is the default. Your choice is saved in this browser.</p>
        <div class="vx-seg" role="group" aria-label="Theme"><button type="button" data-theme="dark">${MOON}Dark</button><button type="button" data-theme="light">${SUN}Light</button></div>`;
      first.before(card);
      $$("button", card).forEach((b) => b.addEventListener("click", () => setTheme(b.dataset.theme)));
      setTheme(getTheme());
    }
  }

  /* ---------------------------------------------------------------- brand */
  function brand() {
    $$(".brand-logo:not([data-vx])").forEach((el) => { el.dataset.vx = "1"; el.innerHTML = ICON(); el.setAttribute("aria-hidden", "true"); });
    const mark = $(".lx-mark:not([data-vx])"); if (mark) { mark.dataset.vx = "1"; mark.innerHTML = ICON(); }
    /* sidebar version text removed */
  }

  /* ---------------------------------------------------------------- login */
  const pw = $("#lp"), tog = $("#lpToggle"), caps = $("#lpCaps");
  if (pw && tog) {
    tog.addEventListener("click", () => {
      const show = pw.type === "password";
      pw.type = show ? "text" : "password"; tog.textContent = show ? "Hide" : "Show";
      tog.setAttribute("aria-pressed", String(show)); tog.setAttribute("aria-label", show ? "Hide password" : "Show password");
      pw.focus();
    });
    const capsCheck = (e) => { if (caps && e.getModifierState) caps.classList.toggle("hidden", !e.getModifierState("CapsLock")); };
    pw.addEventListener("keydown", capsCheck); pw.addEventListener("keyup", capsCheck);
    pw.addEventListener("blur", () => caps && caps.classList.add("hidden"));
    $("#loginForm")?.addEventListener("submit", () => { if (pw.type === "text") tog.click(); }, true);
  }

  /* ---------------------------------------------------------------- colour helpers */
  const SVG = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const STAT = [
    [/alert/i, "red", SVG('<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>')],
    [/fail/i, "red", SVG('<circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/>')],
    [/health|success|deploys/i, "green", SVG('<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>')],
    [/server/i, "blue", SVG('<rect x="2" y="3" width="20" height="7" rx="2"/><rect x="2" y="14" width="20" height="7" rx="2"/><path d="M6 6.5h.01M6 17.5h.01"/>')],
    [/pm2|process/i, "violet", SVG('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9h6v6H9z"/>')],
    [/running|queued|job/i, "amber", SVG('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>')],
    [/application/i, "indigo", SVG('<path d="M21 16V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7z"/>')],
  ];
  function colours() {
    $$(".card.stat").forEach((c) => {
      const label = $(".l", c)?.textContent || "";
      const hit = STAT.find(([re]) => re.test(label)) || [null, "teal", SVG('<circle cx="12" cy="12" r="9"/><path d="M12 8v4l2 2"/>')];
      if (c.dataset.tone !== hit[1]) c.dataset.tone = hit[1];
      if (!$(".vx-ico", c)) c.insertAdjacentHTML("beforeend", `<span class="vx-ico">${hit[2]}</span>`);
      const v = ($(".v", c)?.textContent || "").trim();
      if (/^0(\s|$)/.test(v)) c.setAttribute("data-zero", ""); else c.removeAttribute("data-zero");
      const m = v.match(/^(\d+)\s*\/\s*(\d+)$/);
      if (m && ["green", "blue", "violet"].includes(hit[1])) {
        const a = +m[1], b = +m[2], tone = !b ? hit[1] : a === b ? hit[1] : a / b < 0.5 ? "red" : "amber";
        if (c.dataset.tone !== tone) c.dataset.tone = tone;
      }
    });
    $$("#view .card").forEach((c) => {
      const p = c.querySelector(":scope > .row.between > .pill, :scope > .row > .pill");
      const st = p ? p.textContent.trim() : null;
      if (st && ["Ready", "Failed", "New", "Disabled"].includes(st)) { if (c.dataset.state !== st) c.dataset.state = st; }
    });
    $$(".bar > span").forEach((s) => {
      const w = parseFloat(s.style.width) || 0;
      const label = (s.parentElement.previousElementSibling?.textContent || "").toLowerCase();
      const pct = /free/.test(label) ? w : w;  // width is "used" for all bars
      const lvl = pct >= 90 ? "bad" : pct >= 75 ? "warn" : "ok";
      if (s.dataset.level !== lvl) s.dataset.level = lvl;
    });
  }

  /* ---------------------------------------------------------------- server warnings on Monitoring */
  let notesAt = 0, notes = null;
  async function serverNotes() {
    if (!location.hash.startsWith("#/monitor")) return;
    if (!notes || Date.now() - notesAt > 30000) {
      notesAt = Date.now();
      try { notes = await api("GET", "/api/v25/server-notes"); } catch { notes = []; }
    }
    for (const n of notes || []) {
      const card = $$("#view .card[data-state]").find((c) => c.querySelector(":scope > .row b")?.textContent.trim() === n.ServerName);
      if (!card) continue;
      const lines = [];
      if (n.error && /time limit/.test(n.error)) { const t = n.error.replace(/^.*? - /, ""); lines.push(t.charAt(0).toUpperCase() + t.slice(1)); }
      (n.warnings || []).forEach((w) => lines.push(w));
      if (n.scriptVersion === "older" && n.reachable) lines.push("Status script is an older version - update the scripts on this server.");
      const html = lines.length ? lines.map(esc).join("<br>") : "";
      let box = $(".vx-warn", card);
      if (!html) { box?.remove(); continue; }
      if (!box) { box = document.createElement("div"); box.className = "vx-warn"; (card.querySelector(".err-box") || card.querySelector(":scope > .row:last-child") || card).before(box); }
      if (box.innerHTML !== html) box.innerHTML = html;
    }
  }

  /* ---------------------------------------------------------------- Git branches tab */
  let bundle = null, mounted = null;
  const loadBundle = () => (bundle ||= new Promise((ok, fail) => {
    const s = document.createElement("script");

    const appBase = window.location.pathname.startsWith("/deployconsole")
      ? "/deployconsole/"
      : "/";

    s.src = `${appBase}js/git-branches.bundle.js?v=${encodeURIComponent(V)}`;

    s.onload = () => {
      if (!window.fleetBranches?.mount) {
        bundle = null;
        fail(new Error("Git branches module did not initialize"));
        return;
      }

      ok();
    };

    s.onerror = () => {
      bundle = null;
      fail(new Error("Could not load the Git branches JavaScript file"));
    };

    document.head.appendChild(s);
  }));
  function branchesTab() {
    const { appId, tab } = hashInfo();
    if (mounted && !mounted.isConnected) { try { window.fleetBranches?.unmount(mounted); } catch { /* ignore */ } mounted = null; }
    if (!appId) return;
    const tabs = $("#view .tabs");
    if (!tabs) return;
    if (!$("[data-v23-tab]", tabs)) {
      const git = $$("a", tabs).find((a) => /[?&]tab=git(&|$)/.test(a.getAttribute("href") || ""));
      const a = document.createElement("a");
      a.dataset.v23Tab = "1"; a.href = `#/apps/${appId}?tab=branches`; a.textContent = "Git branches";
      (git ? git.after(a) : tabs.appendChild(a));
    }
    $("[data-v23-tab]", tabs).classList.toggle("active", tab === "branches");
    const body = $("#appBody");
    if (tab !== "branches" || !body || body.dataset.v23 === "1") return;
    body.dataset.v23 = "1";
    body.innerHTML = `<div class="gb-loading"><span class="gb-spin"></span> Loading…</div>`;
    loadBundle().then(() => { window.fleetBranches.mount(body, { appId }); mounted = body; })
      .catch((e) => { body.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; });
  }

  /* ---------------------------------------------------------------- push removed */
  function noPush() {
    $$('[data-ga="push"]').forEach((b) => b.remove());
    $$('#gPush, input[name="push"], input[name="git.push"]').forEach((i) => { i.checked = false; i.disabled = true; });
  }

  /* ---------------------------------------------------------------- git command console */
  async function gitConsole() {
    const { appId, tab } = hashInfo();
    if (!appId || tab !== "git") return;
    const body = $("#appBody");
    if (!$("#gSrv") || !body || $("#v23Console", body)) return;
    const app = await getApp(appId);
    if (!app?.canAdmin || $("#v23Console", body)) return;
    const card = document.createElement("div");
    card.id = "v23Console"; card.className = "card v23-console";
    card.innerHTML = `<h3><span>Git command</span><span class="tiny muted">Runs in the repository on the selected server · push is not available</span></h3>
      <form class="v23-cmd" autocomplete="off"><span class="v23-prompt">git</span><input type="text" spellcheck="false" placeholder="status" aria-label="git command" />
        <button class="btn primary" type="submit">Run</button></form>
      <div class="v23-quick">${["status", "log --oneline --graph -20", "branch -a", "diff --stat", "stash list", "tag -l"].map((c) => `<button type="button" class="btn sm ghost" data-c="${esc(c)}">git ${esc(c)}</button>`).join("")}</div>
      <pre class="v23-out" hidden></pre>`;
    const first = $(".card", body);
    first ? first.after(card) : body.prepend(card);
    const input = $("input", card), out = $(".v23-out", card), hist = []; let hi = -1;
    const run = async (cmd) => {
      cmd = cmd.trim(); if (!cmd) return;
      hist.unshift(cmd); hi = -1;
      out.hidden = false;
      out.insertAdjacentHTML("beforeend", `<div class="v23-line cmd">$ git ${esc(cmd.replace(/^git\s+/, ""))}</div>`);
      const btn = $("button[type=submit]", card); btn.disabled = true;
      try {
        const r = await api("POST", `/api/v23/git/${appId}/command`, { serverId: Number($("#gSrv")?.value), command: cmd });
        out.insertAdjacentHTML("beforeend", `<div class="v23-line ${r.exitCode ? "err" : ""}">${esc(r.output || "(no output)")}</div><div class="v23-line dim">exit ${r.exitCode} · ${esc(r.server)}</div>`);
      } catch (e) {
        out.insertAdjacentHTML("beforeend", `<div class="v23-line err">${esc(e.message)}</div>`);
      } finally { btn.disabled = false; out.scrollTop = out.scrollHeight; input.value = ""; input.focus(); }
    };
    $("form", card).addEventListener("submit", (e) => { e.preventDefault(); run(input.value); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowUp" && hist.length) { hi = Math.min(hi + 1, hist.length - 1); input.value = hist[hi]; e.preventDefault(); }
      if (e.key === "ArrowDown") { hi = Math.max(hi - 1, -1); input.value = hi < 0 ? "" : hist[hi]; e.preventDefault(); }
    });
    $$("[data-c]", card).forEach((b) => b.addEventListener("click", () => run(b.dataset.c)));
  }

  function deployBranch() {
    if (!location.hash.startsWith("#/deploy")) return;
    const q = new URLSearchParams(location.hash.split("?")[1] || "");
    const b = q.get("branch"), el = $("#dBranch");
    if (b && el && !el.dataset.v23) { el.dataset.v23 = "1"; el.value = b; }
  }

  let pending = false;
  const tick = () => {
    if (pending) return; pending = true;
    requestAnimationFrame(() => {
      pending = false;
      try { themeControls(); brand(); colours(); branchesTab(); noPush(); deployBranch(); gitConsole(); serverNotes(); } catch (e) { console.error("v2.5", e); }
    });
  };
  new MutationObserver(tick).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("hashchange", () => { notes = null; tick(); });
  tick();
})();
