"use strict";
// Completionist — Help & feedback page (#tab-help). There is no Completionist server: a bug
// report, idea or question opens as a NEW GITHUB ISSUE in the browser, with the text already
// filled in (Rust: open_issue → release::new_issue_url). The player checks it there and presses
// "Submit" (GitHub needs a free account). The app itself sends nothing. "Copy text" is the
// other way: paste it anywhere (a message to the team, Discord, ...).
// Also: short answers to common questions, and the last error message for bug reports.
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

  const S = { draft: { kind: "", title: "", text: "", withError: true } };
  let appInfo = { version: "", os: "" };
  let lastError = "";

  // ---------- Opening the page ----------
  async function open() {
    showPage("tab-help");
    render();
    navNote();
    if (!appInfo.version) {
      try { appInfo = await invoke("get_app_info"); } catch { }
      if (visible()) render();
    }
  }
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
        el("span", { className: "muted small", textContent: "GitHub opens in your browser with everything filled in. Check it, then press “Submit new issue” there. You need a free GitHub account." })));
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
    lines.push("", "_Sent from Completionist (Help & feedback)._");
    return { title: `${kind.prefix}: ${d.title.trim()}`, body: lines.join("\n") };
  }

  /** Opens a new GitHub issue with this title and text (also used by What's new for tester
   *  notes). Windows can't open very long links: then the text goes on the clipboard first, and
   *  the GitHub page asks to paste it there. Returns false when nothing was opened. */
  async function openIssue(r) {
    let fits;
    try { fits = await call("issue_fits", r); } catch { return false; }
    if (!fits) {
      try { await navigator.clipboard.writeText(r.body); } catch {
        toast("This is too long for a link, and copying it did not work. Make it shorter, or use Copy.", "error");
        return false;
      }
    }
    try { await call("open_issue", r); } catch { return false; }
    toast(fits
      ? "GitHub is open in your browser. Check it there and press “Submit new issue”."
      : "GitHub is open in your browser. Your text is long, so it is on your clipboard: click in the text box there, press Ctrl A and then Ctrl V, and press “Submit new issue”.", "ok");
    return true;
  }

  async function toGithub() {
    await openIssue(report());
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
      "Only on this computer, in the app's folder. Sign out removes your account, games and friends from it. To remove everything, uninstall the app and delete that folder."],
    ["How long does a game take to 100%?",
      "Steam doesn't know. Type your own estimate in a game's window (“Time to 100%” → Details or change). “Look up on HowLongToBeat” opens that website in your browser to help you guess."],
  ];
  function moreHelp() {
    return el("div", { className: "panel help-more" },
      el("h3", { textContent: "Quick answers" }),
      ...FAQ.map(([q, a]) => el("details", { className: "faq" }, el("summary", { textContent: q }), el("p", { className: "muted", textContent: a }))),
      el("div", { className: "row" },
        el("button", { className: "btn", type: "button", onclick: () => call("open_help_page", { page: "issues" }).catch(() => { }) },
          uiIcon("external"), " See what other players reported"),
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
    if (!/Something went wrong inside the app/.test(String(message))) return;
    let crash = "";
    try { crash = await invoke("last_panic"); } catch { }
    if (crash) lastError = scrub(`${message} (${crash})`).replace(/\s+/g, " ").slice(0, 600);
  }
  window.addEventListener("error", e => {
    if (!e.message || e.message === "Script error." || /ResizeObserver loop/.test(e.message)) return;
    const where = e.filename ? ` (${e.filename.replace(/^.*\//, "")}:${e.lineno})` : "";
    lastError = scrub(e.message + where).slice(0, 600);
  });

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
