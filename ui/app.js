"use strict";
// Completionist — the app window. Talks to the Rust side (src/main.rs) with invoke().

const invoke = window.__TAURI__.core.invoke;
const listen = window.__TAURI__.event.listen;
const $ = id => document.getElementById(id);

// ---------- Small helpers ----------
function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) continue; // null / undefined: leave it out
    if (k === "style") e.style.cssText = v;
    else if (k === "onclick") e.addEventListener("click", v);
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

// Line icons (no emoji anywhere in the app: Flurkel's wish). Drawn with the text color,
// so they follow the theme. Shapes based on Lucide icons (ISC license).
const ICONS = {
  thumbsUp: ["M7 10v12", "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"],
  thumbsDown: ["M17 14V2", "M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"],
  trophy: ["M6 9H4.5a2.5 2.5 0 0 1 0-5H6", "M18 9h1.5a2.5 2.5 0 0 0 0-5H18", "M4 22h16", "M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22", "M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22", "M18 2H6v7a6 6 0 0 0 12 0V2Z"],
  award: ["M12 2a6 6 0 1 1 0 12 6 6 0 0 1 0-12Z", "M15.48 12.89 17 22l-5-3-5 3 1.52-9.11"],
  gift: ["M4 8h16a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z", "M12 8v13", "M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7", "M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"],
  flame: ["M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5Z"],
  search: ["M11 3a8 8 0 1 1 0 16 8 8 0 0 1 0-16Z", "m21 21-4.3-4.3"],
  play: ["M7 4v16l13-8Z"],
  sparkle: ["M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z", "M19 15v4", "M17 17h4"],
  arrowUp: ["M12 19V5", "m5 12 7-7 7 7"],
  wrench: ["M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"],
  refresh: ["M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8", "M21 3v5h-5", "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16", "M8 16H3v5"],
  minus: ["M5 12h14"],
  warning: ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z", "M12 9v4", "M12 17h.01"],
  download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5", "M12 15V3"],
  user: ["M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2", "M12 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z"],
  users: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"],
  clock: ["M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Z", "M12 6v6l4 2"],
  lock: ["M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z", "M7 11V7a5 5 0 0 1 10 0v4"],
  key: ["m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4", "m21 2-9.6 9.6", "M7.5 10.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11Z"],
  shield: ["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1Z", "m9 12 2 2 4-4"],
};
/** An icon as an <svg> element, sized like the text around it. */
function uiIcon(name, extraClass = "") {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", ("ic " + extraClass).trim());
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICONS[name] || []) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}
// Static icons in index.html: <span data-icon="shield"></span>
document.querySelectorAll("[data-icon]").forEach(e => e.replaceWith(uiIcon(e.dataset.icon)));

const num = n => n.toLocaleString("en-US");
const hours = minutes => {
  const h = minutes / 60;
  return (h < 10 ? h.toFixed(1) : num(Math.round(h))) + " h";
};
const fmtH = h => (h < 10 ? h.toFixed(1) : num(Math.round(h))) + " h";
// Never show 100% unless it really is 100%.
const pct = f => (f > 0.99 && f < 1 ? 99 : Math.floor(f * 100)) + "%";
const dateStr = s => s ? new Date(s * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "–";
function ago(unix) {
  const s = Date.now() / 1000 - unix;
  if (s < 90) return "just now";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago";
  return Math.round(s / 86400) + " days ago";
}
const bar = (f, extra = "") => el("div", { className: "bar " + extra }, el("div", { style: `width:${Math.max(0, f) * 100}%` }));
const rarityClass = p => p == null ? "" : p >= 30 ? "easy" : p >= 5 ? "mid" : "hard";

// ---------- Difficulty (1 = very easy … 10 = very hard to get 100%) ----------
// Same limits as difficulty_label() in src/stats.rs.
const DIFF_LEVELS = [[2.5, "Very easy"], [4.5, "Easy"], [6.5, "Medium"], [8.5, "Hard"], [Infinity, "Very hard"]];
function diffLevel(score) {
  const i = DIFF_LEVELS.findIndex(([max]) => score <= max);
  return { level: i + 1, label: DIFF_LEVELS[i][1] };
}
/** A colored badge like "●●●○○ 6.1 Medium". Returns null when there is no rating. */
function diffBadge(score, { short = false } = {}) {
  if (score == null) return null;
  const { level, label } = diffLevel(score);
  return el("span", { className: "diff", "data-level": String(level), title: `Difficulty ${score.toFixed(1)} / 10 (${label})` },
    el("span", { className: "dots", textContent: "●".repeat(level) + "○".repeat(5 - level) }),
    short ? score.toFixed(1) : `${score.toFixed(1)} ${label}`);
}
// The picture address saved during sync, or the old standard address as a backup.
const gameImg = g => g.img || `https://cdn.akamai.steamstatic.com/steam/apps/${g.id}/header.jpg`;

/** Game picture, with the first letter of the name if Steam has no picture. */
function cover(g, kind) {
  const box = el("div", { className: kind });
  const img = el("img", { loading: "lazy", alt: "", src: gameImg(g) });
  img.onerror = () => img.replaceWith(el("div", { className: "placeholder", textContent: (g.name || "?").trim()[0] }));
  box.append(img);
  return box;
}

let toastTimer;
function toast(msg, kind = "") {
  const t = $("toast");
  t.textContent = msg;
  t.className = "toast " + kind;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, kind === "error" ? 9000 : 3500);
}

/** Calls Rust. Shows errors as a message at the bottom of the window. */
async function call(cmd, args = {}) {
  try {
    return await invoke(cmd, args);
  } catch (e) {
    toast(String(e), "error");
    throw e;
  }
}

function show(screen) {
  for (const s of ["setup", "loading", "main"]) $(s).classList.toggle("hidden", s !== screen);
}

// ---------- State ----------
let D = null;                  // everything from Rust's dashboard::build
let byId = new Map();          // app id -> game
let setup = { hasProfile: false, hasKey: false };
let lastSyncInfo = null;
let syncing = false;

// ---------- Start ----------
async function start() {
  let s;
  try {
    s = await invoke("get_setup");
  } catch (e) {
    toast(String(e), "error");
    s = { hasProfile: false, hasKey: false, hasLibrary: false };
  }
  setup = s;
  // Set up before the terms existed: ask once (legal.js).
  const askTerms = () => { if (s.hasProfile && !s.termsAccepted) window.Legal.gate().then(ok => { if (ok) setup.termsAccepted = true; }); };
  if (s.hasProfile && s.hasKey && s.hasLibrary) {
    const d = await call("get_dashboard");
    if (d) {
      setData(d);
      show("main");
      loadSaved();
      runSync(false, false); // load new achievements in the background
      askTerms();
      return;
    }
  }
  renderSetup();
  show("setup");
  askTerms();
}

// ---------- Setup screen ----------
function renderSetup() {
  $("step1").classList.toggle("complete", setup.hasProfile);
  $("step1-todo").hidden = setup.hasProfile;
  $("step1-done").hidden = !setup.hasProfile;
  // Signing in needs "I agree" first.
  $("termsCheck").checked = !!setup.termsAccepted;
  $("btnSignIn").disabled = !setup.termsAccepted;
  $("btnSaveLink").disabled = !setup.termsAccepted;

  $("step2").classList.toggle("locked", !setup.hasProfile);
  $("step2").classList.toggle("complete", setup.hasKey);
  $("step2-todo").hidden = setup.hasKey;
  $("step2-done").hidden = !setup.hasKey;
  $("step2-done").textContent = setup.server && !setup.ownKey
    ? "✓ Not needed: the Completionist server reads Steam for you"
    : "✓ Key saved";

  const ready = setup.hasProfile && setup.hasKey;
  $("step3").classList.toggle("locked", !ready);
  $("btnFirstSync").disabled = !ready;
}

$("btnSignIn").onclick = async () => {
  $("btnSignIn").disabled = true;
  $("signInWait").hidden = false;
  try {
    const r = await call("sign_in");
    setup.hasProfile = true;
    if (r && r.server) { setup.server = true; setup.hasKey = true; }
    renderSetup();
    toast(r && r.server ? "Signed in! No API key needed." : "Steam account connected!", "ok");
  } catch { /* message already shown */ }
  $("btnSignIn").disabled = !setup.termsAccepted;
  $("signInWait").hidden = true;
};
$("termsCheck").onchange = async e => {
  if (e.target.checked) {
    try {
      await call("accept_terms");
      setup.termsAccepted = true;
    } catch {
      e.target.checked = false;
    }
  } else {
    setup.termsAccepted = false; // only on this screen: sign-in buttons wait for the tick again
  }
  renderSetup();
};
$("btnTermsLink").onclick = e => { e.preventDefault(); window.Legal.open("terms"); };
$("btnPrivacyLink").onclick = e => { e.preventDefault(); window.Legal.open("privacy"); };
$("btnLegalSetup").onclick = () => window.Legal.open("privacy");
$("btnShowLink").onclick = () => { $("linkRow").hidden = false; $("profileLink").focus(); };
$("btnSaveLink").onclick = async () => {
  try {
    await call("use_profile_link", { link: $("profileLink").value });
    setup.hasProfile = true;
    renderSetup();
  } catch { }
};
$("btnKeyPage").onclick = () => call("open_key_page").catch(() => { });
$("btnSaveKey").onclick = async () => {
  $("btnSaveKey").disabled = true;
  $("btnSaveKey").textContent = "Checking…";
  try {
    const persona = await call("save_key", { key: $("apiKey").value });
    setup.hasKey = true;
    setup.ownKey = true;
    renderSetup();
    toast(`Hi ${persona}! Your key works.`, "ok");
  } catch { }
  $("btnSaveKey").disabled = false;
  $("btnSaveKey").textContent = "Save key";
};
$("apiKey").addEventListener("keydown", e => { if (e.key === "Enter") $("btnSaveKey").click(); });
$("btnFirstSync").onclick = () => {
  show("loading");
  runSync(false, true);
};

// ---------- Syncing ----------
listen("sync-event", ({ payload }) => {
  if (payload.status) {
    $("loadStatus").textContent = payload.status;
  }
  if (payload.total !== undefined) {
    const { done, total } = payload;
    $("loadBar").style.width = total ? `${(done / total) * 100}%` : "100%";
    $("loadCount").textContent = total ? `${done} of ${total} games` : "";
    if (syncing) $("syncInfo").textContent = total ? `Loading ${done}/${total}…` : "Loading…";
  }
});

async function runSync(full, first) {
  if (syncing) return;
  syncing = true;
  $("btnRefresh").disabled = $("btnRefreshMore").disabled = true;
  $("refreshSplit").classList.add("busy");
  $("refreshLabel").textContent = full ? "Reloading all…" : "Loading…";
  $("syncInfo").textContent = "Loading…";
  try {
    const d = await invoke("sync_now", { full });
    lastSyncInfo = d.syncInfo;
    setData(d);
    show("main");
    if (first) loadSaved();
    refreshLengths(first);
  } catch (e) {
    toast(String(e), "error");
    if (first) { renderSetup(); show("setup"); }
  } finally {
    syncing = false;
    $("btnRefresh").disabled = $("btnRefreshMore").disabled = false;
    $("refreshSplit").classList.remove("busy");
    $("refreshLabel").textContent = "Refresh";
    updateSyncInfo();
  }
}
/** Game lengths from the server (all players + IGDB). Quiet: the app works without them. */
async function refreshLengths(force) {
  try {
    const d = await invoke("refresh_lengths", { force });
    if (d) setData(d);
  } catch (e) {
    if (force) toast(String(e), "error");
  }
}

function updateSyncInfo() {
  if (!syncing && D) $("syncInfo").textContent = "Updated " + ago(D.syncedAt);
}
setInterval(updateSyncInfo, 60_000);
$("btnRefresh").onclick = () => runSync(false, false);

// ---------- Data ----------
function setData(d) {
  if (!d) return; // no library (yet): keep showing what we have
  D = d;
  for (const g of D.games) g.pct = g.total ? g.unlocked / g.total : -1;
  byId = new Map(D.games.map(g => [g.id, g]));
  $("persona").textContent = D.persona || "Steam user";
  $("avatar").src = D.avatar || "logo.png";
  renderOverview();
  renderGoals();
  renderProgress();
  renderPlan();
  renderGames();
  updateSyncInfo();
  if (window.Look) window.Look.onData(D); // settings.js: "most played game" background
  document.dispatchEvent(new Event("app-data")); // beta.js: admin panel, what's new
}
const games = ids => ids.map(id => byId.get(id)).filter(Boolean);

// ---------- Overview ----------
function card(big, small, label, frac, barClass) {
  return el("div", { className: "card" },
    el("div", { className: "big" }, big, small ? el("small", { textContent: small }) : null),
    el("div", { className: "label", textContent: label }),
    frac === undefined ? null : bar(frac, barClass));
}

/** A round progress ring (SVG) with text in the middle. */
function ring(frac, big, small) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 120 120");
  svg.setAttribute("class", "ring-svg");
  const circle = (cls, dash) => {
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", "60"); c.setAttribute("cy", "60"); c.setAttribute("r", "52");
    c.setAttribute("class", cls);
    if (dash != null) {
      const len = 2 * Math.PI * 52;
      c.setAttribute("stroke-dasharray", `${len * Math.max(0, Math.min(1, frac))} ${len}`);
    }
    return c;
  };
  svg.append(circle("ring-bg"), circle("ring-fg", true));
  return el("div", { className: "ring" }, svg,
    el("div", { className: "ring-text" }, el("b", { textContent: big }), el("span", { textContent: small })));
}

