/* Completionist — "Privacy & terms" window.
 *
 * Window.Legal.open("privacy" | "terms")  shows the texts (profile menu, setup screen).
 * Window.Legal.gate(changed)              asks to accept them (users who set up the app before
 *                                         the terms existed, or before they changed: `changed`).
 *                                         Resolves true when accepted.
 *
 * When the texts change a lot, raise TERMS_VERSION in src/store.rs: then everyone is asked
 * again. Keep PRIVACY.md (GitHub) the same as the privacy text here.
 */
(() => {
  const tauri = window.__TAURI__;
  const invoke = (cmd, args) => tauri ? tauri.core.invoke(cmd, args) : Promise.reject("Not in the app.");
  const $ = id => document.getElementById(id);
  const UPDATED = "18 December 2026";

  const PRIVACY = `
    <p class="legal-date">Last changed: ${UPDATED}</p>
    <div class="legal-short">
      <b>The short version</b>
      <ul>
        <li>The app never asks for your Steam password. You sign in on Steam's own website.</li>
        <li>Everything stays on your computer: your SteamID, your Steam API key, your games, achievements, goals and settings.</li>
        <li>Completionist has no server. Nothing about you is stored anywhere else, and nobody (not even the maker) can see your data.</li>
        <li>No ads, no tracking, no selling of data. Ever.</li>
      </ul>
    </div>

    <h3>Who makes this</h3>
    <p>Completionist is a free hobby project by Flurkel. The code is public on GitHub (Flurkel/completionist).
    It is not made by, supported by or connected to Valve or Steam.</p>

    <h3>What is saved on your computer</h3>
    <p>In the folder <code>%APPDATA%\\com.flurkel.completionist</code>:</p>
    <ul>
      <li>Your SteamID and your own Steam API key (the key in Windows' Credential Manager, locked to your Windows user).</li>
      <li>Your games, playtime and achievements, your friends' public game data, and profiles you looked at.</li>
      <li>Game times you typed in, hidden games, goals, your notes on games and achievements, pinned achievements, the DLC you said you own, and your look settings.</li>
      <li>How long you played on which day (from your playtime on Steam, the last 400 days), for the Plan.</li>
      <li>Your thumbs and notes on test versions (only if you use beta versions).</li>
      <li>A small error log (the newest error messages, without keys or SteamIDs), so you can add it to a bug report.</li>
    </ul>
    <p>"Save a backup" (Settings) writes a file with your goals, game times, notes and choices (no key) to your Documents folder.
    It only goes somewhere else if you move it yourself.</p>
    <p>"Sign out" removes your account, key, games, play history, friends and profiles from this computer. To remove everything,
    uninstall the app and delete that folder.</p>

    <h3>Steam</h3>
    <p>The app reads your Steam data with the Steam Web API, using your own key: your games, playtime, achievements,
    friends list and public profile. Your computer asks Steam directly; nothing goes through anyone else.
    To show what you are playing, the app reads from Steam on this computer which game runs and which games are installed.
    That stays on your computer. Without Steam on this computer, the app asks Steam every 2 minutes which game you are in (only yours).
    While you play, it loads that game's achievements again every 2 minutes (you can turn this off in Settings).
    For multiplayer games, it asks Steam how many people play them right now.
    Pictures, store information and achievement lists (names, icons, how rare they are) also come straight from Steam.
    Steam's own privacy policy applies to Steam.</p>

    <h3>GitHub</h3>
    <p>The app is published on GitHub. It asks GitHub for updates when it starts and when you press "Check for updates",
    and it reads a small news file there (notice.json), so the maker can show a message in the app or pause a part that broke.
    GitHub sees your IP address, like any website you visit. Nothing about you is sent.</p>
    <p>Help &amp; feedback and "Send them to the team" open a GitHub page in your browser with your text already filled in
    (ideas go to the idea board, where people can vote). Nothing is sent until you press "Submit" there yourself.
    Everyone can read it on GitHub, so don't put private things in it.</p>

    <h3>Your browser</h3>
    <p>Buttons like "Look up", "Guide" or "Store page" open YouTube, Google, HowLongToBeat or Steam in your browser.
    Their own privacy rules apply there.</p>

    <h3>Older versions</h3>
    <p>Versions 0.4.0 to 0.5.0-beta.5 had an optional Completionist server (on Supabase, in the EU) for players without their own key.
    This version doesn't use it, and forgets the old server sign-in on your computer. That server is being switched off,
    and everything on it will be deleted.</p>

    <h3>What we never do</h3>
    <ul>
      <li>Ask for or save your Steam password.</li>
      <li>Show ads, use tracking or analytics, or sell or share your data.</li>
      <li>Keep your data on a server.</li>
    </ul>

    <h3>Your rights</h3>
    <p>Your data is on your own computer, so you are in control: you can look at the files, and delete them at any time
    (Sign out, or delete the folder above). Questions? Ask on the GitHub page (Issues).</p>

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

    <h3>3. Your Steam account and key</h3>
    <p>You sign in with your own Steam account, on Steam's website, and use your own Steam API key. Keep your key secret:
    never share it or post it anywhere (also not in a bug report). You must be old enough to have a Steam account;
    if you are younger than 16, ask a parent first. Steam's own rules (the Steam Subscriber Agreement and the
    Steam Web API Terms of Use) still apply.</p>

    <h3>4. Feedback on GitHub</h3>
    <p>Reports and ideas you post on GitHub can be seen by everyone. Be fair and friendly: no spam, no hate, no personal
    information about other people, and nothing illegal. Don't put private things in a screenshot.
    Sending an idea doesn't mean it will be made.</p>

    <h3>5. Test versions</h3>
    <p>Beta versions are for trying new things first and can have bugs. You can go back to normal versions at any time
    in Settings → App.</p>

    <h3>6. Tips are only tips</h3>
    <p>Difficulty, game times, "Play next" and game suggestions are guesses and can be wrong.
    Always check the price in the Steam store before you buy something.</p>

    <h3>7. Changes</h3>
    <p>If these rules change in an important way, the app shows them again and asks you to accept them.</p>`;

  const ASK_FIRST = "Completionist has a privacy page and terms of use. Please read them and press \"I agree\" to keep using the app.";
  const ASK_CHANGED = "Good news: Completionist no longer has a server. Everything stays on your computer, and the app talks to Steam "
    + "directly with your own key. The privacy text and the terms of use are shorter now. "
    + "Please read them and press \"I agree\" to keep using the app.";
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
      <div class="legal-data" id="legalData">
        <div class="row">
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
    $("legalGithub").addEventListener("click", () => invoke("open_help_page", { page: "issues" }).catch(() => { }));
  }

  function show(which) {
    tab = which;
    dlg.querySelectorAll("#legalTabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === tab));
    $("legalBody").innerHTML = tab === "terms" ? TERMS : PRIVACY;
    $("legalBody").scrollTop = 0;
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
    $("legalOut").textContent = "";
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
   *  beta.js waits for this before it opens "What's new", so the two windows don't overlap. */
  async function afterTerms() {
    try {
      if ((await invoke("get_setup")).termsAccepted) return;
    } catch { return; }
    await new Promise(resolve => document.addEventListener("terms-accepted", resolve, { once: true }));
  }

  window.Legal = { open, gate, afterTerms };
})();
