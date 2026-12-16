"use strict";
// Completionist — admin panel, test versions (beta), "What's new" + tour, and the update button.
// Uses helpers from app.js: $, el, call, invoke, listen, toast, openGame, D.
// Rust side: get_role, set_channel, check_update, install_update, save_feedback, ... in src/main.rs.

(function () {
  const TYPES = {
    new: ["sparkle", "New"],
    better: ["arrowUp", "Better"],
    fixed: ["wrench", "Fixed"],
    changed: ["refresh", "Changed"],
    removed: ["minus", "Removed"],
    problem: ["warning", "Known problem"],
  };
  const ROLE_NAMES = { creator: "Creator", admin: "Admin", tester: "Tester", user: "User" };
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
    info = null;
    $("btnAdmin").hidden = true;
    $("updatePill").hidden = true;
  });

  async function loadRole() {
    try { info = await invoke("get_role"); } catch { info = null; }
    const role = info?.role || "user";
    $("btnAdmin").hidden = !isTester(role);
    $("betaBadge").hidden = !info?.isBeta;
    if (info?.isBeta) $("betaBadge").textContent = "BETA " + info.version;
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
    if ($("adminDlg").open) $("adminUpdateText").textContent = text;
  });

  // ---------- What's new ----------
  async function loadFeedback() {
    feedback = new Map();
    if (!isTester(info?.role)) return;
    try {
      for (const f of await invoke("get_feedback")) feedback.set(`${f.version}|${f.change}`, f);
    } catch { }
  }

  async function openNews(version) {
    if (!LOG.length) { toast("No notes yet."); return; }
    newsVersion = LOG.some(v => v.version === version) ? version : LOG[0].version;
    await loadFeedback();
    renderNews();
    $("newsCopy").hidden = !isTester(info?.role);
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
    const groups = Object.keys(TYPES).map(type => [type, v.changes.filter(c => c.type === type)]).filter(([, list]) => list.length);
    $("newsBody").replaceChildren(
      el("div", { className: "news-title" },
        el("h3", { textContent: v.title }),
        el("span", { className: "muted small", textContent: `Version ${v.version} · ${v.date}` })),
      ...groups.flatMap(([type, list]) => [
        el("h4", { className: "news-group t-" + type }, uiIcon(TYPES[type][0]), " " + TYPES[type][1]),
        ...list.map(c => changeRow(v.version, c, canVote)),
      ]));
    $("newsTour").disabled = !v.changes.some(c => c.tour);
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
      } catch { }
    };
    const voteBtn = (v, iconName, label) => el("button", {
      className: "vote" + (fb.vote === v ? " on" : ""), title: label, "aria-label": label,
      onclick: () => save(fb.vote === v ? 0 : v, fb.note),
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
    startTour(v.changes.filter(c => c.tour));
  };
  $("newsCopy").onclick = copyFeedback;
  $("newsDlg").querySelectorAll("[data-close]").forEach(b => b.onclick = () => $("newsDlg").close());
  window.closeOnBackdropClick($("newsDlg"));

  /** All feedback as plain text on the clipboard (to send to the creator). */
  async function copyFeedback() {
    let list = [];
    try { list = await call("get_feedback"); } catch { return; }
    if (!list.length) { toast("No feedback yet. Use the thumbs up / down buttons or “Add a note” in What's new."); return; }
    const vote = v => v > 0 ? "like" : v < 0 ? "don't like" : "no vote";
    const lines = [`Completionist feedback from ${D?.persona || "a tester"} (app ${info?.version || "?"})`, ""];
    for (const f of list.slice().sort((a, b) => b.version.localeCompare(a.version) || a.change.localeCompare(b.change))) {
      lines.push(`[${f.version}] ${f.title || f.change}: ${vote(f.vote)}`);
      if (f.note) lines.push("   " + f.note.replace(/\n/g, "\n   "));
    }
    await copyText(lines.join("\n"));
    toast(`Copied ${list.length} feedback item(s). Paste it in a message.`, "ok");
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return; } catch { }
    const t = el("textarea", { value: text, style: "position:fixed;opacity:0" });
    document.body.append(t);
    t.select();
    document.execCommand("copy");
    t.remove();
  }

  // ---------- Tour ----------
  let steps = [], stepIndex = 0;

  function startTour(changes) {
    steps = changes.filter(c => c.tour);
    if (!steps.length) return;
    stepIndex = 0;
    if ($("newsDlg").open) $("newsDlg").close();
    if ($("adminDlg").open) $("adminDlg").close();
    showStep();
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

    // Get the page ready: the right tab, the game window, or the profile menu.
    if (t.game) {
      const id = firstGameId();
      if (id != null && (!$("gameDialog").open || openGameId == null)) await openGame(id);
      await wait(150);
    } else if ($("gameDialog").open) {
      $("gameDialog").close();
    }
    if (t.tab) document.querySelector(`.tabs [data-tab="${t.tab}"]`)?.click();
    if (t.menu) { $("btnAdmin").hidden = !isTester(info?.role); $("profileBtn").classList.add("open"); }
    await wait(60);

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

  // ---------- Admin panel ----------
  let people = null;   // editable copy of the tester list { admins, testers }
  let peopleChanged = false;
  let channelUpdate = null;

  async function openAdmin() {
    await loadRole();
    if (!isTester(info?.role)) { toast("The admin panel is only for testers and admins.", "error"); return; }
    people = info.testers ? JSON.parse(JSON.stringify(info.testers)) : null;
    peopleChanged = false;
    channelUpdate = null;
    $("adminUpdateText").textContent = "";
    $("adminUpdateBtn").hidden = true;
    renderAdmin();
    if (!$("adminDlg").open) $("adminDlg").showModal();
  }

  function renderAdmin() {
    const role = info.role;
    $("adminRole").textContent = ROLE_NAMES[role];
    $("adminRole").className = "role-chip r-" + role;
    const notes = [];
    if (!info.repoReady) notes.push("The app is not on GitHub yet. Test versions, updates and the online tester list start working after that.");
    else if (!info.listOnline) notes.push("Could not load the tester list from GitHub. Showing the copy saved last time.");
    $("adminNotice").hidden = !notes.length;
    $("adminNotice").textContent = notes.join(" ");

    $("adminVersion").textContent = `You are using version ${info.version}` + (info.isBeta ? " (a test version)." : " (the normal version).");
    const seg = $("adminChannel");
    seg.replaceChildren(...[["stable", "Stable: the normal version"], ["beta", "Beta: newest test version"]].map(([id, label]) =>
      el("button", { type: "button", className: info.channel === id ? "on" : "", textContent: label, onclick: () => pickChannel(id) })));

    const fbCount = info.feedbackCount;
    $("adminFeedbackText").textContent = (fbCount
      ? `${fbCount} feedback item(s) saved on this computer.`
      : "No feedback yet. Open “What's new” and use the thumbs up / down buttons or “Add a note”.")
      + (role === "creator" ? " It is saved in feedback.json (Open data folder)." : " Copy it and send it to the creator.");

    $("adminTesters").hidden = !isAdmin(role);
    if (isAdmin(role)) renderPeople();
  }

  async function pickChannel(channel) {
    try { await call("set_channel", { channel }); } catch { return; }
    info.channel = channel;
    renderAdmin();
    // Going to beta: newer test version. Going back to stable from a test version: older is fine.
    const switching = channel === "stable" ? info.isBeta : true;
    $("adminUpdateBtn").hidden = true;
    $("adminUpdateText").textContent = "Looking for the version…";
    try {
      channelUpdate = await invoke("check_update", { switch: switching });
    } catch (e) {
      channelUpdate = null;
      $("adminUpdateText").textContent = String(e);
      return;
    }
    if (!channelUpdate) {
      $("adminUpdateText").textContent = channel === "beta" ? "You already have the newest test version." : "You already have the normal version.";
      return;
    }
    $("adminUpdateText").textContent = channelUpdate.notes ? channelUpdate.notes.slice(0, 160) : "";
    const btn = $("adminUpdateBtn");
    btn.hidden = false;
    btn.disabled = false;
    btn.textContent = channel === "beta" ? `Load test version ${channelUpdate.version}` : `Go back to version ${channelUpdate.version}`;
    btn.onclick = async () => {
      btn.disabled = true;
      $("adminUpdateText").textContent = "Downloading… The app restarts when it's done.";
      try { await call("install_update", { switch: switching }); } catch { btn.disabled = false; }
    };
  }

  function renderPeople() {
    const rows = [];
    for (const [group, label] of [["admins", "Admin"], ["testers", "Tester"]]) {
      for (const p of people?.[group] || []) {
        rows.push(el("div", { className: "person" },
          el("span", { className: "role-chip r-" + (group === "admins" ? "admin" : "tester"), textContent: label }),
          el("b", { textContent: p.name || "(no name)" }),
          el("span", { className: "muted small", textContent: p.steamId }),
          el("span", { className: "spacer" }),
          el("button", { className: "icon-btn", textContent: "✕", title: "Remove", "aria-label": `Remove ${p.name}`,
            onclick: () => { people[group] = people[group].filter(x => x !== p); peopleChanged = true; renderPeople(); } })));
      }
    }
    $("adminPeople").replaceChildren(...(rows.length ? rows : [el("div", { className: "muted small", textContent: "No testers yet. You (the creator) can always use everything." })]));
    $("adminSave").disabled = !peopleChanged || !info.repoReady;
    $("adminSaveText").textContent = peopleChanged
      ? (info.repoReady ? "Not saved yet." : "Can't save online until the app is on GitHub.")
      : "";
  }

  $("adminAdd").onclick = async () => {
    const link = $("adminLink").value.trim();
    if (!link) { toast("Paste a Steam profile link first.", "error"); return; }
    $("adminAdd").disabled = true;
    try {
      const p = await call("find_person", { link });
      people = people || { admins: [], testers: [] };
      people.admins = people.admins.filter(x => x.steamId !== p.steamId);
      people.testers = people.testers.filter(x => x.steamId !== p.steamId);
      people[$("adminNewRole").value].push({ steamId: p.steamId, name: p.name });
      peopleChanged = true;
      $("adminLink").value = "";
      renderPeople();
    } catch { }
    $("adminAdd").disabled = false;
  };
  $("adminLink").addEventListener("keydown", e => { if (e.key === "Enter") $("adminAdd").click(); });

  $("adminSave").onclick = async () => {
    await copyText(JSON.stringify(people, null, 2) + "\n");
    try {
      await call("open_testers_page");
      $("adminSaveText").textContent = "The new list is copied. On GitHub: select all text, paste, then click “Commit changes”.";
    } catch { }
  };

  $("btnAdmin").onclick = openAdmin;
  $("adminNews").onclick = () => { $("adminDlg").close(); openNews(info?.version); };
  $("adminTour").onclick = () => {
    const v = LOG.find(x => x.version === info?.version) || LOG[0];
    if (v) startTour(v.changes);
  };
  $("adminCopy").onclick = copyFeedback;
  $("adminFolder").onclick = () => call("open_data_folder").catch(() => { });
  $("adminDlg").querySelectorAll("[data-close]").forEach(b => b.onclick = () => $("adminDlg").close());
  window.closeOnBackdropClick($("adminDlg"));

  window.Beta = { openNews, openAdmin, startTour };
})();