/** The panel at the top of the Overview: overall progress, the main numbers and this week/month. */
function renderHero() {
  const P = D.progress, H = D.history || {};
  const achFrac = P.achievementsUnlocked / Math.max(1, P.achievementsTotal);
  const close = P.buckets[3] || 0; // 90-99%
  let line = `${num(P.perfect)} of ${num(P.withAchievements)} games are 100%.`;
  if (close) line += ` ${num(close)} more ${close === 1 ? "is" : "are"} over 90%.`;
  const stat = (big, label) => el("div", { className: "ov-stat" }, el("b", { textContent: big }), el("span", { textContent: label }));
  const streak = H.streak ? `${H.streak} day${H.streak === 1 ? "" : "s"}` : "0 days";
  $("ovHero").replaceChildren(
    ring(achFrac, pct(achFrac), "of all achievements"),
    el("div", { className: "ov-hero-main" },
      el("h1", { textContent: D.persona ? `${D.persona}'s road to 100%` : "Your road to 100%" }),
      el("p", { className: "muted", textContent: line }),
      el("div", { className: "ov-stats" },
        stat(`${num(P.perfect)} / ${num(P.withAchievements)}`, "games at 100%"),
        stat(num(P.achievementsUnlocked), `of ${num(P.achievementsTotal)} achievements`),
        stat(pct(P.averageCompletion), `average of ${num(P.started)} started games`),
        stat(`${num(Math.round(P.totalMinutes / 60))} h`, "played"))),
    H.thisMonth != null ? el("div", { className: "ov-momentum" },
      el("div", { className: "muted small mom-title", textContent: "Achievements unlocked" }),
      el("div", { className: "mom-row" }, el("span", { textContent: "This week" }), el("b", { textContent: num(H.thisWeek || 0) })),
      el("div", { className: "mom-row" }, el("span", { textContent: "This month" }), el("b", { textContent: num(H.thisMonth || 0) })),
      el("div", { className: "mom-row" }, el("span", {}, uiIcon("flame", "flame"), " Streak"), el("b", { textContent: streak })),
      H.bestStreak ? el("div", { className: "muted small", textContent: `Best streak: ${H.bestStreak} days` }) : null) : null);
}

let showAllNext = false;

function renderOverview() {
  const P = D.progress;
  renderHero();

  const buckets = [["Not started", "#3a4652"], ["1–49%", "#e5604b"], ["50–89%", "#e5a84b"], ["90–99%", "#9bd46c"], ["100%", "#4cc38a"]];
  const sum = P.buckets.reduce((a, b) => a + b, 0) || 1;
  $("dist").replaceChildren(...buckets.map(([label, color], i) => {
    const n = P.buckets[i];
    // The grey "Not started" part gets light text; the bright colors get dark text.
    const text = i === 0 ? "#e6edf3" : "#0f1419";
    return n ? el("div", { style: `flex:${n};background:${color};color:${text}`, title: `${label}: ${n}`, textContent: n / sum > 0.04 ? n : "" }) : null;
  }).filter(Boolean));
  $("legend").replaceChildren(...buckets.map(([label, color], i) =>
    el("span", { style: `--c:${color}`, textContent: `${label}: ${P.buckets[i]}` })));
  $("distNote").textContent = `${P.withAchievements} games with achievements`;

  // Keep going: unfinished games you played in the last 30 days, newest first.
  const monthAgo = Date.now() / 1000 - 30 * 86400;
  const recent = D.games
    .filter(g => !g.hidden && g.total > 0 && g.unlocked < g.total && g.lastPlayed > monthAgo)
    .sort((a, b) => b.lastPlayed - a.lastPlayed)
    .slice(0, 4);
  $("continueBox").hidden = !recent.length;
  $("continueList").replaceChildren(...recent.map(g => ovRow(g, `played ${ago(g.lastPlayed)}`)));

  // Play next: the easiest to finish, without the games already shown above.
  const shownIds = new Set(recent.map(g => g.id));
  const next = games(D.next).filter(g => !shownIds.has(g.id));
  const max = showAllNext ? next.length : 6;
  $("nextList").replaceChildren(...(next.length
    ? [...next.slice(0, max).map(g => ovRow(g, null)),
      next.length > 6 ? el("div", { className: "ov-more" }, moreButton(next.length, showAllNext, () => { showAllNext = !showAllNext; renderOverview(); }, "games")) : null].filter(Boolean)
    : [el("div", { className: "empty", style: "border:none" }, uiIcon("trophy", "gold"), " Nothing left to do. Every game is 100%!")]));

  const notes = [];
  if (P.notLoaded) notes.push(`${P.notLoaded} game(s) could not be loaded yet and will be tried again at the next refresh.`);
  if (lastSyncInfo?.privateLeftOut) notes.push(`${lastSyncInfo.privateLeftOut} game(s) are private on Steam and are left out.`);
  if (P.hidden) notes.push(`${P.hidden} hidden game(s) are not counted (All games → Hidden games to show them again).`);
  $("syncNotice").hidden = !notes.length;
  $("syncNotice").textContent = notes.join(" ");
}

/** Why a game is a good next pick, in a few words. */
function nextReason(g) {
  const left = g.total - g.unlocked;
  const parts = [left === 1 ? "Just 1 achievement left" : `${left} achievements left`];
  if (g.rarestLeft != null) parts.push(`hardest one: ${g.rarestLeft < 0.1 ? "under 0.1" : g.rarestLeft.toFixed(1)}% of players have it`);
  if (g.left != null) parts.push(`about ${fmtH(g.left)} to go`);
  return parts.join(" · ");
}

/** One game in an Overview list: picture, name, progress and why. `note` = small text on the right. */
function ovRow(g, note) {
  return el("div", { className: "ov-row", onclick: () => openGame(g.id) },
    cover(g, "thumb"),
    el("div", { className: "info" },
      el("div", { className: "name", textContent: g.name, title: g.name }),
      el("div", { className: "ov-bar" }, bar(g.pct, g.pct >= 0.9 ? "close" : ""), el("span", { className: "v", textContent: `${g.unlocked} / ${g.total}` })),
      el("div", { className: "meta", textContent: nextReason(g) })),
    el("div", { className: "ov-right" },
      el("div", { className: "ov-pct", textContent: pct(g.pct) }),
      leftBadge(g),
      note ? el("div", { className: "muted small", textContent: note }) : null));
}

// ---------- Goals ----------
function renderGoals() {
  const list = D.goals || [];
  $("goalList").replaceChildren(...(list.length ? list.map(goalCard) : [el("div", { className: "empty goals-empty" },
    el("b", { textContent: "No goals yet" }),
    el("span", { textContent: "Something to aim for, like “Unlock 30 achievements this month”, or “100% a game, then buy a new game as a reward”." }))]));
}

function goalCard(goal) {
  const frac = goal.target ? Math.min(1, goal.current / goal.target) : 0;
  const g = goal.appid ? byId.get(goal.appid) : null;
  const icon = g ? cover(g, "thumb")
    : el("div", { className: "goal-icon" }, goal.type === "perfectGames" ? "★" : uiIcon("award"));
  let meta = goal.complete ? "Done!" : `${num(goal.current)} of ${num(goal.target)}`;
  if (!goal.complete && goal.type === "finishGame") meta += ` achievements · ${goal.target - goal.current} left`;
  const remove = el("button", { className: "icon-btn", title: "Remove this goal", "aria-label": "Remove this goal", textContent: "✕",
    onclick: async e => {
      e.stopPropagation();
      try { setData(await call("remove_goal", { id: goal.id })); } catch { }
    } });
  return el("div", { className: "goal" + (goal.complete ? " complete" : "") + (g ? " clickable" : ""), onclick: g ? () => openGame(g.id) : null },
    icon,
    el("div", { className: "info" },
      el("div", { className: "name", textContent: goal.title, title: goal.title }),
      bar(frac, goal.complete ? "gold" : ""),
      el("div", { className: "meta", textContent: meta }),
      goal.reward ? rewardLine(goal.reward, goal.complete) : null),
    remove);
}

/** "Reward: Game (€9.99)" with a gift icon, and a link to the store page. */
function rewardLine(r, unlocked) {
  return el("div", { className: "reward" + (unlocked ? " unlocked" : "") },
    uiIcon("gift"), unlocked ? " You earned it: " : " Reward: ",
    el("button", { className: "link", textContent: r.name, title: "Open the store page",
      onclick: e => { e.stopPropagation(); call("open_store_page", { appid: r.appid }).catch(() => { }); } }),
    r.price ? el("span", { className: "muted", textContent: ` (${r.price})` }) : null);
}

// The "New goal" window. `preset` can hold { appid } (a game) and/or { reward } (a game to buy).
const goalDlg = { type: "achievements", appid: null, reward: null };
const GOAL_TYPES = [["achievements", "Unlock achievements"], ["perfectGames", "100% games"], ["finishGame", "100% one game"]];

function openGoalDialog(preset = {}) {
  goalDlg.reward = preset.reward || null;
  goalDlg.appid = preset.appid ?? null;
  goalDlg.type = preset.reward || preset.appid ? "finishGame" : "achievements";
  $("goalDlgTitle").textContent = preset.reward ? "Earn this game" : "New goal";
  $("goalRewardBox").hidden = !preset.reward;
  if (preset.reward) {
    const r = preset.reward;
    $("goalRewardBox").replaceChildren(
      cover({ id: r.appid, img: r.image, name: r.name }, "thumb"),
      el("div", {},
        el("div", { className: "name", textContent: r.name }),
        el("div", { className: "muted small", textContent: "Pick one of your games to finish first. When it's 100%, this game is your reward." })));
  }
  $("goalSearch").value = "";
  renderGoalDialog();
  $("goalDialog").showModal();
}

function renderGoalDialog() {
  const t = goalDlg.type;
  $("goalTypeRow").hidden = !!goalDlg.reward;
  $("goalType").replaceChildren(...GOAL_TYPES.map(([id, label]) => el("button", { type: "button", className: id === t ? "on" : "", textContent: label,
    onclick: () => { goalDlg.type = id; renderGoalDialog(); } })));
  $("goalCountRow").hidden = t === "finishGame";
  $("goalGameRow").hidden = t !== "finishGame";
  $("goalVerb").textContent = t === "achievements" ? "Unlock" : "Get 100% in";
  $("goalUnit").textContent = t === "achievements" ? "achievements" : "games";
  if (t === "perfectGames" && +$("goalCount").value > 20) $("goalCount").value = 2;
  $("goalSave").textContent = goalDlg.reward ? "Set this goal" : "Add goal";
  if (t === "finishGame") renderGoalGames();
}

/** Unfinished games to pick from: the "Play next" games first, then the most complete. */
function renderGoalGames() {
  const q = $("goalSearch").value.toLowerCase();
  const nextRank = new Map(D.next.map((id, i) => [id, i]));
  const list = D.games
    .filter(g => !g.hidden && g.total > 0 && g.unlocked < g.total && (!q || g.name.toLowerCase().includes(q)))
    .sort((a, b) => (nextRank.get(a.id) ?? 1e9) - (nextRank.get(b.id) ?? 1e9) || b.pct - a.pct)
    .slice(0, 60);
  if (goalDlg.appid == null && list.length) goalDlg.appid = list[0].id;
  $("goalGames").replaceChildren(...(list.length ? list.map(g => {
    const left = g.total - g.unlocked;
    return el("button", { type: "button", className: "pick" + (g.id === goalDlg.appid ? " on" : ""),
      onclick: () => { goalDlg.appid = g.id; renderGoalGames(); } },
      cover(g, "thumb"),
      el("div", { className: "info" },
        el("div", { className: "name", textContent: g.name }),
        el("div", { className: "meta", textContent: `${pct(g.pct)} done · ${left} achievement${left === 1 ? "" : "s"} left` })),
      leftBadge(g));
  }) : [el("div", { className: "muted", style: "padding:12px", textContent: "No unfinished games found." })]));
}

$("goalSearch").oninput = () => renderGoalGames();
$("btnAddGoal").onclick = () => openGoalDialog();
$("goalDialog").querySelectorAll("[data-close]").forEach(b => b.onclick = () => $("goalDialog").close());
window.closeOnBackdropClick($("goalDialog"));
$("goalSave").onclick = async () => {
  const t = goalDlg.type;
  let goal;
  if (t === "finishGame") {
    if (goalDlg.appid == null) { toast("Pick a game first.", "error"); return; }
    goal = { type: t, appid: goalDlg.appid, reward: goalDlg.reward };
  } else {
    const count = parseInt($("goalCount").value, 10);
    if (!(count >= 1)) { toast("Type a number first.", "error"); return; }
    goal = { type: t, count, period: $("goalPeriod").value };
  }
  try {
    setData(await call("add_goal", { goal }));
    $("goalDialog").close();
    toast(goalDlg.reward ? `Goal set! Finish the game, then enjoy ${goalDlg.reward.name}.` : "Goal added!", "ok");
    if ($("gameDialog").open && t === "finishGame") openGame(goalDlg.appid);
  } catch { }
};

// ---------- Progress ----------
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthName = (key, long = false) => {
  const [y, m] = key.split("-").map(Number);
  return long ? new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) : MONTHS[m - 1];
};
/** A round step for the axis: 1, 2, 5, 10, 20, 50… */
function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
  return [1, 2, 5, 10].map(m => m * p).find(s => s >= raw) || 10 * p;
}

function renderProgress() {
  const H = D.history;
  const days = n => `${n} day${n === 1 ? "" : "s"}`;
  $("histCards").replaceChildren(
    card(H.streak ? el("span", {}, uiIcon("flame", "flame"), " " + days(H.streak)) : "–", "", H.streak ? "streak: achievements every day" : "no streak right now"),
    card(days(H.bestStreak), "", "your best streak ever"),
    card(num(H.thisWeek), "", "achievements this week"),
    card(num(H.thisMonth), "", "achievements this month"),
    card(num(H.thisYear), "", "achievements this year"));
  renderMonthChart(H.months);
  $("monthTable").replaceChildren(...H.months.slice().reverse().map(m => el("tr", {},
    el("td", { textContent: monthName(m.key, true) }),
    el("td", { className: "num", textContent: num(m.achievements) }),
    el("td", { className: "num", textContent: num(m.perfectGames) }))));

  $("recentList").replaceChildren(...(H.recent.length ? H.recent.map(r => {
    const icon = r.icon ? el("img", { className: "ach-icon", src: r.icon, loading: "lazy", alt: "" }) : el("div", { className: "ach-icon blank", textContent: "✓" });
    if (r.icon) icon.onerror = () => icon.replaceWith(el("div", { className: "ach-icon blank", textContent: "✓" }));
    return el("div", { className: "recent", onclick: () => openGame(r.appid) },
      icon,
      el("div", { className: "text" },
        el("div", { className: "title", textContent: r.name }),
        el("div", { className: "desc", textContent: r.game })),
      r.percent != null ? el("span", { className: "pct " + rarityClass(r.percent), textContent: r.percent.toFixed(1) + "%" }) : null,
      el("span", { className: "muted small when", textContent: ago(r.time), title: dateStr(r.time) }));
  }) : [el("div", { className: "empty", style: "border:none", textContent: "No unlocked achievements yet." })]));
}

