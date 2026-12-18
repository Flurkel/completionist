"use strict";
// Completionist — Help & feedback page (#tab-help). There is no Completionist server: a bug
// report, idea or question opens as a NEW GITHUB ISSUE in the browser, with the text already
// filled in (Rust: open_issue → release::new_issue_url). The player checks it there and presses
// "Submit" (GitHub needs a free account). The app itself sends nothing. "Copy text" is the
// other way: paste it anywhere (a message to the team, Discord, ...).
// Ideas go to GitHub Discussions (the idea board, players can vote) when those are on.
// Also: short answers to common questions, the last error + the error log for bug reports,
// news from the maker (notice.json on GitHub: message bars, paused parts) and the creator's
// bell (new GitHub issues).
// Uses app.js (el, $, uiIcon, toast, call, invoke, showPage, navNote, pageFrom).

(function () {
  const KINDS = {
    bug: { icon: "bug", label: "Bug", prefix: "Bug", about: "Something is broken or looks wrong",
      title: "What is wrong, in a few words", text: "What happened? What did you expect? What did you do just before? If you can make it happen again, tell us how." },
    idea: { icon: "lightbulb", label: "Idea", prefix: "Idea", about: "Something to add or make better",
      title: "Your idea, in a few words", text: "What would you like the app to do? How would it help you?" },
    question: { icon: "help", label: "Question", prefix: "Question", about: "Something you don't understand",
      title: "Your question, in a few words", text: "What do you want to know?" },
  };
  const PAGE_NAMES = { overview: "Overview", progress: "Progress", plan: "Plan", games: "All games", friends: "Friends", discover: "Discover" };
  const TITLE_MAX = 120, TEXT_MAX = 4000;

  const S = { draft: { kind: "", title: "", text: "", withError: true, withLog: false } };
  let appInfo = { version: "", os: "" };
  let lastError = "";
  let errorLog = [];   // the newest lines of errors.log (this computer only)
  let github = null;   // { discussions: bool }: is the idea board on?

  // ---------- Opening the page ----------
  async function open() {
    showPage("tab-help");
    render();
    navNote();
    if (!appInfo.version) {
      try { appInfo = await invoke("get_app_info"); } catch { }
    }
    try { errorLog = await invoke("error_log"); } catch { errorLog = []; }
    if (!github) {
      try { github = await invoke("github_info"); } catch { github = { discussions: false }; }
    }
    if (visible()) render();
  }
  const ideaBoard = () => S.draft.kind === "idea" && !!(github && github.discussions);
  const visible = () => !$("tab-help").classList.contains("hidden");

  function render() {
    $("helpBody").replaceChildren(form(), moreHelp());
  }

  // ---------- Write a report ----------
  function form() {
    const d = S.draft, kind = KINDS[d.kind];
    return el("div", { className: "panel help-form" },
      el("h3", { textContent: "What do you want to tell us?" }),
      el("div", { className: "kind-cards", role: "radiogroup", "aria-label": "What do you want to tell us?" }, ...Object.entries(KINDS).map(([id, k]) =>
        el("button", { type: "button", className: "kind-card" + (d.kind === id ? " on" : ""), role: "radio", "aria-checked": String(d.kind === id),
          onclick: () => { d.kind = id; render(); $("helpTitle")?.focus(); } },
          uiIcon(k.icon), el("b", { textContent: k.label }), el("span", { className: "muted small", textContent: k.about })))),
      kind ? fields(kind) : el("p", { className: "muted small pick-first", textContent: "Pick one of the three to start." }));
  }

  function fields(kind) {
    const d = S.draft;
    const title = el("input", { id: "helpTitle", maxLength: TITLE_MAX, placeholder: kind.title, value: d.title, autocomplete: "off" });
    const text = el("textarea", { id: "helpText", rows: 7, maxLength: TEXT_MAX, placeholder: kind.text, value: d.text });
    const count = el("span", { className: "muted small", textContent: `${d.text.length} / ${TEXT_MAX}` });
    const ready = () => !!(d.title.trim() && d.text.trim());
    const githubBtn = el("button", { className: "btn primary", type: "button", disabled: !ready(), onclick: toGithub },
      uiIcon("external"), " Continue on GitHub");
    const copyBtn = el("button", { className: "btn", type: "button", disabled: !ready(), onclick: copyText }, uiIcon("copy"), " Copy text");
    const update = () => { githubBtn.disabled = copyBtn.disabled = !ready(); };
    title.addEventListener("input", () => { d.title = title.value; update(); });
    text.addEventListener("input", () => { d.text = text.value; count.textContent = `${text.value.length} / ${TEXT_MAX}`; update(); });

    return el("div", { className: "help-fields" },
      el("label", { className: "field" }, el("span", { textContent: "Title" }), title),
      el("label", { className: "field" }, el("span", { className: "field-head" }, "Tell us more", count), text),
      sentWith(),
      el("p", { className: "help-tip muted small" }, uiIcon("image"),
        el("span", {}, "Want to add a screenshot? Paste it on the GitHub page with ", el("kbd", { textContent: "Ctrl V" }),
          ". ", el("kbd", { textContent: "Win Shift S" }), " takes one. Hide anything private first.")),
      el("div", { className: "row help-send" }, githubBtn, copyBtn,
        el("span", { className: "muted small", textContent: ideaBoard()
          ? "GitHub opens your idea on the idea board, with everything filled in. Check it, then press “Start discussion”: other players can vote for it. You need a free GitHub account."
          : "GitHub opens in your browser with everything filled in. Check it, then press “Submit new issue” there. You need a free GitHub account." })));
  }

  /** "Added to your report": shown before anything leaves the app, so nothing is a surprise. */
  function sentWith() {
    const d = S.draft;
    const items = [
      el("li", { textContent: `App version ${appInfo.version || "?"} (${channel()}), ${appInfo.os || "Windows"}.` }),
      el("li", { textContent: `The page you were on: ${PAGE_NAMES[pageFrom] || "Overview"}.` }),
    ];
    if (lastError) {
      items.push(el("li", {}, el("label", { className: "toggle small-toggle" },
        el("input", { type: "checkbox", checked: d.withError, onchange: e => { d.withError = e.target.checked; } }),
        el("span", {}, "The last error message you saw: ", el("q", { textContent: lastError })))));
    }
    if (errorLog.length && d.kind !== "idea") {
      items.push(el("li", {}, el("label", { className: "toggle small-toggle" },
        el("input", { type: "checkbox", checked: d.withLog, onchange: e => { d.withLog = e.target.checked; } }),
        el("span", { textContent: `Your error log: the last ${errorLog.length} error message${errorLog.length === 1 ? "" : "s"} on this computer (helps to find bugs)` })),
        el("details", { className: "log-peek" }, el("summary", { className: "muted small", textContent: "See it" }),
          el("pre", { className: "small", textContent: errorLog.join("\n") }))));
    }
    return el("details", { className: "sent-with" },
      el("summary", { textContent: "What is added to your report" }),
      el("ul", { className: "small" }, ...items),
      el("p", { className: "muted small", textContent: "No SteamID, no key, no name: only what is listed here. On GitHub everyone can read issues, and you can still change the text before you send it." }));
  }

  const channel = () => appInfo.version && appInfo.version.includes("-") ? "beta" : "normal version";

  /** The report as GitHub issue title + text (Markdown). */
  function report() {
    const d = S.draft, kind = KINDS[d.kind];
    const lines = [d.text.trim(), "", "---",
      `App: ${appInfo.version || "?"} (${channel()}) on ${appInfo.os || "Windows"}`,
      `Page: ${PAGE_NAMES[pageFrom] || "Overview"}`];
    if (lastError && d.withError) lines.push(`Last error: ${lastError}`);
    if (errorLog.length && d.withLog && d.kind !== "idea") lines.push("", "Error log:", "```", ...errorLog, "```");
    lines.push("", "_Sent from Completionist (Help & feedback)._");
    return { title: `${kind.prefix}: ${d.title.trim()}`, body: lines.join("\n") };
  }

  /** Opens a new GitHub issue with this title and text (also used by What's new for tester
   *  notes). Windows can't open very long links: then the text goes on the clipboard first, and
   *  the GitHub page asks to paste it there. Returns false when nothing was opened. */
  async function openIssue(r, idea = false) {
    r = { ...r, idea };
    let fits;
    try { fits = await call("issue_fits", r); } catch { return false; }
    if (!fits) {
      try { await navigator.clipboard.writeText(r.body); } catch {
        toast("This is too long for a link, and copying it did not work. Make it shorter, or use Copy.", "error");
        return false;
      }
    }
    try { await call("open_issue", r); } catch { return false; }
    const button = idea ? "“Start discussion”" : "“Submit new issue”";
    toast(fits
      ? `GitHub is open in your browser. Check it there and press ${button}.`
      : `GitHub is open in your browser. Your text is long, so it is on your clipboard: click in the text box there, press Ctrl A and then Ctrl V, and press ${button}.`, "ok");
    return true;
  }

  async function toGithub() {
    await openIssue(report(), ideaBoard());
  }

  async function copyText() {
    const r = report();
    try {
      await navigator.clipboard.writeText(`${r.title}\n\n${r.body}`);
      toast("Copied. Paste it wherever you like to send it.", "ok");
    } catch {
      toast("Could not copy. Select the text yourself and press Ctrl C.", "error");
    }
  }

  // ---------- Quick answers ----------
  const FAQ = [
    ["Why does the app need my own Steam API key?",
      "Steam only gives achievement data to apps with a key. Completionist has no server of its own, so your computer asks Steam directly with YOUR key. That is why there is no limit on how many people can use the app, and why nothing about you is stored anywhere else. The key is free; Steam gives one to every account that spent at least $5 in the store."],
    ["My games or achievements don't load",
      "Open your Steam privacy settings and set “My profile” and “Game details” to Public. Games you marked as private on Steam are left out. Then press Refresh. If a game still looks wrong, use Refresh ▾ → Reload all games."],
    ["Where is my data?",
      "Only on this computer, in the app's folder (your Steam key in Windows' Credential Manager). Sign out removes your account, games and friends from it. To remove everything, uninstall the app and delete that folder. Settings → Your data → Save a backup keeps your goals, game times and notes safe."],
    ["How long does a game take to 100%?",
      "Steam doesn't know. If friends got 100% in a game, the app uses their playtime. Otherwise it guesses from your own playtime and the achievements you have (at least 10 minutes per achievement left). Your own time always wins: in a game's window, “Time to 100%” → Change, or pick 5 to 100 hours in the Plan. “Look up on HowLongToBeat” opens that website to help you guess."],
    ["Does the app refresh by itself?",
      "Yes: every 30 minutes while it is open, every 2 minutes for the game you are playing, and right after you stop playing. Change it in Settings → App → Refresh by itself. Without internet you see your saved data and a small “Offline” note."],
    ["Why is a game 100% when I don't have the DLC achievements?",
      "Like on your Steam profile, achievements of DLC you don't own don't count. Steam doesn't tell apps which DLC you own: a DLC counts as soon as you have one of its achievements, or when you click “I own it” under Achievement sets in the game's window."],
  ];
  function moreHelp() {
    return el("div", { className: "panel help-more" },
      el("h3", { textContent: "Quick answers" }),
      ...FAQ.map(([q, a]) => el("details", { className: "faq" }, el("summary", { textContent: q }), el("p", { className: "muted", textContent: a }))),
      el("div", { className: "row" },
        el("button", { className: "btn", type: "button", onclick: () => call("open_help_page", { page: "issues" }).catch(() => { }) },
          uiIcon("external"), " See what other players reported"),
        github && github.discussions ? el("button", { className: "btn", type: "button", onclick: () => call("open_help_page", { page: "ideas" }).catch(() => { }) },
          uiIcon("lightbulb"), " Vote on ideas") : null,
        el("button", { className: "btn ghost", type: "button", onclick: () => call("open_privacy_page").catch(() => { }) },
          uiIcon("lock"), " My Steam privacy settings"),
        el("button", { className: "btn ghost", type: "button", onclick: () => call("open_data_folder").catch(() => { }) },
          uiIcon("inbox"), " Open my data folder")));
  }

  // ---------- The last error, for bug reports (never sent by itself) ----------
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

  /** app.js calls this for every red message. A crash inside the app adds where it happened. */
  async function noteError(message) {
    lastError = scrub(message).replace(/\s+/g, " ").trim().slice(0, 600);
    invoke("log_error", { message: lastError }).catch(() => { }); // errors.log on this computer
    if (!/Something went wrong inside the app/.test(String(message))) return;
    let crash = "";
    try { crash = await invoke("last_panic"); } catch { }
    if (crash) lastError = scrub(`${message} (${crash})`).replace(/\s+/g, " ").slice(0, 600);
  }
  window.addEventListener("error", e => {
    if (!e.message || e.message === "Script error." || /ResizeObserver loop/.test(e.message)) return;
    const where = e.filename ? ` (${e.filename.replace(/^.*\//, "")}:${e.lineno})` : "";
    lastError = scrub(e.message + where).slice(0, 600);
    invoke("log_error", { message: lastError }).catch(() => { });
  });

  // ---------- News from the maker: notice.json on GitHub (only read, nothing is sent) ----------
  // Messages show as bars under the top bar (closed ones stay closed). "off" pauses a part of
  // the app that broke, with the reason: its tab or button is hidden until the file changes.
  const CLOSED_KEY = "completionist.closedMessages";
  const PART_NAMES = { friends: "Friends", together: "Play together", discover: "Discover", plan: "Plan", celebrate: "Since last time" };
  let notice = { messages: [], off: {} };
  const closedIds = () => { try { return JSON.parse(localStorage.getItem(CLOSED_KEY)) || []; } catch { return []; } };
  async function loadNotice() {
    try { notice = await invoke("get_notice"); } catch { return; } // no internet: keep what we had
    if (!appInfo.version) { try { appInfo = await invoke("get_app_info"); } catch { } }
    renderNotice();
  }
  function renderNotice() {
    const bars = $("noteBars");
    bars.querySelectorAll(".news").forEach(b => b.remove());
    const closed = new Set(closedIds());
    const today = new Date().toISOString().slice(0, 10);
    const onBeta = (appInfo.version || "").includes("-");
    for (const m of notice.messages || []) {
      if (closed.has(m.id) || (m.until && m.until < today) || (m.betaOnly && !onBeta)) continue;
      const close = () => {
        try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...closedIds(), m.id].slice(-50))); } catch { }
        renderNotice();
      };
      bars.append(el("div", { className: "note-bar news" + (m.warn ? " warn" : "") }, uiIcon(m.warn ? "warning" : "megaphone"),
        el("span", { className: "note-text", textContent: m.text }),
        el("button", { className: "icon-btn", type: "button", title: "Close", "aria-label": "Close", onclick: close }, uiIcon("x"))));
    }
    const off = Object.keys(notice.off || {}).filter(k => PART_NAMES[k]);
    document.documentElement.dataset.off = off.join(" ");
    for (const part of off) {
      bars.append(el("div", { className: "note-bar news warn" }, uiIcon("warning"),
        el("span", { className: "note-text", textContent: `${PART_NAMES[part]} is paused for now: ${notice.off[part]}` })));
    }
    const v = typeof currentView === "function" ? currentView() : null;
    if (v && v.kind === "tab" && off.includes(v.tab)) goTab("overview");
  }
  loadNotice();
  setInterval(loadNotice, 3 * 60 * 60 * 1000);

  // ---------- The creator's bell: new GitHub issues since you last looked ----------
  const SEEN_KEY = "completionist.seenIssue";
  async function loadBell() {
    let role = null;
    try { role = await invoke("get_role"); } catch { return; }
    if (!role || !role.creator) { $("btnBell").hidden = true; return; }
    $("btnBell").hidden = false;
    let issues = [];
    try { issues = await invoke("github_issues"); } catch { return; }
    let seen = 0;
    try { seen = parseInt(localStorage.getItem(SEEN_KEY) || "0", 10) || 0; } catch { }
    const fresh = issues.filter(i => i.number > seen);
    const newest = issues.reduce((most, i) => Math.max(most, i.number), seen);
    $("bellCount").hidden = !fresh.length;
    $("bellCount").textContent = fresh.length > 9 ? "9+" : String(fresh.length);
    $("btnBell").title = fresh.length
      ? `New on GitHub: ${fresh.slice(0, 5).map(i => `#${i.number} ${i.title}`).join(" · ")}`
      : "No new reports on GitHub (only you see this)";
    $("btnBell").onclick = () => {
      try { localStorage.setItem(SEEN_KEY, String(newest)); } catch { }
      $("bellCount").hidden = true;
      call("open_help_page", { page: "issues" }).catch(() => { });
    };
  }
  loadBell();
  setInterval(loadBell, 30 * 60 * 1000);

  $("btnHelpMenu").onclick = () => open();
  $("btnHelp").onclick = () => open();

  window.Help = {
    open,
    openIssue,
    /** Start a report of this kind (used by the tour and other pages). */
    write(kind) { if (KINDS[kind]) S.draft.kind = kind; open(); },
    noteError, scrub,
  };
})();
