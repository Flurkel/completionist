"use strict";
// Completionist — Help & feedback page (#tab-help), for everyone:
//  - Send: a bug report, an idea or a question for the team, with an optional screenshot.
//  - My tickets: what you sent, the team's answers, and your replies.
//  - Idea board: ideas players chose to share (never with names), with thumbs up.
// Server: supabase/functions/app (tickets, ideas). Uses app.js (el, $, uiIcon, toast, call, invoke,
// showPage, navNote, pageFrom, ago, dateStr) and server.js (window.Server).

(function () {
  const KINDS = {
    bug: { icon: "bug", label: "Bug", about: "Something is broken or looks wrong",
      title: "What is wrong, in a few words", text: "What happened? What did you expect? What did you do just before? If you can make it happen again, tell us how." },
    idea: { icon: "lightbulb", label: "Idea", about: "Something to add or make better",
      title: "Your idea, in a few words", text: "What would you like the app to do? How would it help you?" },
    question: { icon: "help", label: "Question", about: "Something you don't understand",
      title: "Your question, in a few words", text: "What do you want to know?" },
  };
  const STATUS = { new: "New", working: "Looking at it", done: "Done", wontfix: "Won't do" };
  const PAGE_NAMES = { overview: "Overview", progress: "Progress", plan: "Plan", games: "All games", friends: "Friends", discover: "Discover" };
  const SUBS = [["send", "Send a report", "send"], ["tickets", "My tickets", "inbox"], ["ideas", "Idea board", "lightbulb"]];
  const TITLE_MAX = 120, TEXT_MAX = 4000, SHOT_MAX = 2_600_000; // the screenshot as text (2 MB as a picture)

  const S = {
    sub: "send",
    draft: { kind: "", title: "", text: "", shot: "", board: true, withError: true },
    sending: false,
    tickets: null, ticketsError: "", openId: null, ticket: null, ticketError: "",
    ideas: null, ideasError: "", ideaFilter: "open", ideaSort: "votes",
  };
  const live = () => window.Server.live;
  const when = iso => {
    const t = Date.parse(iso) / 1000;
    if (!t) return "";
    return Date.now() / 1000 - t > 30 * 86400 ? dateStr(t) : ago(t);
  };

  // ---------- Opening the page ----------
  function open(sub) {
    showPage("tab-help");
    if (sub && SUBS.some(([id]) => id === sub)) S.sub = sub;
    render();
    navNote();
    load();
  }
  function pick(sub) {
    if (S.sub === sub) return;
    S.sub = sub;
    render();
    navNote();
    load();
    window.scrollTo(0, 0);
  }
  function load() {
    if (!live().connected) return;
    if (S.sub === "tickets") loadTickets();
    if (S.sub === "ideas") loadIdeas();
  }
  const visible = () => !$("tab-help").classList.contains("hidden");

  function render() {
    if (S.sub === "ideas" && !window.Server.feature("ideas")) S.sub = "send";
    renderTabs();
    const body = S.sub === "tickets" ? renderTickets() : S.sub === "ideas" ? renderIdeas() : renderSend();
    $("helpBody").replaceChildren(...[].concat(body).filter(Boolean));
    shownFor = serverKey();
  }
  function renderTabs() {
    const unread = live().connected ? live().unread : 0;
    $("helpTabs").replaceChildren(...SUBS.map(([id, label, icon]) => {
      if (id === "ideas" && !window.Server.feature("ideas")) return null;
      return el("button", { type: "button", className: S.sub === id ? "on" : "", role: "tab", "aria-selected": String(S.sub === id),
        onclick: () => pick(id) }, uiIcon(icon), label,
        id === "tickets" && unread ? el("span", { className: "count-badge", textContent: String(unread), title: "New answers" }) : null);
    }).filter(Boolean));
  }
  // A new answer from the server only changes the badges, unless what you may do changed
  // (connected, blocked, a switch): then the page is drawn again. Typing is never interrupted for nothing.
  let shownFor = "";
  const serverKey = () => {
    const L = live();
    return [L.ready, L.connected, L.off, L.blocked, window.Server.feature("tickets"), window.Server.feature("ideas")].join();
  };
  window.Server.onChange(() => {
    if (!visible()) return;
    if (serverKey() !== shownFor) render(); else renderTabs();
  });

  /** Not signed in to the server: what to do instead. */
  function connectBox(what) {
    const L = live();
    if (L.off) {
      return el("div", { className: "panel help-connect" },
        el("h3", { textContent: "This version has no server" }),
        el("p", { className: "muted", textContent: "You can still tell us about bugs and ideas on GitHub." }),
        githubButton());
    }
    return el("div", { className: "panel help-connect" },
      el("h3", {}, uiIcon("lock"), ` Connect to the Completionist server to ${what}`),
      el("p", { className: "muted", textContent: "You use the app with your own Steam API key, so you are not signed in to the server yet. Sign in through Steam once (no password, no key), then you can send reports and see the team's answers." }),
      el("div", { className: "row" },
        el("button", { className: "btn primary", type: "button", onclick: connect }, uiIcon("user"), " Connect with Steam"),
        githubButton()));
  }
  const githubButton = () => el("button", { className: "btn ghost", type: "button", onclick: () => call("open_help_page", { page: "issues" }).catch(() => { }) },
    uiIcon("external"), " Report it on GitHub instead");

  async function connect() {
    toast("Sign in through Steam in your browser, then come back here.");
    try {
      await call("connect_server");
    } catch { return; }
    await window.Server.hello();
    toast("Connected to the Completionist server.", "ok");
    if (typeof window.refreshLengths === "function") window.refreshLengths(true);
    render();
    load();
  }

  // ---------- Send a report ----------
  function renderSend() {
    const L = live(), d = S.draft;
    const out = [];
    if (L.ready && !L.connected) return connectBox("send a report");
    if (L.blocked) {
      return el("div", { className: "panel help-connect" }, el("h3", {}, uiIcon("ban"), " You can't send reports right now"),
        el("p", { className: "muted", textContent: L.blockedText || "The Completionist server blocked your account." }), githubButton());
    }
    if (!window.Server.feature("tickets")) {
      return el("div", { className: "panel help-connect" }, el("h3", { textContent: "Sending reports is turned off for a moment" }),
        el("p", { className: "muted", textContent: "The team turned this off for now (maybe because of a problem on the server). Try again later, or use GitHub." }),
        githubButton());
    }

    const kind = KINDS[d.kind];
    out.push(el("div", { className: "panel help-form" },
      el("h3", { textContent: "What do you want to send?" }),
      el("div", { className: "kind-cards", role: "radiogroup", "aria-label": "What do you want to send?" }, ...Object.entries(KINDS).map(([id, k]) =>
        el("button", { type: "button", className: "kind-card" + (d.kind === id ? " on" : ""), role: "radio", "aria-checked": String(d.kind === id),
          onclick: () => { d.kind = id; render(); $("helpTitle")?.focus(); } },
          uiIcon(k.icon), el("b", { textContent: k.label }), el("span", { className: "muted small", textContent: k.about })))),
      kind ? formFields(kind) : el("p", { className: "muted small pick-first", textContent: "Pick one of the three to start." })));
    return out;
  }

  function formFields(kind) {
    const d = S.draft;
    const title = el("input", { id: "helpTitle", maxLength: TITLE_MAX, placeholder: kind.title, value: d.title, autocomplete: "off" });
    title.addEventListener("input", () => { d.title = title.value; sendBtn.disabled = !ready(); });
    const text = el("textarea", { id: "helpText", rows: 7, maxLength: TEXT_MAX, placeholder: kind.text, value: d.text });
    const count = el("span", { className: "muted small", textContent: `${d.text.length} / ${TEXT_MAX}` });
    text.addEventListener("input", () => { d.text = text.value; count.textContent = `${text.value.length} / ${TEXT_MAX}`; sendBtn.disabled = !ready(); });
    const ready = () => !S.sending && d.title.trim() && d.text.trim();
    const sendBtn = el("button", { className: "btn primary", type: "button", disabled: !ready(), onclick: send },
      uiIcon("send"), S.sending ? " Sending…" : ` Send ${d.kind === "bug" ? "bug report" : kind.label.toLowerCase()}`);

    const board = d.kind === "idea" && window.Server.feature("ideas")
      ? el("label", { className: "toggle help-board" },
        el("input", { type: "checkbox", checked: d.board, onchange: e => { d.board = e.target.checked; } }),
        el("span", {}, "Put my idea on the idea board ", el("span", { className: "muted small", textContent: "— other players can vote for it. Your name is never shown there." })))
      : null;

    return el("div", { className: "help-fields" },
      el("label", { className: "field" }, el("span", { textContent: "Title" }), title),
      el("label", { className: "field" }, el("span", { className: "field-head" }, "Tell us more", count), text),
      shotBox(),
      board,
      sentWith(),
      el("div", { className: "row help-send" }, sendBtn,
        el("span", { className: "muted small", textContent: "The team usually answers within a few days. You see the answer under My tickets." })));
  }

  /** The screenshot: choose a file, paste (Ctrl+V) or drop one. Made smaller before sending. */
  function shotBox() {
    const d = S.draft;
    const file = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif,image/bmp", hidden: true,
      onchange: e => { usePicture(e.target.files[0]); e.target.value = ""; } });
    const box = el("div", { className: "shot-box" + (d.shot ? " has" : "") }, file);
    if (d.shot) {
      box.append(
        el("button", { type: "button", className: "shot-thumb", title: "Show it big", onclick: () => window.Server.showShot(d.shot) },
          el("img", { src: d.shot, alt: "Your screenshot" })),
        el("div", { className: "shot-info" },
          el("b", { textContent: "Screenshot added" }),
          el("span", { className: "muted small", textContent: `${(d.shot.length * 0.75 / 1048576).toFixed(1)} MB` }),
          el("button", { className: "link small", type: "button", textContent: "Remove", onclick: () => { d.shot = ""; render(); } })));
    } else {
      box.append(uiIcon("image"),
        el("div", { className: "shot-info" },
          el("span", {}, el("button", { className: "link", type: "button", textContent: "Add a screenshot", onclick: () => file.click() }), " (optional)"),
          el("span", { className: "muted small" }, "Or paste one with ", el("kbd", { textContent: "Ctrl V" }), ". Tip: ", el("kbd", { textContent: "Win Shift S" }), " takes a screenshot.")));
    }
    box.addEventListener("dragover", e => { e.preventDefault(); box.classList.add("drop"); });
    box.addEventListener("dragleave", () => box.classList.remove("drop"));
    box.addEventListener("drop", e => {
      e.preventDefault();
      box.classList.remove("drop");
      usePicture([...e.dataTransfer.files].find(f => f.type.startsWith("image/")));
    });
    return box;
  }

  async function usePicture(file) {
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast("That is not a picture.", "error"); return; }
    try {
      const pic = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(pic.width, pic.height));
      const canvas = el("canvas", { width: Math.max(1, Math.round(pic.width * scale)), height: Math.max(1, Math.round(pic.height * scale)) });
      const g = canvas.getContext("2d");
      g.fillStyle = "#ffffff"; // see-through parts become white, not black
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(pic, 0, 0, canvas.width, canvas.height);
      let quality = 0.86, data = canvas.toDataURL("image/jpeg", quality);
      while (data.length > SHOT_MAX && quality > 0.4) {
        quality -= 0.12;
        data = canvas.toDataURL("image/jpeg", quality);
      }
      if (data.length > SHOT_MAX) { toast("This picture is too big, even when made smaller.", "error"); return; }
      S.draft.shot = data;
      if (visible()) render();
    } catch {
      toast("Could not read this picture.", "error");
    }
  }
  document.addEventListener("paste", e => {
    if (!visible() || S.sub !== "send" || !S.draft.kind) return;
    const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith("image/"));
    if (f) { e.preventDefault(); usePicture(f); }
  });

  /** "What is sent with it": shown before sending, so nothing is a surprise. */
  function sentWith() {
    const d = S.draft, info = window.Server.appInfo(), lastError = window.Server.lastError();
    const channel = info.version && info.version.includes("-") ? "Beta" : "Stable";
    const items = [
      el("li", { textContent: "Your Steam name and SteamID, so the team knows who to answer." + (d.kind === "idea" ? " (Not on the idea board: there it has no name.)" : "") }),
      el("li", { textContent: `App version ${info.version || "?"} (${channel}), ${info.os || "Windows"}.` }),
      el("li", { textContent: `The page you were on: ${PAGE_NAMES[pageFrom] || "Overview"}.` }),
    ];
    if (lastError) {
      items.push(el("li", {}, el("label", { className: "toggle small-toggle" },
        el("input", { type: "checkbox", checked: d.withError, onchange: e => { d.withError = e.target.checked; } }),
        el("span", {}, "The last error message you saw: ", el("q", { textContent: lastError })))));
    }
    if (d.shot) items.push(el("li", { textContent: "Your screenshot." }));
    return el("details", { className: "sent-with" },
      el("summary", { textContent: "What is sent with it" }),
      el("ul", { className: "small" }, ...items),
      el("p", { className: "muted small", textContent: "Only the team (admins) can see reports. Read more in Privacy & terms." }));
  }

  async function send() {
    const d = S.draft;
    if (S.sending || !d.kind || !d.title.trim() || !d.text.trim()) return;
    S.sending = true;
    render();
    const info = window.Server.appInfo();
    const appInfo = {
      version: info.version || "", os: info.os || "",
      channel: info.version && info.version.includes("-") ? "beta" : "stable",
      page: PAGE_NAMES[pageFrom] || "Overview",
    };
    const lastError = window.Server.lastError();
    if (lastError && d.withError) appInfo.lastError = lastError;
    try {
      const r = await window.Server.api("POST", "app/tickets", {
        kind: d.kind, title: d.title.trim(), body: d.text.trim(), public: d.kind === "idea" && d.board,
        appInfo, shot: d.shot || null,
      });
      S.draft = { kind: "", title: "", text: "", shot: "", board: true, withError: true };
      S.sending = false;
      toast("Thanks! Your report is sent. The team's answer will show up under My tickets.", "ok");
      S.tickets = null;
      S.openId = r && r.id ? r.id : null;
      S.ideas = null;
      pick("tickets");
    } catch (e) {
      S.sending = false;
      toast(String(e), "error");
      render();
    }
  }

  // ---------- My tickets ----------
  async function loadTickets() {
    try {
      S.tickets = await window.Server.api("GET", "app/tickets");
      S.ticketsError = "";
    } catch (e) {
      S.ticketsError = String(e);
    }
    if (S.openId == null && S.tickets && S.tickets.length) S.openId = S.tickets[0].id;
    if (visible() && S.sub === "tickets") render();
    if (S.openId != null) openTicket(S.openId, true);
  }

  async function openTicket(id, quiet) {
    S.openId = id;
    if (!quiet || !S.ticket || S.ticket.id !== id) { S.ticket = null; S.ticketError = ""; if (visible()) render(); }
    try {
      const t = await window.Server.api("GET", `app/tickets/${id}`);
      if (S.openId !== id) return;
      S.ticket = t;
      S.ticketError = "";
      // Reading it removes the "new answer" mark.
      const row = S.tickets?.find(x => x.id === id);
      if (row && row.unread) { row.unread = false; window.Server.hello(); }
    } catch (e) {
      if (S.openId !== id) return;
      S.ticketError = String(e);
    }
    if (visible() && S.sub === "tickets") render();
  }

  function renderTickets() {
    if (live().ready && !live().connected) return connectBox("see your tickets");
    if (S.ticketsError) return problem(S.ticketsError, loadTickets);
    if (!S.tickets) return el("div", { className: "empty", textContent: "Loading your tickets…" });
    if (!S.tickets.length) {
      return el("div", { className: "empty help-empty" }, uiIcon("inbox"),
        el("p", { textContent: "You haven't sent anything yet. Found a bug or have an idea? Tell us!" }),
        el("button", { className: "btn primary", type: "button", onclick: () => pick("send") }, "Send a report"));
    }
    const list = el("div", { className: "ticket-list", role: "listbox", "aria-label": "Your tickets" }, ...S.tickets.map(t =>
      el("button", { type: "button", className: "ticket-row" + (t.id === S.openId ? " on" : "") + (t.unread ? " unread" : ""), role: "option",
        "aria-selected": String(t.id === S.openId), onclick: () => openTicket(t.id) },
        el("span", { className: "kind-ic", title: KINDS[t.kind]?.label }, uiIcon(KINDS[t.kind]?.icon || "help")),
        el("span", { className: "ticket-main" },
          el("span", { className: "ticket-title", textContent: t.title }),
          el("span", { className: "ticket-meta muted small" }, statusChip(t.status),
            ` ${when(t.updatedAt || t.createdAt)}`, t.replies ? ` · ${t.replies} answer${t.replies === 1 ? "" : "s"}` : "",
            t.onBoard ? ` · ${t.votes} vote${t.votes === 1 ? "" : "s"}` : "")),
        t.unread ? el("span", { className: "dot-new", title: "New answer" }) : null)));
    return el("div", { className: "two-pane" }, list, el("div", { className: "panel thread-panel" }, ...threadView()));
  }

  function threadView() {
    if (S.ticketError) return [problem(S.ticketError, () => openTicket(S.openId))];
    const t = S.ticket;
    if (!t) return [el("p", { className: "muted", textContent: S.openId != null ? "Loading…" : "Pick a ticket on the left." })];
    const k = KINDS[t.kind] || KINDS.question;
    const reply = el("textarea", { rows: 3, maxLength: TEXT_MAX, placeholder: "Write an answer to the team…" });
    const replyBtn = el("button", { className: "btn primary", type: "button", onclick: async () => {
      const text = reply.value.trim();
      if (!text) return;
      replyBtn.disabled = true;
      try {
        S.ticket = await window.Server.api("POST", `app/tickets/${t.id}/reply`, { body: text });
        const row = S.tickets?.find(x => x.id === t.id);
        if (row) { row.status = S.ticket.status; row.updatedAt = new Date().toISOString(); }
        render();
      } catch (e) {
        toast(String(e), "error");
        replyBtn.disabled = false;
      }
    } }, uiIcon("send"), " Send answer");
    return [
      el("div", { className: "thread-head" },
        el("span", { className: "kind-chip" }, uiIcon(k.icon), k.label),
        statusChip(t.status),
        t.onBoard ? el("span", { className: "chip-soft" }, uiIcon("thumbsUp"), ` ${t.votes} on the idea board`) : null,
        el("span", { className: "spacer" }),
        el("span", { className: "muted small", textContent: `Sent ${when(t.createdAt)}` })),
      el("h2", { className: "thread-title", textContent: t.title }),
      el("div", { className: "msg mine first" }, el("div", { className: "msg-who" }, "You"), el("div", { className: "msg-text", textContent: t.body }),
        t.shot ? el("button", { className: "shot-thumb small-shot", type: "button", title: "Show it big", onclick: () => window.Server.showShot(t.shot) },
          el("img", { src: t.shot, alt: "Your screenshot" })) : null),
      ...t.messages.map(m => el("div", { className: "msg" + (m.admin ? " team" : " mine") },
        el("div", { className: "msg-who" }, m.admin ? el("span", { className: "team-mark" }, uiIcon("shield"), " Completionist team") : "You",
          m.admin && m.name ? el("span", { className: "muted", textContent: ` · ${m.name}` }) : null,
          el("span", { className: "muted", textContent: ` · ${when(m.createdAt)}` })),
        el("div", { className: "msg-text", textContent: m.body }))),
      t.messages.some(m => m.admin) ? null : el("p", { className: "muted small waiting", textContent: "No answer yet. The team reads every report." }),
      el("div", { className: "reply-box" }, reply,
        el("div", { className: "row" }, replyBtn,
          t.status === "done" || t.status === "wontfix" ? el("span", { className: "muted small", textContent: "Answering opens this ticket again." }) : null,
          el("span", { className: "spacer" }),
          el("button", { className: "btn ghost small danger-text", type: "button", onclick: () => deleteTicket(t) }, uiIcon("trash"), " Delete"))),
    ];
  }

  async function deleteTicket(t) {
    if (!confirm(`Delete "${t.title}"? The team can't see it anymore after this.`)) return;
    try {
      await window.Server.api("DELETE", `app/tickets/${t.id}`);
      S.tickets = (S.tickets || []).filter(x => x.id !== t.id);
      S.openId = S.tickets.length ? S.tickets[0].id : null;
      S.ticket = null;
      S.ideas = null;
      render();
      if (S.openId != null) openTicket(S.openId);
      window.Server.hello();
    } catch (e) {
      toast(String(e), "error");
    }
  }

  // ---------- Idea board ----------
  async function loadIdeas() {
    try {
      S.ideas = await window.Server.api("GET", "app/ideas");
      S.ideasError = "";
    } catch (e) {
      S.ideasError = String(e);
    }
    if (visible() && S.sub === "ideas") render();
  }

  function renderIdeas() {
    if (live().ready && !live().connected) return connectBox("see the idea board");
    const head = el("div", { className: "tools idea-tools" },
      el("div", { className: "seg" }, ...[["open", "Open"], ["done", "Done"], ["all", "All"]].map(([id, label]) =>
        el("button", { type: "button", className: S.ideaFilter === id ? "on" : "", textContent: label, onclick: () => { S.ideaFilter = id; render(); } }))),
      el("select", { "aria-label": "Sort ideas", onchange: e => { S.ideaSort = e.target.value; render(); } },
        el("option", { value: "votes", textContent: "Most votes", selected: S.ideaSort === "votes" }),
        el("option", { value: "new", textContent: "Newest", selected: S.ideaSort === "new" })),
      el("span", { className: "spacer" }),
      el("button", { className: "btn", type: "button", onclick: () => { S.draft.kind = "idea"; pick("send"); } }, uiIcon("lightbulb"), " Add your idea"));
    if (S.ideasError) return [head, problem(S.ideasError, loadIdeas)];
    if (!S.ideas) return [head, el("div", { className: "empty", textContent: "Loading the idea board…" })];
    let list = S.ideas.filter(i => S.ideaFilter === "all" || (S.ideaFilter === "done" ? i.status === "done" || i.status === "wontfix" : i.status === "new" || i.status === "working"));
    list = list.slice().sort(S.ideaSort === "new" ? (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) : (a, b) => b.votes - a.votes || Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const intro = el("p", { className: "muted small idea-intro", textContent: "Ideas from players. Give a thumbs up to the ones you want most: the team looks at the most popular ideas first. Names are never shown here." });
    if (!list.length) return [head, intro, el("div", { className: "empty", textContent: S.ideas.length ? "No ideas here." : "No ideas on the board yet. Be the first!" })];
    return [head, intro, el("div", { className: "idea-list" }, ...list.map(ideaCard))];
  }

  function ideaCard(i) {
    const vote = el("button", { type: "button", className: "idea-vote" + (i.voted ? " on" : ""), disabled: i.mine,
      title: i.mine ? "Your own idea" : i.voted ? "Take your thumbs up back" : "I want this too",
      "aria-label": `${i.votes} vote${i.votes === 1 ? "" : "s"}. ${i.mine ? "Your own idea" : i.voted ? "Take your vote back" : "Vote for this idea"}`,
      "aria-pressed": String(!!i.voted),
      onclick: async () => {
        vote.disabled = true;
        try {
          const r = await window.Server.api("POST", `app/ideas/${i.id}/vote`, { on: !i.voted });
          i.votes = r.votes;
          i.voted = r.voted;
        } catch (e) {
          toast(String(e), "error");
        }
        render();
      } }, uiIcon("thumbsUp"), el("b", { textContent: String(i.votes) }));
    const text = el("div", { className: "idea-text clamp", textContent: i.body, title: "Click to read all", onclick: () => text.classList.toggle("clamp") });
    return el("div", { className: "idea-card" }, vote,
      el("div", { className: "idea-main" },
        el("div", { className: "idea-title" }, el("b", { textContent: i.title }), statusChip(i.status), i.mine ? el("span", { className: "chip-soft", textContent: "Your idea" }) : null),
        text,
        el("div", { className: "muted small", textContent: when(i.createdAt) })));
  }

  // ---------- Small parts ----------
  function statusChip(status) {
    return el("span", { className: "status-chip st-" + (STATUS[status] ? status : "new"), textContent: STATUS[status] || "New" });
  }
  function problem(text, retry) {
    return el("div", { className: "empty error-box" }, el("p", { textContent: text }),
      el("button", { className: "btn small", type: "button", onclick: retry, textContent: "Try again" }));
  }

  $("btnHelpMenu").onclick = () => open();

  window.Help = {
    open,
    sub: () => S.sub,
    /** Start a report of this kind (used by the tour and other pages). */
    write(kind) { if (KINDS[kind]) S.draft.kind = kind; open("send"); },
    statusChip,
    KINDS, STATUS,
  };
})();