/** Bar chart: achievements per month for the last 12 months (one series, so no legend). */
function renderMonthChart(months) {
  const box = $("monthChart");
  const max = Math.max(1, ...months.map(m => m.achievements));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  const total = months.reduce((a, m) => a + m.achievements, 0);
  $("chartNote").textContent = `${num(total)} in the last 12 months`;

  // Direct labels only on the highest month and the current month.
  const best = months.reduce((b, m, i) => (m.achievements > months[b].achievements ? i : b), 0);
  const last = months.length - 1;
  const tip = el("div", { className: "chart-tip", hidden: true });
  const plot = el("div", { className: "plot" },
    ...ticks.map(v => el("div", { className: "grid-line", style: `bottom:${(v / top) * 100}%` },
      el("span", { textContent: num(v) }))),
    el("div", { className: "bars" }, ...months.map((m, i) => {
      const col = el("div", { className: "col", tabIndex: 0,
        "aria-label": `${monthName(m.key, true)}: ${m.achievements} achievements, ${m.perfectGames} games to 100%` },
        el("div", { className: "bar-fill" + (i === last ? " now" : ""), style: `height:${(m.achievements / top) * 100}%` },
          (i === best || i === last) && m.achievements ? el("span", { className: "val", textContent: num(m.achievements) }) : null));
      const showTip = () => {
        tip.replaceChildren(el("b", { textContent: monthName(m.key, true) }),
          el("div", { textContent: `${num(m.achievements)} achievement${m.achievements === 1 ? "" : "s"}` }),
          m.perfectGames ? el("div", { textContent: `${m.perfectGames} game${m.perfectGames === 1 ? "" : "s"} to 100% ★` }) : null);
        tip.hidden = false;
        const r = col.getBoundingClientRect(), p = plot.getBoundingClientRect();
        tip.style.left = `${r.left - p.left + r.width / 2}px`;
      };
      col.addEventListener("mouseenter", showTip);
      col.addEventListener("focus", showTip);
      col.addEventListener("mouseleave", () => { tip.hidden = true; });
      col.addEventListener("blur", () => { tip.hidden = true; });
      return col;
    })),
    tip);
  const labels = el("div", { className: "x-labels" }, ...months.map(m => el("div", {},
    el("span", { textContent: monthName(m.key) }),
    m.perfectGames ? el("small", { textContent: "★" + m.perfectGames, title: `${m.perfectGames} game(s) to 100%` }) : null)));
  box.replaceChildren(plot, labels);
}

/** Badge for how hard the achievements you still need are. */
function leftBadge(g) {
  const badge = diffBadge(g.difficultyLeft);
  if (badge) badge.title = `What you still need: ${badge.title.toLowerCase()}`;
  return badge;
}

// ---------- Plan ----------
// You pick how much time you have per day; the plan fills your days with games:
// quick games (done in one weekday evening) on weekdays, longer ones on weekend days.
const WEEKDAY_CHOICES = [0, 0.5, 1, 2, 3, 4];
const WEEKEND_CHOICES = [0, 1, 2, 4, 6, 8];
const PLAN_SHOWN = 10;       // games in "Your road to 100%" before "Show all"
const NO_LENGTH_SHOWN = 6;   // games without a time before "Show all"
const PLAN_DAYS = 365;       // how far ahead the plan looks
const DAY_SHOWN = 4;         // games shown per day in "Your week"
const planUi = { all: false, noLengthAll: false };

/** "None", "30 min", "2 h": for the time buttons. */
const dayTime = h => h === 0 ? "None" : h < 1 ? `${Math.round(h * 60)} min` : `${h} h`;
/** Hours for one game on one day: "45 min", "1.5 h". */
const shortH = h => h < 1 ? `${Math.max(5, Math.round(h * 60 / 5) * 5)} min` : `${Math.round(h * 10) / 10} h`;

/** Unfinished games that have a time, in the order you play them:
 *  "Play first" games, then games you started, then quickest first. */
function planGames() {
  const first = new Set(D.planFirst || []), skip = new Set(D.planSkip || []);
  const list = D.games.filter(g => !g.hidden && g.total > 0 && g.unlocked < g.total && g.left != null && !skip.has(g.id));
  const rank = g => (first.has(g.id) ? 0 : 2) + (g.unlocked > 0 ? 0 : 1);
  return list.sort((a, b) => rank(a) - rank(b) || a.left - b.left);
}

/** Fills the days from today on. Returns the first 7 days (what to play each day) and,
 *  per game, the day (0 = today) it reaches 100%. */
function makePlan(list, time, start = new Date()) {
  const first = new Set(D.planFirst || []);
  const rem = new Map(list.map(g => [g.id, g.left]));
  // "Quick" = done in one weekday evening (or one weekend day when there's no weekday time).
  const quickMax = time.weekday > 0 ? time.weekday : time.weekend;
  const focus = list.filter(g => first.has(g.id));
  const quick = list.filter(g => !first.has(g.id) && g.left <= quickMax);
  const long = list.filter(g => !first.has(g.id) && g.left > quickMax);
  const open = arr => arr.filter(g => rem.get(g.id) > 1e-6);
  const days = [], finish = new Map();
  let left = list.length;
  for (let i = 0; i < PLAN_DAYS && (left > 0 || i < 7); i++) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    const hours = weekend ? time.weekend : time.weekday;
    let cap = hours;
    const items = [];
    const take = (g, h) => {
      h = Math.min(h, rem.get(g.id));
      rem.set(g.id, rem.get(g.id) - h);
      cap -= h;
      const done = rem.get(g.id) <= 1e-6;
      if (done) { finish.set(g.id, i); left--; }
      items.push({ g, h, done, after: rem.get(g.id) });
    };
    const whole = arr => { for (const g of open(arr)) if (rem.get(g.id) <= cap + 1e-6) take(g, rem.get(g.id)); };
    // Part of a game: at least half an hour, never tiny bits.
    const part = (arr, max = Infinity) => {
      for (const g of open(arr)) { if (cap < 0.5 || max < 0.5) break; const h = Math.min(cap, max, rem.get(g.id)); max -= h; take(g, h); }
    };
    if (cap > 0) {
      // "Play first" games get half of the day; the rest of the plan keeps going.
      if (open(focus).length) part(focus, Math.max(0.5, Math.round(hours) / 2));
      if (weekend) { part(long); whole(quick); part(quick); }
      else { whole(quick); part(open(long).length ? long : quick); }
      part(focus);                    // time left and nothing else to do
    }
    if (i < 7) days.push({ date, weekend, hours, items });
  }
  return { days, finish };
}

/** When a game reaches 100%, from its day number in the plan. */
function finishText(day) {
  if (day == null) return "Over a year";
  if (day === 0) return "Today";
  if (day === 1) return "Tomorrow";
  const date = new Date(); date.setDate(date.getDate() + day);
  if (day < 7) return date.toLocaleDateString("en-GB", { weekday: "long" });
  if (day < 14) return "Next week";
  if (day < 60) return `In ${Math.round(day / 7)} weeks`;
  return `In ${Math.round(day / 30)} months`;
}

function renderPlan() {
  const time = D.playTime || { weekday: 2, weekend: 4 };
  const list = planGames();
  const plan = makePlan(list, time);
  const doneWeek = list.filter(g => plan.finish.get(g.id) < 7).length;
  const doneMonth = list.filter(g => plan.finish.get(g.id) < 30).length;
  renderPlanTime(time, list, doneWeek, doneMonth);
  renderWeek(plan, time, list);

  // Your road to 100%: every planned game, "Play first" ones on top, then by the day it reaches 100%.
  const first = new Set(D.planFirst || []);
  const day = g => plan.finish.get(g.id) ?? Infinity;
  const road = [...list].sort((a, b) => first.has(b.id) - first.has(a.id) || day(a) - day(b));
  const shown = planUi.all ? road : road.slice(0, PLAN_SHOWN);
  $("planList").replaceChildren(...(list.length
    ? [...shown.map(g => planRow(g, plan.finish.get(g.id), first.has(g.id))),
      list.length > PLAN_SHOWN ? el("div", { className: "ov-more" }, moreButton(list.length, planUi.all, () => { planUi.all = !planUi.all; renderPlan(); }, "games")) : null].filter(Boolean)
    : [el("div", { className: "empty", style: "border:none", textContent: "No games to plan yet: give the games below a time first." })]));

  // Games left out with "Not now".
  const skipped = games(D.planSkip || []).filter(g => !g.hidden && g.total > 0 && g.unlocked < g.total);
  $("planSkipped").replaceChildren(...(skipped.length ? [foldSection("planSkipped", `Not now (${skipped.length})`, "left out of your plan",
    skipped.map(g => el("div", { className: "skip-row" },
      el("span", { className: "name", textContent: g.name, title: g.name, onclick: () => openGame(g.id) }),
      el("span", { className: "muted small", textContent: pct(g.pct) }),
      el("button", { className: "btn small", textContent: "Put back", onclick: () => setPlanChoice(g, "") }))))] : []));

  // Games nobody has a time for: they can't be planned until someone adds one.
  const noLength = games(D.noLength);
  $("noLengthBox").hidden = !noLength.length;
  $("noLengthNote").textContent = setup.server
    ? "No time from you, other players or IGDB yet, so these can't be planned. Know how long 100% takes, or have a good guess? Type the hours. Other players only see the middle of everyone's times, never your name."
    : "No time yet, so these can't be planned. Know how long 100% takes, or have a good guess? Type the hours.";
  const nl = planUi.noLengthAll ? noLength : noLength.slice(0, NO_LENGTH_SHOWN);
  $("noLengthList").replaceChildren(...nl.map(lengthRow),
    noLength.length > NO_LENGTH_SHOWN ? el("div", { className: "ov-more" }, moreButton(noLength.length, planUi.noLengthAll, () => { planUi.noLengthAll = !planUi.noLengthAll; renderPlan(); }, "games")) : null);
}

/** The top panel: how much time you have (buttons), and what that gets you. */
function renderPlanTime(time, list, doneWeek, doneMonth) {
  const row = (label, sub, key, choices) => {
    const opts = [...new Set([...choices, time[key]])].sort((a, b) => a - b);
    return el("div", { className: "pt-row" },
      el("div", { className: "pt-label" }, el("b", { textContent: label }), el("span", { className: "muted small", textContent: sub })),
      el("div", { className: "seg", role: "radiogroup", "aria-label": label },
        ...opts.map(h => el("button", { type: "button", className: h === time[key] ? "on" : "", role: "radio",
          "aria-checked": String(h === time[key]), textContent: dayTime(h), onclick: () => setPlayTime({ ...time, [key]: h }) }))));
  };
  const week = time.weekday * 5 + time.weekend * 2;
  let result;
  if (!week) result = el("div", { className: "pt-result" }, el("b", { textContent: "No time this week?" }), el("span", { className: "muted", textContent: "Pick how much you can play, and the plan fills itself." }));
  else if (!list.length) result = el("div", { className: "pt-result" }, el("b", { textContent: `${num(week)} h a week` }), el("span", { className: "muted", textContent: "Give your games a time below to see what you can finish." }));
  else result = el("div", { className: "pt-result" },
    el("div", { className: "pt-big" }, el("b", { textContent: num(doneWeek) }), el("span", { textContent: doneWeek === 1 ? "game to 100% this week" : "games to 100% this week" })),
    el("span", { className: "muted", textContent: `${num(doneMonth)} in the next 30 days · ${num(week)} h of playing a week` }));
  $("planTime").replaceChildren(
    el("div", { className: "pt-pick" },
      el("h2", {}, uiIcon("clock"), " How much time do you have to play?"),
      row("Weekdays", "Monday to Friday, per day", "weekday", WEEKDAY_CHOICES),
      row("Weekend", "Saturday and Sunday, per day", "weekend", WEEKEND_CHOICES)),
    result);
}

async function setPlayTime(time) {
  D.playTime = time;
  renderPlan();
  try { await call("set_play_time", time); } catch { }
}

async function setPlanChoice(g, choice) {
  try {
    setData(await call("set_plan_choice", { appid: g.id, choice }));
    if (choice === "skip") toast(`${g.name} is left out of your plan. Find it under "Not now".`, "ok");
  } catch { }
}

/** Seven days from today: what to play each day. */
function renderWeek(plan, time, list) {
  const total = plan.days.reduce((s, d) => s + d.items.reduce((a, x) => a + x.h, 0), 0);
  $("weekNote").textContent = list.length && total ? `${shortH(total)} planned · quick games on weekdays, longer ones on the weekend` : "";
  $("weekStrip").replaceChildren(...plan.days.map((d, i) => {
    const name = i === 0 ? "Today" : i === 1 ? "Tomorrow" : d.date.toLocaleDateString("en-GB", { weekday: "long" });
    const items = d.items.slice(0, DAY_SHOWN).map(({ g, h, done, after }) => el("div", { className: "wk-item" + (done ? " fin" : ""), title: g.name, onclick: () => openGame(g.id) },
      cover(g, "wk-cover"),
      el("div", { className: "wk-name", textContent: g.name }),
      el("div", { className: "wk-meta" }, el("span", { textContent: shortH(h) }),
        done ? el("span", { className: "wk-done", textContent: "★ 100%" }) : el("span", { className: "muted", textContent: `${shortH(after)} to go` }))));
    let empty = null;
    if (!items.length) empty = el("div", { className: "wk-empty muted small", textContent: d.hours ? "Nothing planned" : "No time" });
    else if (d.items.length > DAY_SHOWN) {
      const rest = d.items.slice(DAY_SHOWN);
      empty = el("div", { className: "wk-empty muted small", title: rest.map(x => x.g.name).join("\n"), textContent: `+ ${rest.length} more` });
    }
    return el("div", { className: "wk-day" + (d.weekend ? " weekend" : "") + (i === 0 ? " today" : "") },
      el("div", { className: "wk-head" }, el("b", { textContent: name }), el("span", { className: "muted small", textContent: d.hours ? dayTime(d.hours) : "" })),
      ...items, empty);
  }));
}

