"use strict";
// Completionist — the Settings window: theme, accent color, background, text size, layout.
// Loaded in <head>, so the saved look is applied before the page is drawn.
// Everything is saved in this computer's app storage (localStorage).

(function () {
  const KEY = "completionist.look";          // the settings, as JSON
  const IMG_KEY = "completionist.bgimage";   // "My picture" background, as a JPEG data URL

  const DEFAULTS = {
    v: 2,               // version of these settings (2 = since the 0.5 redesign)
    theme: "dark",      // dark ("Black") | slate | midnight | steam | light
    accent: "#ffc82c",  // any #rrggbb color (yellow = the logo's dot)
    bg: "plain",        // plain | glow | game | picture
    dim: 0.75,          // background darkness, 0.2 - 0.95
    blur: 12,           // background blur in px, 0 - 40
    size: "normal",     // small | normal | large
    compact: false,
    radius: 12,         // corner roundness in px, 0 - 20
    gameArt: "",        // picture of the most played game (filled in by Look.onData)
  };
  const OLD_DEFAULT_ACCENT = "#4cc38a"; // green, the default before 0.5
  const THEMES = [
    { id: "dark", name: "Black", c: ["#0c0c0e", "#1e1e22", "#a0a0ab"] },
    { id: "slate", name: "Slate", c: ["#0f1419", "#1d2630", "#8b98a5"] },
    { id: "midnight", name: "Midnight", c: ["#000000", "#151518", "#8a8a94"] },
    { id: "steam", name: "Steam blue", c: ["#1b2838", "#2a3f55", "#93a9bd"] },
    { id: "light", name: "Light", c: ["#f3f3f5", "#ffffff", "#5d5d69"] },
  ];
  const ACCENTS = [
    ["Yellow", "#ffc82c"], ["Green", "#4cc38a"], ["Blue", "#4c9be8"], ["Purple", "#9b7cf0"],
    ["Orange", "#f0883e"], ["Pink", "#e86fb0"], ["Red", "#e5534b"],
  ];
  const BGS = [["plain", "Plain"], ["glow", "Soft glow"], ["game", "Most played game"], ["picture", "My picture"]];
  const SIZES = [["small", "Small", 0.9], ["normal", "Normal", 1], ["large", "Large", 1.12]];

  // ---------- Saving and loading ----------
  const clamp = (v, lo, hi, dflt) => (typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);

  /** Takes whatever was saved and keeps only valid values (so a broken save can't break the app). */
  function clean(v) {
    const s = { ...DEFAULTS };
    if (!v || typeof v !== "object") return s;
    if (THEMES.some(t => t.id === v.theme)) s.theme = v.theme;
    if (typeof v.accent === "string" && /^#[0-9a-f]{6}$/i.test(v.accent)) s.accent = v.accent.toLowerCase();
    if (BGS.some(b => b[0] === v.bg)) s.bg = v.bg;
    if (SIZES.some(z => z[0] === v.size)) s.size = v.size;
    s.dim = clamp(v.dim, 0.2, 0.95, DEFAULTS.dim);
    s.blur = clamp(v.blur, 0, 40, DEFAULTS.blur);
    s.radius = clamp(v.radius, 0, 20, DEFAULTS.radius);
    s.compact = v.compact === true;
    if (typeof v.gameArt === "string" && /^https:\/\//.test(v.gameArt)) s.gameArt = v.gameArt;
    return s;
  }

  function load() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(KEY)); } catch { /* broken save: defaults */ }
    const s = clean(raw);
    // 0.5 made yellow the default color. People who never changed the old default (green)
    // move along; anyone who picked a color keeps it. Picking green again is saved with v: 2.
    if (raw && typeof raw === "object" && !(raw.v >= 2) && s.accent === OLD_DEFAULT_ACCENT) s.accent = DEFAULTS.accent;
    return s;
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(look)); } catch { /* storage full or blocked: keep it for this session */ }
  }
  function loadPicture() {
    try { return localStorage.getItem(IMG_KEY) || ""; } catch { return ""; }
  }

  let look = load();
  let picture = loadPicture();

  // ---------- Colors ----------
  function luminance(hex) {
    const ch = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  /** Dark or white text, whichever is easier to read on this color. */
  function textOn(hex) {
    const l = luminance(hex);
    return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? "#111111" : "#ffffff";
  }

  // ---------- Apply the look to the page ----------
  function backgroundUrl() {
    if (look.bg === "game") return look.gameArt;
    if (look.bg === "picture") return picture;
    return "";
  }

  function apply() {
    const root = document.documentElement;
    root.dataset.theme = look.theme;
    root.style.setProperty("--accent", look.accent);
    root.style.setProperty("--on-accent", textOn(look.accent));
    root.style.setProperty("--radius", look.radius + "px");
    root.style.setProperty("--zoom", String(SIZES.find(z => z[0] === look.size)[2]));
    root.style.setProperty("--bg-dim", String(look.dim));
    root.style.setProperty("--bg-blur", look.blur + "px");
    root.toggleAttribute("data-compact", look.compact);

    const url = backgroundUrl();
    const shown = look.bg === "glow" ? "glow" : url ? look.bg : "plain";
    root.dataset.bg = shown;
    root.toggleAttribute("data-bg-active", shown !== "plain");
    const layer = document.querySelector("#lookBg .img");
    // JSON.stringify quotes and escapes the address, so it can never break out of url(...).
    if (layer) layer.style.backgroundImage = shown === "game" || shown === "picture" ? `url(${JSON.stringify(url)})` : "";
  }

  function update(changes) {
    Object.assign(look, changes);
    look = clean(look);
    save();
    apply();
    render();
  }

  apply(); // right away, before the page is drawn

  // ---------- The Settings window ----------
  const GEAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

  const DIALOG_HTML = `
    <div class="set-head">
      <h2>Settings</h2>
      <button class="dlg-close" data-set="close" title="Close">✕</button>
    </div>
    <div class="set-body">
      <section>
        <h3>Theme</h3>
        <div class="theme-grid" id="setTheme"></div>
      </section>
      <section>
        <h3>Accent color</h3>
        <div class="swatches" id="setAccent"></div>
      </section>
      <section>
        <h3>Background</h3>
        <div class="seg" id="setBg"></div>
        <div class="row" id="setPicRow" hidden>
          <button class="btn small" id="setPicBtn">Choose a picture…</button>
          <input type="file" id="setPicFile" accept="image/*" hidden>
        </div>
        <p class="muted small set-note" id="setBgNote" hidden></p>
        <div class="set-sliders" id="setSliders" hidden>
          <span>Darkness</span><input type="range" id="setDim" min="0.2" max="0.95" step="0.05">
          <span>Blur</span><input type="range" id="setBlur" min="0" max="40" step="1">
        </div>
      </section>
      <section>
        <h3>Text size</h3>
        <div class="seg" id="setSize"></div>
      </section>
      <section>
        <h3>Layout</h3>
        <label class="toggle"><input type="checkbox" id="setCompact"> <span>Compact mode <span class="muted small">— less space, more games on screen</span></span></label>
        <div class="set-sliders">
          <span>Rounded corners</span><input type="range" id="setRadius" min="0" max="20" step="1">
        </div>
      </section>
      <section>
        <h3>Achievements</h3>
        <label class="toggle"><input type="checkbox" id="setSpoiler"> <span>Spoiler shield <span class="muted small">— hides what Steam's secret achievements say until you click them (they often spoil the story)</span></span></label>
      </section>
      <section>
        <h3>App</h3>
        <label class="toggle"><input type="checkbox" id="setAutostart"> <span>Start with Windows <span class="muted small">— opens minimized when you turn on your computer</span></span></label>
        <div class="row set-update">
          <button class="btn small" id="setUpdateBtn">Check for updates</button>
          <span class="muted small" id="setUpdateText"></span>
        </div>
        <div class="set-channel">
          <div class="seg" id="setChannel" role="radiogroup" aria-label="Which updates">
            <button type="button" data-channel="stable" role="radio">Normal versions</button>
            <button type="button" data-channel="beta" role="radio">Beta versions too</button>
          </div>
          <span class="muted small" id="setChannelText"></span>
        </div>
        <div class="set-auto">
          <div><b>Refresh by itself</b> <span class="muted small">— loads new achievements while the app is open</span></div>
          <div class="seg" id="setAuto" role="radiogroup" aria-label="Refresh by itself">
            <button type="button" data-min="0" role="radio">Off</button>
            <button type="button" data-min="15" role="radio">Every 15 min</button>
            <button type="button" data-min="30" role="radio">Every 30 min</button>
            <button type="button" data-min="60" role="radio">Every hour</button>
          </div>
          <label class="toggle"><input type="checkbox" id="setAfterPlay"> <span>Also while you play, and right after you stop <span class="muted small">— Steam on this PC tells the app what you play; your new achievements show up every 2 minutes</span></span></label>
        </div>
        <div class="set-steam">
          <div><b>Steam API key</b> <span class="muted small" id="setSteamText"></span></div>
          <div class="row">
            <input type="password" id="setKey" placeholder="Paste your Steam API key" spellcheck="false" autocomplete="off">
            <button class="btn small" id="setKeySave">Save key</button>
            <button class="link" id="setKeyPage">Get a key</button>
          </div>
          <div class="muted small" id="setKeyMsg"></div>
        </div>
        <div class="set-downloads" id="setDownloads" hidden></div>
      </section>
      <section>
        <h3>Your data</h3>
        <p class="muted small set-data-text">Everything stays on this computer: your SteamID and key, your games and achievements,
          your friends' public game data, goals, notes and settings. Completionist has no server, so nothing about you is stored anywhere else.
          The app only talks to Steam (with your key) and to GitHub (updates and news).</p>
        <div class="row">
          <button class="btn small" id="setBackup">Save a backup</button>
          <button class="btn small" id="setRestore">Restore a backup…</button>
          <input type="file" id="setRestoreFile" accept=".json,application/json" hidden>
          <button class="btn small ghost" id="setDataFolder">Open my data folder</button>
          <button class="link" id="setDataLegal">Privacy &amp; terms</button>
        </div>
        <div class="muted small" id="setBackupMsg">A backup keeps your goals, game times, notes, pins, hidden games, plan choices and look in one file,
          for a new PC or if something goes wrong. Your Steam key is not in it.</div>
      </section>
    </div>
    <div class="set-foot">
      <button class="btn" id="setReset">Reset to default</button>
      <span class="spacer"></span>
      <button class="btn primary" data-set="close">Done</button>
    </div>`;

  let dlg = null;
  let bgMessage = { text: "", error: false };

  function el(tag, props = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "style") e.style.cssText = v;
      else if (k === "onclick") e.addEventListener("click", v);
      else if (k in e) e[k] = v;
      else e.setAttribute(k, v);
    }
    for (const c of children) if (c != null) e.append(c);
    return e;
  }
  const $ = id => document.getElementById(id);

  function segButtons(box, options, current, onPick) {
    box.replaceChildren(...options.map(([id, label]) =>
      el("button", { type: "button", className: id === current ? "on" : "", textContent: label, onclick: () => onPick(id) })));
  }

  /** Theme and color buttons are made once (re-making the color picker would close it while dragging). */
  function buildChoices() {
    $("setTheme").replaceChildren(...THEMES.map(t => {
      const prev = el("div", { className: "theme-prev", style: `background:${t.c[0]}` },
        el("i", { style: `background:${t.c[2]}` }),
        el("i", { style: `background:${t.c[1]}` }),
        el("i", { className: "accent-bar", style: "background:var(--accent)" }));
      return el("button", { type: "button", className: "theme-opt", "data-id": t.id, onclick: () => update({ theme: t.id }) },
        prev, t.name);
    }));

    const custom = el("input", { type: "color", id: "setCustomColor", title: "Pick any color" });
    custom.addEventListener("input", () => update({ accent: custom.value }));
    $("setAccent").replaceChildren(
      ...ACCENTS.map(([name, hex]) => el("button", {
        type: "button", className: "swatch", title: name, "data-hex": hex,
        style: `background:${hex}`, onclick: () => update({ accent: hex }),
      })),
      el("label", { className: "swatch custom", id: "setCustomSwatch", title: "Pick any color" }, custom));
  }

  /** Updates the controls in the Settings window to match the current settings. */
  function render() {
    if (!dlg) return;

    $("setTheme").querySelectorAll(".theme-opt").forEach(b => b.classList.toggle("on", b.getAttribute("data-id") === look.theme));
    $("setAccent").querySelectorAll(".swatch[data-hex]").forEach(b => b.classList.toggle("on", b.getAttribute("data-hex") === look.accent));
    const isPreset = ACCENTS.some(a => a[1] === look.accent);
    $("setCustomSwatch").classList.toggle("on", !isPreset);
    if ($("setCustomColor").value !== look.accent) $("setCustomColor").value = look.accent;

    segButtons($("setBg"), BGS, look.bg, id => { bgMessage = { text: "", error: false }; update({ bg: id }); });
    $("setPicRow").hidden = look.bg !== "picture";
    $("setPicBtn").textContent = picture ? "Choose another picture…" : "Choose a picture…";

    let note = bgMessage.text;
    let error = bgMessage.error;
    if (!note && look.bg === "game" && !look.gameArt) note = "The picture of your most played game appears after your games are loaded.";
    if (!note && look.bg === "picture" && !picture) note = "Choose a picture from your computer.";
    $("setBgNote").hidden = !note;
    $("setBgNote").textContent = note;
    $("setBgNote").classList.toggle("error", error);

    $("setSliders").hidden = !(look.bg === "game" || look.bg === "picture");
    $("setDim").value = look.dim;
    $("setBlur").value = look.blur;

    segButtons($("setSize"), SIZES, look.size, id => update({ size: id }));
    $("setCompact").checked = look.compact;
    $("setRadius").value = look.radius;
  }

  /** Makes the picture smaller (max 1920 px wide) and saves it as JPEG. */
  function usePicture(file) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      bgMessage = { text: "That file is not a picture.", error: true };
      render();
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      let saved = "";
      for (const [maxWidth, quality] of [[1920, 0.85], [1600, 0.75], [1280, 0.65]]) {
        const scale = Math.min(1, maxWidth / img.naturalWidth);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL("image/jpeg", quality);
        try {
          localStorage.setItem(IMG_KEY, data);
          saved = data;
          break;
        } catch { /* too big for storage: try smaller */ }
      }
      if (!saved) {
        bgMessage = { text: "This picture is too big to save. Try a smaller picture.", error: true };
        render();
        return;
      }
      picture = saved;
      bgMessage = { text: "", error: false };
      update({ bg: "picture" });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      bgMessage = { text: "Could not open this picture. Try a JPG or PNG file.", error: true };
      render();
    };
    img.src = url;
  }

  /** `section` "key": scrolls to the Steam API key and puts the cursor there. */
  function open(section) {
    if (!dlg) return;
    bgMessage = { text: "", error: false };
    render();
    renderAuto();
    loadAppInfo();
    if (!dlg.open) dlg.showModal();
    if (section === "key") setTimeout(() => { $("setKey").scrollIntoView({ block: "center" }); $("setKey").focus(); }, 50);
  }

  // ---------- Refresh by itself + spoiler shield (app.js reads these from localStorage) ----------
  const AUTO_KEY = "completionist.autoRefresh", AFTER_KEY = "completionist.refreshAfterPlay", SPOILER_KEY = "completionist.spoilerShield";
  function renderAuto() {
    let min = "30", after = true, shield = true;
    try {
      min = localStorage.getItem(AUTO_KEY) ?? "30";
      after = localStorage.getItem(AFTER_KEY) !== "off";
      shield = localStorage.getItem(SPOILER_KEY) !== "off";
    } catch { }
    $("setAuto").querySelectorAll("button").forEach(b => {
      const on = b.dataset.min === min;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    });
    $("setAfterPlay").checked = after;
    $("setSpoiler").checked = shield;
  }
  function setAuto(min) {
    try { localStorage.setItem(AUTO_KEY, min); } catch { }
    renderAuto();
  }

  // ---------- Backup and restore ----------
  function setBackupMsg(text, error = false) {
    $("setBackupMsg").textContent = text;
    $("setBackupMsg").classList.toggle("error", error);
  }
  async function onBackup() {
    try {
      const path = await tauri.core.invoke("save_backup", { look: { ...look, gameArt: "" } });
      setBackupMsg(`Saved: ${path}. Keep it somewhere safe, like a USB stick or a cloud folder.`);
    } catch (err) {
      setBackupMsg(String(err), true);
    }
  }
  async function onRestoreFile(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { setBackupMsg("This file is too big to be a Completionist backup.", true); return; }
    if (!confirm("Restore this backup? It replaces your goals, game times, hidden games and plan choices with the ones in the file.")) return;
    try {
      const text = await file.text();
      const r = await tauri.core.invoke("restore_backup", { text });
      if (r.look && typeof r.look === "object") update({ ...clean(r.look), gameArt: look.gameArt });
      if (r.dashboard && typeof setData === "function") setData(r.dashboard);
      setBackupMsg("Restored. Your goals, game times and choices are back.");
    } catch (err) {
      setBackupMsg(String(err), true);
    }
  }

  // ---------- "App" section: start with Windows + updates (these live in Rust, not localStorage) ----------
  const tauri = window.__TAURI__;
  let update_ = null; // the newer version GitHub told us about
  let version = "";

  function setUpdateText(text, error = false) {
    $("setUpdateText").textContent = text;
    $("setUpdateText").classList.toggle("error", error);
  }

  async function loadAppInfo() {
    if (!tauri) return;
    try {
      const info = await tauri.core.invoke("get_app_info");
      version = info.version;
      $("setAutostart").checked = info.autostart;
      if (!update_) setUpdateText(`You have version ${version}.`);
    } catch { /* leave the controls as they are */ }
    loadSteamInfo();
    loadRole();
  }

  // The app talks to Steam directly, with your own key.
  async function loadSteamInfo() {
    try {
      const s = await tauri.core.invoke("get_setup");
      $("setSteamText").textContent = s.hasKey
        ? "— kept safe in Windows' Credential Manager. Your computer talks to Steam directly with it."
        : "— not added yet. The app needs it to load your games.";
      $("setKey").placeholder = s.hasKey ? "Paste a new key to replace yours" : "Paste your Steam API key";
    } catch { }
  }

  // ---------- Updates: normal versions, or beta (test) versions too ----------
  let channel = "stable";
  function renderChannel() {
    $("setChannel").querySelectorAll("button").forEach(b => {
      const on = b.dataset.channel === channel;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    });
    $("setChannelText").textContent = channel === "beta"
      ? "You get test versions first. They have the newest things, and sometimes bugs. Tell us about them in Help & feedback."
      : "Only finished versions. Choose beta to try new things first (they can have bugs).";
  }
  async function onChannel(wanted) {
    if (wanted === channel) return;
    const before = channel;
    channel = wanted;
    renderChannel();
    try {
      await tauri.core.invoke("set_channel", { channel: wanted });
      update_ = null;
      $("setUpdateBtn").textContent = "Check for updates";
      if (window.Beta && window.Beta.loadRole) window.Beta.loadRole();
      setUpdateText(wanted === "beta"
        ? "Beta versions on. Press Check for updates to get the newest test version."
        : "Normal versions only. You get the next normal version when it comes out.");
    } catch (err) {
      channel = before;
      renderChannel();
      setUpdateText(String(err), true);
    }
  }

  // Your role: the creator also sees how often the app is downloaded (public GitHub numbers).
  let downloadsShown = false;
  async function loadRole() {
    try {
      const r = await tauri.core.invoke("get_role");
      channel = r.channel === "beta" ? "beta" : "stable";
      renderChannel();
      $("setDownloads").hidden = !r.creator;
      if (r.creator && !downloadsShown) loadDownloads();
    } catch { }
  }
  async function loadDownloads() {
    downloadsShown = true;
    const box = $("setDownloads");
    box.replaceChildren(el("b", { textContent: "Downloads on GitHub" }), el("span", { className: "muted small", textContent: " — only you see this" }),
      el("div", { className: "muted small", textContent: "Loading…" }));
    try {
      const list = await tauri.core.invoke("github_downloads");
      const rows = list.slice(0, 8).map(d => el("tr", {},
        el("td", {}, d.version, d.beta ? el("span", { className: "chip-soft beta", textContent: "beta" }) : null),
        el("td", { textContent: d.published ? new Date(d.published).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "" }),
        el("td", { className: "num", textContent: d.installers.toLocaleString("en-US") }),
        el("td", { className: "num", textContent: d.checks.toLocaleString("en-US") })));
      box.replaceChildren(el("b", { textContent: "Downloads on GitHub" }), el("span", { className: "muted small", textContent: " — only you see this" }),
        el("table", {}, el("thead", {}, el("tr", {}, el("th", { textContent: "Version" }), el("th", { textContent: "Out since" }),
          el("th", { className: "num", textContent: "Installs + updates" }), el("th", { className: "num", textContent: "App starts" }))),
          el("tbody", {}, ...rows)),
        el("div", { className: "muted small", textContent: "App starts = update checks while that version was the newest (every start checks once)." }));
    } catch (err) {
      downloadsShown = false;
      box.replaceChildren(el("b", { textContent: "Downloads on GitHub" }), el("div", { className: "muted small", textContent: String(err) }));
    }
  }

  function setKeyMsg(text, error = false) {
    $("setKeyMsg").textContent = text;
    $("setKeyMsg").classList.toggle("error", error);
  }

  async function onSaveKey() {
    const key = $("setKey").value.trim();
    if (!key) { setKeyMsg("Paste your key first.", true); return; }
    $("setKeySave").disabled = true;
    setKeyMsg("Checking the key with Steam…");
    try {
      const name = await tauri.core.invoke("save_key", { key });
      $("setKey").value = "";
      setKeyMsg(`Saved. Steam knows you as ${name}.`);
      loadSteamInfo();
      // The "key broken" bar was showing: load again with the new key.
      const bar = document.getElementById("keyBar");
      if (bar && !bar.hidden) { bar.hidden = true; if (typeof runSync === "function") runSync(false, false); }
      // Saved from the setup screen (its gear button): step 2 is done now (app.js).
      if (typeof setup === "object" && setup && typeof renderSetup === "function") { setup.hasKey = true; renderSetup(); }
    } catch (err) {
      setKeyMsg(String(err), true);
    }
    $("setKeySave").disabled = false;
  }


  async function onAutostart(e) {
    const wanted = e.target.checked;
    try {
      e.target.checked = await tauri.core.invoke("set_autostart", { enabled: wanted });
    } catch (err) {
      e.target.checked = !wanted;
      setUpdateText(String(err), true);
    }
  }

  async function onUpdateButton() {
    const btn = $("setUpdateBtn");
    btn.disabled = true;
    try {
      if (!update_) {
        setUpdateText("Checking…");
        update_ = await tauri.core.invoke("check_update");
        if (update_) {
          setUpdateText(`Version ${update_.version} is ready (you have ${version}).`);
          btn.textContent = `Install version ${update_.version}`;
        } else {
          setUpdateText(`You have the newest version (${version}).`);
        }
      } else {
        setUpdateText("Downloading… The app restarts when it's done.");
        await tauri.core.invoke("install_update");
      }
    } catch (err) {
      setUpdateText(String(err), true);
    }
    btn.disabled = false;
  }

  if (tauri) {
    tauri.event.listen("update-progress", ({ payload }) => {
      const mb = n => (n / 1048576).toFixed(1);
      setUpdateText(payload.total
        ? `Downloading… ${mb(payload.done)} of ${mb(payload.total)} MB`
        : `Downloading… ${mb(payload.done)} MB`);
    });
  }

  function build() {
    // Background layer, behind everything.
    const layer = el("div", { id: "lookBg", "aria-hidden": "true" }, el("div", { className: "img" }), el("div", { className: "dim" }));
    document.body.prepend(layer);

    dlg = el("dialog", { id: "settingsDialog", className: "settings-dlg" });
    dlg.innerHTML = DIALOG_HTML;
    document.body.append(dlg);
    buildChoices();

    dlg.querySelectorAll('[data-set="close"]').forEach(b => b.addEventListener("click", () => dlg.close()));
    closeOnBackdropClick(dlg);
    $("setPicBtn").addEventListener("click", () => $("setPicFile").click());
    $("setPicFile").addEventListener("change", e => { usePicture(e.target.files[0]); e.target.value = ""; });
    $("setDim").addEventListener("input", e => update({ dim: parseFloat(e.target.value) }));
    $("setBlur").addEventListener("input", e => update({ blur: parseFloat(e.target.value) }));
    $("setRadius").addEventListener("input", e => update({ radius: parseFloat(e.target.value) }));
    $("setCompact").addEventListener("change", e => update({ compact: e.target.checked }));
    $("setAutostart").addEventListener("change", onAutostart);
    $("setUpdateBtn").addEventListener("click", onUpdateButton);
    $("setChannel").querySelectorAll("button").forEach(b => b.addEventListener("click", () => onChannel(b.dataset.channel)));
    $("setKeySave").addEventListener("click", onSaveKey);
    $("setKey").addEventListener("keydown", e => { if (e.key === "Enter") onSaveKey(); });
    $("setDataFolder").addEventListener("click", () => tauri && tauri.core.invoke("open_data_folder").catch(() => { }));
    $("setAuto").querySelectorAll("button").forEach(b => b.addEventListener("click", () => setAuto(b.dataset.min)));
    $("setAfterPlay").addEventListener("change", e => { try { localStorage.setItem(AFTER_KEY, e.target.checked ? "on" : "off"); } catch { } });
    $("setSpoiler").addEventListener("change", e => {
      try { localStorage.setItem(SPOILER_KEY, e.target.checked ? "on" : "off"); } catch { }
      document.dispatchEvent(new Event("spoiler-shield")); // app.js draws the lists again
    });
    $("setBackup").addEventListener("click", onBackup);
    $("setRestore").addEventListener("click", () => $("setRestoreFile").click());
    $("setRestoreFile").addEventListener("change", e => { onRestoreFile(e.target.files[0]); e.target.value = ""; });
    $("setDataLegal").addEventListener("click", () => { dlg.close(); if (window.Legal) window.Legal.open("privacy"); });
    $("setKeyPage").addEventListener("click", () => tauri && tauri.core.invoke("open_key_page").catch(() => { }));
    $("setReset").addEventListener("click", () => {
      try { localStorage.removeItem(IMG_KEY); } catch { }
      picture = "";
      bgMessage = { text: "", error: false };
      look = { ...DEFAULTS, gameArt: look.gameArt };
      update({});
    });

    // Buttons that open the window: top bar, profile menu, setup screen.
    for (const id of ["btnSettings", "btnSettingsSetup"]) {
      const b = $(id);
      if (b) { b.innerHTML = GEAR; b.addEventListener("click", open); }
    }
    const menuItem = $("btnSettingsMenu");
    if (menuItem) menuItem.addEventListener("click", open);

    apply();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
  else build();

  /** Close a <dialog> when clicking outside it, but not after dragging (selecting text,
   *  moving a slider) from inside and letting go outside. Also used by app.js. */
  function closeOnBackdropClick(dialog) {
    let downOnBackdrop = false;
    dialog.addEventListener("mousedown", e => { downOnBackdrop = e.target === dialog; });
    dialog.addEventListener("click", e => { if (downOnBackdrop && e.target === dialog) dialog.close(); });
  }
  window.closeOnBackdropClick = closeOnBackdropClick;

  // ---------- Used by app.js ----------
  window.Look = {
    /** Called by app.js with the dashboard data: remembers the most played game's picture.
     *  Called with null after sign out, to forget the old account's picture. */
    onData(d) {
      if (!d || !Array.isArray(d.games) || !d.games.length) {
        if (look.gameArt) update({ gameArt: "" });
        return;
      }
      const top = d.games.reduce((a, b) => ((b.minutes || 0) > (a.minutes || 0) ? b : a));
      const art = top.img || `https://cdn.akamai.steamstatic.com/steam/apps/${top.id}/header.jpg`;
      if (art !== look.gameArt) update({ gameArt: art });
    },
    open,
  };
})();
