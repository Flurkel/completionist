"use strict";
// Completionist — the admin panel (#tab-admin): a full page with its own tabs.
//   Admins and the creator: Overview (numbers, charts, server usage), Players (roles, block,
//   limits), Tickets (bug reports, ideas, questions with answers), Errors, Beta (versions,
//   tester feedback, tester codes), Switches, Messages (bars for everyone), Game times.
//   Testers: only "Beta" (their update channel, What's new and the tour).
// The server checks the role on every request (supabase/functions/admin): the app only hides buttons.
// Uses app.js (el, $, uiIcon, toast, call, invoke, listen, num, ago, dateStr, showPage, navNote,
// openProfile) and server.js (window.Server), beta.js (window.Beta).

(function () {
  const SUBS = [
    ["overview", "Overview", "chart"],
    ["players", "Players", "users"],
    ["tickets", "Tickets", "inbox"],
    ["errors", "Errors", "bug"],
    ["beta", "Beta", "flask"],
    ["switches", "Switches", "toggle"],
    ["messages", "Messages", "megaphone"],
    ["times", "Game times", "clock"],
  ];
  const ROLE_NAMES = { creator: "Creator", admin: "Admin", tester: "Tester", player: "Player", user: "Player" };
  const STATUS = { new: "New", working: "Looking at it", done: "Done", wontfix: "Won't do" };
  const KINDS = { bug: ["bug", "Bug"], idea: ["lightbulb", "Idea"], question: ["help", "Question"] };
  const ERROR_KINDS = { error: "In the window", crash: "Crash in the app", sync: "Refresh failed", app: "App" };
  const APP_INFO_NAMES = { version: "Version", os: "Windows", channel: "Update channel", page: "Page", lastError: "Last error" };
  const MSG_STYLES = { info: ["megaphone", "Info"], warning: ["warning", "Warning"], good: ["check", "Good news"] };

  const S = {
    sub: "overview",
    me: null,              // get_role: role, steamId, channel, version, isBeta
    data: {}, error: {}, loading: {},
    activityTable: false,
    players: { q: "", filter: "all", sort: "seen" },
    player: null,          // the open player window: { id, data, error }
    tk: { filter: "look", kind: "all", q: "", openId: null, detail: null, error: "", reply: "", after: "" },
    errOpen: new Set(),
    beta: { version: null, feedback: null, feedbackError: "", newCodes: null },
    codeForm: { count: "1", uses: "1", days: "30", note: "" },
    msgForm: { text: "", style: "info", audience: "all", days: "7" },
    timesOdd: true,
    channelText: "", channelUpdate: null, channelBusy: false,
  };

  const api = (method, path, body) => window.Server.api(method, path, body);
  // Like app.js's num(), but a missing number from the server shows as 0 instead of breaking the page.
  const num = x => (Number(x) || 0).toLocaleString("en-US");
  const isAdminRole = r => r === "admin" || r === "creator";
  const isTesterRole = r => r === "tester" || isAdminRole(r);
  const admin = () => isAdminRole(S.me?.role);
  const plural = n => n === 1 ? "" : "s";
  const visible = () => !$("tab-admin").classList.contains("hidden");

  // ---------- Formatting ----------
  function compact(n) {
    n = Number(n) || 0;
    if (Math.abs(n) < 10000) return num(n);
    if (Math.abs(n) < 1e6) return (n / 1000).toFixed(n < 100000 ? 1 : 0).replace(/\.0$/, "") + "K";
    return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  }
  function bytes(b) {
    b = Number(b) || 0;
    if (b < 1048576) return Math.round(b / 1024) + " KB";
    if (b < 1073741824) return (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + " MB";
    return (b / 1073741824).toFixed(2) + " GB";
  }
  const minutesText = m => m ? (m < 600 ? (m / 60).toFixed(1) : num(Math.round(m / 60))) + " h" : "–";
  const unix = iso => (Date.parse(iso) || 0) / 1000;
  const when = iso => {
    const t = unix(iso);
    if (!t) return "never";
    return Date.now() / 1000 - t > 30 * 86400 ? dateStr(t) : ago(t);
  };
  const fullDate = iso => unix(iso) ? dateStr(unix(iso)) : "–";
  function localDay(day) {
    const [y, m, d] = String(day).split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  }
  const shortDay = day => localDay(day).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const longDay = day => localDay(day).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

  /** Version numbers in release order (0.5.0 > 0.5.0-beta.4 > 0.5.0-beta.3 > 0.4.0). */
  function parseVersion(v) {
    const [main, pre] = String(v || "").split("-");
    const n = main.split(".").map(x => parseInt(x, 10) || 0);
    while (n.length < 3) n.push(0);
    return { n, pre: pre || "", preNum: pre ? parseInt(pre.split(".").pop(), 10) || 0 : 0, empty: !v };
  }
  function cmpVersion(a, b) {
    const x = parseVersion(a), y = parseVersion(b);
    if (x.empty !== y.empty) return x.empty ? -1 : 1;
    for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] - y.n[i];
    if (!x.pre !== !y.pre) return x.pre ? -1 : 1;
    return x.preNum - y.preNum;
  }

  // ---------- Small parts ----------
  const roleChip = role => el("span", { className: "role-chip r-" + (ROLE_NAMES[role] ? role : "player"), textContent: ROLE_NAMES[role] || "Player" });
  const statusChip = status => el("span", { className: "status-chip st-" + (STATUS[status] ? status : "new"), textContent: STATUS[status] || "New" });
  const kindChip = kind => el("span", { className: "kind-chip" }, uiIcon((KINDS[kind] || KINDS.question)[0]), (KINDS[kind] || KINDS.question)[1]);
  const betaChip = v => String(v || "").includes("-") ? el("span", { className: "chip-soft beta", textContent: "Beta" }) : null;
  function avatar(url, name, size = 32) {
    const box = el("span", { className: "avatar", style: `width:${size}px;height:${size}px` });
    const letter = () => box.replaceChildren(el("span", { textContent: (String(name || "?").trim()[0] || "?").toUpperCase() }));
    if (url) {
      const img = el("img", { src: url, alt: "", loading: "lazy" });
      img.onerror = letter;
      box.append(img);
    } else letter();
    return box;
  }
  function seg(options, current, onPick, label) {
    return el("div", { className: "seg", role: "group", "aria-label": label }, ...options.map(([id, text]) =>
      el("button", { type: "button", className: current === id ? "on" : "", "aria-pressed": String(current === id), onclick: () => onPick(id) }, text)));
  }
  function problem(text, retry) {
    return el("div", { className: "empty error-box" }, el("p", { textContent: text }),
      retry ? el("button", { className: "btn small", type: "button", textContent: "Try again", onclick: retry }) : null);
  }
  const loadingBox = what => el("div", { className: "empty", textContent: `Loading ${what}…` });
  function copyText(text, what = "Copied") {
    navigator.clipboard.writeText(text).then(() => toast(what, "ok"), () => toast("Could not copy. Select the text and press Ctrl+C.", "error"));
  }

  // ---------- Opening, tabs, loading ----------
  async function open(sub) {
    showPage("tab-admin");
    // Set the tab before waiting: Back / Forward read it right away (app.js currentView).
    if (sub && SUBS.some(([id]) => id === sub)) S.sub = sub;
    try { S.me = await invoke("get_role"); } catch { S.me = S.me || { role: "user" }; }
    if (!isTesterRole(S.me.role)) {
      $("adminTabs").hidden = true;
      $("adminBody").replaceChildren(problem("The admin panel is only for testers and admins."));
      navNote();
      return;
    }
    if (!admin()) S.sub = "beta";
    drawFrame();
    draw();
    navNote();
    load(S.sub);
  }
  function pick(sub) {
    if (S.sub === sub) return;
    S.sub = sub;
    drawTabs();
    draw();
    navNote();
    window.scrollTo(0, 0);
    load(sub);
  }

  function drawFrame() {
    $("adminTitle").replaceChildren(admin() ? "Admin panel " : "Beta panel ", roleChip(S.me.role));
    $("adminLead").textContent = admin()
      ? "Everything about the players, their reports and the server. Only admins can see this."
      : "You are a tester: load test versions, try the changes and tell the team what you think.";
    $("adminReload").hidden = false;
    drawTabs();
  }

  function drawTabs() {
    const box = $("adminTabs");
    box.hidden = !admin();
    if (!admin()) return;
    const a = window.Server.live.admin || {};
    const badge = { tickets: Number(a.tickets) || 0, errors: Number(a.errors) || 0 };
    box.replaceChildren(...SUBS.map(([id, label, icon]) =>
      el("button", { type: "button", role: "tab", className: S.sub === id ? "on" : "", "aria-selected": String(S.sub === id), onclick: () => pick(id) },
        uiIcon(icon), label, badge[id] ? el("span", { className: "count-badge", textContent: String(badge[id]) }) : null)));
  }
  window.Server.onChange(() => { if (visible() && S.me) drawTabs(); });

  const LOADERS = {
    overview: () => api("GET", "admin/overview"),
    players: () => api("GET", "admin/players"),
    tickets: () => api("GET", "admin/tickets"),
    errors: () => api("GET", "admin/errors"),
    versions: () => api("GET", "admin/versions"),
    invites: () => api("GET", "admin/invites"),
    switches: () => api("GET", "admin/switches"),
    messages: () => api("GET", "admin/announcements"),
    times: () => api("GET", `admin/times?odd=${S.timesOdd ? 1 : 0}`),
  };
  const SUB_DATA = { beta: ["versions", "invites"] };

  function load(sub) {
    if (sub === "beta" && !admin()) { draw(); return; }
    if (!window.Server.live.connected && window.Server.live.ready) { draw(); return; }
    for (const key of SUB_DATA[sub] || [sub]) fetchData(key);
  }
  async function fetchData(key) {
    if (S.loading[key]) return;
    S.loading[key] = true;
    if (visible()) draw();
    try {
      S.data[key] = await LOADERS[key]();
      S.error[key] = "";
    } catch (e) {
      S.error[key] = String(e);
    }
    S.loading[key] = false;
    if (key === "tickets" && S.sub === "tickets" && S.tk.openId == null) {
      const first = visibleTickets()[0];
      if (first) openTicket(first.id);
    }
    if (key === "errors") window.Server.hello(); // the bell forgets errors you have seen
    if (visible()) draw();
  }
  /** Data that changed because of something you did: loaded again next time. */
  const forget = (...keys) => keys.forEach(k => delete S.data[k]);

  function draw() {
    if (!S.me) return;
    let body;
    if (S.sub !== "beta" && window.Server.live.ready && !window.Server.live.connected) {
      body = el("div", { className: "panel help-connect" }, el("h3", {}, uiIcon("lock"), " Connect to the Completionist server"),
        el("p", { className: "muted", textContent: "The admin panel reads everything from the server. Connect first: Settings → App → Steam connection → Connect to the Completionist server." }));
    } else {
      const DRAW = { overview: drawOverview, players: drawPlayers, tickets: drawTickets, errors: drawErrors, beta: drawBeta,
        switches: drawSwitches, messages: drawMessages, times: drawTimes };
      body = DRAW[S.sub]();
    }
    const keys = SUB_DATA[S.sub] || [S.sub];
    $("adminBody").classList.toggle("refreshing", keys.some(k => S.loading[k] && S.data[k]));
    $("adminBody").replaceChildren(...[].concat(body).filter(Boolean));
  }

  /** The data for one tab: [data] when it is there, or a box saying it is loading or failed. */
  function need(key, what) {
    if (S.data[key]) return [S.data[key], null];
    if (S.error[key]) return [null, problem(S.error[key], () => fetchData(key))];
    return [null, loadingBox(what)];
  }

  $("adminReload").onclick = () => {
    if (S.sub === "beta" && S.beta.version && admin()) {
      S.beta.feedback = null;
      loadFeedback(S.beta.version);
    }
    if (S.sub === "overview") Object.assign(DL, { rows: null, error: "" });
    load(S.sub);
    window.Server.hello();
  };

  // ======================================================================
  // Overview
  // ======================================================================
  function drawOverview() {
    const [d, wait] = need("overview", "the numbers");
    if (!d) return wait;
    const A = d.attention || {}, L = d.limits || {};
    const out = [];
    const look = [];
    if (A.newTickets) look.push(el("button", { className: "btn small", type: "button", onclick: () => pick("tickets") }, uiIcon("inbox"), ` ${num(A.newTickets)} ticket${plural(A.newTickets)} to look at`));
    if (A.newErrors) look.push(el("button", { className: "btn small", type: "button", onclick: () => pick("errors") }, uiIcon("bug"), ` ${num(A.newErrors)} new error${plural(A.newErrors)}`));
    if (look.length) out.push(el("div", { className: "attention" }, uiIcon("bell"), el("b", { textContent: "Needs a look" }), ...look));

    const newWeek = Number(d.newWeek) || 0;
    out.push(el("div", { className: "kpis" },
      kpi("Players", d.players, newWeek ? [el("span", { className: "delta up" }, uiIcon("arrowUp"), num(newWeek)), " new this week"] : "no new players this week"),
      kpi("Opened the app today", d.activeToday, "today so far"),
      kpi("Last 7 days", d.activeWeek, "players who opened the app"),
      kpi("Last 30 days", d.activeMonth, d.players ? `${Math.round(d.activeMonth / d.players * 100)}% of all players` : "")));
    out.push(activityPanel(d.days || []));
    out.push(el("div", { className: "admin-cols" }, versionsPanel(d.versions || []), usagePanel(d.usage || {}, L)));
    out.push(el("div", { className: "facts" },
      fact("users", `${num(d.beta)} on the beta channel`, () => showPlayers("beta")),
      fact("flask", `${num(d.testers)} tester${plural(d.testers)}`, () => showPlayers("testers")),
      fact("shield", `${num(d.admins)} admin${plural(d.admins)}`, () => showPlayers("admins")),
      fact("ban", `${num(d.blocked)} blocked`, () => showPlayers("blocked")),
      fact("bug", `${num(A.errorsWeek)} error report${plural(A.errorsWeek)} this week`, () => pick("errors")),
      fact("inbox", `${num(A.openTickets)} open ticket${plural(A.openTickets)}`, () => { S.tk.filter = "open"; pick("tickets"); })));
    out.push(downloadsPanel());
    return out;
  }
  function kpi(label, value, sub) {
    return el("div", { className: "kpi" },
      el("div", { className: "kpi-label", textContent: label }),
      el("div", { className: "kpi-value", textContent: compact(value) }),
      sub ? el("div", { className: "kpi-sub" }, ...[].concat(sub)) : null);
  }
  const fact = (icon, text, onclick) => el("button", { type: "button", className: "fact", onclick }, uiIcon(icon), text);
  function showPlayers(filter) {
    S.players.filter = filter;
    pick("players");
  }

  // ---------- Chart: players per day ----------
  // Two small charts over the same 30 days, each with its own axis (never two scales in one chart).
  // Columns in the quiet text color, today in the accent; hover, focus + arrow keys read each day.
  function activityPanel(days) {
    const panel = el("div", { className: "panel vz-panel" });
    const draw_ = () => panel.replaceChildren(
      el("div", { className: "vz-head" },
        el("h3", { textContent: "Players per day" }),
        el("span", { className: "muted small", textContent: "last 30 days" }),
        el("span", { className: "spacer" }),
        el("button", { className: "link small", type: "button", textContent: S.activityTable ? "Show as chart" : "Show as table",
          onclick: () => { S.activityTable = !S.activityTable; draw_(); } })),
      S.activityTable ? daysTable(days) : linkedCharts(days, [["active", "Opened the app"], ["new", "New players"]]));
    draw_();
    return panel;
  }

  function daysTable(days) {
    return el("div", { className: "table-scroll" }, el("table", { className: "admin-table compact" },
      el("thead", {}, el("tr", {}, el("th", { textContent: "Day" }), el("th", { className: "num", textContent: "Opened the app" }), el("th", { className: "num", textContent: "New players" }))),
      el("tbody", {}, ...days.slice().reverse().map((d, i) => el("tr", {},
        el("td", { textContent: i === 0 ? "Today" : longDay(d.day) }),
        el("td", { className: "num", textContent: num(Number(d.active) || 0) }),
        el("td", { className: "num", textContent: num(Number(d.new) || 0) }))))));
  }

  /** The top of a count axis: close above the highest value, and its half (the middle line) is a whole number too. */
  function niceTop(v) {
    if (v <= 4) return 4;
    const p = 10 ** Math.floor(Math.log10(v));
    const steps = p >= 100 ? [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] : p >= 10 ? [1, 2, 3, 4, 5, 6, 8, 10] : [1, 2, 4, 6, 8, 10];
    for (const m of steps) if (m * p >= v) return m * p;
    return 10 * p;
  }

  /** One column chart (one series). `labelDays` = the day text for each column (aria + tooltip). */
  function columnChart(values, title, { height = 96, accentLast = true } = {}) {
    const n = values.length, last = n - 1;
    const max = Math.max(0, ...values);
    const top = niceTop(max);
    const peak = values.lastIndexOf(max);
    // Direct labels only on the last day and the (newest) highest day: not when the two would touch.
    const peakLabel = peak !== last && (last - peak >= 2 || (max - (values[last] || 0)) / top > 0.25);
    const slots = values.map((v, i) => {
      const h = v / top * 100;
      const label = v > 0 && (i === last || (i === peak && peakLabel))
        ? el("span", { className: "vz-val", textContent: compact(v), style: `bottom:calc(${h}% + 3px)` }) : null;
      return el("div", { className: "vz-slot" + (accentLast && i === last ? " hi" : "") }, v > 0 ? el("i", { style: `height:${h}%` }) : null, label);
    });
    const cols = el("div", { className: "vz-cols" }, ...slots);
    const plot = el("div", { className: "vz-plot", tabindex: "0", role: "img", style: `height:${height}px`,
      "aria-label": `${title}, per day: highest ${num(max)}, last day ${num(values[last] || 0)}. Arrow keys read each day.` },
      el("div", { className: "vz-grid", "aria-hidden": "true" }, ...[top, top / 2, 0].map(t => el("div", { className: "vz-gl" }, el("span", { textContent: compact(t) })))),
      cols);
    const fig = el("figure", { className: "vz" }, el("figcaption", { textContent: title }), plot);
    return {
      el: fig, plot,
      mark(i) {
        slots.forEach((s, j) => s.classList.toggle("on", j === i));
        fig.classList.toggle("marking", i >= 0);
      },
      indexAt(x) {
        const r = cols.getBoundingClientRect();
        return Math.max(0, Math.min(n - 1, Math.floor((x - r.left) / (r.width / n))));
      },
      slotRect: i => slots[i].getBoundingClientRect(),
    };
  }

  /** Charts over the same days: one hover marks the day in all of them, one tooltip with every number. */
  function linkedCharts(days, series, { names } = {}) {
    const wrap = el("div", { className: "vz-pair" });
    const tip = el("div", { className: "vz-tip", hidden: true, role: "status", "aria-live": "polite" });
    const charts = series.map(([key, title]) => columnChart(days.map(d => Number(d[key]) || 0), title));
    const dayText = i => names ? names[i] : i === days.length - 1 ? "Today (so far)" : longDay(days[i].day);
    let current = -1;
    const show = i => {
      current = i;
      for (const c of charts) c.mark(i);
      if (i < 0 || !days[i]) { tip.hidden = true; return; }
      tip.replaceChildren(el("div", { className: "vz-tip-day", textContent: dayText(i) }),
        ...series.map(([key, title]) => el("div", { className: "vz-tip-row" }, el("b", { textContent: num(Number(days[i][key]) || 0) }), " " + title.toLowerCase())));
      tip.hidden = false;
      const slot = charts[0].slotRect(i), box = wrap.getBoundingClientRect();
      const x = slot.left + slot.width / 2 - box.left;
      tip.style.left = `${Math.min(Math.max(x, 80), box.width - 80)}px`;
    };
    for (const c of charts) {
      c.plot.addEventListener("pointermove", e => show(c.indexAt(e.clientX)));
      c.plot.addEventListener("pointerleave", () => show(-1));
      c.plot.addEventListener("focus", () => show(current < 0 ? days.length - 1 : current));
      c.plot.addEventListener("blur", () => show(-1));
      c.plot.addEventListener("keydown", e => {
        const to = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: days.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        show(Math.max(0, Math.min(days.length - 1, to)));
      });
    }
    const n = days.length;
    const xs = n ? [0, Math.floor((n - 1) / 2), n - 1] : [];
    const axis = el("div", { className: "vz-x", "aria-hidden": "true" }, ...xs.map((i, k) => el("span", {
      className: k === 0 ? "first" : k === 2 ? "last" : "", style: k === 1 ? `left:${(i + 0.5) / n * 100}%` : null,
      textContent: names ? names[i] : i === n - 1 ? "Today" : shortDay(days[i].day) })));
    wrap.append(...charts.map(c => c.el), el("div", { className: "vz-x-wrap" }, axis), tip);
    return wrap;
  }

  // ---------- Versions in use (bars) and server usage (meters) ----------
  function versionsPanel(list) {
    const rows = list.slice().sort((a, b) => cmpVersion(b.version, a.version));
    const max = Math.max(1, ...rows.map(r => Number(r.players) || 0));
    const total = rows.reduce((t, r) => t + (Number(r.players) || 0), 0);
    const newest = rows.find(r => r.version)?.version;
    const shown = rows.slice(0, 8), rest = rows.slice(8);
    return el("div", { className: "panel" },
      el("div", { className: "panel-head" }, el("h3", { textContent: "Versions in use" }), el("span", { className: "muted small", textContent: "players seen in the last 30 days" })),
      rows.length ? el("div", { className: "bar-list" }, ...shown.map(r => {
        const n = Number(r.players) || 0;
        return el("div", { className: "bar-row" + (r.version && r.version === newest ? " hi" : ""), title: `${r.version || "Unknown"}: ${num(n)} player${plural(n)} (${total ? Math.round(n / total * 100) : 0}%)` },
          el("span", { className: "bar-name" }, r.version ? r.version : el("span", { className: "muted", textContent: "Older app (no version)" }),
            betaChip(r.version), r.version && r.version === newest ? el("span", { className: "muted small", textContent: " newest" }) : null),
          el("span", { className: "bar-track" }, el("i", { style: `width:${n / max * 100}%` })),
          el("span", { className: "bar-num", textContent: num(n) }));
      })) : el("p", { className: "muted", textContent: "No players in the last 30 days." }),
      rest.length ? el("p", { className: "muted small", textContent: `+ ${rest.length} older version${plural(rest.length)} with ${num(rest.reduce((t, r) => t + (Number(r.players) || 0), 0))} players` }) : null,
      el("p", { className: "muted small", textContent: "Players on versions before 0.5.0-beta.4 don't send their version." }));
  }

  // ---------- Downloads, from GitHub's public numbers (also players without an account) ----------
  const DL = { rows: null, busy: false, error: "" };
  async function loadDownloads() {
    if (DL.busy) return;
    DL.busy = true;
    DL.error = "";
    try { DL.rows = await invoke("github_downloads"); } catch (e) { DL.error = String(e); }
    DL.busy = false;
    if (visible() && S.sub === "overview") draw();
  }
  function downloadsPanel() {
    if (!DL.rows && !DL.error) loadDownloads();
    const head = el("div", { className: "panel-head" }, el("h3", { textContent: "Downloads" }),
      el("span", { className: "muted small", textContent: "from GitHub: everybody, also players without an account" }));
    if (!DL.rows) {
      return el("div", { className: "panel" }, head, el("p", { className: "muted",
        textContent: DL.error ? `GitHub did not answer (${DL.error}).` : "Asking GitHub…" }));
    }
    const sum = key => DL.rows.reduce((t, r) => t + (Number(r[key]) || 0), 0);
    const shown = DL.rows.slice(0, 8);
    return el("div", { className: "panel" }, head,
      el("div", { className: "kpis small-kpis" },
        kpi("Installer downloads", sum("installers"), "new installs + automatic updates, all versions"),
        kpi("App starts", sum("checks"), "each start checks for an update once")),
      el("div", { className: "table-scroll" }, el("table", { className: "admin-table compact" },
        el("thead", {}, el("tr", {}, ...["Version", "Out since", "Installer downloads", "App starts"].map((h, i) =>
          el("th", { className: i >= 2 ? "num" : "", textContent: h })))),
        el("tbody", {}, ...shown.map(r => el("tr", {},
          el("td", {}, r.version, betaChip(r.version)),
          el("td", { textContent: r.published ? longDay(r.published.slice(0, 10)) : "" }),
          el("td", { className: "num", textContent: num(Number(r.installers) || 0) }),
          el("td", { className: "num", textContent: num(Number(r.checks) || 0) })))))),
      el("p", { className: "muted small", textContent: "App starts are counted on the version that was newest at that moment (per channel), so they show how much the app is used, not who uses which version. GitHub counts every download, also repeats by the same person." }));
  }

  function usagePanel(u, L) {
    return el("div", { className: "panel" },
      el("div", { className: "panel-head" }, el("h3", { textContent: "Server usage" }), el("span", { className: "muted small", textContent: "against the free limits" })),
      el("div", { className: "meter-list" },
        meterRow("Steam requests today", u.steamToday, L.steamPerDay, compact, "Steam allows 100,000 requests a day for the server's key."),
        meterRow("Server calls this month", u.functionsMonth, L.functionsPerMonth, compact, "The Supabase free plan allows 500,000 function calls a month."),
        meterRow("Database size", u.databaseBytes, L.databaseBytes, bytes, `The Supabase free plan allows 500 MB. About 12 MB of it is Supabase's own system data, even without players. Screenshots use ${bytes(u.shotsBytes)}.`)),
      el("p", { className: "muted small", textContent: `Database: about 12 MB is Supabase's own system data (there even with 0 players); a player adds only about 25 KB a year, a screenshot 0.2 to 2 MB. Steam requests this month: ${num(Number(u.steamMonth) || 0)} · Screenshots: ${bytes(u.shotsBytes)} · Limit per player: ${num(Number(L.playerPerDay) || 0)} Steam requests a day` }));
  }
  function meterRow(name, value, limit, fmt, about) {
    value = Number(value) || 0;
    const f = limit ? value / limit : 0;
    const level = f >= 0.9 ? "bad" : f >= 0.7 ? "warn" : "";
    return el("div", { className: "meter-row " + level, title: about },
      el("div", { className: "meter-top" }, el("span", { textContent: name }),
        el("span", { className: "meter-num" }, el("b", { textContent: fmt(value) }), ` of ${fmt(limit)}`)),
      el("div", { className: "meter", role: "meter", "aria-label": name, "aria-valuemin": "0", "aria-valuemax": String(limit || 0), "aria-valuenow": String(value) },
        el("i", { style: `width:${Math.min(1, f) * 100}%` })),
      level ? el("div", { className: "meter-state" }, uiIcon("warning"), level === "bad" ? " Almost at the limit" : " Getting close to the limit") : null);
  }

  // ======================================================================
  // Players
  // ======================================================================
  const PLAYER_FILTERS = [
    ["all", "All", () => true],
    ["today", "Online today", p => Date.now() - Date.parse(p.lastSeen) < 86400_000],
    ["testers", "Testers", p => p.role === "tester"],
    ["admins", "Admins", p => isAdminRole(p.role)],
    ["beta", "Beta", p => p.channel === "beta"],
    ["blocked", "Blocked", p => p.blocked],
  ];
  const PLAYER_SORTS = {
    seen: ["Last online", (a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen)],
    new: ["Newest players", (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)],
    days: ["Most active", (a, b) => b.days30 - a.days30 || Date.parse(b.lastSeen) - Date.parse(a.lastSeen)],
    name: ["Name", (a, b) => String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base" })],
  };

  function drawPlayers() {
    const [list, wait] = need("players", "the players");
    if (!list) return wait;
    const P = S.players;
    const tableBox = el("div");
    const fill = () => tableBox.replaceChildren(playersTable(list));
    const search = el("input", { type: "search", placeholder: "Search by name or SteamID", value: P.q, "aria-label": "Search players" });
    search.addEventListener("input", () => { P.q = search.value; fill(); });
    const tools = el("div", { className: "tools" }, search,
      el("div", { className: "seg", role: "group", "aria-label": "Show" }, ...PLAYER_FILTERS.map(([id, label, test]) => {
        const n = list.filter(test).length;
        return el("button", { type: "button", className: P.filter === id ? "on" : "", "aria-pressed": String(P.filter === id),
          onclick: () => { P.filter = id; draw(); } }, label, el("span", { className: "seg-count", textContent: num(n) }));
      })),
      el("select", { "aria-label": "Sort players", onchange: e => { P.sort = e.target.value; fill(); } },
        ...Object.entries(PLAYER_SORTS).map(([id, [label]]) => el("option", { value: id, textContent: label, selected: P.sort === id }))));
    fill();
    return [tools, tableBox, playersInvites()];
  }

  function playersTable(list) {
    const P = S.players;
    const test = (PLAYER_FILTERS.find(f => f[0] === P.filter) || PLAYER_FILTERS[0])[2];
    const q = P.q.trim().toLowerCase();
    const rows = list.filter(p => test(p) && (!q || String(p.name || "").toLowerCase().includes(q) || String(p.steamId).includes(q)))
      .sort(PLAYER_SORTS[P.sort]?.[1] || PLAYER_SORTS.seen[1]);
    if (!rows.length) return el("div", { className: "empty", textContent: "No players found." });
    const shown = rows.slice(0, 300);
    return el("div", { className: "panel flush table-wrap" }, el("table", { className: "admin-table" },
      el("thead", {}, el("tr", {}, ...["Player", "Role", "Version", "Windows", "First seen", "Last online", "Days (30)", "Tickets"].map((h, i) =>
        el("th", { className: i >= 6 ? "num" : "", textContent: h })))),
      el("tbody", {}, ...shown.map(p => el("tr", { tabindex: "0", onclick: () => openPlayer(p.steamId),
        onkeydown: e => { if (e.key === "Enter") openPlayer(p.steamId); } },
        el("td", { className: "who-cell" }, avatar(p.avatar, p.name, 30),
          el("span", { className: "who-text" }, el("b", { textContent: p.name || "(no name yet)" }), el("span", { className: "muted small", textContent: p.steamId })),
          p.blocked ? el("span", { className: "chip-soft bad" }, uiIcon("ban"), "Blocked") : null),
        el("td", {}, roleChip(p.role)),
        el("td", {}, p.version || el("span", { className: "muted", textContent: "–" }), betaChip(p.version)),
        el("td", { className: "muted small", textContent: (p.os || "–").replace(/^Windows /, "Win ") }),
        el("td", { className: "muted", textContent: fullDate(p.createdAt) }),
        el("td", { textContent: when(p.lastSeen) }),
        el("td", { className: "num", textContent: num(p.days30 || 0) }),
        el("td", { className: "num", textContent: p.tickets ? num(p.tickets) : "–" }))))),
      rows.length > shown.length ? el("p", { className: "muted small table-note", textContent: `Showing 300 of ${num(rows.length)}. Search to find someone.` }) : null);
  }

  /** Tester codes live on the Beta tab; a short pointer here. */
  function playersInvites() {
    return el("p", { className: "muted small", textContent: "" },
      "Make someone a tester or admin: click their name. To invite new testers, make a tester code on the ",
      el("button", { className: "link small", type: "button", textContent: "Beta tab", onclick: () => pick("beta") }), ".");
  }

  // ---------- One player (a window over the page) ----------
  let playerDlg = null;
  function playerDialog() {
    if (playerDlg) return playerDlg;
    playerDlg = el("dialog", { id: "playerDlg", className: "player-dlg" },
      el("div", { className: "set-head" }, el("h2", { textContent: "Player" }),
        el("button", { className: "dlg-close", type: "button", title: "Close", textContent: "✕", onclick: () => playerDlg.close() })),
      el("div", { className: "set-body", id: "playerBody" }));
    document.body.append(playerDlg);
    window.closeOnBackdropClick(playerDlg);
    return playerDlg;
  }

  async function openPlayer(id) {
    const dlg = playerDialog();
    S.player = { id, data: null, error: "" };
    drawPlayer();
    if (!dlg.open) dlg.showModal();
    try {
      S.player.data = await api("GET", `admin/players/${id}`);
    } catch (e) {
      if (S.player?.id === id) S.player.error = String(e);
    }
    if (S.player?.id === id) drawPlayer();
  }

  function drawPlayer() {
    const box = $("playerBody"), P = S.player;
    if (!P) return;
    if (P.error) { box.replaceChildren(problem(P.error, () => openPlayer(P.id))); return; }
    const p = P.data;
    if (!p) { box.replaceChildren(loadingBox("this player")); return; }
    const today = p.today ? Math.max(0, (p.today.calls || 0) - (p.today.allowance || 0)) : 0;
    const facts = [
      ["Version", [p.version || "–", betaChip(p.version)]],
      ["Update channel", p.channel === "beta" ? "Beta" : p.channel === "stable" ? "Stable" : "–"],
      ["Windows", p.os || "–"],
      ["First seen", fullDate(p.createdAt)],
      ["Last online", when(p.lastSeen)],
      ["Days active", `${num((p.days || []).filter(d => Date.now() - localDay(d) < 30 * 86400_000).length)} of the last 30`],
      ["Steam requests today", `${num(today)} of ${num(p.limit || 0)}`],
      ["Shared", `${num(p.times)} game time${plural(p.times)} · ${num(p.feedback)} feedback · ${num(p.votes)} idea vote${plural(p.votes)}`],
    ];
    box.replaceChildren(
      el("div", { className: "player-head" }, avatar(p.avatar, p.name, 64),
        el("div", { className: "player-name" },
          el("h2", {}, p.name || "(no name yet)", " ", roleChip(p.role), p.blocked ? el("span", { className: "chip-soft bad" }, uiIcon("ban"), "Blocked") : null),
          el("div", { className: "muted small" }, p.steamId, " ",
            el("button", { className: "link small", type: "button", textContent: "Copy", onclick: () => copyText(p.steamId, "SteamID copied") }))),
        el("span", { className: "spacer" }),
        el("button", { className: "btn small", type: "button", onclick: () => { playerDlg.close(); openProfile(p.steamId); } }, uiIcon("user"), " Profile"),
        el("button", { className: "btn small ghost", type: "button", onclick: () => call("open_profile", { steamId: p.steamId }).catch(() => { }) }, uiIcon("external"), " Steam")),
      el("dl", { className: "facts-grid" }, ...facts.flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", {}, ...[].concat(v).filter(Boolean))])),
      manageBox(p),
      p.usage && p.usage.length ? el("section", {}, el("h3", { textContent: "Steam requests per day" }),
        playerUsageChart(p.usage)) : null,
      listSection("Tickets", p.tickets, t => el("button", { type: "button", className: "mini-row", onclick: () => { playerDlg.close(); S.tk.filter = "all"; S.tk.openId = null; pick("tickets"); openTicket(t.id); } },
        kindChip(t.kind), el("span", { className: "grow", textContent: t.title }), statusChip(t.status), el("span", { className: "muted small", textContent: when(t.createdAt) }))),
      listSection("Error reports", p.errors, e => el("div", { className: "mini-row" },
        el("span", { className: "chip-soft", textContent: ERROR_KINDS[e.kind] || e.kind }), el("span", { className: "grow mono", textContent: e.message }),
        el("span", { className: "muted small", textContent: `${e.version || "?"} · ${when(e.createdAt)}` }))),
      listSection("Versions used", p.versions, v => el("div", { className: "mini-row" }, el("b", { textContent: v.version }), betaChip(v.version),
        el("span", { className: "grow" }), el("span", { className: "muted small", textContent: `first ${fullDate(v.firstSeen)} · last ${when(v.lastSeen)}` }))),
      p.codes && p.codes.length ? el("p", { className: "muted small", textContent: `Joined the beta with code ${p.codes.map(c => c.code).join(", ")}.` }) : null);
  }

  function listSection(title, list, row) {
    if (!list || !list.length) return null;
    return el("section", {}, el("h3", { textContent: `${title} (${num(list.length)})` }), el("div", { className: "mini-list" }, ...list.slice(0, 20).map(row)));
  }

  /** The last 14 days. The server only lists days with requests (counted per UTC day): the others are 0. */
  function playerUsageChart(usage) {
    const calls = new Map(usage.map(u => [String(u.day).slice(0, 10), Number(u.calls) || 0]));
    const end = [...calls.keys(), new Date().toISOString().slice(0, 10)].sort().pop();
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const day = new Date(Date.parse(end + "T00:00:00Z") - i * 86400000).toISOString().slice(0, 10);
      days.push({ day, calls: calls.get(day) || 0 });
    }
    return linkedCharts(days, [["calls", "Steam requests"]], { names: days.map(d => longDay(d.day)) });
  }

  /** Role, block, daily limit, delete. The server says no to what you may not do; the app says it first. */
  function manageBox(p) {
    const me = S.me;
    let why = "";
    if (p.creator) why = "This is the creator. Nobody can change this account.";
    else if (p.steamId === me.steamId) why = "This is you. Another admin can change your account.";
    else if (isAdminRole(p.role) && me.role !== "creator") why = "Only the creator can change an admin.";
    if (why) return el("section", { className: "manage" }, el("h3", { textContent: "Change" }), el("p", { className: "muted small", textContent: why }));

    const roles = [["player", "Player"], ["tester", "Tester"]].concat(me.role === "creator" ? [["admin", "Admin"]] : []);
    const roleSel = el("select", { "aria-label": "Role" }, ...roles.map(([id, label]) => el("option", { value: id, textContent: label, selected: p.role === id })));
    const note = el("input", { placeholder: "Why? (the player sees this)", maxLength: 200, value: p.blockNote || "" });
    const today = p.today ? Math.max(0, (p.today.calls || 0) - (p.today.allowance || 0)) : 0;
    return el("section", { className: "manage" }, el("h3", { textContent: "Change" }),
      el("div", { className: "manage-row" },
        el("span", { className: "manage-label", textContent: "Role" }), roleSel,
        el("button", { className: "btn small", type: "button", textContent: "Save role", onclick: () => {
          if (roleSel.value === p.role) return;
          if (roleSel.value === "admin" && !confirm(`Make ${p.name || p.steamId} an admin? Admins can see all players, tickets and errors, and change other players.`)) return;
          changePlayer(p, { role: roleSel.value }, `Role changed to ${ROLE_NAMES[roleSel.value]}.`);
        } }),
        el("span", { className: "muted small", textContent: "Testers get test versions and the Beta panel." })),
      p.blocked
        ? el("div", { className: "manage-row" },
          el("span", { className: "manage-label", textContent: "Blocked" }),
          el("span", { className: "grow", textContent: p.blockNote ? `"${p.blockNote}"` : "No reason given." }),
          el("button", { className: "btn small", type: "button", textContent: "Unblock", onclick: () => changePlayer(p, { blocked: false }, "Unblocked.") }))
        : el("div", { className: "manage-row" },
          el("span", { className: "manage-label", textContent: "Block" }), note,
          el("button", { className: "btn small danger", type: "button", textContent: "Block", onclick: () => {
            if (!confirm(`Block ${p.name || p.steamId}? They can't use the server anymore (no Steam requests, no reports). The app still works with their own Steam API key.`)) return;
            changePlayer(p, { blocked: true, blockNote: note.value.trim() }, "Blocked.");
          } })),
      el("div", { className: "manage-row" },
        el("span", { className: "manage-label", textContent: "Daily limit" }),
        el("span", { className: "grow", textContent: `${num(today)} of ${num(p.limit || 0)} Steam requests used today.` }),
        el("button", { className: "btn small", type: "button", textContent: "Give a full day again", disabled: !today,
          onclick: () => changePlayer(p, { resetLimit: true }, "Today's limit is reset.") })),
      el("div", { className: "manage-row" },
        el("span", { className: "manage-label", textContent: "Server data" }),
        el("span", { className: "grow muted small", textContent: "Deletes the account, game times, tickets, votes and feedback on the server. Not their computer." }),
        el("button", { className: "btn small danger", type: "button", textContent: "Delete", onclick: () => deletePlayer(p) })));
  }

  async function changePlayer(p, body, done) {
    try {
      S.player.data = await api("POST", `admin/players/${p.steamId}`, body);
      toast(done, "ok");
      updatePlayerRow(S.player.data);
      forget("overview");
    } catch (e) {
      toast(String(e), "error");
    }
    drawPlayer();
  }
  function updatePlayerRow(p) {
    const row = S.data.players?.find(x => x.steamId === p.steamId);
    if (row) Object.assign(row, { role: p.role, blocked: p.blocked });
    if (S.sub === "players" && visible()) draw();
  }
  async function deletePlayer(p) {
    if (!confirm(`Delete everything the server has about ${p.name || p.steamId}? This can't be undone. They can sign in again later (a new, empty account).`)) return;
    try {
      await api("DELETE", `admin/players/${p.steamId}`);
      toast("Deleted.", "ok");
      playerDlg.close();
      if (S.data.players) S.data.players = S.data.players.filter(x => x.steamId !== p.steamId);
      forget("overview", "tickets", "times");
      if (visible()) draw();
    } catch (e) {
      toast(String(e), "error");
    }
  }

  // ======================================================================
  // Tickets
  // ======================================================================
  const TICKET_FILTERS = [
    ["look", "Needs a look", t => t.new],
    ["open", "Open", t => t.status === "new" || t.status === "working"],
    ["closed", "Done", t => t.status === "done" || t.status === "wontfix"],
    ["all", "All", () => true],
  ];
  function visibleTickets() {
    const list = S.data.tickets || [];
    const test = (TICKET_FILTERS.find(f => f[0] === S.tk.filter) || TICKET_FILTERS[3])[2];
    const q = S.tk.q.trim().toLowerCase();
    // The open ticket stays in the list while you read it, also when it no longer fits the filter
    // (opening it makes it "seen", changing its status can move it to another filter).
    return list.filter(t => (test(t) || t.id === S.tk.openId) && (S.tk.kind === "all" || t.kind === S.tk.kind)
      && (!q || t.title.toLowerCase().includes(q) || String(t.author?.name || "").toLowerCase().includes(q) || String(t.id) === q));
  }

  function drawTickets() {
    const [list, wait] = need("tickets", "the tickets");
    if (!list) return wait;
    const T = S.tk;
    const search = el("input", { type: "search", placeholder: "Search title, name or number", value: T.q, "aria-label": "Search tickets" });
    const listBox = el("div", { className: "ticket-list", role: "listbox", "aria-label": "Tickets" });
    const fillList = () => {
      const rows = visibleTickets();
      listBox.replaceChildren(...(rows.length ? rows.map(ticketRow) : [el("div", { className: "empty", textContent: list.length ? "No tickets here." : "No tickets yet. When players send a bug, idea or question, it shows up here." })]));
    };
    search.addEventListener("input", () => { T.q = search.value; fillList(); });
    fillList();
    const tools = el("div", { className: "tools" },
      el("div", { className: "seg", role: "group", "aria-label": "Show" }, ...TICKET_FILTERS.map(([id, label, test]) => {
        const n = list.filter(test).length;
        return el("button", { type: "button", className: T.filter === id ? "on" : "", "aria-pressed": String(T.filter === id), onclick: () => { T.filter = id; draw(); } },
          label, el("span", { className: "seg-count", textContent: num(n) }));
      })),
      el("select", { "aria-label": "Kind", onchange: e => { T.kind = e.target.value; draw(); } },
        el("option", { value: "all", textContent: "Bugs, ideas and questions", selected: T.kind === "all" }),
        ...Object.entries(KINDS).map(([id, [, label]]) => el("option", { value: id, textContent: label + "s", selected: T.kind === id }))),
      search);
    return [tools, el("div", { className: "two-pane" }, listBox, el("div", { className: "panel thread-panel" }, ...ticketDetail()))];
  }

  function ticketRow(t) {
    return el("button", { type: "button", role: "option", "aria-selected": String(t.id === S.tk.openId),
      className: "ticket-row" + (t.id === S.tk.openId ? " on" : "") + (t.new ? " unread" : ""), onclick: () => openTicket(t.id) },
      avatar(t.author?.avatar, t.author?.name, 30),
      el("span", { className: "ticket-main" },
        el("span", { className: "ticket-title" }, el("span", { className: "kind-ic", title: KINDS[t.kind]?.[1] }, uiIcon(KINDS[t.kind]?.[0] || "help")), t.title),
        el("span", { className: "ticket-meta muted small" }, statusChip(t.status),
          ` ${t.author?.name || "?"} · ${when(t.updatedAt)}`,
          t.messages ? ` · ${t.messages} answer${plural(t.messages)}` : "",
          t.onBoard ? ` · ${t.votes} vote${plural(t.votes)}` : "",
          t.shot ? el("span", { className: "shot-mark", title: "Has a screenshot" }, uiIcon("image")) : null)),
      t.new ? el("span", { className: "dot-new", title: "New or answered by the player" }) : null);
  }

  async function openTicket(id) {
    S.tk.openId = id;
    S.tk.detail = null;
    S.tk.error = "";
    S.tk.reply = "";
    S.tk.after = "";
    if (visible() && S.sub === "tickets") draw();
    try {
      const d = await api("GET", `admin/tickets/${id}`);
      if (S.tk.openId !== id) return;
      S.tk.detail = d;
      const row = S.data.tickets?.find(t => t.id === id);
      if (row && row.new) { row.new = false; window.Server.hello(); }
    } catch (e) {
      if (S.tk.openId === id) S.tk.error = String(e);
    }
    if (visible() && S.sub === "tickets") draw();
  }

  function ticketDetail() {
    const T = S.tk;
    if (T.error) return [problem(T.error, () => openTicket(T.openId))];
    const t = T.detail;
    if (!t) return [el("p", { className: "muted", textContent: T.openId != null ? "Loading…" : "Pick a ticket on the left." })];
    const a = t.author || {};
    const info = t.appInfo && typeof t.appInfo === "object" ? Object.entries(t.appInfo) : [];
    const reply = el("textarea", { rows: 4, maxLength: 4000, placeholder: "Answer the player… They see it under Help & feedback → My tickets.", value: T.reply });
    reply.addEventListener("input", () => { T.reply = reply.value; });
    const after = el("select", { "aria-label": "Status after answering", onchange: e => { T.after = e.target.value; } },
      el("option", { value: "", textContent: "Keep the status", selected: !T.after }),
      ...Object.entries(STATUS).map(([id, label]) => el("option", { value: id, textContent: `Set to: ${label}`, selected: T.after === id })));
    return [
      el("div", { className: "thread-head" },
        el("select", { "aria-label": "Kind", onchange: e => changeTicket(t, { kind: e.target.value }) },
          ...Object.entries(KINDS).map(([id, [, label]]) => el("option", { value: id, textContent: label, selected: t.kind === id }))),
        el("div", { className: "seg small-seg", role: "group", "aria-label": "Status" }, ...Object.entries(STATUS).map(([id, label]) =>
          el("button", { type: "button", className: t.status === id ? "on" : "", "aria-pressed": String(t.status === id),
            onclick: () => t.status !== id && changeTicket(t, { status: id }) }, label))),
        el("span", { className: "spacer" }),
        el("button", { className: "btn small ghost danger-text", type: "button", onclick: () => deleteTicket(t) }, uiIcon("trash"), " Delete")),
      t.kind === "idea" ? el("label", { className: "toggle board-toggle" },
        el("input", { type: "checkbox", checked: !!t.onBoard, onchange: e => changeTicket(t, { onBoard: e.target.checked }) }),
        el("span", {}, `On the idea board (${num(t.votes)} vote${plural(t.votes)}) `, el("span", { className: "muted small", textContent: "— shown to all players, without a name" }))) : null,
      el("h2", { className: "thread-title", textContent: `#${t.id} ${t.title}` }),
      el("div", { className: "author-card" }, avatar(a.avatar, a.name, 40),
        el("div", { className: "grow" },
          el("div", {}, el("b", { textContent: a.name || "(no name)" }), " ", roleChip(a.role), a.blocked ? el("span", { className: "chip-soft bad" }, uiIcon("ban"), "Blocked") : null),
          el("div", { className: "muted small", textContent: `Sent ${when(t.createdAt)} · now on ${a.version || "?"}${a.channel === "beta" ? " (beta)" : ""} · ${a.os || "?"}` })),
        a.steamId ? el("button", { className: "btn small", type: "button", onclick: () => openPlayer(a.steamId) }, uiIcon("user"), " Player") : null),
      info.length ? el("dl", { className: "facts-grid app-info" }, ...info.flatMap(([k, v]) => [el("dt", { textContent: APP_INFO_NAMES[k] || k[0].toUpperCase() + k.slice(1) }), el("dd", { textContent: String(v) })])) : null,
      el("div", { className: "msg them first" }, el("div", { className: "msg-who" }, a.name || "Player"), el("div", { className: "msg-text", textContent: t.body }),
        t.shot ? el("button", { className: "shot-thumb small-shot", type: "button", title: "Show it big", onclick: () => window.Server.showShot(t.shot) },
          el("img", { src: t.shot, alt: "Screenshot from the player" })) : null),
      ...t.messages.map(m => el("div", { className: "msg" + (m.admin ? " team" : " them") },
        el("div", { className: "msg-who" }, m.admin ? el("span", { className: "team-mark" }, uiIcon("shield"), ` ${m.name || "Team"}`) : (m.name || a.name || "Player"),
          el("span", { className: "muted", textContent: ` · ${when(m.createdAt)}` })),
        el("div", { className: "msg-text", textContent: m.body }))),
      el("div", { className: "reply-box" }, reply,
        el("div", { className: "row" },
          el("button", { className: "btn primary", type: "button", onclick: e => sendReply(t, e.currentTarget) }, uiIcon("send"), " Send answer"),
          after)),
    ];
  }

  async function changeTicket(t, body) {
    try {
      const d = await api("POST", `admin/tickets/${t.id}`, body);
      S.tk.detail = d;
      const row = S.data.tickets?.find(x => x.id === t.id);
      if (row) Object.assign(row, { status: d.status, kind: d.kind, onBoard: d.onBoard });
      forget("overview");
    } catch (e) {
      toast(String(e), "error");
    }
    draw();
  }
  async function sendReply(t, btn) {
    const text = S.tk.reply.trim();
    if (!text) { toast("Write your answer first.", "error"); return; }
    btn.disabled = true;
    try {
      const d = await api("POST", `admin/tickets/${t.id}/reply`, S.tk.after ? { body: text, status: S.tk.after } : { body: text });
      S.tk.detail = d;
      S.tk.reply = "";
      S.tk.after = "";
      const row = S.data.tickets?.find(x => x.id === t.id);
      if (row) Object.assign(row, { status: d.status, messages: d.messages.length, updatedAt: new Date().toISOString(), new: false });
      toast("Answer sent. The player sees it in the app.", "ok");
      forget("overview");
    } catch (e) {
      toast(String(e), "error");
    }
    draw();
  }
  async function deleteTicket(t) {
    if (!confirm(`Delete ticket #${t.id} "${t.title}" with all its answers?`)) return;
    try {
      await api("DELETE", `admin/tickets/${t.id}`);
      S.data.tickets = (S.data.tickets || []).filter(x => x.id !== t.id);
      S.tk.openId = null;
      S.tk.detail = null;
      forget("overview");
      const next = visibleTickets()[0];
      if (next) openTicket(next.id); else draw();
      window.Server.hello();
    } catch (e) {
      toast(String(e), "error");
    }
  }

  // ======================================================================
  // Errors
  // ======================================================================
  function drawErrors() {
    const [list, wait] = need("errors", "the error reports");
    if (!list) return wait;
    const head = el("div", { className: "tools" },
      el("p", { className: "muted small grow", textContent: "Errors from players who turned on error reports (Settings → App). The same message is grouped. Reports are deleted after 90 days." }),
      list.length ? el("button", { className: "btn small ghost danger-text", type: "button", onclick: () => deleteErrors(null) }, uiIcon("trash"), " Delete all") : null);
    if (!list.length) return [head, el("div", { className: "empty", textContent: "No error reports. Nice!" })];
    return [head, el("div", { className: "err-list" }, ...list.map(g => {
      const open_ = S.errOpen.has(g.message);
      const versions = (g.versions || []).filter(Boolean).sort((a, b) => cmpVersion(b, a));
      return el("div", { className: "panel err-group" + (g.new ? " new" : "") },
        el("div", { className: "err-head" },
          el("span", { className: "chip-soft", textContent: ERROR_KINDS[g.kind] || g.kind }),
          g.new ? el("span", { className: "chip-soft warn" }, uiIcon("bell"), "New") : null,
          el("span", { className: "spacer" }),
          el("span", { className: "muted small", textContent: `last ${when(g.lastSeen)} · first ${fullDate(g.firstSeen)}` })),
        el("div", { className: "err-message mono", textContent: g.message }),
        el("div", { className: "err-meta" },
          el("span", {}, el("b", { textContent: num(g.count) }), ` time${plural(g.count)}`),
          el("span", {}, el("b", { textContent: num(g.players) }), ` player${plural(g.players)}`),
          versions.length ? el("span", { className: "muted small", textContent: "on " + versions.slice(0, 4).join(", ") + (versions.length > 4 ? ` +${versions.length - 4}` : "") }) : null,
          el("span", { className: "spacer" }),
          el("button", { className: "link small", type: "button", textContent: open_ ? "Hide details" : "Details",
            onclick: () => { if (open_) S.errOpen.delete(g.message); else S.errOpen.add(g.message); draw(); } }),
          el("button", { className: "btn small ghost danger-text", type: "button", onclick: () => deleteErrors(g.message) }, uiIcon("trash"), " Delete")),
        open_ ? el("div", { className: "err-recent" }, ...(g.recent || []).map(r => el("div", { className: "err-one" },
          el("div", { className: "muted small" }, r.name || "Player", ` · ${r.version || "?"} · ${r.os || "?"} · ${when(r.createdAt)}`),
          r.detail ? el("pre", { className: "mono", textContent: r.detail }) : null))) : null);
    }))];
  }
  async function deleteErrors(message) {
    if (!confirm(message ? "Delete all reports of this error?" : "Delete ALL error reports?")) return;
    try {
      await api("POST", "admin/errors/delete", message ? { message } : {});
      S.data.errors = message ? (S.data.errors || []).filter(g => g.message !== message) : [];
      forget("overview");
      draw();
    } catch (e) {
      toast(String(e), "error");
    }
  }

  // ======================================================================
  // Beta: your version channel, What's new, versions, tester feedback, tester codes
  // ======================================================================
  function drawBeta() {
    const out = [yourVersion()];
    if (!admin()) {
      out.push(testerFeedback());
      return out;
    }
    out.push(versionsTable(), feedbackPanel(), invitesPanel());
    return out;
  }

  function yourVersion() {
    const me = S.me, U = S.channelUpdate;
    return el("div", { className: "panel beta-box" },
      el("div", { className: "panel-head" }, el("h3", { textContent: "Your app" }),
        el("span", { className: "muted small", textContent: `version ${me.version}${me.isBeta ? " (a test version)" : " (the normal version)"}` })),
      el("div", { className: "row" },
        seg([["stable", "Stable: the normal version"], ["beta", "Beta: newest test version"]], me.channel, pickChannel, "Update channel")),
      el("div", { className: "row admin-update" },
        U ? el("button", { className: "btn primary", type: "button", disabled: S.channelBusy, onclick: installChannel },
          me.channel === "beta" ? `Load test version ${U.version}` : `Go back to version ${U.version}`) : null,
        el("span", { className: "muted small", id: "adminUpdateText", textContent: S.channelText })),
      el("div", { className: "row" },
        el("button", { className: "btn", type: "button", onclick: () => window.Beta.openNews(me.version) }, uiIcon("sparkle"), " What's new in this version"),
        el("button", { className: "btn", type: "button", onclick: () => window.Beta.tourVersion(me.version) }, uiIcon("play"), " Start the tour")));
  }

  async function pickChannel(channel) {
    const me = S.me;
    try { await call("set_channel", { channel }); } catch { return; }
    const wasBeta = me.isBeta;
    me.channel = channel;
    S.channelUpdate = null;
    S.channelText = "Looking for the version…";
    draw();
    // Going to beta: a newer test version. Back to stable from a test version: older is fine.
    const switching = channel === "stable" ? wasBeta : true;
    try {
      S.channelUpdate = await invoke("check_update", { switch: switching });
      S.channelText = !S.channelUpdate
        ? (channel === "beta" ? "You already have the newest test version." : "You already have the normal version.")
        : (S.channelUpdate.notes || "").slice(0, 160);
      S.channelSwitch = switching;
    } catch (e) {
      S.channelText = String(e);
    }
    if (visible()) draw();
  }
  async function installChannel() {
    S.channelBusy = true;
    S.channelText = "Downloading… The app restarts when it's done.";
    draw();
    try {
      await call("install_update", { switch: !!S.channelSwitch });
    } catch {
      S.channelBusy = false;
      S.channelText = "";
      draw();
    }
  }
  listen("update-progress", ({ payload }) => {
    if (!S.channelBusy) return;
    const mb = n => (n / 1048576).toFixed(1);
    S.channelText = payload.total ? `Downloading… ${mb(payload.done)} / ${mb(payload.total)} MB` : `Downloading… ${mb(payload.done)} MB`;
    const t = $("adminUpdateText");
    if (t) t.textContent = S.channelText;
  });

  function testerFeedback() {
    const L = window.Server.live;
    return el("div", { className: "panel beta-box" },
      el("h3", { textContent: "Your feedback" }),
      el("p", { className: "muted", textContent: "In What's new, every change has a thumbs up, a thumbs down and a note. Use them! "
        + (!L.connected ? "Connect to the Completionist server (Settings → App) so your feedback reaches the team."
          : isTesterRole(L.role) ? "Your feedback goes straight to the team."
          : "The server doesn't know you are a tester yet, so your feedback stays on this computer for now: ask the team to make you a tester in their admin panel.") }),
      el("p", { className: "muted small", textContent: `You rated ${num(S.me.feedbackCount || 0)} change${plural(S.me.feedbackCount || 0)} so far.` }));
  }

  function versionsTable() {
    const [list, wait] = need("versions", "the versions");
    const panel = el("div", { className: "panel flush table-wrap" });
    const head = el("div", { className: "panel-head pad" }, el("h3", { textContent: "Versions" }),
      el("span", { className: "muted small", textContent: "click a version to see the tester feedback" }));
    if (!list) { panel.append(head, el("div", { className: "pad" }, wait)); return panel; }
    const rows = list.slice().sort((a, b) => cmpVersion(b.version, a.version)).slice(0, 25);
    if (!S.beta.version && rows.length) {
      const mine = rows.find(r => r.version === S.me.version);
      selectVersion((mine || rows[0]).version, true);
    }
    panel.append(head, el("div", { className: "table-scroll" }, el("table", { className: "admin-table" },
      el("thead", {}, el("tr", {}, ...["Version", "Players now", "Ever", "First seen", "Tickets", "Errors", "Feedback"].map((h, i) => el("th", { className: i && i !== 3 ? "num" : "", textContent: h })))),
      el("tbody", {}, ...rows.map(v => el("tr", { tabindex: "0", className: v.version === S.beta.version ? "on" : "", onclick: () => selectVersion(v.version),
        onkeydown: e => { if (e.key === "Enter") selectVersion(v.version); } },
        el("td", {}, el("b", { textContent: v.version }), betaChip(v.version), v.version === S.me.version ? el("span", { className: "muted small", textContent: " yours" }) : null),
        el("td", { className: "num", textContent: num(v.now) }),
        el("td", { className: "num", textContent: num(v.ever) }),
        el("td", { className: "muted", textContent: fullDate(v.firstSeen) }),
        el("td", { className: "num", textContent: v.tickets ? `${num(v.tickets)}${v.bugs ? ` (${num(v.bugs)} bug${plural(v.bugs)})` : ""}` : "–" }),
        el("td", { className: "num", textContent: v.errors ? `${num(v.errors)} (${num(v.errorPlayers)} pl.)` : "–" }),
        el("td", { className: "num fb-cell" }, ...(v.likes || v.dislikes || v.notes
          ? [el("span", { title: "likes" }, uiIcon("thumbsUp"), num(v.likes)), el("span", { title: "dislikes" }, uiIcon("thumbsDown"), num(v.dislikes)), el("span", { title: "notes" }, uiIcon("messageSquare"), num(v.notes))]
          : ["–"]))))))));
    return panel;
  }

  function selectVersion(version, quiet) {
    if (S.beta.version === version && S.beta.feedback) return;
    S.beta.version = version;
    S.beta.feedback = null;
    S.beta.feedbackError = "";
    loadFeedback(version);
    if (!quiet) draw();
  }
  async function loadFeedback(version) {
    try {
      const f = await api("GET", `admin/feedback?version=${encodeURIComponent(version)}`);
      if (S.beta.version === version) S.beta.feedback = f;
    } catch (e) {
      if (S.beta.version === version) S.beta.feedbackError = String(e);
    }
    if (visible() && S.sub === "beta") draw();
  }

  /** Tester feedback for one version, per change of its What's new (ui/changelog.js). */
  function feedbackPanel() {
    const v = S.beta.version;
    if (!v) return null;
    const panel = el("div", { className: "panel" }, el("div", { className: "panel-head" }, el("h3", { textContent: `Tester feedback for ${v}` })));
    if (S.beta.feedbackError) { panel.append(problem(S.beta.feedbackError, () => loadFeedback(v))); return panel; }
    if (!S.beta.feedback) { panel.append(loadingBox("the feedback")); return panel; }
    const byChange = new Map(S.beta.feedback.map(f => [f.change, f]));
    const log = (window.CHANGELOG || []).find(x => x.version === v);
    const changes = log ? log.changes.map(c => ({ id: c.id, title: c.title, type: c.type })) : [];
    for (const f of S.beta.feedback) if (!changes.some(c => c.id === f.change)) changes.push({ id: f.change, title: f.title || f.change });
    if (!changes.length) { panel.append(el("p", { className: "muted", textContent: "No feedback for this version yet." })); return panel; }
    panel.append(el("div", { className: "fb-list" }, ...changes.map(c => {
      const f = byChange.get(c.id);
      return el("div", { className: "fb-change" + (f ? "" : " none") },
        el("div", { className: "fb-head" }, el("b", { textContent: c.title }),
          el("span", { className: "spacer" }),
          f ? el("span", { className: "fb-votes" }, el("span", { title: "likes" }, uiIcon("thumbsUp"), num(f.likes)), el("span", { title: "dislikes" }, uiIcon("thumbsDown"), num(f.dislikes)))
            : el("span", { className: "muted small", textContent: "no feedback" })),
        f ? el("div", { className: "fb-items" }, ...f.items.filter(i => i.note || i.vote).map(i => el("div", { className: "fb-item" },
          el("span", { className: "fb-vote", title: i.vote > 0 ? "likes it" : i.vote < 0 ? "doesn't like it" : "no vote" }, i.vote ? uiIcon(i.vote > 0 ? "thumbsUp" : "thumbsDown") : el("span", { textContent: "–" })),
          el("b", { textContent: i.name || "Tester" }),
          i.note ? el("span", { className: "fb-note", textContent: i.note }) : el("span", { className: "fb-note muted small", textContent: "(no note)" }),
          el("span", { className: "muted small", textContent: when(i.updatedAt) })))) : null);
    })));
    return panel;
  }

  function invitesPanel() {
    const [list, wait] = need("invites", "the tester codes");
    const F = S.codeForm;
    const sel = (key, label, options) => el("label", { className: "field inline" }, el("span", { textContent: label }),
      el("select", { onchange: e => { F[key] = e.target.value; } }, ...options.map(([v, t]) => el("option", { value: v, textContent: t, selected: F[key] === v }))));
    const note = el("input", { placeholder: "For who? (only you see this)", maxLength: 100, value: F.note });
    note.addEventListener("input", () => { F.note = note.value; });
    const panel = el("div", { className: "panel" },
      el("div", { className: "panel-head" }, el("h3", { textContent: "Tester codes" }),
        el("span", { className: "muted small", textContent: "send a code to a friend: they type it in the profile menu → Join the beta" })),
      el("div", { className: "code-form" },
        sel("count", "Codes", [["1", "1"], ["3", "3"], ["5", "5"], ["10", "10"]]),
        sel("uses", "Uses per code", [["1", "1 person"], ["5", "5 people"], ["10", "10 people"], ["25", "25 people"]]),
        sel("days", "Works for", [["7", "1 week"], ["30", "1 month"], ["90", "3 months"], ["0", "no end"]]),
        el("label", { className: "field inline grow" }, el("span", { textContent: "Note" }), note),
        el("button", { className: "btn primary", type: "button", onclick: makeCodes }, uiIcon("key"), " Make codes")));
    if (S.beta.newCodes) {
      panel.append(el("div", { className: "new-codes" }, el("b", { textContent: "New codes:" }),
        ...S.beta.newCodes.map(c => el("button", { type: "button", className: "code-pill", title: "Copy", onclick: () => copyText(c, `Copied ${c}`) }, el("span", { className: "mono", textContent: c }), uiIcon("copy"))),
        el("button", { className: "link small", type: "button", textContent: "Copy all", onclick: () => copyText(S.beta.newCodes.join("\n"), "Codes copied") })));
    }
    if (!list) { panel.append(wait); return panel; }
    if (!list.length) { panel.append(el("p", { className: "muted small", textContent: "No codes yet." })); return panel; }
    panel.append(el("div", { className: "code-list" }, ...list.map(c => el("div", { className: "code-row" + (c.expired || c.uses >= c.maxUses ? " spent" : "") },
      el("button", { type: "button", className: "code-pill", title: "Copy", onclick: () => copyText(c.code, `Copied ${c.code}`) }, el("span", { className: "mono", textContent: c.code }), uiIcon("copy")),
      el("span", { className: "code-info" },
        el("span", {}, el("b", { textContent: `${num(c.uses)} / ${num(c.maxUses)}` }), " used", c.note ? el("span", { className: "muted", textContent: ` · ${c.note}` }) : null),
        el("span", { className: "muted small", textContent: c.expired ? "expired" : c.expiresAt ? `works until ${fullDate(c.expiresAt)}` : "no end date" })),
      el("span", { className: "code-users" }, ...(c.usedBy || []).slice(0, 6).map(u => el("button", { type: "button", className: "user-pill", title: `${u.name || u.steamId} · ${when(u.usedAt)}`, onclick: () => openPlayer(u.steamId) },
        avatar(u.avatar, u.name, 20), el("span", { textContent: u.name || u.steamId })))),
      el("button", { className: "icon-btn", type: "button", title: "Delete this code", "aria-label": `Delete code ${c.code}`, onclick: () => deleteCode(c.code) }, uiIcon("trash"))))));
    return panel;
  }
  async function makeCodes() {
    const F = S.codeForm;
    try {
      const r = await api("POST", "admin/invites", { count: Number(F.count), maxUses: Number(F.uses), days: Number(F.days), note: F.note.trim() });
      S.beta.newCodes = r.codes;
      S.data.invites = r.list;
      F.note = "";
      draw();
    } catch (e) {
      toast(String(e), "error");
    }
  }
  async function deleteCode(code) {
    if (!confirm(`Delete the code ${code}? Players who already used it stay testers.`)) return;
    try {
      S.data.invites = await api("DELETE", `admin/invites/${code}`);
      if (S.beta.newCodes) S.beta.newCodes = S.beta.newCodes.filter(c => c !== code);
      draw();
    } catch (e) {
      toast(String(e), "error");
    }
  }

  // ======================================================================
  // Switches (work right away, no update needed)
  // ======================================================================
  function drawSwitches() {
    const [list, wait] = need("switches", "the switches");
    if (!list) return wait;
    return [
      el("p", { className: "muted small", textContent: "Turn parts of the app off for everyone, or only on for testers, without an update. Apps notice it within 10 minutes (or when they open)." }),
      el("div", { className: "panel flush switch-list" }, ...list.map(s => el("div", { className: "switch-row" },
        el("div", { className: "grow" }, el("b", { textContent: s.label || s.key }), el("div", { className: "muted small", textContent: s.about || "" })),
        el("span", { className: "muted small", textContent: s.updatedAt ? `changed ${when(s.updatedAt)}` : "" }),
        seg([["off", "Off"], ["testers", "Testers"], ["all", "Everyone"]], s.state, state => setSwitch(s, state), s.label || s.key)))),
    ];
  }
  async function setSwitch(s, state) {
    if (s.state === state) return;
    if (state === "off" && !confirm(`Turn "${s.label || s.key}" off for everyone?`)) return;
    try {
      S.data.switches = await api("POST", `admin/switches/${encodeURIComponent(s.key)}`, { state });
      draw();
      window.Server.hello(); // your own app follows right away
    } catch (e) {
      toast(String(e), "error");
    }
  }

  // ======================================================================
  // Messages (bars under the top bar)
  // ======================================================================
  function drawMessages() {
    const F = S.msgForm;
    const text = el("textarea", { rows: 2, maxLength: 300, placeholder: "For example: The server is slow today, we're on it.", value: F.text });
    const count = el("span", { className: "muted small", textContent: `${F.text.length} / 300` });
    const preview = el("div", { className: "msg-preview" });
    const showPreview = () => preview.replaceChildren(el("div", { className: "note-bar " + F.style }, uiIcon(MSG_STYLES[F.style][0]),
      el("span", { className: "note-text" }, el("b", { textContent: "From the Completionist team: " }), F.text || "Your message")));
    text.addEventListener("input", () => { F.text = text.value; count.textContent = `${F.text.length} / 300`; showPreview(); });
    showPreview();
    const form = el("div", { className: "panel msg-form" },
      el("h3", { textContent: "New message" }),
      el("p", { className: "muted small", textContent: "Shown as a bar at the top of the app. Players can close it. Keep it short." }),
      text, el("div", { className: "row" }, count),
      el("div", { className: "msg-options" },
        el("div", {}, el("span", { className: "muted small", textContent: "Look" }),
          seg(Object.entries(MSG_STYLES).map(([id, [, label]]) => [id, label]), F.style, v => { F.style = v; draw(); }, "Look")),
        el("div", {}, el("span", { className: "muted small", textContent: "Who sees it" }),
          seg([["all", "Everyone"], ["testers", "Testers only"]], F.audience, v => { F.audience = v; draw(); }, "Who sees it")),
        el("div", {}, el("span", { className: "muted small", textContent: "How long" }),
          el("select", { onchange: e => { F.days = e.target.value; } }, ...[["1", "1 day"], ["3", "3 days"], ["7", "1 week"], ["14", "2 weeks"], ["30", "1 month"], ["0", "until I end it"]]
            .map(([v, t]) => el("option", { value: v, textContent: t, selected: F.days === v }))))),
      preview,
      el("div", { className: "row" }, el("button", { className: "btn primary", type: "button", onclick: postMessage }, uiIcon("megaphone"), " Show this message")));

    const [list, wait] = need("messages", "the messages");
    const listBox = !list ? wait : !list.length ? el("div", { className: "empty", textContent: "No messages yet." })
      : el("div", { className: "panel flush switch-list" }, ...list.map(m => el("div", { className: "switch-row" + (m.live ? "" : " spent") },
        uiIcon((MSG_STYLES[m.style] || MSG_STYLES.info)[0]),
        el("div", { className: "grow" }, el("div", { textContent: m.text }),
          el("div", { className: "muted small", textContent: `${m.audience === "testers" ? "Testers only" : "Everyone"} · made ${when(m.createdAt)} · `
            + (m.live ? (m.endsAt ? `ends ${fullDate(m.endsAt)}` : "no end date") : "ended") })),
        m.live ? el("span", { className: "chip-soft good", textContent: "Showing" }) : null,
        m.live ? el("button", { className: "btn small", type: "button", textContent: "End now", onclick: () => endMessage(m) }) : null,
        el("button", { className: "icon-btn", type: "button", title: "Delete", "aria-label": "Delete this message", onclick: () => deleteMessage(m) }, uiIcon("trash")))));
    return [form, el("div", { className: "section-head" }, el("h2", { textContent: "Messages" })), listBox];
  }
  async function postMessage() {
    const F = S.msgForm;
    if (!F.text.trim()) { toast("Write the message first.", "error"); return; }
    try {
      S.data.messages = await api("POST", "admin/announcements", { text: F.text.trim(), style: F.style, audience: F.audience, days: Number(F.days) });
      F.text = "";
      toast("The message is showing now.", "ok");
      draw();
      window.Server.hello();
    } catch (e) {
      toast(String(e), "error");
    }
  }
  async function endMessage(m) {
    try {
      S.data.messages = await api("POST", `admin/announcements/${m.id}/end`);
      draw();
      window.Server.hello();
    } catch (e) {
      toast(String(e), "error");
    }
  }
  async function deleteMessage(m) {
    if (!confirm("Delete this message?")) return;
    try {
      S.data.messages = await api("DELETE", `admin/announcements/${m.id}`);
      draw();
      window.Server.hello();
    } catch (e) {
      toast(String(e), "error");
    }
  }

  // ======================================================================
  // Game times players typed in
  // ======================================================================
  function drawTimes() {
    const [d, wait] = need("times", "the game times");
    const tools = el("div", { className: "tools" },
      seg([["odd", `Looks odd${d ? ` (${num(d.odd)})` : ""}`], ["all", "All"]], S.timesOdd ? "odd" : "all", v => {
        S.timesOdd = v === "odd";
        forget("times");
        fetchData("times");
      }, "Show"),
      d ? el("span", { className: "muted small", textContent: `${num(d.total)} times from ${num(d.players)} player${plural(d.players)} for ${num(d.games)} game${plural(d.games)}` }) : null);
    if (!d) return [tools, wait];
    const note = el("p", { className: "muted small", textContent: "Looks odd = more than 2,000 hours, or more than 3 times off from the middle value when 3 or more players typed in a time. The middle value is what players see." });
    if (!d.rows.length) return [tools, note, el("div", { className: "empty", textContent: S.timesOdd ? "Nothing looks odd." : "No game times yet." })];
    return [tools, note, el("div", { className: "panel flush table-wrap" }, el("table", { className: "admin-table" },
      el("thead", {}, el("tr", {}, ...["Game", "Player", "Story", "+ Extras", "100%", "Middle value", "Changed", ""].map((h, i) => el("th", { className: i >= 2 && i <= 5 ? "num" : "", textContent: h })))),
      el("tbody", {}, ...d.rows.map(r => el("tr", { className: r.odd ? "odd" : "" },
        el("td", {}, el("b", { textContent: r.game || `App ${r.appid}` }), r.odd ? el("span", { className: "chip-soft warn" }, uiIcon("warning"), "Looks odd") : null),
        el("td", {}, el("button", { className: "link", type: "button", textContent: r.player || r.steamId, onclick: () => openPlayer(r.steamId) })),
        el("td", { className: "num", textContent: minutesText(r.main) }),
        el("td", { className: "num", textContent: minutesText(r.extras) }),
        el("td", { className: "num", textContent: minutesText(r.full) }),
        el("td", { className: "num", textContent: r.median ? `${minutesText(r.median)} (${num(r.entries)})` : "–" }),
        el("td", { className: "muted", textContent: when(r.updatedAt) }),
        el("td", { className: "actions" },
          el("button", { className: "btn small ghost danger-text", type: "button", title: "Delete this time", onclick: () => deleteTime(r, false) }, uiIcon("trash")),
          el("button", { className: "link small", type: "button", textContent: "all from player", title: "Delete every time this player typed in", onclick: () => deleteTime(r, true) })))))))];
  }
  async function deleteTime(r, all) {
    if (!confirm(all ? `Delete ALL game times from ${r.player || r.steamId}?` : `Delete ${r.player || r.steamId}'s time for ${r.game || `App ${r.appid}`}?`)) return;
    try {
      await api("POST", "admin/times/delete", all ? { steamId: r.steamId, all: true } : { steamId: r.steamId, appid: r.appid });
      toast("Deleted.", "ok");
      forget("times");
      fetchData("times");
    } catch (e) {
      toast(String(e), "error");
    }
  }

  // ======================================================================
  // Join the beta with a tester code (profile menu, for everyone who isn't a tester yet)
  // ======================================================================
  let joinDlg = null;
  function openJoin() {
    if (!joinDlg) {
      const input = el("input", { id: "joinCode", placeholder: "ABCD-EFGH-JKLM", maxLength: 20, autocomplete: "off", spellcheck: false });
      const msg = el("p", { className: "muted small", id: "joinMsg" });
      const go = el("button", { className: "btn primary", type: "button", textContent: "Join the beta" });
      joinDlg = el("dialog", { className: "join-dlg" },
        el("div", { className: "set-head" }, el("h2", { textContent: "Join the beta" }),
          el("button", { className: "dlg-close", type: "button", title: "Close", textContent: "✕", onclick: () => joinDlg.close() })),
        el("div", { className: "set-body" },
          el("p", { textContent: "Testers get new versions first, try the changes and tell the team what they think. Got a tester code from the team? Type it here." }),
          input, msg),
        el("div", { className: "set-foot" }, el("span", { className: "spacer" }), go));
      document.body.append(joinDlg);
      window.closeOnBackdropClick(joinDlg);
      const redeem = async () => {
        if (!window.Server.live.connected) {
          msg.textContent = "Connect to the Completionist server first: Settings → App → Steam connection.";
          return;
        }
        go.disabled = true;
        msg.textContent = "Checking the code…";
        try {
          const r = await api("POST", "app/redeem", { code: input.value });
          await window.Server.hello();
          if (window.Beta) await window.Beta.loadRole();
          joinDlg.close();
          toast(r.already ? "You are a tester already." : "You're a tester now! Open the Beta panel in your profile menu to load the test version.", "ok");
        } catch (e) {
          msg.textContent = String(e);
        }
        go.disabled = false;
      };
      go.onclick = redeem;
      input.addEventListener("keydown", e => { if (e.key === "Enter") redeem(); });
    }
    $("joinCode").value = "";
    $("joinMsg").textContent = window.Server.live.connected ? "" : "You need to be connected to the Completionist server (Settings → App → Steam connection).";
    joinDlg.showModal();
    $("joinCode").focus();
  }
  $("btnJoinBeta").onclick = openJoin;

  window.Admin = { open, sub: () => S.sub, openPlayer, openTicket };
})();