/** One game in "Your road to 100%": progress, time left and when it's done. */
function planRow(g, day, isFirst) {
  const left = g.total - g.unlocked;
  const src = g.lengthSource === "igdb" ? "time from IGDB" : g.lengthSource === "players" ? `time from ${g.lengthCount} player${g.lengthCount === 1 ? "" : "s"}` : "your own time";
  const stop = fn => e => { e.stopPropagation(); fn(); };
  return el("div", { className: "ov-row plan-row" + (isFirst ? " first" : ""), onclick: () => openGame(g.id) },
    cover(g, "thumb"),
    el("div", { className: "info" },
      el("div", { className: "name", title: g.name }, isFirst ? el("span", { className: "first-tag", textContent: "First" }) : null, g.name),
      el("div", { className: "ov-bar" }, bar(g.pct, g.pct >= 0.9 ? "close" : ""), el("span", { className: "v", textContent: `${g.unlocked} / ${g.total}` })),
      el("div", { className: "meta", textContent: `${left} achievement${left === 1 ? "" : "s"} left · about ${shortH(g.left)} to go (${src})` })),
    el("div", { className: "plan-right" },
      el("div", { className: "plan-when" }, el("span", { className: "muted small", textContent: "Reaches 100%" }), el("b", { textContent: finishText(day) })),
      el("div", { className: "plan-actions" },
        el("button", { className: "btn small", textContent: isFirst ? "Normal order" : "Play first", onclick: stop(() => setPlanChoice(g, isFirst ? "" : "first")) }),
        el("button", { className: "btn small ghost", textContent: "Not now", onclick: stop(() => setPlanChoice(g, "skip")) }))));
}

/** The "How long to 100%" box in the game window: you, other players and IGDB. */
function lengthBox(g) {
  const t = g.times || {};
  if (!t.server) return null; // without the server only your own time exists (field below)
  const h = m => m ? fmtH(Math.round(m / 6) / 10) : null;
  const rows = [];
  const p = t.players;
  if (p && p.full) rows.push(el("div", {}, el("b", { textContent: h(p.full) }),
    ` to 100%: the middle of ${p.fullCount} player${p.fullCount === 1 ? "" : "s"}`));
  const i = t.igdb;
  if (i && (i.main || i.extras || i.full)) {
    const parts = [];
    if (i.main) parts.push(`story ${h(i.main)}`);
    if (i.extras) parts.push(`story + extras ${h(i.extras)}`);
    if (i.full) parts.push(`100% ${h(i.full)}`);
    rows.push(el("div", {}, "IGDB.com: ", parts.join(" · "), i.votes ? el("span", { className: "muted", textContent: ` (${i.votes} votes)` }) : null));
  }
  if (!rows.length) rows.push(el("div", { className: "muted", textContent: "Nobody filled in a time for this game yet. Got 100%? Share your time below." }));
  const used = g.length != null
    ? el("div", { className: "muted small", textContent: t.mine != null ? "Your plan uses your own time." : `Your plan uses ${fmtH(g.length)} (${g.lengthSource === "igdb" ? "IGDB" : "players"}). Fill in your own time to change it.` })
    : null;
  return el("div", { className: "len-box" },
    el("div", { className: "len-head" }, uiIcon("clock"), el("b", { textContent: "How long to 100%" })),
    ...rows, used);
}

/** A game without a time: type the hours to 100% and press Enter or Save. */
function lengthRow(g) {
  const input = el("input", { type: "number", min: "0.5", step: "0.5", placeholder: "hours", "aria-label": `Hours to 100% for ${g.name}` });
  const save = async () => {
    const h = parseFloat(input.value);
    if (!(h > 0)) { toast("Type the number of hours first.", "error"); input.focus(); return; }
    try {
      setData(await call("set_length", { appid: g.id, hours: h }));
      toast(`Saved: ${g.name} takes ${h} h to 100%. It's in your plan now.`, "ok");
    } catch { }
  };
  input.addEventListener("keydown", e => { if (e.key === "Enter") save(); });
  const left = g.total - g.unlocked;
  return el("div", { className: "len-row" },
    cover(g, "thumb"),
    el("div", { className: "len-info" },
      el("div", { className: "name", textContent: g.name, title: g.name, onclick: () => openGame(g.id) }),
      el("div", { className: "muted small", textContent: `${pct(g.pct)} done · ${left} achievement${left === 1 ? "" : "s"} left` })),
    el("button", { className: "link small", textContent: "Look it up", title: "Search HowLongToBeat for this game", onclick: () => call("open_length_lookup", { name: g.name }).catch(() => { }) }),
    el("label", { className: "len-input" }, el("span", { className: "muted small", textContent: "100% takes" }), input, el("span", { className: "muted small", textContent: "h" })),
    el("button", { className: "btn small primary", textContent: "Save", onclick: save }));
}

// ---------- All games ----------
let sortKey = "minutes", sortDir = -1;

function renderGames() {
  const q = $("search").value.toLowerCase();
  const f = $("filter").value;
  const rows = D.games.filter(g => {
    if (q && !g.name.toLowerCase().includes(q)) return false;
    if (f === "hidden") return g.hidden;
    if (g.hidden) return false;
    if (f === "ach") return g.total > 0;
    if (f === "todo") return g.total > 0 && g.unlocked < g.total;
    if (f === "perfect") return g.total > 0 && g.unlocked === g.total;
    if (f === "easy") return g.total > 0 && g.unlocked < g.total && g.difficultyLeft != null && g.difficultyLeft <= 4.5;
    return true;
  });
  rows.sort((a, b) => {
    if (sortKey === "name") return sortDir * a.name.localeCompare(b.name);
    const x = a[sortKey], y = b[sortKey];
    if (x == null || y == null) return (x == null) - (y == null); // empty values always at the bottom
    return sortDir * (x - y);
  });
  $("gameCount").textContent = f === "hidden" && !rows.length
    ? "No hidden games. Open a game and click “Hide game” to hide it."
    : `${rows.length} games`;
  document.querySelectorAll("th[data-sort]").forEach(th => {
    th.classList.toggle("sorted", th.dataset.sort === sortKey);
    th.classList.toggle("asc", sortDir === 1);
  });
  $("rows").replaceChildren(...rows.map(g => {
    const perfect = g.total > 0 && g.unlocked === g.total;
    const comp = g.total > 0
      ? el("td", {}, bar(g.pct, perfect ? "gold" : ""), `${pct(g.pct)}  (${g.unlocked}/${g.total})`)
      : el("td", { className: "muted", textContent: g.loaded ? "No achievements" : "Not loaded yet" });
    return el("tr", { onclick: () => openGame(g.id) },
      el("td", { className: "game-name", title: g.name }, g.name, perfect ? el("span", { className: "star", textContent: "★" }) : null),
      el("td", { className: "num", textContent: hours(g.minutes) }),
      comp,
      el("td", {}, diffBadge(g.difficulty)),
      el("td", { className: "num", textContent: g.left == null ? "" : "~" + fmtH(g.left) }),
      el("td", { className: "num " + (g.rarestLeft != null && g.rarestLeft < 1 ? "rare" : "muted"),
        textContent: g.rarestLeft == null ? "" : g.rarestLeft.toFixed(1) + "%" }),
      el("td", { className: "num muted", textContent: dateStr(g.lastPlayed) }));
  }));
}
document.querySelectorAll("th[data-sort]").forEach(th => th.onclick = () => {
  const k = th.dataset.sort;
  // First click: names A→Z and difficulty easiest first; numbers biggest first.
  sortDir = k === sortKey ? -sortDir : (k === "name" || k === "difficulty" ? 1 : -1);
  sortKey = k;
  renderGames();
});
$("search").oninput = renderGames;
$("filter").onchange = renderGames;

// ---------- Game details ----------
let openGameId = null;
// What is folded open in the game window. Kept while the same game redraws, reset for a new game.
const gameUi = { allTodo: false, allFriends: false, editTime: false, impossible: false, unlocked: false };
const TODO_SHOWN = 8;     // easiest missing achievements shown before "Show all"
const FRIENDS_SHOWN = 3;  // friends shown before "Show all"

async function openGame(id) {
  let g;
  try { g = await call("get_game", { appid: id }); } catch { return; }
  renderGame(g, true);
}

/** "Show all 42" / "Show less" button for a folded list. */
function moreButton(total, open, onToggle, what = "") {
  return el("button", { className: "more-btn", type: "button", onclick: onToggle },
    open ? "Show less" : `Show all ${num(total)}${what ? " " + what : ""}`,
    el("span", { className: "caret" + (open ? " up" : ""), textContent: "▾" }));
}

/** A folding section with a title row (like "Unlocked (12)"). Remembers if it is open in `gameUi[key]`. */
function foldSection(key, title, note, rows) {
  const det = el("details", { className: "fold", open: gameUi[key] },
    el("summary", {}, el("span", { className: "fold-title", textContent: title }), note ? el("span", { className: "muted small", textContent: note }) : null));
  det.addEventListener("toggle", () => { gameUi[key] = det.open; });
  det.append(...rows);
  return det;
}

/** Fills the game details window. `fresh` = a new game was opened (scroll to the top). */
function renderGame(g, fresh) {
  const keepScroll = fresh ? 0 : $("dlgBody").scrollTop;
  if (fresh) Object.assign(gameUi, { allTodo: false, allFriends: false, editTime: false, impossible: false, unlocked: false });
  openGameId = g.id;
  $("dlgBanner").style.backgroundImage = `url(${JSON.stringify(gameImg(g))})`;
  const pctNow = g.total ? g.unlocked / g.total : 0;
  const todo = g.locked ? g.locked.filter(a => !a.impossible) : [];
  const impossible = g.locked ? g.locked.filter(a => a.impossible) : [];
  if (fresh && g.loaded && !todo.length) gameUi.unlocked = true; // 100%: show what you got

  const stat = (label, value) => el("span", {}, label + " ", el("b", { textContent: value }));
  const body = [
    el("h2", { textContent: g.name }),
    el("div", { className: "dlg-stats" },
      stat("Playtime", hours(g.minutes)),
      g.total ? stat("Achievements", `${g.unlocked} / ${g.total}  (${pct(pctNow)})`) : null,
      g.left != null ? stat("Time left", "~" + fmtH(g.left)) : null,
      stat("Last played", dateStr(g.lastPlayed))),
    g.total ? bar(pctNow, g.unlocked === g.total ? "gold big" : "big") : null,
    el("div", { className: "dlg-tiles" }, difficultyTile(g), timeTile(g)),
    gameUi.editTime ? timeEditor(g) : null,
    el("div", { className: "dlg-actions" }, ...gameButtons(g)),
  ];

  if (!g.loaded) {
    body.push(el("p", { className: "muted", textContent: "Achievements are not loaded yet. Click Refresh to try again." }));
  } else if (!g.locked.length && !g.unlockedList.length) {
    body.push(el("p", { className: "muted", textContent: "This game has no achievements." }));
  } else {
    body.push(el("div", { className: "dlg-friends", id: "dlgFriends", hidden: true }));
    if (todo.length) {
      const shown = gameUi.allTodo ? todo : todo.slice(0, TODO_SHOWN);
      body.push(el("div", { className: "ach-head" }, el("h3", { textContent: `Still to do (${todo.length})` }),
        el("span", { className: "muted small", textContent: "easiest first · % = players who have it" })));
      body.push(el("div", { className: "ach-list" }, ...shown.map(a => achRow(a, g))));
      if (todo.length > TODO_SHOWN) body.push(moreButton(todo.length, gameUi.allTodo, () => {
        gameUi.allTodo = !gameUi.allTodo;
        renderGame(g, false);
      }, "achievements"));
    } else {
      body.push(el("p", { className: "done", style: "margin-top:20px", textContent: "★ You have every achievement in this game!" }));
    }
    if (impossible.length) body.push(foldSection("impossible", `Marked impossible (${impossible.length})`, "not counted for 100%",
      impossible.map(a => achRow(a, g))));
    if (g.unlockedList.length) body.push(foldSection("unlocked", `Unlocked (${g.unlockedList.length})`, "newest first",
      g.unlockedList.map(a => achRow(a, g))));
  }
  $("dlgBody").replaceChildren(...body.filter(Boolean));
  $("dlgBody").scrollTop = keepScroll;
  if (!$("gameDialog").open) $("gameDialog").showModal();
  if (fresh) gameFriends = null;
  if (gameFriends?.appid === g.id) fillGameFriends();
  else if (fresh && g.total) loadGameFriends(g.id);
}

/** Store page, guides, goal and hide: one row of buttons. */
function gameButtons(g) {
  const out = [
    el("button", { className: "btn small", textContent: "Store page", onclick: () => call("open_store_page", { appid: g.id }).catch(() => { }) }),
  ];
  if (g.total) out.push(el("button", { className: "btn small", textContent: "Achievement guides",
    onclick: () => call("open_guides_page", { appid: g.id }).catch(() => { }) }));
  if (g.total && g.unlocked < g.total) {
    const goal = (D?.goals || []).find(x => x.type === "finishGame" && x.appid === g.id);
    out.push(goal
      ? el("span", { className: "muted small", textContent: "✓ One of your goals" + (goal.reward ? ` (reward: ${goal.reward.name})` : "") })
      : el("button", { className: "btn small", textContent: "★ Make 100% a goal", onclick: () => openGoalDialog({ appid: g.id }) }));
  }
  out.push(el("span", { className: "sep" }));
  out.push(el("button", { className: "btn small ghost hide-btn", textContent: g.hidden ? "Show this game again" : "Hide game",
    title: g.hidden ? "" : "Hidden games are left out of all lists and counts (for example tools, demos or games you'll never play)",
    onclick: async () => {
      try {
        setData(await call("set_hidden", { appid: g.id, hidden: !g.hidden }));
        toast(g.hidden ? `${g.name} is shown again.` : `${g.name} is hidden. Find it under All games → Hidden games.`, "ok");
        openGame(g.id);
      } catch { }
    } }));
  return out;
}

