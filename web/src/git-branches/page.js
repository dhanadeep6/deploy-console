/* Deploy Console - Git branches page (React).
 * Pointer drag & drop (mouse, pen, touch) onto actions or another branch; click-select alternative;
 * full screen; zoom. Labels are laid out without overlap: tags on one commit are grouped,
 * crowded labels move to a second row, anything still crowded becomes a "+N" badge.
 * Push is intentionally not offered anywhere. */
import React from "react";
import { createRoot } from "react-dom/client";
import * as Ic from "./icons.js";
async function api(method, url, body) {


    if (
      window.location.pathname.startsWith("/deployconsole/") &&
      url.startsWith("/api/")
    ) {
      url = "/deployconsole" + url;
    }


    const res = await fetch(url, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try {
        data = await res.json();
    }
    catch { /* empty */ }
    if (!res.ok)
        throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
}
const short = (h) => String(h || "").substring(0, 7);
const fmtDate = (d) => (d ? new Date(d).toLocaleString(undefined, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const PALETTE = ["#4f46e5", "#e8590c", "#0ca678", "#d6336c", "#1c7ed6", "#f59f00", "#7048e8", "#0b7285", "#c2255c", "#5c940d"];
const isProtected = (name, envs) => name === "main" || name === "master" || envs.some((e) => e.Branch === name);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function layout(commits, seeds = []) {
    const lanes = [...new Set(seeds.filter(Boolean))];
    const pos = new Map();
    commits.forEach((c, i) => {
        let lane = lanes.indexOf(c.hash);
        if (lane === -1) {
            lane = lanes.indexOf(null);
            if (lane === -1) {
                lane = lanes.length;
                lanes.push(null);
            }
        }
        for (let k = 0; k < lanes.length; k++)
            if (k !== lane && lanes[k] === c.hash)
                lanes[k] = null;
        pos.set(c.hash, { row: i, lane });
        lanes[lane] = c.parents[0] || null;
        c.parents.slice(1).forEach((p) => {
            if (lanes.indexOf(p) !== -1)
                return;
            let free = lanes.indexOf(null);
            if (free === -1) {
                free = lanes.length;
                lanes.push(null);
            }
            lanes[free] = p;
        });
    });
    const laneCount = Math.max(1, ...[...pos.values()].map((p) => p.lane + 1));
    return { pos, laneCount };
}
/* ------------------------------------------------------------------ small parts */
function Button({ kind = "", icon: Icon, children, ...rest }) {
    return React.createElement("button", { type: "button", className: `gb-btn ${kind}`, ...rest },
        Icon ? React.createElement(Icon, null) : null,
        children);
}
function IconButton({ icon: Icon, label, ...rest }) {
    return React.createElement("button", { type: "button", className: "gb-icon-btn", title: label, "aria-label": label, ...rest },
        React.createElement(Icon, null));
}
function Modal({ title, onClose, children, footer, wide }) {
    React.useEffect(() => {
        const k = (e) => { if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
        } };
        window.addEventListener("keydown", k, true);
        return () => window.removeEventListener("keydown", k, true);
    }, [onClose]);
    return (React.createElement("div", { className: "gb-modal-bg", onMouseDown: (e) => e.target === e.currentTarget && onClose() },
        React.createElement("div", { className: `gb-modal ${wide ? "wide" : ""}`, role: "dialog", "aria-modal": "true", "aria-label": title },
            React.createElement("header", null,
                React.createElement("h3", null, title),
                React.createElement(IconButton, { icon: Ic.X, label: "Close", onClick: onClose })),
            React.createElement("div", { className: "gb-modal-body" }, children),
            footer ? React.createElement("footer", null, footer) : null)));
}
function Field({ label, hint, children }) {
    return React.createElement("label", { className: "gb-field" },
        React.createElement("span", null, label),
        children,
        hint ? React.createElement("small", null, hint) : null);
}
function Notice({ kind = "info", children }) {
    const Icon = kind === "error" ? Ic.X : kind === "warn" ? Ic.Alert : kind === "ok" ? Ic.Check : Ic.Info;
    return React.createElement("div", { className: `gb-notice ${kind}` },
        React.createElement(Icon, null),
        React.createElement("div", null, children));
}
/* ------------------------------------------------------------------ dialogs */
function MergeDialog({ ctx, source: s0, target: t0, onClose, onJob }) {
    var _a, _b;
    const local = ctx.graph.branches.filter((b) => !b.remote).map((b) => b.name);
    const all = ctx.graph.branches.map((b) => b.name);
    const [source, setSource] = React.useState(s0);
    const [target, setTarget] = React.useState(local.includes(t0) ? t0 : local.find((b) => b !== s0) || local[0]);
    const [check, setCheck] = React.useState(null);
    const [checking, setChecking] = React.useState(false);
    const [message, setMessage] = React.useState("");
    const [noFf, setNoFf] = React.useState(true);
    const [err, setErr] = React.useState("");
    const [busy, setBusy] = React.useState(false);
    const edited = React.useRef(false);
    React.useEffect(() => { if (!edited.current)
        setMessage(`Merge branch '${source}' into ${target}`); }, [source, target]);
    React.useEffect(() => {
        if (!source || !target || source === target) {
            setCheck(null);
            return;
        }
        let live = true;
        setChecking(true);
        setErr("");
        api("POST", `/api/v23/git/${ctx.appId}/merge-check`, { serverId: ctx.serverId, source, target })
            .then((c) => live && setCheck(c)).catch((e) => live && setErr(e.message)).finally(() => live && setChecking(false));
        return () => { live = false; };
    }, [source, target, ctx.appId, ctx.serverId]);
    const blocked = !check || checking || check.status === "conflicts" || check.status === "up-to-date" || check.dirty > 0 || !message.trim();
    const go = async () => {
        setBusy(true);
        setErr("");
        try {
            onJob(await api("POST", `/api/v23/git/${ctx.appId}/merge`, { serverId: ctx.serverId, source, target, message, noFastForward: noFf }), `Merge ${source} into ${target}`);
            onClose();
        }
        catch (e) {
            setErr(e.message);
            setBusy(false);
        }
    };
    return (React.createElement(Modal, { title: "Merge branches", onClose: onClose, wide: true, footer: React.createElement(React.Fragment, null,
            React.createElement(Button, { kind: "ghost", onClick: onClose }, "Cancel"),
            React.createElement(Button, { kind: "primary", icon: Ic.GitMerge, disabled: blocked || busy, onClick: go }, busy ? "Starting…" : "Merge")) },
        React.createElement("div", { className: "gb-merge-pick" },
            React.createElement(Field, { label: "Merge this branch" },
                React.createElement("select", { value: source, onChange: (e) => setSource(e.target.value) }, all.map((b) => React.createElement("option", { key: b }, b)))),
            React.createElement(IconButton, { icon: Ic.Swap, label: "Swap", onClick: () => { if (local.includes(source)) {
                    setSource(target);
                    setTarget(source);
                } } }),
            React.createElement(Field, { label: "into" },
                React.createElement("select", { value: target, onChange: (e) => setTarget(e.target.value) }, local.map((b) => React.createElement("option", { key: b }, b))))),
        checking ? React.createElement(Notice, null,
            "Checking for conflicts on ",
            ctx.serverName,
            "\u2026") : null,
        err ? React.createElement(Notice, { kind: "error" }, err) : null,
        check && !checking ? (React.createElement(React.Fragment, null,
            check.dirty > 0 ? React.createElement(Notice, { kind: "error" },
                "The repository on ",
                ctx.serverName,
                " has ",
                check.dirty,
                " uncommitted change(s). Commit or stash them before merging.") : null,
            check.status === "clean" ? React.createElement(Notice, { kind: "ok" },
                "No conflicts. ",
                check.ahead,
                " commit(s) from ",
                React.createElement("b", null, source),
                " will be merged into ",
                React.createElement("b", null, target),
                ".") : null,
            check.status === "up-to-date" ? React.createElement(Notice, null,
                React.createElement("b", null, target),
                " already contains everything from ",
                React.createElement("b", null, source),
                ". Nothing to merge.") : null,
            check.status === "unknown" ? React.createElement(Notice, { kind: "warn" },
                "Conflicts could not be pre-checked (",
                check.note,
                "). If the merge conflicts it is stopped and nothing changes.") : null,
            check.status === "conflicts" ? (React.createElement(Notice, { kind: "error" },
                "These files conflict. Resolve them on your machine (merge ",
                React.createElement("b", null, target),
                " into ",
                React.createElement("b", null, source),
                ", fix, commit), then merge again:",
                React.createElement("ul", { className: "gb-files" }, check.conflicts.map((f) => React.createElement("li", { key: f }, f))))) : null,
            ((_a = check.commits) === null || _a === void 0 ? void 0 : _a.length) ? (React.createElement("details", { className: "gb-details" },
                React.createElement("summary", null,
                    check.ahead,
                    " commit(s) to merge"),
                React.createElement("ul", { className: "gb-list" }, check.commits.map((c) => React.createElement("li", { key: c.hash },
                    React.createElement("code", null, c.hash),
                    " ",
                    c.subject,
                    " ",
                    React.createElement("span", { className: "gb-muted" },
                        "\u00B7 ",
                        c.author)))))) : null,
            ((_b = check.files) === null || _b === void 0 ? void 0 : _b.length) ? (React.createElement("details", { className: "gb-details" },
                React.createElement("summary", null,
                    check.files.length,
                    " file(s) changed"),
                React.createElement("ul", { className: "gb-files" }, check.files.map((f) => React.createElement("li", { key: f }, f))))) : null)) : null,
        React.createElement(Field, { label: "Merge commit message" },
            React.createElement("textarea", { rows: 3, value: message, onChange: (e) => { edited.current = true; setMessage(e.target.value); } })),
        React.createElement("label", { className: "gb-check" },
            React.createElement("input", { type: "checkbox", checked: noFf, onChange: (e) => setNoFf(e.target.checked) }),
            " Always create a merge commit (no fast-forward)"),
        React.createElement("p", { className: "gb-muted small" },
            "Runs on ",
            ctx.serverName,
            ". The repository returns to the branch it was on. Nothing is pushed.")));
}
function DeployDialog({ ctx, branch, commit, onClose }) {
    var _a, _b;
    const envs = ctx.graph.environments;
    const [envId, setEnvId] = React.useState(((_a = envs.find((e) => !e.IsProduction)) === null || _a === void 0 ? void 0 : _a.EnvId) || ((_b = envs[0]) === null || _b === void 0 ? void 0 : _b.EnvId) || "");
    const [comps, setComps] = React.useState(ctx.graph.components.map((c) => c.ComponentId));
    const [confirm, setConfirm] = React.useState("");
    const [err, setErr] = React.useState("");
    const [busy, setBusy] = React.useState(false);
    const env = envs.find((e) => String(e.EnvId) === String(envId));
    const go = async () => {
        setBusy(true);
        setErr("");
        try {
            const r = await api("POST", "/api/deploy", { appId: ctx.appId, envId: Number(envId), componentIds: comps, branch, commit: commit || "", sourceServerId: ctx.serverId, syncMode: "pull", confirm });
            location.hash = `#/jobs/${r.jobId}`;
        }
        catch (e) {
            setErr(e.message);
            setBusy(false);
        }
    };
    return (React.createElement(Modal, { title: commit ? `Deploy commit ${short(commit)}` : `Deploy ${branch}`, onClose: onClose, footer: React.createElement(React.Fragment, null,
            React.createElement(Button, { kind: "ghost", onClick: onClose }, "Cancel"),
            React.createElement(Button, { kind: "primary", icon: Ic.Rocket, disabled: busy || !env || !comps.length || ((env === null || env === void 0 ? void 0 : env.IsProduction) && confirm !== ctx.appCode), onClick: go }, busy ? "Starting…" : "Deploy")) },
        !envs.length ? React.createElement(Notice, { kind: "warn" }, "This application has no environment yet.") : null,
        React.createElement(Field, { label: "Environment" },
            React.createElement("select", { value: envId, onChange: (e) => setEnvId(e.target.value) }, envs.map((e) => React.createElement("option", { key: e.EnvId, value: e.EnvId },
                e.EnvName,
                e.IsProduction ? " (production)" : "",
                " \u2192 ",
                e.TargetServer)))),
        React.createElement("div", { className: "gb-field" },
            React.createElement("span", null, "Components"),
            React.createElement("div", { className: "gb-chips" }, ctx.graph.components.map((c) => (React.createElement("label", { key: c.ComponentId, className: `gb-chip-check ${comps.includes(c.ComponentId) ? "on" : ""}` },
                React.createElement("input", { type: "checkbox", checked: comps.includes(c.ComponentId), onChange: (e) => setComps(e.target.checked ? [...comps, c.ComponentId] : comps.filter((x) => x !== c.ComponentId)) }),
                c.ComponentCode,
                " ",
                React.createElement("span", { className: "gb-muted" }, c.Runtime)))))),
        React.createElement(Notice, null,
            "Source: ",
            React.createElement("b", null, ctx.serverName),
            ", ",
            commit ? React.createElement(React.Fragment, null,
                "commit ",
                React.createElement("code", null, short(commit))) : React.createElement(React.Fragment, null,
                "branch ",
                React.createElement("b", null, branch)),
            ". If the repository has no remote it is switched to this ",
            commit ? "commit" : "branch",
            " before packaging and stays there. Uncommitted changes stop the deployment."),
        (env === null || env === void 0 ? void 0 : env.IsProduction) ? React.createElement(Field, { label: `Production — type ${ctx.appCode} to confirm` },
            React.createElement("input", { value: confirm, onChange: (e) => setConfirm(e.target.value), autoComplete: "off" })) : null,
        err ? React.createElement(Notice, { kind: "error" }, err) : null));
}
function SimpleAction({ ctx, kind, branch, from, onClose, onJob }) {
    const [name, setName] = React.useState(kind === "create" ? "feature/" : "");
    const [fromRef, setFromRef] = React.useState(from || branch || ctx.graph.current);
    const [force, setForce] = React.useState(false);
    const [err, setErr] = React.useState("");
    const [busy, setBusy] = React.useState(false);
    const meta = {
        create: { title: "Create branch", label: "Create", icon: Ic.Plus },
        checkout: { title: `Check out ${branch}`, label: "Check out", icon: Ic.Checkout },
        delete: { title: `Delete ${branch}`, label: "Delete branch", icon: Ic.Trash, danger: true },
    }[kind];
    const go = async () => {
        setBusy(true);
        setErr("");
        const body = kind === "create" ? { action: "create-branch", newBranch: name.trim(), fromRef, checkout: false }
            : kind === "checkout" ? { action: "checkout", branch } : { action: "delete-branch", branch, force };
        try {
            onJob(await api("POST", `/api/git/${ctx.appId}/action`, { ...body, serverId: ctx.serverId, push: false }), meta.title);
            onClose();
        }
        catch (e) {
            setErr(e.message);
            setBusy(false);
        }
    };
    const protectedBranch = kind === "delete" && isProtected(branch, ctx.graph.environments);
    const isRemote = kind === "delete" && ctx.graph.branches.some((b) => b.name === branch && b.remote);
    return (React.createElement(Modal, { title: meta.title, onClose: onClose, footer: React.createElement(React.Fragment, null,
            React.createElement(Button, { kind: "ghost", onClick: onClose }, "Cancel"),
            React.createElement(Button, { kind: meta.danger ? "danger" : "primary", icon: meta.icon, disabled: busy || (kind === "create" && !/^[A-Za-z0-9._\/-]+$/.test(name.trim())) || protectedBranch || isRemote || (kind === "delete" && branch === ctx.graph.current), onClick: go }, busy ? "Working…" : meta.label)) },
        kind === "create" ? (React.createElement(React.Fragment, null,
            React.createElement(Field, { label: "New branch name", hint: "e.g. feature/operator01-default-users, fix/status-check" },
                React.createElement("input", { value: name, onChange: (e) => setName(e.target.value), autoFocus: true })),
            React.createElement(Field, { label: "Start from", hint: "Branch, tag or commit" },
                React.createElement("input", { value: fromRef, onChange: (e) => setFromRef(e.target.value) })))) : null,
        kind === "checkout" ? React.createElement(Notice, { kind: "warn" },
            "The working copy on ",
            React.createElement("b", null, ctx.serverName),
            " switches to ",
            React.createElement("b", null, branch),
            ". Anyone editing files in that folder will see the change. Conflicting uncommitted changes stop the checkout.") : null,
        kind === "delete" ? (React.createElement(React.Fragment, null,
            protectedBranch ? React.createElement(Notice, { kind: "error" },
                React.createElement("b", null, branch),
                " is a main branch or used by an environment and cannot be deleted here.") : null,
            isRemote ? React.createElement(Notice, { kind: "error" }, "Remote branches cannot be deleted from the console.") : null,
            branch === ctx.graph.current ? React.createElement(Notice, { kind: "error" }, "This branch is checked out. Check out another branch first.") : null,
            React.createElement("label", { className: "gb-check" },
                React.createElement("input", { type: "checkbox", checked: force, onChange: (e) => setForce(e.target.checked) }),
                " Delete even if it is not merged (loses its unmerged commits)"))) : null,
        err ? React.createElement(Notice, { kind: "error" }, err) : null));
}
/* ------------------------------------------------------------------ graph */
const BASE_DX = 60, BASE_DY = 76, PADX = 64, PADY = 78;
const CHAR_W = 7.3, CHIP_PAD = 20, TAG_ICON = 14, GAP = 4, ROW_H = 26, MIN_GAP = 10;
const chipWidth = (c) => Math.ceil(c.label.length * CHAR_W + CHIP_PAD + (c.type === "tag" || c.type === "tags" ? TAG_ICON : 0));
function buildLabels(graph, pos, X, Y, showTags, colorAt) {
    const full = (h) => { var _a; return ((_a = graph.commits.find((c) => c.hash.startsWith(h))) === null || _a === void 0 ? void 0 : _a.hash) || h; };
    const byCommit = new Map();
    const push = (h, r) => { const k = full(h); if (!pos.has(k))
        return; if (!byCommit.has(k))
        byCommit.set(k, []); byCommit.get(k).push(r); };
    graph.branches.forEach((b) => push(b.commit, { type: b.remote ? "remote" : "branch", name: b.name }));
    if (showTags)
        graph.tags.forEach((t) => push(t.commit, { type: "tag", name: t.name }));
    const items = [];
    byCommit.forEach((refs, hash) => {
        const p = pos.get(hash);
        const branches = refs.filter((r) => r.type === "branch"), remotes = refs.filter((r) => r.type === "remote"), tags = refs.filter((r) => r.type === "tag");
        const chips = branches.slice(0, 2).map((r) => ({ ...r, label: r.name }));
        const rest = [...branches.slice(2), ...remotes];
        if (remotes.length && chips.length < 2) {
            chips.push({ ...remotes[0], label: remotes[0].name });
            rest.splice(rest.indexOf(remotes[0]), 1);
        }
        if (tags.length === 1)
            chips.push({ type: "tag", name: tags[0].name, label: tags[0].name });
        else if (tags.length > 1)
            chips.push({ type: "tags", name: tags.map((t) => t.name).join(", "), label: `${tags[0].name} +${tags.length - 1}` });
        if (rest.length)
            chips.push({ type: "more", name: rest.map((r) => r.name).join(", "), label: `+${rest.length}` });
        const width = chips.reduce((s, c) => s + chipWidth(c), 0) + GAP * (chips.length - 1);
        items.push({ hash, refs, chips, width, x: X(p.row), y: Y(p.lane), lane: p.lane, color: colorAt(p.lane) });
    });
    // place by priority (checked-out branch, other branches, then tags) into row 0 / row 1 per lane;
    // a crowded label first drops its tags, then becomes a small "+N" badge; badges that still collide are hidden
    const prio = (it) => (it.refs.some((r) => r.name === graph.current) ? 0 : it.refs.some((r) => r.type === "branch") ? 1 : it.refs.some((r) => r.type === "remote") ? 2 : 3);
    items.sort((a, b) => prio(a) - prio(b) || b.x - a.x);
    const occ = new Map(); // lane -> [row0[], row1[], badges[]]
    const free = (list, l, r) => list.every(([a, b]) => r + MIN_GAP <= a || l >= b + MIN_GAP);
    const widthOf = (chips) => chips.reduce((s2, c) => s2 + chipWidth(c), 0) + GAP * (chips.length - 1);
    for (const it of items) {
        const o = occ.get(it.lane) || [[], [], []];
        occ.set(it.lane, o);
        const tries = [it.chips];
        const noTags = it.chips.filter((c) => c.type !== "tag" && c.type !== "tags");
        if (noTags.length && noTags.length < it.chips.length)
            tries.push(noTags);
        let placed = false;
        for (const chips of tries) {
            const w = widthOf(chips), l = it.x - w / 2, r = it.x + w / 2;
            const row = [0, 1].find((k) => free(o[k], l, r));
            if (row !== undefined) {
                it.chips = chips;
                it.width = w;
                it.row = row;
                o[row].push([l, r]);
                placed = true;
                break;
            }
        }
        if (!placed) {
            const w = 30, l = it.x - w / 2, r = it.x + w / 2;
            it.compact = true;
            it.width = w;
            it.row = 0;
            if (free(o[0], l, r) && free(o[2], l, r))
                o[2].push([l, r]);
            else
                it.hidden = true;
        }
    }
    return items;
}
function Graph({ graph, view, selected, onSelect, drag, onPress, zoom, admin, setFitWidth, showTags }) {
    const scroller = React.useRef(null);
    const { pos, laneCount } = view;
    const DX = BASE_DX * zoom, DY = Math.max(BASE_DY * zoom, 68), R = clamp(7 * zoom, 5, 10);
    const N = graph.commits.length;
    const X = (row) => PADX + (N - 1 - row) * DX;
    const Y = (lane) => PADY + lane * DY;
    const colorAt = (lane) => PALETTE[lane % PALETTE.length];
    const labels = React.useMemo(() => buildLabels(graph, pos, X, Y, showTags, colorAt), [graph, pos, zoom, showTags]); // eslint-disable-line react-hooks/exhaustive-deps
    const maxRight = Math.max(0, ...labels.map((l) => l.x + l.width / 2));
    const width = Math.max(PADX * 2 + Math.max(0, N - 1) * DX, maxRight + 40);
    const height = PADY + (laneCount - 1) * DY + 40;
    React.useEffect(() => { if (scroller.current)
        scroller.current.scrollLeft = scroller.current.scrollWidth; }, [N]);
    React.useEffect(() => {
        const el = scroller.current;
        if (!el)
            return;
        const ro = new ResizeObserver(() => setFitWidth(el.clientWidth));
        ro.observe(el);
        setFitWidth(el.clientWidth);
        return () => ro.disconnect();
    }, [setFitWidth]);
    const edges = [];
    graph.commits.forEach((c) => {
        const a = pos.get(c.hash);
        c.parents.forEach((p, idx) => {
            const b = pos.get(p);
            if (!b)
                return;
            const x1 = X(a.row), y1 = Y(a.lane), x2 = X(b.row), y2 = Y(b.lane);
            const color = colorAt(idx === 0 ? a.lane : b.lane);
            let d;
            if (y1 === y2)
                d = `M${x2},${y2} L${x1},${y1}`;
            else if (idx === 0)
                d = `M${x2},${y2} L${Math.max(x2, x1 - DX)},${y2} C${x1 - DX / 2},${y2} ${x1 - DX / 2},${y1} ${x1},${y1}`;
            else
                d = `M${x2},${y2} C${x2 + DX * 0.6},${y2} ${x2 + DX * 0.4},${y1} ${Math.min(x1, x2 + DX)},${y1} L${x1},${y1}`;
            edges.push(React.createElement("path", { key: c.hash + p, d: d, stroke: color, strokeWidth: clamp(2.6 * zoom, 2, 3.4), fill: "none", strokeLinecap: "round" }));
        });
    });
    const labelTop = (l) => l.y - R - 6 - (l.row === 1 ? ROW_H : 0);
    return (React.createElement("div", { className: "gb-graph", ref: scroller },
        React.createElement("div", { className: "gb-graph-canvas", style: { width, height } },
            React.createElement("svg", { width: width, height: height, role: "img", "aria-label": "Branch graph" },
                [...Array(laneCount)].map((_, l) => React.createElement("line", { key: l, x1: "0", x2: width, y1: Y(l), y2: Y(l), className: "gb-lane" })),
                labels.filter((l) => l.row === 1 && !l.hidden).map((l) => (React.createElement("line", { key: "lead" + l.hash, x1: l.x, x2: l.x, y1: labelTop(l) - 2, y2: l.y - R - 2, stroke: l.color, strokeWidth: "1.2", strokeDasharray: "2 3", opacity: ".7" }))),
                edges,
                graph.commits.map((c) => {
                    const p = pos.get(c.hash);
                    const color = colorAt(p.lane);
                    const merge = c.parents.length > 1, sel = selected === c.hash;
                    const tip = labels.some((l) => l.hash === c.hash);
                    return (React.createElement("g", { key: c.hash, className: "gb-node", onClick: () => onSelect(c.hash), transform: `translate(${X(p.row)},${Y(p.lane)})` },
                        React.createElement("title", null, `${short(c.hash)}  ${c.subject}\n${c.author} · ${fmtDate(c.date)}`),
                        React.createElement("circle", { r: R * 2.2, fill: "transparent" }),
                        sel || tip ? React.createElement("circle", { r: R * 1.9, fill: color, opacity: sel ? 0.25 : 0.12 }) : null,
                        React.createElement("circle", { r: R, style: { fill: "var(--gb-node, #fff)" }, stroke: color, strokeWidth: clamp(2.6 * zoom, 2, 3.4) }),
                        React.createElement("circle", { r: merge ? R * 0.5 : R * 0.42, fill: color }),
                        merge ? React.createElement("circle", { r: R * 0.75, fill: "none", stroke: color, strokeWidth: "1.2" }) : null));
                })),
            labels.filter((l) => !l.hidden).map((l) => {
                if (l.compact) {
                    return (React.createElement("button", { type: "button", key: l.hash, className: "gb-ref-badge", style: { left: l.x, top: l.y - R - 6, "--c": l.color }, title: l.refs.map((r) => (r.type === "tag" ? "tag " : "") + r.name).join("\n"), onClick: () => onSelect(l.hash) }, l.refs.length));
                }
                return (React.createElement("div", { key: l.hash, className: "gb-refs", style: { left: l.x, top: labelTop(l) } }, l.chips.map((ch) => ch.type === "branch" ? (React.createElement("span", { key: "b" + ch.name, "data-drop": `branch:${ch.name}`, "data-branch": ch.name, className: `gb-ref branch ${graph.current === ch.name ? "current" : ""} ${drag ? "droppable" : ""} ${(drag === null || drag === void 0 ? void 0 : drag.over) === `branch:${ch.name}` ? "is-over" : ""} ${admin ? "grab" : ""}`, style: { "--c": l.color }, onPointerDown: (e) => onPress(e, ch.name), onDragStart: (e) => e.preventDefault(), title: admin ? `${ch.name} — drag onto another branch to merge, or onto an action` : ch.name }, ch.label)) : (React.createElement("span", { key: ch.type + ch.name, className: `gb-ref ${ch.type}`, style: { "--c": l.color }, title: ch.name },
                    ch.type === "tag" || ch.type === "tags" ? React.createElement(Ic.Tag, { size: 11 }) : null,
                    ch.label)))));
            }))));
}
/* ------------------------------------------------------------------ page */
const ACTIONS = [
    { id: "merge", label: "Merge into…", hint: "Pick the target branch", icon: Ic.GitMerge },
    { id: "deploy", label: "Deploy", hint: "To an environment", icon: Ic.Rocket },
    { id: "create", label: "New branch", hint: "Start a branch from it", icon: Ic.Plus },
    { id: "checkout", label: "Check out", hint: "Switch working copy", icon: Ic.Checkout },
    { id: "delete", label: "Delete", hint: "Local branch only", icon: Ic.Trash, danger: true },
];
const ACTION_TEXT = { merge: "Merge…", deploy: "Deploy", create: "New branch from", checkout: "Check out", delete: "Delete" };
function BranchesPage({ appId }) {
    const [app, setApp] = React.useState(null);
    const [servers, setServers] = React.useState([]);
    const [serverId, setServerId] = React.useState("");
    const [graph, setGraph] = React.useState(null);
    const [loading, setLoading] = React.useState(true);
    const [err, setErr] = React.useState("");
    const [dialog, setDialog] = React.useState(null);
    const [selected, setSelected] = React.useState(null);
    const [selBranch, setSelBranch] = React.useState(null);
    const [filter, setFilter] = React.useState("");
    const [showRemote, setShowRemote] = React.useState(true);
    const [showTags, setShowTags] = React.useState(true);
    const [jobs, setJobs] = React.useState([]);
    const [full, setFull] = React.useState(false);
    const [zoom, setZoom] = React.useState(1);
    const [fitWidth, setFitWidth] = React.useState(0);
    const [drag, setDrag] = React.useState(null);
    const pressRef = React.useRef(null);
    const suppressClick = React.useRef(false);
    const dropRef = React.useRef(() => { });
    const load = React.useCallback(async (sid) => {
        setLoading(true);
        setErr("");
        try {
            const g = await api("GET", `/api/v23/git/${appId}/graph?limit=400${sid ? "&serverId=" + sid : ""}`);
            setGraph(g);
            setServerId(String(g.server.ServerId));
        }
        catch (e) {
            setErr(e.message);
        }
        finally {
            setLoading(false);
        }
    }, [appId]);
    React.useEffect(() => {
        api("GET", `/api/apps/${appId}`).then((d) => setApp(d.app)).catch((e) => setErr(e.message));
        api("GET", "/api/servers").then((s) => setServers(s.filter((x) => x.IsActive))).catch(() => { });
        load();
    }, [appId, load]);
    React.useEffect(() => {
        if (!jobs.some((j) => ["Queued", "Running"].includes(j.status)))
            return;
        const t = setInterval(async () => {
            const next = await Promise.all(jobs.map(async (j) => {
                if (!["Queued", "Running"].includes(j.status))
                    return j;
                try {
                    const d = await api("GET", `/api/jobs/${j.id}`);
                    return { ...j, status: d.Status, error: d.ErrorMessage };
                }
                catch {
                    return j;
                }
            }));
            const finished = next.some((j, i) => j.status !== jobs[i].status && !["Queued", "Running"].includes(j.status));
            setJobs(next);
            if (finished)
                load(serverId);
        }, 2000);
        return () => clearInterval(t);
    }, [jobs, load, serverId]);
    React.useEffect(() => {
        if (!full)
            return;
        document.body.classList.add("gb-noscroll");
        const k = (e) => { if (e.key === "Escape" && !dialog && !pressRef.current)
            setFull(false); };
        window.addEventListener("keydown", k);
        return () => { document.body.classList.remove("gb-noscroll"); window.removeEventListener("keydown", k); };
    }, [full, dialog]);
    /* -------- pointer drag & drop */
    React.useEffect(() => {
        const target = (x, y, name) => {
            const el = document.elementFromPoint(x, y);
            const drop = el && el.closest ? el.closest("[data-drop]") : null;
            const over = drop ? drop.getAttribute("data-drop") : null;
            return over === `branch:${name}` ? null : over;
        };
        const move = (e) => {
            const s = pressRef.current;
            if (!s)
                return;
            if (!s.started) {
                if (Math.hypot(e.clientX - s.x, e.clientY - s.y) < 6)
                    return;
                s.started = true;
                document.body.classList.add("gb-dragging");
            }
            e.preventDefault();
            setDrag({ name: s.name, x: e.clientX, y: e.clientY, over: target(e.clientX, e.clientY, s.name) });
        };
        const end = (e) => {
            const s = pressRef.current;
            pressRef.current = null;
            if (!s || !s.started)
                return;
            document.body.classList.remove("gb-dragging");
            const over = e.type === "pointerup" ? target(e.clientX, e.clientY, s.name) : null;
            setDrag(null);
            suppressClick.current = true;
            setTimeout(() => (suppressClick.current = false), 0);
            if (over)
                dropRef.current(s.name, over);
        };
        const key = (e) => { var _a; if (e.key === "Escape" && ((_a = pressRef.current) === null || _a === void 0 ? void 0 : _a.started)) {
            pressRef.current = null;
            document.body.classList.remove("gb-dragging");
            setDrag(null);
        } };
        window.addEventListener("pointermove", move, { passive: false });
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
        window.addEventListener("keydown", key);
        return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); window.removeEventListener("keydown", key); };
    }, []);
    const admin = !!(app === null || app === void 0 ? void 0 : app.canAdmin);
    const onPress = (e, name) => { if (!admin || e.button > 0)
        return; pressRef.current = { name, x: e.clientX, y: e.clientY, started: false }; };
    const localBranches = graph ? graph.branches.filter((b) => !b.remote) : [];
    const remoteBranches = graph ? graph.branches.filter((b) => b.remote) : [];
    const runAction = (action, branch) => {
        var _a;
        if (!admin || !graph)
            return;
        if (action === "merge") {
            const envTarget = graph.environments.map((e) => e.Branch).find((b) => b && b !== branch && localBranches.some((x) => x.name === b));
            const dev = localBranches.find((b) => b.name === "develop" && branch !== "develop");
            setDialog({ type: "merge", source: branch, target: (/^(feature|fix|hotfix)\//.test(branch) && dev ? dev.name : envTarget) || ((_a = localBranches.find((b) => b.name !== branch)) === null || _a === void 0 ? void 0 : _a.name) });
        }
        else if (action === "deploy")
            setDialog({ type: "deploy", branch });
        else
            setDialog({ type: action, branch, from: branch });
    };
    dropRef.current = (name, over) => {
        if (over.startsWith("branch:"))
            setDialog({ type: "merge", source: name, target: over.slice(7) });
        else if (over.startsWith("action:"))
            runAction(over.slice(7), name);
    };
    const view = React.useMemo(() => {
        if (!graph)
            return { pos: new Map(), laneCount: 1 };
        const tip = (n) => { var _a; return (_a = graph.branches.find((b) => b.name === n && !b.remote)) === null || _a === void 0 ? void 0 : _a.commit; };
        const fullH = (h) => { var _a; return (h ? (_a = graph.commits.find((c) => c.hash.startsWith(h))) === null || _a === void 0 ? void 0 : _a.hash : null); };
        const order = ["main", "master", ...graph.environments.map((e) => e.Branch), "develop", graph.current];
        return layout(graph.commits, order.map((n) => fullH(tip(n))));
    }, [graph]);
    const colorOf = React.useCallback((name) => {
        var _a;
        const b = graph === null || graph === void 0 ? void 0 : graph.branches.find((x) => x.name === name);
        if (!b)
            return null;
        const p = view.pos.get((_a = graph.commits.find((c) => c.hash.startsWith(b.commit))) === null || _a === void 0 ? void 0 : _a.hash);
        return p ? PALETTE[p.lane % PALETTE.length] : null;
    }, [graph, view]);
    const ctx = graph && app ? { appId: Number(appId), appCode: app.AppCode, serverId: Number(serverId), serverName: graph.server.ServerName, graph } : null;
    const onJob = (r, title) => setJobs((j) => [{ id: r.jobId, title, status: "Queued" }, ...j].slice(0, 6));
    const envOf = (name) => (graph === null || graph === void 0 ? void 0 : graph.environments.filter((e) => e.Branch === name)) || [];
    const list = [...localBranches, ...(showRemote ? remoteBranches : [])].filter((b) => !filter || b.name.toLowerCase().includes(filter.toLowerCase()));
    const commit = selected && (graph === null || graph === void 0 ? void 0 : graph.commits.find((c) => c.hash === selected));
    const commitRefs = commit ? [...graph.branches.filter((b) => commit.hash.startsWith(b.commit) || b.commit.startsWith(commit.hash.slice(0, 7))).map((b) => b.name), ...graph.tags.filter((t) => commit.hash.startsWith(t.commit) || t.commit.startsWith(commit.hash.slice(0, 7))).map((t) => "tag " + t.name)] : [];
    const fitZoom = () => {
        if (!graph || !fitWidth)
            return;
        const n = Math.max(1, graph.commits.length - 1);
        setZoom(clamp((fitWidth - PADX * 2 - 120) / (n * BASE_DX), 0.45, 1.8));
    };
    const selIsRemote = selBranch && remoteBranches.some((b) => b.name === selBranch);
    if (err && !graph)
        return React.createElement("div", { className: "gb-page" },
            React.createElement(Notice, { kind: "error" }, err),
            React.createElement("div", null,
                React.createElement(Button, { icon: Ic.Refresh, onClick: () => load(serverId) }, "Try again")));
    if (!graph || !app)
        return React.createElement("div", { className: "gb-page" },
            React.createElement("div", { className: "gb-loading" },
                React.createElement("span", { className: "gb-spin" }),
                " Reading repository\u2026"));
    return (React.createElement("div", { className: `gb-page ${full ? "full" : ""}` },
        React.createElement("div", { className: "gb-toolbar" },
            React.createElement("div", { className: "gb-toolbar-left" },
                full ? React.createElement("span", { className: "gb-title" },
                    app.DisplayName,
                    " \u00B7 Git branches") : null,
                React.createElement("label", { className: "gb-inline" },
                    "Repository on",
                    React.createElement("select", { value: serverId, onChange: (e) => load(e.target.value) }, servers.map((s) => React.createElement("option", { key: s.ServerId, value: s.ServerId }, s.ServerName)))),
                React.createElement("span", { className: "gb-pill" },
                    React.createElement(Ic.GitBranch, null),
                    " ",
                    graph.current),
                React.createElement("span", { className: "gb-pill" },
                    React.createElement(Ic.Commit, null),
                    " ",
                    short(graph.head)),
                graph.dirty ? React.createElement("span", { className: "gb-pill warn" },
                    React.createElement(Ic.Alert, null),
                    " ",
                    graph.dirty,
                    " uncommitted") : React.createElement("span", { className: "gb-pill ok" },
                    React.createElement(Ic.Check, null),
                    " clean"),
                graph.remotes.length ? null : React.createElement("span", { className: "gb-pill muted" }, "no remote")),
            React.createElement("div", { className: "gb-toolbar-right" },
                admin ? React.createElement(Button, { kind: "primary", icon: Ic.Plus, onClick: () => setDialog({ type: "create", from: graph.current }) }, "New branch") : React.createElement("span", { className: "gb-pill muted" }, "view only"),
                React.createElement("label", { className: "gb-check small gb-tags-toggle" },
                    React.createElement("input", { type: "checkbox", checked: showTags, onChange: (e) => setShowTags(e.target.checked) }),
                    "Tags"),
                React.createElement("div", { className: "gb-seg", role: "group", "aria-label": "Zoom" },
                    React.createElement(IconButton, { icon: Ic.ZoomOut, label: "Zoom out", onClick: () => setZoom((z) => clamp(+(z - 0.15).toFixed(2), 0.45, 1.8)) }),
                    React.createElement("button", { type: "button", className: "gb-zoom-val", onClick: () => setZoom(1), title: "Reset zoom" },
                        Math.round(zoom * 100),
                        "%"),
                    React.createElement(IconButton, { icon: Ic.ZoomIn, label: "Zoom in", onClick: () => setZoom((z) => clamp(+(z + 0.15).toFixed(2), 0.45, 1.8)) }),
                    React.createElement(IconButton, { icon: Ic.Fit, label: "Fit to width", onClick: fitZoom })),
                React.createElement(IconButton, { icon: Ic.Refresh, label: "Refresh", onClick: () => load(serverId), disabled: loading }),
                React.createElement(Button, { icon: full ? Ic.Shrink : Ic.Expand, onClick: () => setFull((f) => !f) }, full ? "Exit full screen" : "Full screen"))),
        err ? React.createElement(Notice, { kind: "error" }, err) : null,
        jobs.length ? (React.createElement("div", { className: "gb-jobs" }, jobs.map((j) => (React.createElement("a", { key: j.id, href: `#/jobs/${j.id}`, onClick: () => setFull(false), className: `gb-job ${j.status}` },
            ["Queued", "Running"].includes(j.status) ? React.createElement("span", { className: "gb-spin" }) : j.status === "Succeeded" ? React.createElement(Ic.Check, null) : React.createElement(Ic.X, null),
            React.createElement("span", null, j.title),
            React.createElement("span", { className: "gb-muted" },
                "#",
                j.id,
                " \u00B7 ",
                j.status),
            j.error ? React.createElement("span", { className: "gb-err-text" }, j.error) : null))))) : null,
        React.createElement("div", { className: "gb-layout" },
            React.createElement("aside", { className: "gb-side" },
                React.createElement("div", { className: "gb-side-head" },
                    React.createElement("div", { className: "gb-search" },
                        React.createElement(Ic.Search, null),
                        React.createElement("input", { placeholder: "Filter branches", value: filter, onChange: (e) => setFilter(e.target.value) })),
                    React.createElement("label", { className: "gb-check small" },
                        React.createElement("input", { type: "checkbox", checked: showRemote, onChange: (e) => setShowRemote(e.target.checked) }),
                        "Remote")),
                React.createElement("ul", { className: "gb-branches" },
                    list.map((b) => {
                        const dropKey = `branch:${b.name}`;
                        return (React.createElement("li", { key: b.name, "data-drop": b.remote ? undefined : dropKey, "data-branch": b.name, className: `gb-branch ${b.name === graph.current ? "current" : ""} ${selBranch === b.name ? "selected" : ""} ${drag && !b.remote && drag.name !== b.name ? "droppable" : ""} ${(drag === null || drag === void 0 ? void 0 : drag.over) === dropKey ? "is-over" : ""} ${(drag === null || drag === void 0 ? void 0 : drag.name) === b.name ? "dragging" : ""} ${admin ? "grab" : ""}`, onPointerDown: (e) => onPress(e, b.name), onDragStart: (e) => e.preventDefault(), onClick: () => { var _a; if (suppressClick.current)
                                return; setSelBranch(b.name); setSelected(((_a = graph.commits.find((c) => c.hash.startsWith(b.commit))) === null || _a === void 0 ? void 0 : _a.hash) || null); } },
                            React.createElement("span", { className: "gb-dot", style: { background: colorOf(b.name) || "var(--dim)" } }),
                            React.createElement("div", { className: "gb-branch-main" },
                                React.createElement("div", { className: "gb-branch-name" }, b.name),
                                React.createElement("div", { className: "gb-branch-meta" },
                                    short(b.commit),
                                    " \u00B7 ",
                                    fmtDate(b.date),
                                    b.track ? ` · ${b.track}` : "")),
                            React.createElement("div", { className: "gb-branch-tags" },
                                b.name === graph.current ? React.createElement("span", { className: "gb-tag cur" }, "checked out") : null,
                                b.remote ? React.createElement("span", { className: "gb-tag" }, "remote") : null,
                                envOf(b.name).map((e) => React.createElement("span", { key: e.EnvId, className: `gb-tag ${e.IsProduction ? "prod" : ""}` }, e.EnvName))),
                            admin ? React.createElement(Ic.Grip, { className: "gb-grip" }) : null));
                    }),
                    !list.length ? React.createElement("li", { className: "gb-empty" }, "No branches match") : null)),
            React.createElement("section", { className: "gb-main" },
                admin ? (React.createElement("div", { className: `gb-dock ${drag ? "active" : ""}` },
                    React.createElement("div", { className: "gb-dock-hint" },
                        React.createElement("span", null, drag ? React.createElement(React.Fragment, null,
                            "Drop ",
                            React.createElement("b", null, drag.name),
                            " on an action, or on another branch to merge it there")
                            : selBranch ? React.createElement(React.Fragment, null,
                                "Selected ",
                                React.createElement("b", null, selBranch),
                                " \u2014 click an action, or drag any branch")
                                : React.createElement(React.Fragment, null, "Drag a branch onto an action or onto another branch to merge \u2014 or click a branch, then an action")),
                        selBranch && !drag ? React.createElement("button", { type: "button", className: "gb-link", onClick: () => setSelBranch(null) }, "Clear") : null),
                    React.createElement("div", { className: "gb-dock-tiles" }, ACTIONS.map((a) => {
                        const key = `action:${a.id}`;
                        const disabled = !drag && (!selBranch || (selIsRemote && ["checkout", "delete"].includes(a.id)));
                        return (React.createElement("button", { type: "button", key: a.id, "data-drop": key, disabled: disabled && !drag, className: `gb-tile ${a.danger ? "danger" : ""} ${(drag === null || drag === void 0 ? void 0 : drag.over) === key ? "is-over" : ""}`, onClick: () => selBranch && runAction(a.id, selBranch) },
                            React.createElement(a.icon, { size: 18 }),
                            React.createElement("span", null,
                                React.createElement("b", null, a.label),
                                React.createElement("small", null, a.hint))));
                    })))) : null,
                React.createElement(Graph, { graph: graph, view: view, selected: selected, onSelect: setSelected, drag: drag, onPress: onPress, zoom: zoom, admin: admin, setFitWidth: setFitWidth, showTags: showTags }),
                commit ? (React.createElement("div", { className: "gb-commit" },
                    React.createElement("div", { className: "gb-commit-info" },
                        React.createElement("code", null, commit.hash),
                        React.createElement("h4", null, commit.subject),
                        React.createElement("span", { className: "gb-muted" },
                            commit.author,
                            " \u00B7 ",
                            fmtDate(commit.date),
                            commit.parents.length > 1 ? " · merge commit" : ""),
                        commitRefs.length ? React.createElement("div", { className: "gb-commit-refs" }, commitRefs.map((r) => React.createElement("span", { key: r, className: `gb-mini ${r.startsWith("tag ") ? "tag" : ""}` }, r.replace(/^tag /, "")))) : null),
                    React.createElement("div", { className: "gb-commit-actions" },
                        React.createElement(Button, { kind: "ghost", icon: Ic.Copy, onClick: () => { var _a; return (_a = navigator.clipboard) === null || _a === void 0 ? void 0 : _a.writeText(commit.hash); } }, "Copy hash"),
                        admin ? React.createElement(Button, { kind: "ghost", icon: Ic.Plus, onClick: () => setDialog({ type: "create", from: commit.hash }) }, "Branch here") : null,
                        admin ? React.createElement(Button, { icon: Ic.Rocket, onClick: () => setDialog({ type: "deploy", branch: graph.current, commit: commit.hash }) }, "Deploy this commit") : null))) : React.createElement("p", { className: "gb-muted small gb-foot" },
                    "Click a commit for details \u00B7 newest commits on the right \u00B7 ",
                    graph.commits.length,
                    " commits, ",
                    localBranches.length,
                    " local branches, ",
                    graph.tags.length,
                    " tags \u00B7 pushing is not available in the console"))),
        drag ? (React.createElement("div", { className: "gb-ghost", style: { left: drag.x + 14, top: drag.y + 14 } },
            React.createElement(Ic.GitBranch, null),
            " ",
            React.createElement("b", null, drag.name),
            drag.over ? React.createElement("span", { className: "gb-ghost-to" }, drag.over.startsWith("branch:") ? React.createElement(React.Fragment, null,
                "merge into ",
                React.createElement("b", null, drag.over.slice(7))) : ACTION_TEXT[drag.over.slice(7)]) : null)) : null,
        (dialog === null || dialog === void 0 ? void 0 : dialog.type) === "merge" ? React.createElement(MergeDialog, { ctx: ctx, source: dialog.source, target: dialog.target, onClose: () => setDialog(null), onJob: onJob }) : null,
        (dialog === null || dialog === void 0 ? void 0 : dialog.type) === "deploy" ? React.createElement(DeployDialog, { ctx: ctx, branch: dialog.branch, commit: dialog.commit, onClose: () => setDialog(null) }) : null,
        ["create", "checkout", "delete"].includes(dialog === null || dialog === void 0 ? void 0 : dialog.type) ? React.createElement(SimpleAction, { ctx: ctx, kind: dialog.type, branch: dialog.branch, from: dialog.from, onClose: () => setDialog(null), onJob: onJob }) : null));
}
const roots = new WeakMap();
window.fleetBranches = {
    mount(el, { appId }) {
        let root = roots.get(el);
        if (!root) {
            root = createRoot(el);
            roots.set(el, root);
        }
        root.render(React.createElement(BranchesPage, { appId: appId, key: appId }));
    },
    unmount(el) { const root = roots.get(el); if (root) {
        root.unmount();
        roots.delete(el);
    } },
};
