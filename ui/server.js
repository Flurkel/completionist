"use strict";
// Completionist — the Completionist server, as the window sees it.
//  - hello(): your role, the switches, messages from the team and new replies to your tickets.
//    Asked when the app starts, when you come back to the window, and while you use it every
//    15 minutes (3 for admins, 60 without a server account); minimized or idle: no calls.
//  - feature(key): parts of the app the team can turn off without an update (unknown keys = on).
//  - Messages from the team as bars under the top bar, the badge on the Help button, the admin bell.
//  - Error reports, only when you turned them on (Settings → App): errors in this window, crashes
//    inside the app, and failed refreshes. Keys, sign-ins, SteamIDs and your Windows user name are
//    removed before anything is sent.
// Rust side: server_hello, server_api, last_panic (src/main.rs). Server: supabase/functions/app.
// Uses $, el, uiIcon, invoke, goTab, currentTab from app.js.

(function () {
  const ERRORS_KEY = "completionist.errorReports";   // "on" = send error reports
  const CLOSED_KEY = "completionist.closedMessages"; // ids of team messages you closed
  // How often to ask while you use the window, and how long after the last answer coming back
  // to the window asks again. Without a server account only switches and team messages come
  // back, so rarely: those players can be very many, and every question is a server call.
  const MIN = 60_000;
  const pace = () => isAdmin() ? { every: 3 * MIN, back: 2 * MIN }
    : live.connected ? { every: 15 * MIN, back: 5 * MIN }
    : { every: 60 * MIN, back: 30 * MIN };

  /** What the server said last. */
  const live = {
    ready: false,      // answered at least once
    connected: false,  // signed in to the server (tickets, idea board, ...)
    off: false,        // this app version has no server
    role: "player", blocked: false, blockedText: "",
    switches: {}, announcements: [], unread: 0, admin: null,
    at: 0, error: "",
  };
  const listeners = new Set();
  let started = false, timer = null, asking = null;
  let appInfo = { version: "", os: "" };

  const isAdmin = () => live.role === "admin" || live.role === "creator";

  /** Is this part of the app on? Unknown switches, or no answer from the server yet: on. */
  function feature(key) {
    return live.switches[key] !== false;
  }

  /** One request to the server's app/admin function. Errors are thrown as text (no toast). */
  function api(method, path, body) {
    return invoke("server_api", { method, path, body: body === undefined ? null : body });
  }

  async function hello() {
    if (asking) return asking;
    asking = (async () => {
      const roleBefore = live.role;
      try {
        const a = await invoke("server_hello");
        Object.assign(live, {
          ready: true, connected: !!a.connected, off: !!a.off, role: a.role || "player",
          blocked: !!a.blocked, blockedText: a.blockedText || "",
          switches: a.switches && typeof a.switches === "object" ? a.switches : {},
          announcements: Array.isArray(a.announcements) ? a.announcements : [],
          unread: Number(a.unread) || 0, admin: a.admin || null, error: "",
        });
      } catch (e) {
        // Server down or busy: keep what we knew. A deleted account shows up in Settings.
        live.error = String(e);
      }
      live.at = Date.now();
      asking = null;
      render();
      // New role (a tester code, or an admin changed it): beta.js shows the right menu items.
      if (live.connected && live.role !== roleBefore) document.dispatchEvent(new Event("role-changed"));
      schedule();
    })();
    return asking;
  }

  // Only ask on the timer while you use the window. A minimized app (or one started with
  // Windows that you never look at) asks nothing: every question is a server call, and the
  // free plan has 500,000 a month for everyone together. Coming back to the window asks again.
  const IDLE_AFTER = 15 * 60_000;
  let lastUsed = Date.now();
  const inUse = () => !document.hidden && (document.hasFocus() || Date.now() - lastUsed < IDLE_AFTER);
  function schedule() {
    clearTimeout(timer);
    if (started) timer = setTimeout(() => (inUse() ? hello() : schedule()), pace().every);
  }

  async function start() {
    if (started) return;
    started = true;
    try { appInfo = await invoke("get_app_info"); } catch { }
    // Nothing that says who you are goes to the server before you accept the privacy text.
    if (window.Legal) await window.Legal.afterTerms();
    if (started) hello();
  }
  document.addEventListener("app-data", start);
  if (typeof D !== "undefined" && D) start();
  document.addEventListener("terms-accepted", () => { if (started) hello(); });
  document.addEventListener("app-signout", () => {
    started = false;
    clearTimeout(timer);
    Object.assign(live, { ready: false, connected: false, role: "player", blocked: false, blockedText: "", switches: {},
      announcements: [], unread: 0, admin: null, error: "" });
    render();
  });
  // Back in the window after a while: ask again (new replies, new tickets).
  const comeBack = () => {
    if (document.hidden) return;
    lastUsed = Date.now();
    if (started && !asking && Date.now() - live.at > pace().back) hello();
  };
  window.addEventListener("focus", comeBack);
  document.addEventListener("visibilitychange", comeBack);
  // Clicks and keys count as using the window (focus alone may not change for hours).
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, () => { lastUsed = Date.now(); }, { passive: true, capture: true });

  // ---------- Showing it ----------
  function render() {
    applySwitches();
    renderBars();
    const unread = live.connected ? live.unread : 0;
    $("helpBadge").hidden = !unread;
    $("helpBadge").textContent = unread > 9 ? "9+" : String(unread);
    $("btnHelp").title = unread ? `Help & feedback: ${unread} new answer${unread === 1 ? "" : "s"} from the team` : "Help & feedback: report a bug or send an idea";
    const news = isAdmin() && live.admin ? (Number(live.admin.tickets) || 0) + (Number(live.admin.errors) || 0) : 0;
    $("btnBell").hidden = !(live.connected && isAdmin());
    $("bellBadge").hidden = !news;
    $("bellBadge").textContent = news > 99 ? "99+" : String(news);
    $("btnBell").title = news
      ? [ticketText(live.admin.tickets), errorText(live.admin.errors)].filter(Boolean).join(" and ") + " (admin panel)"
      : "Admin panel: nothing new";
    for (const fn of listeners) {
      try { fn(live); } catch (e) { console.error(e); }
    }
  }
  const ticketText = n => n ? `${n} ticket${n === 1 ? "" : "s"} to look at` : "";
  const errorText = n => n ? `${n} new error${n === 1 ? "" : "s"}` : "";

  /** Turned-off parts disappear (CSS in server.css hides what is listed in <html data-off>). */
  function applySwitches() {
    const off = Object.entries(live.switches).filter(([, on]) => !on).map(([key]) => key);
    document.documentElement.dataset.off = off.join(" ");
    const tab = typeof currentTab === "function" ? currentTab() : null;
    if (tab && off.includes(tab)) goTab("overview");
  }

  function closedMessages() {
    try { return new Set(JSON.parse(localStorage.getItem(CLOSED_KEY) || "[]")); } catch { return new Set(); }
  }
  function closeMessage(id) {
    const closed = closedMessages();
    closed.add(id);
    try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed].slice(-100))); } catch { }
    renderBars();
  }

  const BAR_ICONS = { info: "megaphone", warning: "warning", good: "check" };
  /** Messages from the team (and "your account is blocked") under the top bar. */
  function renderBars() {
    const bars = [];
    if (live.blocked && live.blockedText) {
      bars.push(el("div", { className: "note-bar warning", role: "status" }, uiIcon("ban"),
        el("span", { className: "note-text", textContent: live.blockedText })));
    }
    const closed = closedMessages();
    for (const a of live.announcements) {
      if (closed.has(a.id)) continue;
      const style = BAR_ICONS[a.style] ? a.style : "info";
      bars.push(el("div", { className: "note-bar " + style, role: "status" }, uiIcon(BAR_ICONS[style]),
        el("span", { className: "note-text" }, el("b", { textContent: "From the Completionist team: " }), a.text),
        el("button", { className: "icon-btn note-close", type: "button", title: "Close this message", "aria-label": "Close this message",
          onclick: () => closeMessage(a.id) }, uiIcon("x"))));
    }
    $("noteBars").replaceChildren(...bars);
    $("noteBars").hidden = !bars.length;
  }

  $("btnBell").onclick = () => {
    const a = live.admin || {};
    window.Admin.open(a.tickets ? "tickets" : a.errors ? "errors" : "overview");
  };
  $("btnHelp").onclick = () => window.Help.open(live.connected && live.unread ? "tickets" : undefined);

  // ---------- Screenshots, big (Help page and admin panel) ----------
  let shotDlg = null;
  function showShot(src) {
    if (!shotDlg) {
      shotDlg = el("dialog", { className: "shot-dlg", "aria-label": "Screenshot" });
      shotDlg.addEventListener("click", () => shotDlg.close());
      document.body.append(shotDlg);
    }
    shotDlg.replaceChildren(el("img", { src, alt: "Screenshot" }),
      el("button", { className: "dlg-close", type: "button", title: "Close", textContent: "✕" }));
    shotDlg.showModal();
  }

  // ---------- Error reports (opt-in) ----------
  const queue = [];
  const sentAt = new Map(); // message -> when it was last queued (the same error at most every 10 minutes)
  let sent = 0, flushTimer = null, lastError = "";

  function errorsOn() {
    try { return localStorage.getItem(ERRORS_KEY) === "on"; } catch { return false; }
  }
  function setErrorsOn(on) {
    try { localStorage.setItem(ERRORS_KEY, on ? "on" : "off"); } catch { }
  }

  /** Removes what could say who you are: keys, sign-ins, SteamIDs, your Windows user name. */
  function scrub(text) {
    return String(text ?? "")
      .replace(/\b[0-9A-Fa-f]{32}\b/g, "[key]")
      .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[sign-in]")
      .replace(/\b7656119\d{10}\b/g, "[SteamID]")
      // The user folder name, also with spaces in it ("C:\Users\John Smith\..."): up to the next \ or /.
      .replace(/([A-Za-z]:[\\/]+Users[\\/]+)(?:[^\\/\r\n"'<>|:*?]+(?=[\\/])|[^\\/\s"'<>|]+)/gi, "$1[user]")
      .replace(/(\/(?:Users|home)\/)(?:[^/\r\n"'<>|:*?]+(?=\/)|[^/\s"'<>|]+)/g, "$1[user]");
  }

  /** Something went wrong. kind: "error" (this window), "crash" (inside the app), "sync" (a refresh failed). */
  function report(kind, message, detail = "") {
    message = scrub(message).replace(/\s+/g, " ").trim().slice(0, 500);
    if (!message) return;
    if (!errorsOn() || !live.connected || !feature("error_reports") || sent >= 30) return;
    const now = Date.now();
    if (now - (sentAt.get(message) || 0) < 10 * 60_000) return;
    sentAt.set(message, now);
    sent++;
    queue.push({ kind, message, detail: scrub(detail).slice(0, 4000) });
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, 4000);
  }
  async function flush() {
    const items = queue.splice(0, 10);
    if (!items.length) return;
    try {
      await api("POST", "app/errors", { version: appInfo.version, os: appInfo.os, items });
    } catch { /* not important enough to bother you */ }
    if (queue.length) flushTimer = setTimeout(flush, 4000);
  }

  /** app.js calls this for every red message: remembered for bug reports, crashes are reported. */
  async function noteShown(message) {
    lastError = scrub(message).trim().slice(0, 600);
    if (!/Something went wrong inside the app/.test(String(message))) return;
    let crash = "";
    try { crash = await invoke("last_panic"); } catch { }
    if (crash) {
      lastError = scrub(`${message} (${crash})`).slice(0, 600);
      report("crash", crash.split("\n")[0], crash);
    }
  }

  window.addEventListener("error", e => {
    if (!e.message || e.message === "Script error." || /ResizeObserver loop/.test(e.message)) return;
    const where = e.filename ? `${e.filename.replace(/^.*\//, "")}:${e.lineno}:${e.colno}` : "";
    report("error", e.message + (where ? ` (${where})` : ""), e.error && e.error.stack || "");
  });
  window.addEventListener("unhandledrejection", e => {
    // Plain text = a message from the app that was already shown (not a bug in this window).
    const r = e.reason;
    if (r instanceof Error) report("error", r.message, r.stack || "");
  });

  window.Server = {
    live, hello, api, feature, isAdmin,
    onChange(fn) { listeners.add(fn); },
    report, noteShown, scrub, showShot,
    errorsOn, setErrorsOn,
    lastError: () => lastError,
    appInfo: () => appInfo,
  };
})();