/** Friends who own this game, with their progress. Only when friends were loaded once. */
let gameFriends = null; // { appid, friends } for the open game (kept when the window redraws)

async function loadGameFriends(appid) {
  if (!friendsData) return;
  let res;
  try { res = await invoke("friends_for_game", { appid }); } catch { return; }
  if (openGameId !== appid) return;
  gameFriends = { appid, friends: res.friends };
  fillGameFriends();
}

/** The friends who played this game most (3), the rest behind "Show all". */
function fillGameFriends() {
  const box = $("dlgFriends");
  const list = gameFriends.friends;
  if (!box || !list.length) return;
  box.hidden = false;
  const shown = gameUi.allFriends ? list : list.slice(0, FRIENDS_SHOWN);
  box.replaceChildren(
    el("div", { className: "ach-head" }, el("h3", { textContent: `Friends who own it (${list.length})` }),
      el("span", { className: "muted small", textContent: "most played first · click to open their profile" })),
    el("div", { className: "gf-list" }, ...shown.map(f => {
      const done = f.total ? f.unlocked / f.total : null;
      return el("div", { className: "gf-row", title: `Open ${f.name}'s profile`, onclick: () => openProfile(f.steamId) },
        el("img", { src: f.avatar || "logo.png", alt: "" }),
        el("span", { className: "name", textContent: f.name }),
        el("span", { className: "muted small gf-hours", textContent: hoursText(f.minutes || 0) }),
        done == null ? el("span", { className: "muted small gf-pct", textContent: "private" })
          : el("span", { className: "gf-pct" }, bar(done, done === 1 ? "gold" : "them"), el("b", { textContent: pct(done) })));
    })),
    list.length > FRIENDS_SHOWN ? moreButton(list.length, gameUi.allFriends, () => {
      gameUi.allFriends = !gameUi.allFriends;
      fillGameFriends();
    }, "friends") : null);
}

/** "Difficulty to 100%" tile in the game window: the badge and one short line why. */
function difficultyTile(g) {
  if (g.difficulty == null) return null;
  let why = "";
  if (g.rarest != null) why = `Rarest achievement: ${g.rarest < 0.1 ? "under 0.1" : g.rarest.toFixed(1)}% of players have it.`;
  if (g.total >= 100) why += ` ${g.total} achievements: a long grind.`;
  const left = g.difficultyLeft != null && g.unlocked > 0 && g.unlocked < g.total
    ? el("div", { className: "tile-sub" }, "What you still need: ", diffBadge(g.difficultyLeft, { short: true }))
    : null;
  return el("div", { className: "tile diff-tile" },
    el("div", { className: "tile-label", textContent: "Difficulty to 100%" }),
    diffBadge(g.difficulty),
    left,
    why ? el("div", { className: "tile-why", textContent: why.trim() }) : null);
}

/** "Time to 100%" tile: the hours your plan uses and where they come from. "Change" opens the editor. */
function timeTile(g) {
  const t = g.times || {};
  let source = "Nobody has a time for this game yet";
  if (g.length != null) {
    source = t.mine != null || !g.lengthSource ? "your own time"
      : g.lengthSource === "igdb" ? "from IGDB.com"
      : `middle of ${g.lengthCount} player${g.lengthCount === 1 ? "" : "s"}`;
  }
  return el("div", { className: "tile time-tile" },
    el("div", { className: "tile-label" }, uiIcon("clock"), " Time to 100%"),
    el("div", { className: "tile-big", textContent: g.length != null ? fmtH(g.length) : "Unknown" }),
    el("div", { className: "tile-why", textContent: source }),
    el("button", { className: "link small tile-link", type: "button",
      textContent: gameUi.editTime ? "Close" : g.length != null ? "Details or change" : "Add your time",
      onclick: () => { gameUi.editTime = !gameUi.editTime; renderGame(g, false); } }));
}

/** Opened from the time tile: other players' and IGDB times, and your own hours. */
function timeEditor(g) {
  const own = g.times ? g.times.mine : g.length;
  const input = el("input", { type: "number", min: "0", step: "0.5", placeholder: "hours", value: own ?? "" });
  const saveLength = async () => {
    const h = parseFloat(input.value || "0");
    if (!(h >= 0)) return;
    try {
      setData(await call("set_length", { appid: g.id, hours: h }));
      toast(h ? `Saved: ${g.name} takes ${h} h to 100%.` : "Length removed.", "ok");
      gameUi.editTime = false;
      openGame(g.id);
    } catch { }
  };
  input.addEventListener("keydown", e => { if (e.key === "Enter") saveLength(); });
  setTimeout(() => input.isConnected && input.focus(), 0);
  return el("div", { className: "time-edit" },
    lengthBox(g),
    el("div", { className: "dlg-actions" },
      el("span", { className: "muted", textContent: g.times && g.times.server ? "Your hours to 100%:" : "Hours to 100%:" }), input,
      el("button", { className: "btn small primary", textContent: "Save", onclick: saveLength }),
      el("button", { className: "link", textContent: "Look up on HowLongToBeat", onclick: () => call("open_length_lookup", { name: g.name }).catch(() => { }) })));
}

function achRow(a, g) {
  const check = () => el("div", { className: "check", textContent: a.unlocked ? "✓" : "" });
  let icon = check();
  if (a.icon) {
    icon = el("img", { className: "ach-icon", src: a.icon, loading: "lazy", alt: "" });
    icon.onerror = () => icon.replaceWith(check());
  }
  const right = a.unlocked
    ? el("span", { className: "muted small", textContent: dateStr(a.unlockTime) })
    : el("span", { className: "pct " + rarityClass(a.percent), textContent: a.percent == null ? "?" : a.percent.toFixed(1) + "%" });
  const title = el("div", { className: "title", textContent: a.name });
  if (a.maybeImpossible) title.append(el("span", { className: "tag warn", textContent: "maybe impossible",
    title: "Almost nobody has this. It may be broken or no longer available. If so, mark it as impossible." }));

  let tools = null;
  if (!a.unlocked) {
    const guide = (video, label, iconName) => el("button", { className: "icon-btn", title: label, "aria-label": label,
      onclick: () => call("open_achievement_guide", { game: g.name, achievement: a.name, video }).catch(() => { }) }, uiIcon(iconName));
    const mark = el("button", { className: "btn tiny" + (a.impossible ? "" : " ghost"),
      textContent: a.impossible ? "Count it again" : "Impossible?",
      title: a.impossible ? "" : "Mark as impossible to get (removed, broken, or an old event). It won't count for 100%.",
      onclick: async () => {
        try {
          const res = await call("set_impossible", { appid: g.id, apiName: a.apiName, impossible: !a.impossible });
          setData(res.dashboard);
          renderGame(res.game, false);
        } catch { }
      } });
    tools = el("div", { className: "ach-tools" },
      a.impossible ? null : guide(true, "Find a video guide (YouTube)", "play"),
      a.impossible ? null : guide(false, "Search a guide on the web", "search"),
      mark);
  }
  return el("div", { className: "ach" + (a.unlocked ? " got" : "") + (a.impossible ? " impossible" : "") },
    icon,
    el("div", { className: "text" },
      title,
      el("div", { className: "desc", textContent: a.description || "Hidden achievement" })),
    tools,
    right);
}
$("dlgClose").onclick = () => $("gameDialog").close();
$("dlgBody").addEventListener("scroll", () => $("dlgBody").classList.toggle("scrolled", $("dlgBody").scrollTop > 8), { passive: true });
window.closeOnBackdropClick($("gameDialog")); // from settings.js

// ---------- Friends ----------
let friendsData = null;   // { syncedAt, statusAt, friends: [...] } or null when never loaded
let friendsBusy = false;
let togetherOn = false;   // "Play together" mode: tick friends, see games to play together

listen("friends-progress", ({ payload }) => {
  const { done, total } = payload;
  const text = total ? `Loading… ${done} of ${total}` : "Loading…";
  if (!$("compareView").hidden) $("compareStatus").textContent = text;
  else $("friendsStatus").textContent = $("friendsInfo").textContent = text;
});

const hoursText = m => !m ? "0 h" : m < 60 ? "< 1 h" : `${num(Math.round(m / 60))} h`;

/** "Playing Terraria", "Online", "Last online 3 days ago". */
function statusText(p) {
  if (p.playing) return `Playing ${p.playing}`;
  const names = { 1: "Online", 2: "Busy", 3: "Away", 4: "Snooze", 5: "Online", 6: "Online" };
  if (names[p.state]) return names[p.state];
  return p.lastOnline ? `Last online ${ago(p.lastOnline)}` : "Offline";
}
const statusClass = p => p.playing ? "in-game" : p.state > 0 ? "online" : "offline";

function renderFriends() {
  const has = !!friendsData;
  $("friendsIntro").hidden = has;
  $("friendsMain").hidden = !has || !$("compareView").hidden;
  if (!has) return;
  const list = friendsData.friends;
  const open = list.filter(f => !f.private).length;
  const online = list.filter(f => f.playing || f.state > 0).length;
  $("friendsInfo").textContent = `${list.length} friends · ${online} online · ${open} with public game details`;
  // Forget picked friends who are gone or private now.
  const ok = new Set(list.filter(f => !f.private).map(f => f.steamId));
  picked = picked.filter(id => ok.has(id));
  $("btnTogether").replaceChildren(...(togetherOn ? ["Done"] : [uiIcon("users"), " Play together"]));
  $("btnTogether").title = togetherOn ? "Back to all your friends" : "Tick friends and find games to play together";
  $("friendGrid").hidden = togetherOn;
  $("togetherBox").hidden = !togetherOn;
  if (togetherOn) {
    renderPickList();
    renderTogether();
  } else {
    renderFriendGrid();
  }
}

/** Your friends after the search box and the sort choice. */
function shownFriends() {
  const q = $("friendSearch").value.trim().toLowerCase();
  const list = friendsData.friends.filter(f => !q || f.name.toLowerCase().includes(q));
  const rank = f => f.playing ? 0 : f.state > 0 ? 1 : 2;
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  const sorts = {
    status: (a, b) => rank(a) - rank(b) || (b.lastOnline || 0) - (a.lastOnline || 0) || byName(a, b),
    name: byName,
    recent: (a, b) => (b.recentMinutes || 0) - (a.recentMinutes || 0) || byName(a, b),
    hours: (a, b) => (b.minutes || 0) - (a.minutes || 0) || byName(a, b),
    games: (a, b) => b.games - a.games || byName(a, b),
  };
  return list.sort(sorts[$("friendSort").value] || byName);
}

function noFriendsText() {
  const q = $("friendSearch").value.trim();
  return friendsData.friends.length ? `No friend called “${q}”.` : "Steam says you have no friends on your list (or it is private).";
}

function renderFriendGrid() {
  const list = shownFriends();
  $("friendGrid").replaceChildren(...(list.length ? list.map(friendCard)
    : [el("div", { className: "empty", textContent: noFriendsText() })]));
}

function avatarWithDot(p, extra = "") {
  return el("div", { className: `avatar ${statusClass(p)} ${extra}`.trim() },
    el("img", { src: p.avatar || "logo.png", alt: "" }), el("span", { className: "dot" }));
}

function friendCard(f) {
  return el("div", {
    className: "friend-card" + (f.private ? " private" : ""), tabIndex: 0, "data-friend": f.steamId,
    onclick: () => openProfile(f.steamId),
    onkeydown: e => { if (e.key === "Enter") openProfile(f.steamId); },
  },
    avatarWithDot(f),
    el("div", { className: "info" },
      el("div", { className: "name", textContent: f.name }),
      el("div", { className: "status " + statusClass(f), textContent: statusText(f) }),
      el("div", { className: "meta", textContent: f.private ? "Game details are private" : `${num(f.games)} games · ${hoursText(f.minutes)}` })));
}

$("friendSearch").addEventListener("input", () => friendsData && (togetherOn ? renderPickList() : renderFriendGrid()));
$("friendSearch").addEventListener("keydown", e => {
  // Enter: open the first friend that matches (in Play together: add them to the group).
  if (e.key !== "Enter") return;
  if (togetherOn) $("friendList").querySelector(".fpick:not(.private):not(.on)")?.click();
  else $("friendGrid").querySelector(".friend-card")?.click();
});
$("friendSort").onchange = () => friendsData && (togetherOn ? renderPickList() : renderFriendGrid());
$("btnTogether").onclick = () => { togetherOn = !togetherOn; renderFriends(); window.scrollTo(0, 0); navNote(); };

/** Online status changes all the time: ask Steam again when the Friends tab opens (quick). */
let statusBusy = false;
async function refreshFriendStatus() {
  if (!friendsData || statusBusy || Date.now() / 1000 - (friendsData.statusAt || 0) < 120) return;
  statusBusy = true;
  try {
    const d = await invoke("friends_status");
    if (d) { friendsData = d; renderFriends(); }
  } catch { } finally { statusBusy = false; }
}
document.querySelector('.tabs [data-tab="friends"]').addEventListener("click", refreshFriendStatus);

// ---------- Hover card (info about a friend when the mouse rests on them) ----------
let hoverTimer = null, hoverFor = null;
document.addEventListener("mouseover", e => {
  const t = e.target.closest ? e.target.closest("[data-friend]") : null;
  if (t === hoverFor) return;
  hideHover();
  if (!t) return;
  hoverFor = t;
  hoverTimer = setTimeout(() => showHover(t), 450);
});
document.addEventListener("scroll", () => hideHover(), true);
document.addEventListener("mousedown", () => hideHover());
function hideHover() {
  clearTimeout(hoverTimer);
  hoverFor = null;
  $("hoverCard").hidden = true;
}

