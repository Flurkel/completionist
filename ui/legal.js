/* Completionist — "Privacy & terms" window.
 *
 * Window.Legal.open("privacy" | "terms")  shows the texts (profile menu, setup screen).
 * Window.Legal.gate(changed)              asks to accept them (users who set up the app before
 *                                         the terms existed, or before they changed: `changed`).
 *                                         Resolves true when accepted.
 *
 * When the texts change a lot, raise TERMS_VERSION in src/server.rs: then everyone is asked
 * again. Keep PRIVACY.md (GitHub) the same as the privacy text here.
 */
(() => {
  const tauri = window.__TAURI__;
  const invoke = (cmd, args) => tauri ? tauri.core.invoke(cmd, args) : Promise.reject("Not in the app.");
  const $ = id => document.getElementById(id);
  const UPDATED = "17 December 2026";

  const PRIVACY = `
    <p class="legal-date">Last changed: ${UPDATED}</p>
    <div class="legal-short">
      <b>The short version</b>
      <ul>
        <li>The app never asks for your Steam password. You sign in on Steam's own website.</li>
        <li>Your games, achievements, goals and settings stay on your computer.</li>
        <li>The Completionist server keeps your account (SteamID, Steam name and picture), your app and Windows version, the days you used the app, the game times you type in, and what you send yourself: bug reports, ideas, questions, votes and tester feedback.</li>
        <li>Error reports are only sent if you turn them on.</li>
        <li>No ads, no tracking, no selling of data. Ever.</li>
        <li>You can see and delete your server data at any time (buttons at the bottom).</li>
      </ul>
    </div>

    <h3>Who makes this</h3>
    <p>Completionist is a free hobby project by Flurkel. The code is public on GitHub (Flurkel/completionist).
    It is not made by, supported by or connected to Valve or Steam.</p>

    <h3>What is saved on your computer</h3>
    <p>In the folder <code>%APPDATA%\\com.flurkel.completionist</code>:</p>
    <ul>
      <li>Your SteamID, your own Steam API key (only if you added one) and your sign-in for the Completionist server.</li>
      <li>Your games, playtime and achievements, your friends' public game data, and profiles you looked at.</li>
      <li>Game lengths you typed in, hidden games, goals, your look settings, and tester feedback (only for testers).</li>
    </ul>
    <p>"Sign out" removes your account, games, friends and profiles from this computer. To remove everything,
    uninstall the app and delete that folder.</p>

    <h3>Steam</h3>
    <p>The app reads your Steam data with the Steam Web API: your games, playtime, achievements, friends list
    and public profile. With your own API key, your computer asks Steam directly. Without a key, the request goes
    through the Completionist server, which adds its own key and passes Steam's answer back to you.
    The server does not keep Steam's answers (your games and achievements are not saved there).
    Pictures, store information and achievement lists (names, icons, how rare they are) come straight from Steam. Steam's own privacy policy applies to Steam.</p>

    <h3>The Completionist server</h3>
    <p>The server runs on Supabase, in Frankfurt (Germany, EU). When you sign in with Steam, it saves:</p>
    <ul>
      <li><b>Your account:</b> SteamID, Steam name, link to your Steam picture, when you first signed in and when you last used the app, and your role (player, tester or admin).</li>
      <li><b>Your app:</b> the app version, the Windows version (like "Windows 11, build 26100") and the update channel (normal or beta). This shows which versions are used and helps to fix bugs.</li>
      <li><b>The days you used the app</b> (only the date, kept for about 13 months), to see how many people use the app.</li>
      <li><b>Game times you type in</b> (hours to 100%), per game. Other players only see the middle value of all players and how many players entered a time. They never see your name or SteamID next to your time.</li>
      <li><b>How many Steam requests you made per day</b>, to keep everyone within the daily limit.</li>
    </ul>

    <h3>What you send yourself</h3>
    <ul>
      <li><b>Bug reports, ideas and questions</b> (Help &amp; feedback): your text, a screenshot if you add one, the page you were on, your app and Windows version, and the last error message you saw (you can leave that out). The team's answers and your replies are saved with it. If you delete a ticket, it is gone.</li>
      <li><b>The idea board:</b> if you put your idea on the idea board, all players can see its title and text, but never your name. Your thumbs up on ideas are saved; others only see the total.</li>
      <li><b>Tester feedback</b> (only for testers): your thumbs up / down and notes on the changes in "What's new".</li>
      <li><b>Error reports</b> (only if you turn them on in Settings → App): the error message, where in the app it happened, and your app and Windows version. Keys, sign-ins, SteamIDs and your Windows user name are removed before sending. They are deleted after 90 days.</li>
      <li><b>Tester codes</b> you used to join the beta.</li>
    </ul>

    <h3>Who can see it</h3>
    <p>The admins of Completionist (Flurkel and people he chooses) can see the list of players (Steam name, picture,
    versions, when you used the app), tickets, error reports and tester feedback, to answer players and fix the app.
    They can't see your games, achievements or settings, because those are not on the server.</p>
    <p>The server also saves used sign-in codes for one day (without your SteamID), so nobody can use the same sign-in twice.
    Like every website, it keeps short technical logs (IP address, time, and which address was asked, which can contain
    your SteamID). Only Flurkel and Supabase can see them, and they are deleted automatically after a short time.</p>

    <h3>Other services</h3>
    <ul>
      <li><b>IGDB</b> (from Twitch): the server asks IGDB how long games take. It only sends Steam game numbers, nothing about you.</li>
      <li><b>GitHub</b>: updates and the list of testers are downloaded from GitHub. GitHub sees your IP address, like any website you visit.</li>
      <li><b>Your browser</b>: buttons like "Look up", "Guide" or "Store page" open YouTube, Google, HowLongToBeat or Steam in your browser. Their own privacy rules apply there.</li>
    </ul>

    <h3>What we never do</h3>
    <ul>
      <li>Ask for or save your Steam password.</li>
      <li>Show ads, use tracking or analytics, or sell or share your data.</li>
      <li>Save your games and achievements on the server.</li>
    </ul>

    <h3>Your rights</h3>
    <p>You can see everything the server has about you, and delete it, with the buttons below.
    Deleting removes your account and everything above right away: game times, request counts, tickets, votes, feedback and error reports.
    You can also ask questions in Help &amp; feedback or on the GitHub page (Issues).
    If you live in the EU, the GDPR gives you these rights, and you can also complain to your data protection authority.</p>

    <h3>Changes</h3>
    <p>If this text changes in an important way, the app shows it again and asks you to accept it.</p>`;

  const TERMS = `
    <p class="legal-date">Last changed: ${UPDATED}</p>
    <p>By using Completionist you agree to these simple rules.</p>

    <h3>1. Free, as it is</h3>
    <p>The app is free. It is a hobby project and comes "as is": there is no promise that it always works or that
    everything it shows is correct. As far as the law allows, the maker is not responsible for any loss or damage from using it.</p>

    <h3>2. Not Valve</h3>
    <p>Completionist is not made by, supported by or connected to Valve Corporation. Steam and the Steam logo
    are trademarks of Valve. Game names and pictures belong to their owners.</p>

    <h3>3. Your Steam account</h3>
    <p>You sign in with your own Steam account, on Steam's website. You must be old enough to have a Steam account;
    if you are younger than 16, ask a parent first. Steam's own rules (the Steam Subscriber Agreement) still apply.</p>

    <h3>4. Use the server fairly</h3>
    <p>The server is shared by everyone, so please don't misuse it: no scripts or bots, no trying to break in or
    overload it, and no using someone else's sign-in. There is a daily limit. Accounts that misuse the server can be blocked.</p>

    <h3>5. Game times you share</h3>
    <p>Only type in honest times. The times you share are used, without your name, to show all players how long
    games take. You can change or remove them at any time. The team can remove times that are clearly wrong.</p>

    <h3>6. Reports, ideas and feedback</h3>
    <p>Be fair and friendly. No spam, no hate, no personal information about other people, and nothing illegal.
    Don't put private things in a screenshot. Ideas you put on the idea board can be seen by all players (without your name).
    The team can delete reports and ideas that break these rules, and block accounts that keep doing it.
    Sending an idea doesn't mean it will be made.</p>

    <h3>7. Test versions</h3>
    <p>Test versions (beta) are for trying new things and can have bugs. Tester codes are for the person who got
    them: don't post them in public. The team can make you a normal player again at any time.</p>

    <h3>8. The server can change or stop</h3>
    <p>The server can be down, change, or stop one day. Parts of the app can be turned off for a while.
    The app then still works with your own free Steam API key.</p>

    <h3>9. Tips are only tips</h3>
    <p>Difficulty, game lengths (from players and IGDB), "Play next" and game suggestions are guesses and can be wrong.
    Always check the price in the Steam store before you buy something.</p>

    <h3>10. Changes</h3>
    <p>If these rules change in an important way, the app shows them again and asks you to accept them.</p>`;

  const ASK_FIRST = "Completionist has a privacy page and terms of use. Please read them and press \"I agree\" to keep using the app.";
  const ASK_CHANGED = "The privacy text and the terms of use changed. New: Help & feedback (bug reports, ideas and questions), "
    + "an idea board, error reports you can turn on, and the server now keeps your app and Windows version and the days you used the app. "
    + "Please read it and press \"I agree\" to keep using the app.";

  let dlg = null;
  let tab = "privacy";
  let gating = null; // resolve function while the window asks to accept
  let changed = false;

  function build() {
    dlg = document.createElement("dialog");
    dlg.id = "legalDlg";
    dlg.className = "legal-dlg";
    dlg.innerHTML = `
      <div class="set-head">
        <h2>Privacy &amp; terms</h2>
        <button class="dlg-close" data-legal="close" title="Close">✕</button>
      </div>
      <div class="legal-tabs seg" id="legalTabs">
        <button type="button" data-tab="privacy">Privacy</button>
        <button type="button" data-tab="terms">Terms of use</button>
      </div>
      <p class="notice-box legal-ask" id="legalAsk" hidden></p>
      <div class="set-body legal-body" id="legalBody"></div>
      <div class="legal-data" id="legalData" hidden>
        <div class="row">
          <button class="btn small" id="legalSee">See my server data</button>
          <button class="btn small danger" id="legalDelete">Delete my server data</button>
          <button class="link" id="legalGithub">Questions? Ask on GitHub</button>
        </div>
        <div class="legal-out muted small" id="legalOut"></div>
      </div>
      <div class="set-foot">
        <button class="btn ghost" id="legalSignOut" hidden>No thanks, sign out</button>
        <span class="spacer"></span>
        <button class="btn" data-legal="close" id="legalClose">Close</button>
        <button class="btn primary" id="legalAgree" hidden>I agree</button>
      </div>`;
    document.body.append(dlg);

    dlg.querySelectorAll('[data-legal="close"]').forEach(b => b.addEventListener("click", () => dlg.close()));
    dlg.querySelectorAll("#legalTabs button").forEach(b => b.addEventListener("click", () => show(b.dataset.tab)));
    // While asking to accept, Escape and clicks outside don't close the window.
    dlg.addEventListener("cancel", e => { if (gating) e.preventDefault(); });
    let downOnBackdrop = false;
    dlg.addEventListener("mousedown", e => { downOnBackdrop = e.target === dlg; });
    dlg.addEventListener("click", e => { if (!gating && downOnBackdrop && e.target === dlg) dlg.close(); });
    $("legalAgree").addEventListener("click", agree);
    $("legalSignOut").addEventListener("click", async () => {
      if (!confirm("Sign out? This removes your account and downloaded games from this computer.")) return;
      const done = gating;
      gating = null;
      dlg.close();
      if (typeof window.signOutApp === "function") await window.signOutApp(false);
      if (done) done(false);
    });
    $("legalSee").addEventListener("click", () => seeData());
    $("legalDelete").addEventListener("click", deleteData);
    $("legalGithub").addEventListener("click", () => invoke("open_help_page", { page: "issues" }).catch(() => { }));
  }

  function show(which) {
    tab = which;
    dlg.querySelectorAll("#legalTabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === tab));
    $("legalBody").innerHTML = tab === "terms" ? TERMS : PRIVACY;
    $("legalBody").scrollTop = 0;
  }

  /** Shows the "your server data" buttons only to users signed in to the server. */
  async function loadDataButtons() {
    $("legalOut").textContent = "";
    $("legalData").hidden = true;
    $("legalSee").disabled = $("legalDelete").disabled = false;
    try {
      const s = await invoke("get_setup");
      $("legalData").hidden = !s.server || !!gating;
    } catch { }
  }

  function open(which = "privacy") {
    if (!dlg) build();
    const asking = !!gating;
    $("legalAsk").hidden = !asking;
    $("legalAsk").textContent = changed ? ASK_CHANGED : ASK_FIRST;
    $("legalAgree").hidden = !asking;
    $("legalSignOut").hidden = !asking;
    $("legalClose").hidden = asking;
    dlg.querySelector(".set-head .dlg-close").hidden = asking;
    show(which);
    loadDataButtons();
    if (!dlg.open) dlg.showModal();
  }

  /** Asks the user to accept the terms. `textChanged`: they accepted an older text before.
   *  Resolves true when they did. */
  function gate(textChanged = false) {
    return new Promise(resolve => {
      gating = resolve;
      changed = !!textChanged;
      open("privacy");
    });
  }

  async function agree() {
    try {
      await invoke("accept_terms");
    } catch (e) {
      $("legalOut").textContent = String(e);
      return;
    }
    const done = gating;
    gating = null;
    dlg.close();
    if (done) done(true);
    document.dispatchEvent(new Event("terms-accepted"));
  }

  /** Resolves once the terms are accepted (right away if they already are).
   *  beta.js waits for this before it opens "What's new", so the two windows don't overlap;
   *  server.js waits before it says hello with your sign-in. */
  async function afterTerms() {
    try {
      if ((await invoke("get_setup")).termsAccepted) return;
    } catch { return; }
    await new Promise(resolve => document.addEventListener("terms-accepted", resolve, { once: true }));
  }

  const fmtDate = s => s ? new Date(s).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) : "-";
  function gameName(appid) {
    try {
      // byId is app.js's list of your games (a global of that script).
      const g = typeof byId !== "undefined" ? byId.get(appid) : null;
      if (g) return g.name;
    } catch { }
    return `Game ${appid}`;
  }

  /** Shows everything the server has about you in `out` (Privacy & terms, or Settings → Your data). */
  async function seeData(out = $("legalOut")) {
    out.textContent = "Asking the server…";
    try {
      const d = await invoke("my_server_data");
      const a = d.account || {};
      const times = d.gameTimes || [];
      const usage = d.steamRequestsPerDay || [];
      const tickets = d.tickets || [];
      const line = (label, value) => {
        const p = document.createElement("div");
        const b = document.createElement("b");
        b.textContent = label + ": ";
        p.append(b, value);
        return p;
      };
      const list = items => {
        const ul = document.createElement("ul");
        for (const text of items) {
          const li = document.createElement("li");
          li.textContent = text;
          ul.append(li);
        }
        return ul;
      };
      const hours = m => m ? `${Math.round(m / 6) / 10} h` : "-";
      const count = n => Number(n) ? String(n) : "none";
      const STATUS = { new: "new", working: "looking at it", done: "done", wontfix: "won't do" };
      out.replaceChildren(
        line("SteamID", a.steam_id || "-"),
        line("Name", a.name || "-"),
        line("Picture", a.avatar ? "link to your Steam picture" : "-"),
        line("Role", a.role || "player"),
        line("First signed in", fmtDate(a.created_at)),
        line("Last used", fmtDate(a.last_seen)),
        line("App", [a.app_version || "-", a.channel ? `(${a.channel})` : "", a.os ? `on ${a.os}` : ""].filter(Boolean).join(" ")),
        line("Versions you used", (d.versions || []).join(", ") || "-"),
        line("Days you used the app", count(d.daysUsed)),
        line("Steam requests", usage.length
          ? usage.slice(0, 7).map(u => `${u.day}: ${u.calls}`).join(", ")
          : "none saved"),
        line("Game times you shared", times.length ? `${times.length}` : "none"),
        ...(times.length ? [list(times.map(t => `${gameName(t.appid)}: ${hours(t.full_minutes)} to 100%`))] : []),
        line("Tickets (bug reports, ideas, questions)", tickets.length ? `${tickets.length}` : "none"),
        ...(tickets.length ? [list(tickets.map(t => `${t.title} (${t.kind}, ${STATUS[t.status] || t.status})`))] : []),
        line("Idea votes", count(d.ideaVotes)),
        line("Tester feedback", count(d.feedback)),
        line("Error reports", count(d.errorReports)),
        line("Tester codes used", count(d.testerCodes)));
    } catch (e) {
      out.textContent = String(e);
    }
  }

  async function deleteData() {
    if (!confirm("Delete everything the Completionist server has about you?\n\n"
      + "That is your account, game times, tickets with their answers, idea votes, tester feedback and error reports. "
      + "Your games and game times stay on this computer. Without your own Steam API key, the app signs out "
      + "and you can sign in again later (that makes a new, empty account).")) return;
    const out = $("legalOut");
    out.textContent = "Deleting…";
    try {
      const signedOut = await invoke("delete_server_data");
      out.textContent = "Done. The server has no data about you anymore.";
      $("legalSee").disabled = $("legalDelete").disabled = true;
      if (signedOut && typeof window.signOutApp === "function") {
        dlg.close();
        await window.signOutApp(false);
        if (typeof window.toast === "function") window.toast("Your server data is deleted, and you are signed out.", "ok");
      } else if (window.Server) {
        window.Server.hello();
      }
    } catch (e) {
      out.textContent = String(e);
    }
  }

  window.Legal = { open, gate, afterTerms, showServerData: seeData };
})();
