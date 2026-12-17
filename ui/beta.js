"use strict";
// Completionist — test versions (beta), "What's new" + tour, and the update button.
// The admin / beta panel itself is a page now: ui/admin.js.
// Uses helpers from app.js: $, el, call, invoke, listen, toast, uiIcon, openGame, D.
// Rust side: get_role, check_update, install_update, save_feedback, get_feedback in src/main.rs.
// Tester feedback is saved on this computer AND sent to the server (supabase/functions/app → feedback).

(function () {
  const TYPES = {
    new: ["sparkle", "New"],
    better: ["arrowUp", "Better"],
    fixed: ["wrench", "Fixed"],
    changed: ["refresh", "Changed"],
    removed: ["minus", "Removed"],
    problem: ["warning", "Known problem"],
  };
  const SEEN_KEY = "completionist.seenVersion";
  const isTester = r => r === "tester" || r === "admin" || r === "creator";
  const isAdmin = r => r === "admin" || r === "creator";
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const LOG = window.CHANGELOG || [];
  const NOTE_MAX = 500; // longest feedback note (same limit in src/release.rs)

  let info = null;        // from get_role
  let started = false;
  let feedback = new Map(); // "version|change" -> { vote, note }
  let newsVersion = null;
  let synced = false;     // all feedback sent to the server once this session

  // ---------- Start (after the first data) ----------
  async function init() {
    if (started) return;
    started = true;
    await loadRole();
    autoOpenNews();
    checkUpdateQuietly();
  }
  document.addEventListener("app-data", init);
  // The data may already be there (app.js can finish loading before this file).
  if (D) init();
  document.addEventListener("app-signout", () => {
    started = false;
    synced = false;
    info = null;
    $("btnAdmin").hidden = true;
    $("btnJoinBeta").hidden = true;
    $("updatePill").hidden = true;
  });
  // A tester code, or an admin gave you a new role (server.js).
  document.addEventListener("role-changed", () => { if (started) loadRole(); });

  async function loadRole() {
    try { info = await invoke("get_role"); } catch { info = null; }
    const role = info?.role || "user";
    $("btnAdmin").hidden = !isTester(role);
    $("btnAdminLabel").textContent = isAdmin(role) ? "Admin panel" : "Beta panel";
    $("btnJoinBeta").hidden = isTester(role) || !info;
    $("betaBadge").hidden = !info?.isBeta;
    if (info?.isBeta) $("betaBadge").textContent = "BETA " + info.version;
    syncFeedback();
  }

  /** Opens "What's new" by itself once after an update (and for testers on a new version). */
  async function autoOpenNews() {
    if (!info) return;
    let seen = null;
    try { seen = localStorage.getItem(SEEN_KEY); } catch { }
    if (seen === info.version) return;
    const hasNotes = LOG.some(v => v.version === info.version);
    if (!hasNotes || !(seen || isTester(info.role))) {
      try { localStorage.setItem(SEEN_KEY, info.version); } catch { }
      return;
    }
    // First the "I agree" window (ui/legal.js), if it is still open.
    if (window.Legal) await window.Legal.afterTerms();
    try { localStorage.setItem(SEEN_KEY, info.version); } catch { }
    openNews(info.version);
  }

  // ---------- Update button in the top bar ----------
  let pending = null;
  async function checkUpdateQuietly() {
    if (!info?.repoReady) return;
    try { pending = await invoke("check_update"); } catch { pending = null; }
    showPill();
  }
  function showPill() {
    const pill = $("updatePill");
    pill.hidden = !pending;
    if (pending) pill.replaceChildren(uiIcon("download"), ` ${pending.beta ? "Test version" : "Update"} ${pending.version} ready`);
  }
  $("updatePill").onclick = async () => {
    if (!pending) return;
    if (!confirm(`Install version ${pending.version} now? The app restarts when it's done.`)) return;
    $("updatePill").disabled = true;
    $("updatePill").textContent = "Downloading…";
    try { await call("install_update"); } catch { $("updatePill").disabled = false; showPill(); }
  };
  listen("update-progress", ({ payload }) => {
    const mb = n => (n / 1048576).toFixed(1);
    const text = payload.total ? `Downloading… ${mb(payload.done)} / ${mb(payload.total)} MB` : `Downloading… ${mb(payload.done)} MB`;
    if (!$("updatePill").hidden) $("updatePill").textContent = text;
  });

  // ---------- Tester feedback: this computer + the server ----------
  async function loadFeedback() {
    feedback = new Map();
    if (!isTester(info?.role)) return;
    try {
      for (const f of await invoke("get_feedback")) feedback.set(`${f.version}|${f.change}`, f);
    } catch { }
  }

  /** The server itself knows you as a tester (testers.json on GitHub only counts inside the app). */
  const serverTester = () => !!window.Server?.live.connected && isTester(window.Server.live.role);

  /** Sends feedback to the server (quiet: it is saved on this computer anyway). */
  async function pushFeedback(items) {
    const S = window.Server;
    if (!S || !serverTester() || !items.length) return false;
    try {
      await S.api("POST", "app/feedback", { items: items.map(f => ({
        version: f.version, change: f.change, title: f.title || "", vote: f.vote || 0, note: f.note || "",
        time: f.time ? new Date(f.time * 1000).toISOString() : new Date().toISOString(),
      })) });
      return true;
    } catch {
      return false;
    }
  }
  /** Once per session: everything saved on this computer goes to the server (older versions too). */
  async function syncFeedback() {
    if (synced || !serverTester()) return;
    synced = true;
    let list = [];
    try { list = await invoke("get_feedback"); } catch { }
    if (list.length && !(await pushFeedback(list.slice(-300)))) synced = false;
  }
  // The first answer from the server can come after loadRole(): try again then.
  if (window.Server) window.Server.onChange(() => { if (started && info) syncFeedback(); });

  // ---------- What's new ----------
  /** The changes of a version you may see: some are only for testers or admins (`only`). */
  function changesFor(v) {
    const role = info?.role;
    return v.changes.filter(c => !c.only || (c.only === "admin" ? isAdmin(role) : isTester(role)));
  }

  async function openNews(version) {
    if (!LOG.length) { toast("No notes yet."); return; }
    newsVersion = LOG.some(v => v.version === version) ? version : LOG[0].version;
    await loadFeedback();
    renderNews();
    if (!$("newsDlg").open) $("newsDlg").showModal();
    $("newsBody").scrollTop = 0;
  }

  function renderNews() {
    const current = info?.version;
    $("newsVersions").replaceChildren(...LOG.map(v => el("button", {
      type: "button", className: v.version === newsVersion ? "on" : "",
      textContent: v.version + (v.version === current ? " (yours)" : ""),
      onclick: () => { newsVersion = v.version; renderNews(); $("newsBody").scrollTop = 0; },
    })));
    const v = LOG.find(x => x.version === newsVersion);
    const canVote = isTester(info?.role);
    const changes = changesFor(v);
    const groups = Object.keys(TYPES).map(type => [type, changes.filter(c => c.type === type)]).filter(([, list]) => list.length);
    $("newsBody").replaceChildren(
      el("div", { className: "news-title" },
        el("h3", { textContent: v.title }),
        el("span", { className: "muted small", textContent: `Version ${v.version} · ${v.date}` })),
      ...groups.flatMap(([type, list]) => [
        el("h4", { className: "news-group t-" + type }, uiIcon(TYPES[type][0]), " " + TYPES[type][1]),
        ...list.map(c => changeRow(v.version, c, canVote)),
      ]));
    $("newsTour").disabled = !changes.some(c => c.tour);
    const L = window.Server?.live;
    $("newsNote").textContent = !canVote ? ""
      : !L?.connected ? "Your thumbs and notes are saved on this computer. Connect to the server so the team gets them."
      : serverTester() ? "Your thumbs and notes go to the team."
      : "Your thumbs and notes are saved on this computer. The server doesn't know you are a tester yet: ask the team.";
  }

  function changeRow(version, c, canVote) {
    const key = `${version}|${c.id}`;
    const fb = feedback.get(key) || { vote: 0, note: "" };
    const row = el("div", { className: "change t-" + c.type },
      el("div", { className: "change-text" },
        el("div", { className: "title", textContent: c.title }),
        el("div", { className: "desc", textContent: c.text })),
      c.tour ? el("button", { className: "btn tiny", textContent: "Show me", onclick: () => startTour([c]) }) : null);
    if (!canVote) return row;

    const save = async (vote, note) => {
      try {
        await call("save_feedback", { item: { version, change: c.id, title: c.title, vote, note } });
        if (vote || note) feedback.set(key, { vote, note }); else feedback.delete(key);
        renderNews();
        pushFeedback([{ version, change: c.id, title: c.title, vote, note: note.trim().slice(0, NOTE_MAX) }]);
      } catch { }
    };
    const voteBtn = (v, iconName, label) => el("button", {
      className: "vote" + (fb.vote === v ? " on" : ""), title: label, "aria-label": label,
      onclick: () => save(fb.vote === v ? 0 : v, fb.note || ""),
    }, uiIcon(iconName));
    const note = el("textarea", { className: "note", rows: 2, maxLength: NOTE_MAX, placeholder: "What do you think? What's good, what's bad, what's broken?", value: fb.note || "" });
    const count = el("div", { className: "note-count muted small" });
    const showCount = () => {
      count.textContent = `${note.value.length} / ${NOTE_MAX}`;
      count.classList.toggle("full", note.value.length >= NOTE_MAX);
    };
    showCount();
    note.hidden = count.hidden = !fb.note;
    note.addEventListener("input", showCount);
    note.addEventListener("change", () => save(fb.vote, note.value));
    row.append(el("div", { className: "feedback" },
      voteBtn(1, "thumbsUp", "I like this"),
      voteBtn(-1, "thumbsDown", "I don't like this"),
      el("button", { className: "link small", textContent: fb.note ? "Edit note" : "Add a note",
        onclick: () => { note.hidden = count.hidden = false; note.focus(); } }),
      fb.vote || fb.note ? el("span", { className: "muted small", textContent: "✓ saved" }) : null),
      note, count);
    return row;
  }

  $("btnWhatsNew").onclick = () => openNews(info?.version);
  $("newsTour").onclick = () => {
    const v = LOG.find(x => x.version === newsVersion);
    startTour(changesFor(v).filter(c => c.tour));
  };
  $("newsDlg").querySelectorAll("[data-close]").forEach(b => b.onclick = () => $("newsDlg").close());
  window.closeOnBackdropClick($("newsDlg"));

  // ---------- Tour ----------
  let steps = [], stepIndex = 0;

  function startTour(changes) {
    steps = changes.filter(c => c.tour);
    if (!steps.length) return;
    stepIndex = 0;
    if ($("newsDlg").open) $("newsDlg").close();
    showStep();
  }
  /** The tour of one version (Beta panel → "Start the tour"). */
  function tourVersion(version) {
    const v = LOG.find(x => x.version === version) || LOG[0];
    if (v) startTour(changesFor(v));
  }

  function firstGameId() {
    const g = D?.games.find(x => x.id === D.next[0]) || D?.games.find(x => x.total > x.unlocked && !x.hidden);
    return g?.id;
  }

  async function showStep() {
    const c = steps[stepIndex], t = c.tour;
    const tourDlg = $("tourDlg");
    if (tourDlg.open) tourDlg.close();
    $("profileBtn").classList.remove("open");

    // Get the page ready: the right tab or page, the game window, or the profile menu.
    if (t.game) {
      const id = firstGameId();
      if (id != null && (!$("gameDialog").open || openGameId == null)) await openGame(id);
      await wait(150);
    } else if ($("gameDialog").open) {
      $("gameDialog").close();
    }
    if (t.tab) document.querySelector(`.tabs [data-tab="${t.tab}"]`)?.click();
    if (t.page === "help") window.Help.open(t.sub);
    if (t.page === "admin") await window.Admin.open(t.sub);
    if (t.menu) { $("btnAdmin").hidden = !isTester(info?.role); $("profileBtn").classList.add("open"); }
    await wait(t.page ? 200 : 60);

    const target = document.querySelector(t.target);
    if (target && !t.menu) target.scrollIntoView({ block: "center", behavior: "instant" });
    await wait(60);

    $("tourStep").textContent = steps.length > 1 ? `${stepIndex + 1} of ${steps.length}` : "";
    $("tourTitle").replaceChildren(uiIcon(TYPES[c.type][0]), " " + c.title);
    $("tourText").textContent = c.text;
    $("tourBack").hidden = steps.length < 2;
    $("tourBack").disabled = stepIndex === 0;
    $("tourNext").textContent = stepIndex === steps.length - 1 ? "Done" : "Next";
    tourDlg.showModal();
    place(target);
  }

  /** Puts the highlight around the target and the text box next to it. */
  function place(target) {
    const hole = $("tourHole"), pop = $("tourPop");
    const vw = innerWidth, vh = innerHeight;
    if (!target || !target.getClientRects().length) {
      hole.hidden = true;
      pop.style.left = `${(vw - pop.offsetWidth) / 2}px`;
      pop.style.top = `${(vh - pop.offsetHeight) / 2}px`;
      return;
    }
    const r = target.getBoundingClientRect(), pad = 6;
    const box = { left: Math.max(4, r.left - pad), top: Math.max(4, r.top - pad), right: Math.min(vw - 4, r.right + pad), bottom: Math.min(vh - 4, r.bottom + pad) };
    hole.hidden = false;
    Object.assign(hole.style, { left: box.left + "px", top: box.top + "px", width: box.right - box.left + "px", height: box.bottom - box.top + "px" });
    const pw = pop.offsetWidth, ph = pop.offsetHeight, gap = 12;
    let top = box.bottom + gap;
    if (top + ph > vh - 8) top = box.top - gap - ph;                // not enough room below: above
    if (top < 8) top = Math.min(vh - ph - 8, Math.max(8, box.top + 8)); // tall target: inside it
    let left = Math.min(Math.max(8, box.left), vw - pw - 8);
    pop.style.left = left + "px";
    pop.style.top = top + "px";
  }

  function endTour() {
    if ($("tourDlg").open) $("tourDlg").close();
    $("profileBtn").classList.remove("open");
  }
  $("tourNext").onclick = () => { if (stepIndex < steps.length - 1) { stepIndex++; showStep(); } else endTour(); };
  $("tourBack").onclick = () => { if (stepIndex > 0) { stepIndex--; showStep(); } };
  $("tourSkip").onclick = endTour;
  // Esc ends the tour. (Not the "close" event: that also fires between steps, a bit later.)
  $("tourDlg").addEventListener("cancel", () => $("profileBtn").classList.remove("open"));
  // Clicking inside the tour must not close the profile menu (app.js closes it on any click).
  $("tourDlg").addEventListener("click", e => e.stopPropagation());
  // Window resized during the tour: move the highlight (don't restart the step).
  addEventListener("resize", () => {
    if ($("tourDlg").open && steps[stepIndex]) place(document.querySelector(steps[stepIndex].tour.target));
  });

  // ---------- The admin / beta panel (ui/admin.js) ----------
  $("btnAdmin").onclick = () => window.Admin.open();

  window.Beta = { openNews, startTour, tourVersion, loadRole, info: () => info };
})();