/** What a click on the thing under the mouse does (null = nothing to say). */
function hoverHint(t, f) {
  let text = null;
  if (t.classList.contains("fpick")) {
    text = f.private ? null : picked.includes(f.steamId) ? "Click to remove from the group" : "Click to add to the group";
  } else if (t.classList.contains("friend-card")) {
    text = "Click to open the profile";
  }
  return text ? el("div", { className: "muted small hc-hint", textContent: text }) : null;
}

function showHover(t) {
  const f = friendById(t.dataset.friend);
  if (!f || !t.isConnected) return;
  const fact = (big, label) => el("div", { className: "fact" }, el("b", { textContent: big }), el("span", { textContent: label }));
  const s = f.stats;
  const box = $("hoverCard");
  box.replaceChildren(...[
    el("div", { className: "hc-head" },
      avatarWithDot(f),
      el("div", {},
        el("div", { className: "name", textContent: f.name }),
        el("div", { className: "status " + statusClass(f), textContent: statusText(f) }))),
    f.private ? el("p", { className: "muted small", textContent: "Their game details are private, so their games can't be shown." })
      : el("div", { className: "hc-facts" },
        fact(num(f.games), "games"), fact(hoursText(f.minutes), "played"),
        fact(hoursText(f.recentMinutes), "last 2 weeks"), fact(num(f.bothOwn), "you both own")),
    s ? el("div", { className: "hc-facts" },
      fact(num(s.achievements), "achievements"), fact(num(s.perfect), "games at 100%"), fact(pct(s.avgCompletion), "avg. completion"))
      : f.private ? null : el("p", { className: "muted small", textContent: "Open their profile to see their achievements." }),
    f.top?.length ? el("div", { className: "hc-top" },
      el("div", { className: "muted small", textContent: "Most played" }),
      ...f.top.slice(0, 3).map(g => el("div", { className: "hc-game" },
        el("span", { textContent: g.name }), el("span", { className: "muted", textContent: hoursText(g.minutes) })))) : null,
    hoverHint(t, f),
  ].filter(Boolean));
  box.hidden = false;
  // Next to the friend: on the right if it fits, else on the left; inside the window.
  const r = t.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight, gap = 10;
  let left = r.right + gap;
  if (left + w > innerWidth - 8) left = r.left - w - gap;
  if (left < 8) left = Math.min(innerWidth - w - 8, Math.max(8, r.left));
  let top = Math.min(r.top, innerHeight - h - 8);
  if (left === Math.max(8, r.left) && r.bottom + h + gap < innerHeight) top = r.bottom + gap; // below
  box.style.left = `${left}px`;
  box.style.top = `${Math.max(8, top)}px`;
}

// ---------- Play together (Friends tab → "Play together") ----------
const PICK_KEY = "completionist.together";
let picked = [];          // SteamIDs of the friends in your group
try { picked = JSON.parse(localStorage.getItem(PICK_KEY)) || []; } catch { picked = []; }
let together = null;      // { everyone, buy } for the current group
let togetherFor = "";     // the group `together` belongs to
let togetherAsk = 0;      // newest request number (older answers are ignored)
let togetherTimer = null;
const showAll = { everyone: false, buy: false };

const friendById = id => friendsData?.friends.find(f => f.steamId === id);
const personName = id => id === D.steamId ? "You" : friendById(id)?.name || "?";
const personAvatar = id => (id === D.steamId ? D.avatar : friendById(id)?.avatar) || "logo.png";

function renderPickList() {
  const list = shownFriends();
  $("pickInfo").textContent = picked.length
    ? `${picked.length} in your group · click again to remove`
    : "Click a friend to add them to your group";
  $("pickClear").hidden = !picked.length;
  $("friendList").replaceChildren(...(list.length ? list.map(pickRow)
    : [el("div", { className: "muted small fpick-empty", textContent: noFriendsText() })]));
}

/** A friend in the Play together list: click anywhere on the row to add or remove them.
 *  The small button on the right opens their profile. */
function pickRow(f) {
  const on = picked.includes(f.steamId);
  const toggle = () => { if (!f.private) togglePick(f.steamId); };
  return el("div", {
    className: "fpick" + (on ? " on" : "") + (f.private ? " private" : ""), "data-friend": f.steamId,
    role: "checkbox", "aria-checked": String(on), "aria-disabled": f.private ? "true" : null, tabIndex: f.private ? -1 : 0,
    title: f.private ? `${f.name}'s game details are private, so their games can't be seen.` : "",
    onclick: toggle,
    onkeydown: e => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggle(); } },
  },
    el("span", { className: "check", textContent: on ? "✓" : "" }),
    avatarWithDot(f),
    el("div", { className: "info" },
      el("div", { className: "name", textContent: f.name }),
      el("div", { className: "status " + statusClass(f), textContent: statusText(f) }),
      el("div", { className: "meta", textContent: f.private ? "Game details are private" : `${num(f.games)} games · ${hoursText(f.minutes)}` })),
    el("button", {
      className: "icon-btn profile-btn", type: "button", title: `Open ${f.name}'s profile`, "aria-label": `Open ${f.name}'s profile`,
      onclick: e => { e.stopPropagation(); openProfile(f.steamId); },
    }, uiIcon("user")));
}

function togglePick(id) {
  picked = picked.includes(id) ? picked.filter(x => x !== id) : [...picked, id];
  try { localStorage.setItem(PICK_KEY, JSON.stringify(picked)); } catch { }
  showAll.everyone = showAll.buy = false;
  renderPickList();
  renderTogether();
}

$("pickClear").onclick = () => { picked = []; try { localStorage.setItem(PICK_KEY, "[]"); } catch { } renderPickList(); renderTogether(); };
$("togetherMode").onchange = () => { showAll.everyone = showAll.buy = false; renderTogetherLists(); };

/** Shows the group and (after a short pause, so quick clicks don't each ask Steam) its games. */
function renderTogether() {
  $("togetherIntro").hidden = picked.length > 0;
  $("togetherView").hidden = picked.length === 0;
  if (!picked.length) return;
  $("togetherGroup").replaceChildren(
    personChip(D.steamId, false),
    ...picked.map(id => personChip(id, true)));
  const key = picked.slice().sort().join(",");
  if (key === togetherFor && together) { renderTogetherLists(); return; }
  together = null;
  $("togetherLists").replaceChildren();
  $("togetherStatus").textContent = "Looking for games you can play together…";
  clearTimeout(togetherTimer);
  togetherTimer = setTimeout(() => loadTogether(key), 350);
}

function personChip(id, removable) {
  return el("span", { className: "person", "data-friend": id === D.steamId ? null : id },
    el("img", { src: personAvatar(id), alt: "" }),
    el("span", { textContent: personName(id) }),
    removable ? el("button", { className: "x", title: "Remove from the group", "aria-label": `Remove ${personName(id)}`, textContent: "✕",
      onclick: () => togglePick(id) }) : null);
}

async function loadTogether(key) {
  const ask = ++togetherAsk;
  try {
    const res = await invoke("play_together", { steamIds: picked });
    if (ask !== togetherAsk) return;
    together = res;
    togetherFor = key;
    $("togetherStatus").textContent = "";
    renderTogetherLists();
  } catch (e) {
    if (ask === togetherAsk) $("togetherStatus").textContent = String(e);
  }
}
listen("together-status", ({ payload }) => { if (!together) $("togetherStatus").textContent = payload; });

function renderTogetherLists() {
  if (!together) return;
  const mode = $("togetherMode").value;
  // Steam doesn't say co-op or PvP for some games ("Multi-player" only): show those in both.
  const fits = g => mode === "all" || (!g.modes.coop && !g.modes.pvp) || (mode === "coop" ? g.modes.coop : g.modes.pvp);
  const everyone = together.everyone.filter(fits);
  const buy = together.buy.filter(fits);
  const size = picked.length + 1;
  const section = (key, title, sub, list, empty) => {
    const max = showAll[key] ? list.length : 8;
    return el("section", { className: "tg-section" },
      el("div", { className: "section-head" }, el("h2", { textContent: title }), el("span", { className: "muted small", textContent: sub })),
      list.length
        ? el("div", { className: "tg-grid" }, ...list.slice(0, max).map(g => togetherCard(g, key === "buy")))
        : el("div", { className: "empty", textContent: empty }),
      list.length > max ? el("button", { className: "btn small show-more", textContent: `Show all ${list.length}`,
        onclick: () => { showAll[key] = true; renderTogetherLists(); } }) : null);
  };
  $("togetherLists").replaceChildren(
    section("everyone", "Everyone has these", "multiplayer games you all own · most played first", everyone,
      "There is no multiplayer game that all of you own. Look below for one to buy together."),
    section("buy", "Buy together", "at least half of you have it · free, cheap and much-played games first", buy,
      size === 2 ? "No multiplayer game that only one of you has." : "No multiplayer game that most of you have."));
}

function togetherCard(g, isBuy) {
  const size = g.owners.length + g.missing.length;
  const mine = byId.get(g.appid);
  const c = cover(mine || { id: g.appid, img: g.image, name: g.name }, "cover");
  if (isBuy && g.price) c.append(el("span", { className: "pct price" + (g.cheap ? " cheap" : ""), textContent: g.price }));
  const hours = id => {
    const m = g.minutes[id] || 0;
    return m === 0 ? "never played" : m < 60 ? "< 1 h" : `${num(Math.round(m / 60))} h`;
  };
  const people = el("div", { className: "tg-people" },
    ...g.owners.map(id => el("span", { className: "tg-who", title: `${personName(id)}: ${hours(id)}`, "data-friend": id === D.steamId ? null : id },
      el("img", { src: personAvatar(id), alt: "" }), el("small", { textContent: hours(id).replace("never played", "0 h") }))),
    ...g.missing.map(id => el("span", { className: "tg-who missing", title: `${personName(id)} doesn't have it`, "data-friend": id === D.steamId ? null : id },
      el("img", { src: personAvatar(id), alt: "" }), el("small", { textContent: "needs it" }))));
  const remote = g.modes.labels.includes("Remote Play Together");
  let note = null;
  if (isBuy) {
    const names = g.missing.map(personName);
    const who = names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] : names[0];
    note = el("div", { className: "meta" },
      el("b", { textContent: `${g.owners.length} of ${size} have it. ` }),
      g.free ? `Free: ${who} can just download it.` : `${who} need${g.missing.length === 1 && g.missing[0] !== D.steamId ? "s" : ""} to buy it.`,
      remote && !g.free ? " With Remote Play Together, only one of you needs it." : "");
  }
  return el("div", { className: "gcard together-card" + (mine ? " clickable" : ""), onclick: mine ? () => openGame(g.appid) : null },
    c,
    el("div", { className: "info" },
      el("div", { className: "name", textContent: g.name, title: g.name }),
      el("div", { className: "tags" }, ...g.modes.labels.map(t => el("span", { textContent: t }))),
      note,
      g.reviewCount ? el("div", { className: "meta", textContent: `${Math.round(g.reviewPercent)}% positive (${num(g.reviewCount)} reviews)` }) : null,
      el("div", { className: "row-between" },
        people,
        el("button", { className: "btn small ghost", textContent: "Store",
          onclick: e => { e.stopPropagation(); call("open_store_page", { appid: g.appid }).catch(() => { }); } }))));
}

async function loadFriends() {
  if (friendsBusy) return;
  friendsBusy = true;
  for (const b of ["btnLoadFriends", "btnReloadFriends"]) $(b).disabled = true;
  $("friendsStatus").textContent = "Loading your friends list…";
  try {
    friendsData = await call("refresh_friends");
    $("friendsStatus").textContent = "";
  } catch (e) {
    $("friendsStatus").textContent = String(e);
  } finally {
    friendsBusy = false;
    for (const b of ["btnLoadFriends", "btnReloadFriends"]) $(b).disabled = false;
    renderFriends();
  }
}

let compareData = null;
let compareId = null; // the friend in the compare view
async function compareFriend(f) {
  if (friendsBusy) return;
  friendsBusy = true;
  compareId = f.steamId;
  $("friendsMain").hidden = true;
  $("compareView").hidden = false;
  navNote();
  $("compareHead").replaceChildren(compareHeader(f));
  $("compareCards").replaceChildren();
  $("compareList").replaceChildren();
  $("compareStatus").textContent = "Loading…";
  try {
    compareData = await call("compare_friend", { steamId: f.steamId });
    $("compareStatus").textContent = "";
    renderCompare();
  } catch (e) {
    $("compareStatus").textContent = String(e);
  } finally {
    friendsBusy = false;
  }
}

function compareHeader(f) {
  return el("div", { className: "vs" },
    el("div", { className: "who" }, el("img", { src: D.avatar || "logo.png", alt: "" }), el("b", { textContent: D.persona || "You" })),
    el("span", { className: "muted", textContent: "vs" }),
    el("div", { className: "who" }, el("img", { src: f.avatar || "logo.png", alt: "" }), el("b", { textContent: f.name })),
    el("span", { className: "spacer" }),
    el("button", { className: "link small", textContent: "Steam profile", onclick: () => call("open_profile", { steamId: f.steamId }).catch(() => { }) }));
}

function renderCompare() {
  const rows = compareData.rows.map(r => ({
    ...r,
    me: r.mine.total ? r.mine.unlocked / r.mine.total : 0,
    them: r.theirs && r.theirs.total ? r.theirs.unlocked / r.theirs.total : null,
  }));
  const known = rows.filter(r => r.them != null);
  const ahead = known.filter(r => r.me > r.them + 1e-9).length;
  const behind = known.filter(r => r.them > r.me + 1e-9).length;
  const myPerfect = rows.filter(r => r.me === 1).length;
  const theirPerfect = known.filter(r => r.them === 1).length;
  const name = compareData.friend.name;
  $("compareCards").replaceChildren(
    card(num(rows.length), "", "games you both own (with achievements)"),
    card(num(ahead), "", "games where you are ahead"),
    card(num(behind), "", `games where ${name} is ahead`),
    card(`${myPerfect} : ${theirPerfect}`, "", `games at 100% (you : ${name})`));

  const sort = $("compareSort").value;
  rows.sort((a, b) => {
    if (sort === "name") return a.name.localeCompare(b.name);
    if (a.them == null || b.them == null) return (a.them == null) - (b.them == null); // unknown at the bottom
    const d = r => r.them - r.me;
    return sort === "behind" ? d(b) - d(a) : d(a) - d(b);
  });
  $("compareList").replaceChildren(...(rows.length ? rows.map(r => {
    const g = byId.get(r.appid) || { id: r.appid, img: r.image, name: r.name };
    const diff = r.them == null ? "" : r.me > r.them ? "you lead" : r.them > r.me ? `${name} leads` : "tied";
    return el("div", { className: "cmp-row", onclick: () => openGame(r.appid) },
      cover(g, "thumb"),
      el("div", { className: "name", textContent: r.name, title: r.name }),
      el("div", { className: "cmp-bars" },
        el("div", {}, el("span", { className: "who-label", textContent: "You" }), bar(r.me, r.me === 1 ? "gold" : ""), el("span", { className: "v", textContent: pct(r.me) })),
        el("div", {}, el("span", { className: "who-label", textContent: name }),
          r.them == null ? el("span", { className: "muted small", textContent: "unknown (private game)" }) : bar(r.them, "them" + (r.them === 1 ? " gold" : "")),
          r.them == null ? null : el("span", { className: "v", textContent: pct(r.them) }))),
      el("span", { className: "muted small lead", textContent: diff }));
  }) : [el("div", { className: "empty", style: "border:none", textContent: "You don't share any games with achievements." })]));
}

$("btnLoadFriends").onclick = loadFriends;
$("btnReloadFriends").onclick = loadFriends;
$("btnPrivacy").onclick = () => call("open_privacy_page").catch(() => { });
$("btnCompareBack").onclick = () => {
  if (friendsBusy) return;
  $("compareView").hidden = true;
  renderFriends();
  const back = compareFromProfile;
  compareFromProfile = null;
  if (back) openProfile(back);
  else navNote();
};
$("compareSort").onchange = () => compareData && renderCompare();

// ---------- Profile page (any Steam player: a friend, someone you searched, or you) ----------
let profileId = null;        // whose profile is open
let profileData = null;      // from get_profile / load_profile (null while unknown)
let profileFrom = "overview"; // the tab "Back" goes to
const profileView = { sort: "hours", filter: "all", q: "", all: false };

const currentTab = () => document.querySelector(".tabs button.active")?.dataset.tab;
const goTab = name => document.querySelector(`.tabs [data-tab="${name}"]`)?.click();

async function openProfile(id) {
  hideHover();
  if ($("gameDialog").open) $("gameDialog").close();
  $("profileBtn").classList.remove("open");
  const from = currentTab();
  if (from) profileFrom = from;
  document.querySelectorAll(".tabs button").forEach(x => x.classList.remove("active"));
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("hidden", t.id !== "tab-profile"));
  window.scrollTo(0, 0);
  const same = profileId === id && profileData;
  profileId = id;
  navNote();
  if (same) { renderProfile(); return; }
  profileData = null;
  Object.assign(profileView, { sort: "hours", filter: "all", q: "", all: false });
  $("profileStatus").textContent = "";
  renderProfile();
  // Show the saved profile right away, then ask Steam for the newest data.
  try {
    const saved = await invoke("get_profile", { steamId: id });
    if (profileId === id && saved) { profileData = saved; renderProfile(); }
  } catch { }
  if (profileId === id) loadProfile(id);
}

async function loadProfile(id) {
  $("profileReload").disabled = true;
  $("profileStatus").textContent = profileData ? "Checking for new games and achievements…" : "Loading the profile…";
  try {
    const p = await invoke("load_profile", { steamId: id });
    if (profileId !== id) return;
    profileData = p;
    $("profileStatus").textContent = `Updated ${ago(Date.now() / 1000)}`;
    // The friends list shows these stats too (hover card).
    const f = friendById(id);
    if (f && !p.private) f.stats = p.stats;
    renderProfile();
  } catch (e) {
    if (profileId === id) $("profileStatus").textContent = String(e);
  } finally {
    if (profileId === id) { $("profileReload").disabled = false; $("profileBar").hidden = true; }
  }
}

listen("profile-progress", ({ payload }) => {
  if (payload.steamId !== profileId || !payload.total) return;
  $("profileStatus").textContent = `Loading achievements: ${payload.done} of ${payload.total} games…`;
  $("profileBar").hidden = payload.done >= payload.total;
  $("profileBar").firstChild.style.width = `${(payload.done / payload.total) * 100}%`;
});

function renderProfile() {
  const p = profileData, f = friendById(profileId), isMe = profileId === D.steamId;
  // Until Steam answers, show what we already know (friends list, or your own name).
  const who = p || f || (isMe ? { name: D.persona, avatar: D.avatar, state: 1 } : { name: "Loading…", state: 0 });
  const chip = text => el("span", { className: "chip", textContent: text });
  const chips = [];
  if (p?.level != null) chips.push(chip(`Level ${p.level}`));
  if (p?.created) chips.push(chip(`On Steam since ${new Date(p.created * 1000).getFullYear()}`));
  if (p?.country) chips.push(chip(p.country));
  if (isMe) chips.push(chip("This is you"));
  else if (f) chips.push(chip("Your friend"));
  const actions = [];
  if (f && !f.private) {
    actions.push(el("button", { className: "btn small primary", onclick: () => playTogetherWith(f.steamId) }, uiIcon("users"), " Play together"));
    if (f.shared > 0) actions.push(el("button", { className: "btn small", onclick: () => compareWith(f) }, uiIcon("trophy"), " Compare achievements"));
  }
  actions.push(el("button", { className: "btn small ghost", textContent: "Steam profile",
    onclick: () => call("open_profile", { steamId: profileId }).catch(() => { }) }));

  const parts = [el("div", { className: "panel profile-head" },
    avatarWithDot(who, "big"),
    el("div", { className: "info" },
      el("h1", { textContent: who.name || "Steam player" }),
      el("div", { className: "status " + statusClass(who), textContent: isMe ? "You" : statusText(who) }),
      el("div", { className: "chips" }, ...chips)),
    el("div", { className: "actions" }, ...actions))];

  if (!p) {
    parts.push(el("div", { className: "empty", textContent: "Loading their games…" }));
  } else if (p.private) {
    parts.push(el("div", { className: "panel intro" },
      el("h3", { textContent: "Their game details are private" }),
      el("p", { className: "muted", textContent: `Steam doesn't show ${p.name}'s games to other people, so their games and achievements can't be shown here. Only they can change that, in their Steam privacy settings (Game details: Public).` })));
  } else {
    const s = p.stats;
    parts.push(el("div", { className: "cards" },
      card(num(s.games), "", `games owned · ${num(s.played)} played`),
      card(num(Math.round(s.minutes / 60)), "h", isMe ? "played in total" : `played in total · ${hoursText(s.recentMinutes)} in the last 2 weeks`),
      card(num(s.achievements), "", "achievements unlocked"),
      card(num(s.perfect), "", "games at 100%", s.started ? s.perfect / s.started : 0, "gold"),
      card(pct(s.avgCompletion), "", `average completion of ${num(s.started)} started games`, s.avgCompletion)));
    if (p.unknown) parts.push(el("p", { className: "muted small", textContent: p.unknown === 1 ? "1 played game is private, so its achievements are not counted." : `${num(p.unknown)} played games are private, so their achievements are not counted.` }));
    const search = el("input", { type: "search", placeholder: isMe ? "Search your games" : "Search their games", value: profileView.q, spellcheck: false });
    search.addEventListener("input", () => { profileView.q = search.value; profileView.all = false; renderProfileGames(); });
    const select = (key, options) => {
      const s = el("select", {}, ...options.map(([v, t]) => el("option", { value: v, textContent: t, selected: profileView[key] === v })));
      s.onchange = () => { profileView[key] = s.value; profileView.all = false; renderProfileGames(); };
      return s;
    };
    parts.push(
      el("div", { className: "section-head" }, el("h2", { textContent: isMe ? "Your games" : "Games" }),
        el("span", { className: "muted", textContent: isMe ? "everything in your library" : "click a game you own too to open it" })),
      el("div", { className: "tools" }, search,
        select("filter", [["all", "All games"], ["played", "Played"], ["achievements", "With achievements"], ["started", "Started, not 100%"], ["perfect", "100%"]]),
        select("sort", [["hours", "Most played"], ["recent", "Played lately"], ["completion", "Highest completion"], ["name", "Name (A to Z)"]])),
      el("div", { className: "panel flush profile-games", id: "profileGames" }));
  }
  $("profileBody").replaceChildren(...parts);
  if (p && !p.private) renderProfileGames();
}

function renderProfileGames() {
  const p = profileData, isMe = profileId === D.steamId;
  const done = g => g.total ? g.unlocked / g.total : -1;
  const filters = {
    all: () => true,
    played: g => g.minutes > 0,
    achievements: g => g.total > 0,
    started: g => g.total > 0 && g.unlocked > 0 && g.unlocked < g.total,
    perfect: g => g.total > 0 && g.unlocked === g.total,
  };
  const sorts = {
    hours: (a, b) => b.minutes - a.minutes,
    recent: (a, b) => b.recentMinutes - a.recentMinutes || b.lastPlayed - a.lastPlayed,
    completion: (a, b) => done(b) - done(a) || b.minutes - a.minutes,
    name: (a, b) => a.name.localeCompare(b.name),
  };
  const q = profileView.q.trim().toLowerCase();
  const list = p.games.filter(g => filters[profileView.filter](g) && (!q || g.name.toLowerCase().includes(q))).sort(sorts[profileView.sort]);
  const max = profileView.all ? list.length : 60;
  const rows = list.slice(0, max).map(g => profileRow(g, isMe));
  $("profileGames").replaceChildren(...(rows.length ? rows : [el("div", { className: "empty", style: "border:none", textContent: "No games here." })]),
    ...(list.length > max ? [el("button", { className: "btn small show-more", textContent: `Show all ${num(list.length)}`,
      onclick: () => { profileView.all = true; renderProfileGames(); } })] : []));
}

function profileRow(g, isMe) {
  const mine = byId.get(g.appid);
  const pic = g.icon
    ? el("div", { className: "pg-pic" }, el("img", { src: g.icon, loading: "lazy", alt: "" }))
    : cover(mine || { id: g.appid, name: g.name }, "pg-pic wide");
  let ach;
  if (g.total > 0) {
    const f = g.unlocked / g.total;
    ach = el("div", { className: "pg-ach" }, bar(f, f === 1 ? "gold" : ""),
      el("span", { className: "v", textContent: `${num(g.unlocked)} / ${num(g.total)}` }));
  } else {
    const why = g.stats && g.minutes === 0 ? "not started" : g.stats && g.total == null && g.minutes > 0 ? "private" : "no achievements";
    ach = el("div", { className: "pg-ach muted small", textContent: why });
  }
  const you = !isMe && mine && mine.total ? el("span", { className: "pg-you small", title: "Your own progress in this game", textContent: `You: ${pct(mine.unlocked / mine.total)}` }) : el("span");
  return el("div", { className: "pg-row" + (mine ? " clickable" : ""), onclick: mine ? () => openGame(g.appid) : null },
    pic,
    el("div", { className: "name", title: g.name },
      el("span", { textContent: g.name }),
      g.total > 0 && g.unlocked === g.total ? el("span", { className: "star", textContent: " ★" }) : null),
    el("span", { className: "pg-hours", textContent: hoursText(g.minutes), title: g.recentMinutes ? `${hoursText(g.recentMinutes)} in the last 2 weeks` : "" }),
    ach,
    you,
    el("span", { className: "muted small pg-date", textContent: g.lastPlayed ? dateStr(g.lastPlayed) : "" }));
}

function playTogetherWith(id) {
  if (!picked.includes(id)) {
    picked = [...picked, id];
    try { localStorage.setItem(PICK_KEY, JSON.stringify(picked)); } catch { }
  }
  togetherOn = true;
  $("compareView").hidden = true;
  goTab("friends");
  renderFriends();
}

let compareFromProfile = null; // "Back" in the compare view returns to this profile
function compareWith(f) {
  navQuiet(() => goTab("friends")); // profile → compare is one step back
  compareFriend(f);
  compareFromProfile = f.steamId;
}

// The Back button on the page does the same as the mouse's back button.
$("profileBack").onclick = () => nav.back.length ? navGo(-1) : goTab(profileFrom || "overview");
$("profileReload").onclick = () => profileId && loadProfile(profileId);
$("btnMyProfile").onclick = () => openProfile(D.steamId);

// ---------- Search box in the top bar ----------
// Click it: your friends drop down (type to filter them by name). Anyone else: paste their
// Steam profile link or SteamID. Same check as steam::looks_like_profile in Rust.
function looksLikeProfile(text) {
  const t = text.trim().replace(/\/+$/, "");
  return /^\d{17}$/.test(t) || /steamcommunity\.com\/(id|profiles)\/[^/?#\s]+/i.test(t);
}

const searchDrop = { items: [], active: -1 }; // the rows in the drop-down you can pick, and the one under the keys

function renderSearchDrop() {
  const input = $("playerSearch"), drop = $("playerDrop");
  const text = input.value.trim(), q = text.toLowerCase();
  const isLink = looksLikeProfile(text);
  searchDrop.items = [];
  const parts = [];
  const option = (node, run) => {
    const i = searchDrop.items.length;
    searchDrop.items.push({ node, run });
    node.setAttribute("role", "option");
    node.addEventListener("mousemove", () => setSearchActive(i));
    node.addEventListener("click", run);
    return node;
  };

  if (isLink) {
    parts.push(option(el("div", { className: "sd-row sd-link" },
      el("span", { className: "sd-ic" }, uiIcon("user")),
      el("div", { className: "info" },
        el("div", { className: "name", textContent: "Open this profile" }),
        el("div", { className: "meta", textContent: text }))), () => openSearchedProfile(text)));
  }

  if (!friendsData) {
    if (!isLink) parts.push(el("div", { className: "sd-note" },
      "Load your friends in the ", el("b", { textContent: "Friends" }), " tab to see them here."));
  } else if (!isLink) {
    const rank = f => f.playing ? 0 : f.state > 0 ? 1 : 2;
    const list = friendsData.friends
      .filter(f => !q || f.name.toLowerCase().includes(q))
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    if (list.length) {
      parts.push(el("div", { className: "sd-head", textContent: q ? `Friends called “${text}”` : `Your friends (${list.length})` }));
      for (const f of list.slice(0, 60)) {
        parts.push(option(el("div", { className: "sd-row" },
          avatarWithDot(f),
          el("div", { className: "info" },
            el("div", { className: "name", textContent: f.name }),
            el("div", { className: "status " + statusClass(f), textContent: statusText(f) }))),
          () => { closeSearchDrop(true); openProfile(f.steamId); }));
      }
    } else {
      parts.push(el("div", { className: "sd-note", textContent: friendsData.friends.length
        ? `None of your friends is called “${text}”.` : "Your friends list is empty or private." }));
    }
  }
  parts.push(el("div", { className: "sd-foot" },
    "Anyone else: paste their profile link ", el("code", { textContent: "steamcommunity.com/id/..." }), " or SteamID (17 numbers)."));

  drop.replaceChildren(...parts);
  drop.hidden = false;
  input.setAttribute("aria-expanded", "true");
  // With text typed, the first match is ready for Enter.
  setSearchActive(text && searchDrop.items.length ? 0 : -1);
}

function setSearchActive(i) {
  searchDrop.active = i;
  searchDrop.items.forEach((it, n) => it.node.classList.toggle("active", n === i));
  searchDrop.items[i]?.node.scrollIntoView({ block: "nearest" });
}

function closeSearchDrop(clear) {
  const input = $("playerSearch");
  $("playerDrop").hidden = true;
  input.setAttribute("aria-expanded", "false");
  searchDrop.active = -1;
  if (clear) { input.value = ""; input.blur(); }
}

async function openSearchedProfile(text) {
  const input = $("playerSearch");
  closeSearchDrop(false);
  input.disabled = true;
  try {
    const id = await call("find_profile", { text });
    input.value = "";
    input.blur();
    openProfile(id);
  } catch { } finally {
    input.disabled = false;
  }
}

$("playerSearch").addEventListener("focus", renderSearchDrop);
$("playerSearch").addEventListener("click", () => { if ($("playerDrop").hidden) renderSearchDrop(); });
$("playerSearch").addEventListener("input", renderSearchDrop);
$("playerSearch").addEventListener("blur", () => closeSearchDrop(false));
$("playerSearch").addEventListener("keydown", e => {
  const n = searchDrop.items.length;
  if (e.key === "ArrowDown" && n) { e.preventDefault(); setSearchActive((searchDrop.active + 1) % n); }
  else if (e.key === "ArrowUp" && n) { e.preventDefault(); setSearchActive(searchDrop.active <= 0 ? n - 1 : searchDrop.active - 1); }
  else if (e.key === "Escape") { e.preventDefault(); closeSearchDrop(true); }
});
// Keep the focus in the box while clicking in the list (or the list closes first).
$("playerDrop").addEventListener("mousedown", e => e.preventDefault());

$("playerSearchForm").onsubmit = e => {
  e.preventDefault();
  const text = $("playerSearch").value.trim();
  const pick = searchDrop.items[searchDrop.active];
  if (pick) { pick.run(); return; }
  if (!text) return;
  if (looksLikeProfile(text)) { openSearchedProfile(text); return; }
  toast("No friend with that name. For anyone else, paste their Steam profile link or SteamID.", "error");
};

// ---------- Discover (games to buy) ----------
let suggestions = null;   // { created, items } or null
let finding = false;

listen("suggest-status", ({ payload }) => { if (finding) $("discoverStatus").textContent = payload; });

// The three lists on the Discover tab (group comes from src/suggest.rs).
const DISCOVER_GROUPS = [
  ["buy", "Worth buying", "fits your taste · good reviews · cheap games get a small bonus"],
  ["free", "Free to play", "costs nothing, has achievements and good reviews"],
  ["owned", "Already yours, never played", "games in your library you haven't started yet"],
];

function renderDiscover() {
  const items = suggestions?.items || [];
  $("btnFindGames").textContent = suggestions ? "Find new suggestions" : "Find games for me";
  if (!finding) $("discoverStatus").textContent = suggestions ? `Found ${ago(suggestions.created)}.` : "";
  if (suggestions && !items.length) {
    $("suggestList").replaceChildren(el("div", { className: "empty", textContent: "Nothing found this time. Play a few more games and try again." }));
    return;
  }
  $("suggestList").replaceChildren(...DISCOVER_GROUPS.map(([group, title, sub]) => {
    const list = items.filter(s => (s.group || "buy") === group);
    if (!list.length) return null;
    return el("section", { className: "discover-group" },
      el("div", { className: "section-head" }, el("h2", { textContent: title }), el("span", { className: "muted small", textContent: sub })),
      el("div", { className: "grid suggest-grid" }, ...list.map(suggestCard)));
  }).filter(Boolean));
}

/** "Great match" etc. from how well the tags fit (0-100; real numbers are mostly 30-60). */
function matchLabel(m) {
  if (!m) return null;
  const [text, cls] = m >= 52 ? ["Great match", "great"] : m >= 42 ? ["Good match", "good"] : ["Fits your taste", ""];
  return el("span", { className: "match " + cls, title: `Tag match with your favourite games: ${m}%`, textContent: text });
}

function suggestCard(s) {
  const owned = s.group === "owned";
  const g = byId.get(s.appid) || { id: s.appid, img: s.image, name: s.name };
  const c = cover(g, "cover");
  if (s.price) c.append(el("span", { className: "pct price" + (s.group === "free" ? " cheap" : ""), textContent: s.price }));
  const facts = [
    s.reviewCount ? `${Math.round(s.reviewPercent)}% positive (${num(s.reviewCount)} reviews)` : null,
    `${s.achievements} achievements`,
  ].filter(Boolean).join(" · ");
  const store = el("button", { className: "btn small ghost", textContent: "Store", onclick: e => { e.stopPropagation(); call("open_store_page", { appid: s.appid }).catch(() => { }); } });
  let action = null;
  if (owned) {
    action = el("button", { className: "btn small", textContent: "Open", onclick: e => { e.stopPropagation(); openGame(s.appid); } });
  } else if (s.group !== "free") {
    action = el("button", { className: "btn small",
      title: "Pick one of your games to finish first. When it's 100%, you buy this game.",
      onclick: () => openGoalDialog({ reward: { appid: s.appid, name: s.name, image: s.image, price: s.price } }) }, uiIcon("gift"), " Make it a reward");
  }
  return el("div", { className: "gcard suggest" + (owned ? " clickable" : ""), onclick: owned ? () => openGame(s.appid) : null }, c,
    el("div", { className: "info" },
      el("div", { className: "name-row" },
        el("div", { className: "name", textContent: s.name, title: s.name }),
        matchLabel(s.matchPercent)),
      el("div", { className: "meta", textContent: facts }),
      s.becauseName ? el("div", { className: "meta because" }, owned ? "Like " : "Because you played ", el("b", { textContent: s.becauseName })) : null,
      s.tags.length ? el("div", { className: "tags" }, ...s.tags.map(t => el("span", { textContent: t }))) : null,
      el("div", { className: "row-between" },
        diffBadge(s.difficulty) || el("span", { className: "muted small", textContent: "Difficulty unknown" }),
        el("span", { className: "card-actions" }, owned ? null : store, action))));
}

$("btnFindGames").onclick = async () => {
  if (finding) return;
  finding = true;
  $("btnFindGames").disabled = true;
  $("discoverStatus").textContent = "Looking at the games you play most…";
  try {
    suggestions = await call("find_suggestions");
  } catch { /* message shown */ }
  finding = false;
  $("btnFindGames").disabled = false;
  renderDiscover();
};

/** Friends and suggestions saved earlier (no internet needed). */
async function loadSaved() {
  try { friendsData = await invoke("get_friends"); } catch { friendsData = null; }
  try { suggestions = await invoke("get_suggestions"); } catch { suggestions = null; }
  renderFriends();
  renderDiscover();
}

// ---------- Back and forward (mouse side buttons, Alt+Left / Alt+Right) ----------
// Every place you go (a tab, a profile, comparing with a friend, Play together) is
// remembered, like in a web browser. navNote() is called after each move.
const nav = { back: [], fwd: [], cur: null, moving: false };
const NAV_MAX = 50;

/** Where you are now. */
function currentView() {
  if (!$("tab-profile").classList.contains("hidden")) return { kind: "profile", id: profileId };
  const tab = currentTab() || "overview";
  if (tab === "friends" && !$("compareView").hidden) return { kind: "compare", id: compareId };
  return { kind: "tab", tab, together: tab === "friends" && togetherOn };
}
const sameView = (a, b) => a.kind === b.kind && a.tab === b.tab && a.id === b.id && a.together === b.together;

function navNote() {
  if (nav.moving) return;
  const v = currentView();
  if (nav.cur && sameView(v, nav.cur)) return;
  if (nav.cur) {
    nav.back.push(nav.cur);
    if (nav.back.length > NAV_MAX) nav.back.shift();
  }
  nav.fwd = [];
  nav.cur = { ...v, y: 0 };
}
/** Runs `fn` without remembering the steps in between (one move = one Back). */
function navQuiet(fn) {
  nav.moving = true;
  try { fn(); } finally { nav.moving = false; }
}
// Remember how far down you scrolled, to go back to the same place.
window.addEventListener("scroll", () => { if (nav.cur && !nav.moving) nav.cur.y = window.scrollY; }, { passive: true });

/** dir -1 = back, 1 = forward. Back first closes an open window (like Escape). */
function navGo(dir) {
  if ($("main").classList.contains("hidden")) return;
  const dlg = [...document.querySelectorAll("dialog[open]")].pop();
  if (dlg) {
    if (dir < 0) {
      const cancel = new Event("cancel", { cancelable: true });
      dlg.dispatchEvent(cancel);
      if (!cancel.defaultPrevented) dlg.close();
    }
    return;
  }
  const from = dir < 0 ? nav.back : nav.fwd, to = dir < 0 ? nav.fwd : nav.back;
  if (!from.length || friendsBusy) return;
  const target = from.pop();
  to.push(nav.cur);
  navQuiet(() => showView(target));
  nav.cur = { ...currentView(), y: target.y || 0 };
  const y = target.y || 0;
  requestAnimationFrame(() => window.scrollTo(0, y));
}

nav.cur = { ...currentView(), y: 0 }; // where the app starts (Overview)

function showView(v) {
  hideHover();
  $("profileBtn").classList.remove("open");
  closeSearchDrop(false);
  if (v.kind === "profile") return openProfile(v.id);
  const f = v.kind === "compare" ? friendById(v.id) : null;
  if (f) {
    goTab("friends");
    compareFriend(f);
    return;
  }
  $("compareView").hidden = true;
  if (v.kind === "compare") v = { kind: "tab", tab: "friends" }; // that friend is gone: their list
  if (v.tab === "friends") togetherOn = !!v.together;
  goTab(v.tab || "overview");
  if (v.tab === "friends") renderFriends();
}

// The mouse's side buttons are 3 (back) and 4 (forward). Stop the WebView's own
// handling, then move inside the app.
window.addEventListener("mousedown", e => { if (e.button === 3 || e.button === 4) e.preventDefault(); });
window.addEventListener("mouseup", e => {
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault();
  navGo(e.button === 3 ? -1 : 1);
});
window.addEventListener("keydown", e => {
  const back = e.key === "BrowserBack" || (e.altKey && e.key === "ArrowLeft");
  const fwd = e.key === "BrowserForward" || (e.altKey && e.key === "ArrowRight");
  if (!back && !fwd) return;
  e.preventDefault();
  navGo(back ? -1 : 1);
});

// ---------- Tabs & menu ----------
document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach(x => x.classList.toggle("active", x === b));
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("hidden", t.id !== "tab-" + b.dataset.tab));
  window.scrollTo(0, 0);
  navNote();
});
$("profileBtn").onclick = e => {
  e.stopPropagation();
  $("refreshSplit").classList.remove("open");
  // A click on a menu item closes the menu; a click on the name opens or closes it.
  if (e.target.closest(".menu button")) $("profileBtn").classList.remove("open");
  else $("profileBtn").classList.toggle("open");
};
document.addEventListener("click", () => {
  $("profileBtn").classList.remove("open");
  $("refreshSplit").classList.remove("open");
});
$("btnRefreshMore").onclick = e => {
  e.stopPropagation();
  $("profileBtn").classList.remove("open");
  $("refreshSplit").classList.toggle("open");
};
$("btnFullSync").onclick = () => { $("refreshSplit").classList.remove("open"); runSync(true, false); };
$("btnLegal").onclick = () => window.Legal.open("privacy");
$("btnSignOut").onclick = () => signOutApp(true);

/** Signs out and goes back to the setup screen. `ask`: confirm first.
 *  Also used by legal.js (after "No thanks" or after deleting your server data). */
async function signOutApp(ask) {
  if (ask && !confirm("Sign out? This removes your account, key and downloaded games from this computer.")) return;
  try {
    await call("sign_out");
    D = null;
    friendsData = suggestions = compareData = null;
    $("compareView").hidden = true;
    renderFriends();
    renderDiscover();
    if (window.Look) window.Look.onData(null); // forget the old account's background picture
    document.dispatchEvent(new Event("app-signout"));
    setup = { hasProfile: false, hasKey: false, termsAccepted: false };
    $("apiKey").value = "";
    renderSetup();
    show("setup");
  } catch { }
}

start();
