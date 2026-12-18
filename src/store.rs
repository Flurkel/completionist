//! The data we keep on disk. The app uses the user's app data folder
//! (under %APPDATA%); the command-line tool uses `data/`.
//! - `settings.json`: Steam account + settings. The app keeps the API key in Windows'
//!   Credential Manager (`use_key_vault`); the command-line tool keeps it here.
//! - `library.json`: your games and achievements (a copy of what Steam told us)
//! - `game_lengths.json`: how many hours each game takes to 100% (you fill this in)
//! - `choices.json`: what you decide (hidden games, goals, notes, pins, DLC you own …)
//! - `play_log.json`: how long you played per refresh, for the Plan's "planned vs played"
//! - `errors.log`: the newest error messages, for bug reports (never sent by itself)

use crate::win;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Call once at startup to choose where data is saved. Default: `data/`.
pub fn set_data_dir(dir: PathBuf) {
    let _ = DATA_DIR.set(dir);
}

/// True once `set_data_dir` was called (the app); the crash hook only logs after that.
pub fn has_data_dir() -> bool {
    DATA_DIR.get().is_some()
}

/// The folder with all data files.
pub fn data_dir() -> PathBuf {
    DATA_DIR.get().cloned().unwrap_or_else(|| PathBuf::from("data"))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Library {
    pub steam_id: String,
    /// When we last talked to Steam (unix seconds).
    pub synced_at: u64,
    /// Steam display name and avatar picture URL.
    #[serde(default)]
    pub persona: String,
    #[serde(default)]
    pub avatar: String,
    /// Two-letter country (for store prices). "" = unknown.
    #[serde(default)]
    pub country: String,
    pub games: Vec<Game>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Game {
    pub appid: u32,
    pub name: String,
    pub playtime_minutes: u64,
    /// Unix seconds, 0 = never.
    pub last_played: u64,
    /// `None` = not loaded yet (or loading failed).
    /// `Some(empty list)` = this game has no achievements.
    pub achievements: Option<Vec<Achievement>>,
    /// True when the last sync could not load this game, so it is tried again next time.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stale: bool,
    /// The game's header picture URL ("" = not known yet).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub image: String,
    /// True when the global achievement % (rarity) was loaded for this game.
    /// Older data only had it for unfinished games, so the next sync loads the rest.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rarity_loaded: bool,
    /// True when the achievement icons (and hidden descriptions) were loaded.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub schema_loaded: bool,
    /// Steam's Achievement Sets of this game (base game and DLC), without the base game.
    /// Empty = one list, like before Steam had sets.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sets: Vec<AchievementSet>,
    /// Which `INFO_VERSION` of Steam's achievement info we have: older data is loaded again once.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub info_version: u8,
    /// When we last asked Steam for this game's list of achievements (unix seconds), to notice
    /// new ones.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub checked_at: u64,
    /// The last time Steam added achievements to this game (after we had its list).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added: Option<Added>,
    /// The user hid this game (from choices.json; not saved in library.json).
    #[serde(skip)]
    pub hidden: bool,
}

/// 1 = the library knows Steam's Achievement Sets and which achievements are hidden
/// (0.5.0-beta.9). Games with older info get it at the next refresh.
pub const INFO_VERSION: u8 = 1;

/// One of Steam's Achievement Sets (since November 2026): a game can split its achievements
/// into the base game (id 0, not listed) and sets for DLC. Like on Steam, a DLC set only counts
/// for 100% when you own that DLC.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct AchievementSet {
    pub id: u32,
    pub name: String,
    /// The app id of the DLC it needs (0 = no DLC needed: it counts for everyone).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub dlc: u32,
}

/// Steam added achievements to a game: how many, and when the app noticed (unix seconds).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Added {
    pub count: u32,
    pub at: u64,
}

fn is_zero<T: Default + PartialEq>(value: &T) -> bool {
    *value == T::default()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Achievement {
    pub api_name: String,
    pub name: String,
    pub description: String,
    pub unlocked: bool,
    /// Unix seconds, 0 = not unlocked.
    pub unlock_time: u64,
    /// How many percent of all players have this achievement. `None` = unknown.
    pub global_percent: Option<f64>,
    /// Icon picture URLs (color = unlocked, gray = locked). "" = unknown.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub icon: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub icon_gray: String,
    /// Steam keeps this one secret until you get it (often a story spoiler).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    /// Its Achievement Set (see `AchievementSet`): 0 = the base game.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub set: u32,
    /// The user marked this as impossible to get (from choices.json; not saved here).
    #[serde(skip)]
    pub impossible: bool,
    /// Part of the set of a DLC you don't own (from the sets and choices; not saved here).
    #[serde(skip)]
    pub dlc_locked: bool,
}

impl Achievement {
    /// Does this achievement count for completion? Not the ones marked impossible, and not
    /// the ones of a DLC you don't own (like Steam does), unless you got it anyway.
    pub fn counts(&self) -> bool {
        self.unlocked || !(self.impossible || self.dlc_locked)
    }
}

impl Game {
    pub fn achievement_list(&self) -> &[Achievement] {
        self.achievements.as_deref().unwrap_or(&[])
    }

    /// The achievements that count for 100% (without the ones marked impossible).
    pub fn counted(&self) -> impl Iterator<Item = &Achievement> {
        self.achievement_list().iter().filter(|a| a.counts())
    }

    pub fn has_achievements(&self) -> bool {
        self.counted().next().is_some()
    }

    pub fn total(&self) -> usize {
        self.counted().count()
    }

    pub fn unlocked(&self) -> usize {
        self.counted().filter(|a| a.unlocked).count()
    }

    pub fn remaining(&self) -> usize {
        self.total() - self.unlocked()
    }

    /// 0.0 to 1.0. Games without achievements give 0.0.
    pub fn completion(&self) -> f64 {
        if self.has_achievements() {
            self.unlocked() as f64 / self.total() as f64
        } else {
            0.0
        }
    }

    pub fn is_perfect(&self) -> bool {
        self.has_achievements() && self.remaining() == 0
    }

    /// Global unlock % of the rarest achievement in the game.
    pub fn rarest(&self) -> Option<f64> {
        self.counted().filter_map(|a| a.global_percent).min_by(|a, b| a.total_cmp(b))
    }

    /// Global unlock % of the rarest achievement you still need.
    pub fn rarest_left(&self) -> Option<f64> {
        self.counted()
            .filter(|a| !a.unlocked)
            .filter_map(|a| a.global_percent)
            .min_by(|a, b| a.total_cmp(b))
    }

    /// When you got the last achievement you needed (unix seconds), if the game is 100%.
    pub fn perfect_since(&self) -> Option<u64> {
        if !self.is_perfect() {
            return None;
        }
        self.counted().map(|a| a.unlock_time).max()
    }
}

/// Finds games by Steam app id, exact name, or part of the name (not case sensitive).
pub fn find_games<'a>(library: &'a Library, query: &str) -> Vec<&'a Game> {
    let query = query.trim();
    if let Ok(appid) = query.parse::<u32>()
        && let Some(game) = library.games.iter().find(|g| g.appid == appid) {
            return vec![game];
        }
    let lower = query.to_lowercase();
    if let Some(game) = library.games.iter().find(|g| g.name.to_lowercase() == lower) {
        return vec![game];
    }
    let mut found: Vec<&Game> = library
        .games
        .iter()
        .filter(|g| g.name.to_lowercase().contains(&lower))
        .collect();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

fn data_file(name: &str) -> PathBuf {
    data_dir().join(name)
}

/// Reads a data file; gives the default value when it doesn't exist yet.
pub fn read_data<T: for<'de> Deserialize<'de> + Default>(name: &str) -> Result<T, String> {
    Ok(read_json(name)?.unwrap_or_default())
}

pub fn write_data<T: Serialize>(name: &str, value: &T) -> Result<(), String> {
    write_json(name, value)
}

pub fn remove_data(name: &str) -> Result<(), String> {
    remove_file(name)
}

fn read_json<T: for<'de> Deserialize<'de>>(name: &str) -> Result<Option<T>, String> {
    let path = data_file(name);
    if !path.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(&path)
        .map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    // Some Windows editors put an invisible "BOM" mark at the start of the file. Skip it.
    let value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("{} is broken ({e}). Fix it or delete it.", path.display()))?;
    Ok(Some(value))
}

fn write_json<T: Serialize>(name: &str, value: &T) -> Result<(), String> {
    fs::create_dir_all(data_dir()).map_err(|e| format!("Could not create the data folder: {e}"))?;
    write_json_file(&data_file(name), value)
}

/// One file save at a time. The window can ask for two things at once (like friends.json from
/// the Friends tab and from a game window): both would write the same temporary file, and the
/// saved file could end up as a broken mix of the two.
static WRITING: Mutex<()> = Mutex::new(());

fn write_json_file<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let _one_at_a_time = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    // Write to a temporary file first, so a crash never leaves a half-written file.
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(())
}

/// Loads the library, with your choices (hidden games, impossible achievements) applied.
pub fn load_library() -> Result<Option<Library>, String> {
    let mut library: Option<Library> = read_json("library.json")?;
    if let Some(lib) = library.as_mut() {
        apply_choices(lib, &load_choices()?);
    }
    Ok(library)
}

/// Marks hidden games, impossible achievements and the achievements of DLC you don't own, so
/// all counting skips them.
pub fn apply_choices(library: &mut Library, choices: &Choices) {
    for game in &mut library.games {
        game.hidden = choices.hidden.contains(&game.appid);
        let impossible = choices.impossible.get(&game.appid);
        let locked = locked_sets(game, &choices.dlc_owned);
        if let Some(list) = game.achievements.as_mut() {
            for a in list {
                a.impossible = impossible.is_some_and(|set| set.contains(&a.api_name));
                a.dlc_locked = locked.contains(&a.set);
            }
        }
    }
}

/// The DLC sets of a game that don't count: you didn't say you own the DLC, and you have none
/// of its achievements (Steam doesn't tell apps which DLC you own).
pub fn locked_sets(game: &Game, dlc_owned: &BTreeSet<u32>) -> BTreeSet<u32> {
    let mine: BTreeSet<u32> = game.achievement_list().iter().filter(|a| a.unlocked).map(|a| a.set).collect();
    game.sets
        .iter()
        .filter(|s| s.dlc != 0 && !dlc_owned.contains(&s.dlc) && !mine.contains(&s.id))
        .map(|s| s.id)
        .collect()
}

/// Notes are at most this long (letters).
pub const NOTE_MAX: usize = 500;
/// At most this many achievements in "Working on".
pub const PIN_MAX: usize = 20;

/// The key of a note or a pin: "<appid>" for a game, "<appid>/<api name>" for an achievement.
pub fn note_key(appid: u32, api_name: Option<&str>) -> String {
    match api_name {
        Some(name) if !name.is_empty() => format!("{appid}/{name}"),
        _ => appid.to_string(),
    }
}

/// Is this pin (a `note_key` with an achievement) still to do: the achievement is in your
/// library and you don't have it yet?
pub fn pin_open(library: &Library, key: &str) -> bool {
    let Some((appid, api)) = key.split_once('/') else { return false };
    let Ok(appid) = appid.parse::<u32>() else { return false };
    library
        .games
        .iter()
        .find(|g| g.appid == appid)
        .is_some_and(|g| g.achievement_list().iter().any(|a| a.api_name == api && !a.unlocked))
}

/// Things the user decides: hidden games, impossible achievements, goals, notes and pins.
/// Kept on sign out, like game lengths.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Choices {
    #[serde(default)]
    pub hidden: BTreeSet<u32>,
    /// Per game: the api names of achievements marked as impossible.
    #[serde(default)]
    pub impossible: BTreeMap<u32, BTreeSet<String>>,
    #[serde(default)]
    pub goals: Vec<Goal>,
    /// Plan tab: games to play before the others ("Play first").
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub plan_first: BTreeSet<u32>,
    /// Plan tab: games left out of the plan for now ("Not now").
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub plan_skip: BTreeSet<u32>,
    /// DLC (app ids) you said you own: their Achievement Sets count for 100%.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub dlc_owned: BTreeSet<u32>,
    /// Your own notes, by `note_key`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub notes: BTreeMap<String, String>,
    /// Achievements you are working on (`note_key`s), in the order you pinned them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pinned: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Goal {
    pub id: u64,
    pub created: u64,
    #[serde(flatten)]
    pub kind: GoalKind,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum GoalKind {
    /// Get 100% in one game. Optional reward: a game to buy when you're done.
    FinishGame { appid: u32, reward: Option<Reward> },
    /// Get 100% in this many games in the current week/month/year.
    PerfectGames { count: u32, period: Period },
    /// Unlock this many achievements in the current week/month/year.
    Achievements { count: u32, period: Period },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Reward {
    pub appid: u32,
    pub name: String,
    #[serde(default)]
    pub image: String,
    #[serde(default)]
    pub price: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Period {
    Week,
    Month,
    Year,
}

pub fn load_choices() -> Result<Choices, String> {
    Ok(read_json("choices.json")?.unwrap_or_default())
}

pub fn save_choices(choices: &Choices) -> Result<(), String> {
    write_json("choices.json", choices)
}

/// Like `load_library`, but gives a helpful error when there is no data yet.
pub fn require_library() -> Result<Library, String> {
    load_library()?.ok_or_else(|| {
        "No data yet. Run `cargo run --bin cli -- sync` first to download your games from Steam.".to_string()
    })
}

pub fn save_library(library: &Library) -> Result<(), String> {
    write_json("library.json", library)
}

fn remove_file(name: &str) -> Result<(), String> {
    let path = data_file(name);
    match fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("Could not delete {}: {e}", path.display()))
        }
        _ => Ok(()),
    }
}

pub fn delete_library() -> Result<(), String> {
    remove_file("library.json")
}

/// The app's settings. Saved only on this computer, in this user's app data folder.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Settings {
    /// SteamID64 (from "Sign in with Steam") or a profile link / custom name.
    #[serde(default)]
    pub profile: String,
    /// Your own Steam API key: the app needs it to read your games (secret: never shown).
    #[serde(default)]
    pub api_key: String,
    /// How much time the user has to play (Plan tab).
    #[serde(default)]
    pub play_time: PlayTime,
    /// Which versions to update to: "" (normal versions) or "beta" (test versions too).
    /// Anyone can choose beta in Settings → App.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub channel: String,
    /// Which version of the terms + privacy text this user accepted (empty = none yet).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub terms_accepted: String,
}

impl Settings {
    pub fn wants_beta(&self) -> bool {
        self.channel == "beta"
    }
}

/// The version of the terms + privacy text (ui/legal.js). Raise it when they change a lot:
/// then everyone is asked to accept again. "3" = the app has no server anymore (0.5.0-beta.6).
pub const TERMS_VERSION: &str = "3";

/// Versions 0.4.0 to 0.5.0-beta.5 could use a Completionist server. This app has none: forget
/// what is left of it on this computer (the server sign-in in settings.json, the shared game
/// times and the old tester list). Safe to run at every start.
pub fn forget_old_server_data() -> Result<(), String> {
    let raw = fs::read_to_string(data_file("settings.json")).unwrap_or_default();
    if raw.contains("\"server_token\"") || raw.contains("\"server_role\"") {
        // Settings has no such fields anymore, so loading and saving drops them.
        save_settings(&load_settings()?)?;
    }
    remove_file("community_lengths.json")?;
    remove_file("testers_cache.json")
}

/// Hours per day the user has to play, on a weekday and on a weekend day (Plan tab).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct PlayTime {
    pub weekday: f64,
    pub weekend: f64,
}

impl Default for PlayTime {
    fn default() -> Self {
        PlayTime { weekday: 2.0, weekend: 4.0 }
    }
}

impl PlayTime {
    /// At most 24 hours a day, at least nothing.
    pub fn is_valid(&self) -> bool {
        [self.weekday, self.weekend].iter().all(|h| h.is_finite() && (0.0..=24.0).contains(h))
    }
}

/// The name of the Steam key in Windows' Credential Manager.
const KEY_VAULT_NAME: &str = "Completionist/steam-api-key";
static KEY_VAULT: OnceLock<bool> = OnceLock::new();

/// The app (not the command-line tool) keeps the Steam key in Windows' Credential Manager
/// instead of settings.json. Call once at startup.
pub fn use_key_vault() {
    let _ = KEY_VAULT.set(true);
}

fn key_vault_on() -> bool {
    cfg!(windows) && KEY_VAULT.get().copied().unwrap_or(false)
}

pub fn load_settings() -> Result<Settings, String> {
    let mut settings: Settings = read_json("settings.json")?.unwrap_or_default();
    if key_vault_on() {
        if settings.api_key.is_empty() {
            settings.api_key = win::vault::read(KEY_VAULT_NAME).unwrap_or_default();
        } else if win::vault::write(KEY_VAULT_NAME, &settings.api_key).is_ok() {
            // A key from an older version, still in the plain file: it is in the safe now.
            let key = std::mem::take(&mut settings.api_key);
            write_json("settings.json", &settings)?;
            settings.api_key = key;
        }
    }
    Ok(settings)
}

pub fn save_settings(settings: &Settings) -> Result<(), String> {
    if key_vault_on() {
        let mut plain = settings.clone();
        if settings.api_key.is_empty() {
            win::vault::delete(KEY_VAULT_NAME);
        } else if win::vault::write(KEY_VAULT_NAME, &settings.api_key).is_ok() {
            plain.api_key.clear();
        }
        return write_json("settings.json", &plain);
    }
    write_json("settings.json", settings)
}

pub fn delete_settings() -> Result<(), String> {
    if key_vault_on() {
        win::vault::delete(KEY_VAULT_NAME);
    }
    remove_file("settings.json")
}

// ---------- Error log (errors.log): only on this computer ----------
// There are no automatic error reports: players can add this log to a bug report themselves.

const LOG_FILE: &str = "errors.log";
const LOG_MAX_BYTES: usize = 64 * 1024;

/// Removes what could say who you are: Steam keys, SteamIDs and the Windows user name.
pub fn scrub(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.len() == 32 && run.chars().all(|c| c.is_ascii_hexdigit()) {
            out.push_str("[key]");
        } else if run.len() == 17 && run.starts_with("7656119") && run.chars().all(|c| c.is_ascii_digit()) {
            out.push_str("[SteamID]");
        } else {
            out.push_str(run);
        }
        run.clear();
    };
    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            run.push(c);
        } else {
            flush(&mut run, &mut out);
            out.push(c);
        }
    }
    flush(&mut run, &mut out);
    if let Ok(user) = std::env::var("USERNAME")
        && user.len() > 1
    {
        out = out.replace(&format!("\\{user}\\"), "\\[user]\\").replace(&format!("/{user}/"), "/[user]/");
    }
    out
}

/// Adds one line (time + message) to the error log. Old lines go when it gets big.
pub fn log_error(message: &str, now: u64) -> Result<(), String> {
    fs::create_dir_all(data_dir()).map_err(|e| e.to_string())?;
    append_log(&data_file(LOG_FILE), message, now)
}

/// One log line at a time (two at once could lose one). The crash hook logs too, so this never
/// waits forever: if the log is busy for half a second, the line is skipped.
static LOGGING: Mutex<()> = Mutex::new(());

fn append_log(path: &Path, message: &str, now: u64) -> Result<(), String> {
    let line: String = scrub(message).replace(['\r', '\n'], " ").chars().take(600).collect();
    if line.trim().is_empty() {
        return Ok(());
    }
    let mut guard = None;
    for _ in 0..50 {
        match LOGGING.try_lock() {
            Ok(g) => guard = Some(g),
            Err(std::sync::TryLockError::Poisoned(e)) => guard = Some(e.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => {
                std::thread::sleep(std::time::Duration::from_millis(10));
                continue;
            }
        }
        break;
    }
    let Some(_one_at_a_time) = guard else { return Ok(()) };
    let mut text = fs::read_to_string(path).unwrap_or_default();
    if text.len() > LOG_MAX_BYTES {
        // Keep the newest half, from the start of a line. Look for the line break in the bytes:
        // cutting the text in the middle of a letter like "→" or "é" would crash the app.
        let cut = text.len() - LOG_MAX_BYTES / 2;
        let from = text.as_bytes()[cut..].iter().position(|&b| b == b'\n').map_or(text.len(), |i| cut + i + 1);
        text = text[from..].to_string();
    }
    let (y, m, d) = crate::text::civil_from_days((now / 86_400) as i64);
    let secs = now % 86_400;
    text.push_str(&format!("{y:04}-{m:02}-{d:02} {:02}:{:02} UTC  {line}\n", secs / 3600, secs % 3600 / 60));
    fs::write(path, text).map_err(|e| e.to_string())
}

/// The newest lines of the error log (oldest first).
pub fn error_log(lines: usize) -> Vec<String> {
    let text = fs::read_to_string(data_file(LOG_FILE)).unwrap_or_default();
    let all: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    all[all.len().saturating_sub(lines)..].iter().map(|l| l.to_string()).collect()
}

// ---------- Backup: your own choices in one file (no Steam key, no Steam data) ----------

/// Everything the player made themselves: goals, hidden games, impossible achievements, plan
/// choices, game times, hours per day, the update channel and the look of the app.
#[derive(Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    /// Always "Completionist backup": so we never load a random file.
    pub kind: String,
    pub made: u64,
    #[serde(default)]
    pub app_version: String,
    #[serde(default)]
    pub choices: Choices,
    #[serde(default)]
    pub lengths: Lengths,
    #[serde(default)]
    pub play_time: PlayTime,
    #[serde(default)]
    pub channel: String,
    /// The window's look settings (themes, colors), as the window saved them.
    #[serde(default)]
    pub look: serde_json::Value,
}

pub const BACKUP_KIND: &str = "Completionist backup";

pub fn make_backup(look: serde_json::Value, app_version: &str, now: u64) -> Result<Backup, String> {
    let settings = load_settings()?;
    Ok(Backup {
        kind: BACKUP_KIND.into(),
        made: now,
        app_version: app_version.into(),
        choices: load_choices()?,
        lengths: load_lengths()?,
        play_time: settings.play_time,
        channel: settings.channel,
        look,
    })
}

/// Reads a backup file's text (refuses anything else).
pub fn read_backup(text: &str) -> Result<Backup, String> {
    let mut backup: Backup = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|_| "This is not a Completionist backup file.".to_string())?;
    if backup.kind != BACKUP_KIND {
        return Err("This is not a Completionist backup file.".into());
    }
    if !backup.play_time.is_valid() || backup.lengths.values().any(|l| !l.hours.is_finite() || l.hours < 0.0) {
        return Err("This backup file is broken.".into());
    }
    // A file changed by hand: keep notes and pins within what the app allows.
    for note in backup.choices.notes.values_mut() {
        if note.chars().count() > NOTE_MAX {
            *note = note.chars().take(NOTE_MAX).collect();
        }
    }
    backup.choices.notes.retain(|_, note| !note.trim().is_empty());
    backup.choices.pinned.truncate(PIN_MAX);
    Ok(backup)
}

/// Puts a backup's choices, game times and settings back (replacing what is there now).
pub fn restore_backup(backup: &Backup) -> Result<(), String> {
    save_choices(&backup.choices)?;
    save_lengths(&backup.lengths)?;
    let mut settings = load_settings()?;
    settings.play_time = backup.play_time;
    settings.channel = if backup.channel == "beta" { backup.channel.clone() } else { String::new() };
    save_settings(&settings)
}

/// How long a game takes to 100%, as the player typed it in.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct LengthEntry {
    /// Only here to make the file easy to read; the app id is the real key.
    pub name: String,
    /// Hours to get 100% of the achievements.
    pub hours: f64,
}

/// Game lengths, by Steam app id.
pub type Lengths = BTreeMap<u32, LengthEntry>;

pub fn load_lengths() -> Result<Lengths, String> {
    Ok(read_json("game_lengths.json")?.unwrap_or_default())
}

pub fn save_lengths(lengths: &Lengths) -> Result<(), String> {
    write_json("game_lengths.json", lengths)
}

// ---------- Play log (play_log.json): how long you played, for the Plan ----------

/// Minutes played in one game since the refresh before, from Steam's playtime. `t` = when
/// Steam says you last played it, `from` = the refresh before (unix seconds; 0 = unknown).
/// The window turns that into days: when `from` is long ago, the minutes are spread over
/// the days in between.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct PlayEntry {
    pub t: u64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub from: u64,
    pub appid: u32,
    pub minutes: u64,
}

/// What you played, per refresh. `since` = since when the app keeps this log (days before it
/// are unknown, not "0 hours").
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct PlayLog {
    #[serde(default)]
    pub since: u64,
    #[serde(default)]
    pub entries: Vec<PlayEntry>,
}

const PLAY_LOG: &str = "play_log.json";
/// Entries older than this are dropped.
const PLAY_LOG_KEEP: u64 = 400 * 86_400;

/// The play log, oldest first. A broken file counts as empty: it is only a log.
pub fn load_play_log() -> PlayLog {
    read_json(PLAY_LOG).ok().flatten().unwrap_or_default()
}

/// Adds what was played since the last refresh. `start`: when the log starts if there is
/// none yet (the refresh before, so the first entries are not "before the log").
pub fn add_play(new: &[PlayEntry], start: u64, now: u64) -> Result<(), String> {
    let old = load_play_log();
    let merged = merge_play(old.clone(), new, start, now);
    if merged == old {
        return Ok(());
    }
    write_json(PLAY_LOG, &merged)
}

fn merge_play(mut log: PlayLog, new: &[PlayEntry], start: u64, now: u64) -> PlayLog {
    if log.since == 0 || log.since > now {
        log.since = if start > 0 && start <= now { start } else { now };
    }
    log.entries.retain(|e| e.t + PLAY_LOG_KEEP >= now);
    log.entries.extend_from_slice(new);
    log.entries.sort_by_key(|e| e.t);
    log.since = log.since.max(now.saturating_sub(PLAY_LOG_KEEP));
    log
}

pub fn delete_play_log() -> Result<(), String> {
    remove_file(PLAY_LOG)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terms_start_unaccepted() {
        // settings.json from before the terms existed: not accepted yet, so the app asks once.
        let s: Settings = serde_json::from_str(r#"{"profile":"76561198000000000","api_key":"","weekday_max":8.0}"#).unwrap();
        assert_ne!(s.terms_accepted, TERMS_VERSION);
        assert!(!serde_json::to_string(&s).unwrap().contains("terms_accepted"));
        let s = Settings { terms_accepted: TERMS_VERSION.into(), ..s };
        let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(back.terms_accepted, TERMS_VERSION);
    }

    #[test]
    fn old_server_sign_in_is_dropped() {
        // settings.json from a version with the server: the sign-in and role are not kept.
        let s: Settings = serde_json::from_str(
            r#"{"profile":"76561198000000000","api_key":"","server_token":"eyJa.b.c","server_role":"tester","channel":"beta","terms_accepted":"2"}"#,
        )
        .unwrap();
        let text = serde_json::to_string(&s).unwrap();
        assert!(!text.contains("server_token") && !text.contains("eyJ") && !text.contains("server_role"));
        assert!(s.wants_beta());
        assert_ne!(s.terms_accepted, TERMS_VERSION, "the new privacy text is shown once");
    }

    #[test]
    fn scrub_hides_keys_and_ids() {
        let text = scrub("key=0123456789ABCDEF0123456789abcdef&steamid=76561198000000001 at 12345678");
        assert_eq!(text, "key=[key]&steamid=[SteamID] at 12345678");
    }

    #[test]
    fn backups_are_checked() {
        assert!(read_backup("{\"hello\": 1}").is_err());
        assert!(read_backup("not json").is_err());
        let ok = format!(
            r#"{{"kind":"{BACKUP_KIND}","made":1,"choices":{{"hidden":[10]}},"lengths":{{"10":{{"name":"A","hours":4.5}}}},"playTime":{{"weekday":1.0,"weekend":2.0}},"channel":"beta","look":{{"theme":"light"}}}}"#
        );
        let b = read_backup(&ok).unwrap();
        assert!(b.choices.hidden.contains(&10));
        assert_eq!(b.lengths[&10].hours, 4.5);
        assert_eq!(b.look["theme"], "light");
        let bad = ok.replace("\"weekday\":1.0", "\"weekday\":99.0");
        assert!(read_backup(&bad).is_err(), "more than 24 hours a day");

        // Notes and pins come back, within the app's limits.
        let long = "é".repeat(NOTE_MAX + 50);
        let pins: Vec<String> = (0..PIN_MAX + 5).map(|i| format!("\"10/a{i}\"")).collect();
        let with_notes = ok.replace(
            "\"hidden\":[10]",
            &format!("\"hidden\":[10],\"notes\":{{\"10\":\"{long}\",\"10/x\":\"  \",\"10/y\":\"Needs 2 players\"}},\"pinned\":[{}],\"dlc_owned\":[7]", pins.join(",")),
        );
        let b = read_backup(&with_notes).unwrap();
        assert!(b.choices.dlc_owned.contains(&7));
        assert_eq!(b.choices.notes["10"].chars().count(), NOTE_MAX, "cut at the limit, by letters, not bytes");
        assert!(!b.choices.notes.contains_key("10/x"), "an empty note is no note");
        assert_eq!(b.choices.notes["10/y"], "Needs 2 players");
        assert_eq!(b.choices.pinned.len(), PIN_MAX);
    }

    fn ach(name: &str, set: u32, unlocked: bool) -> Achievement {
        Achievement {
            api_name: name.into(),
            name: name.into(),
            description: String::new(),
            unlocked,
            unlock_time: 0,
            global_percent: Some(50.0),
            icon: String::new(),
            icon_gray: String::new(),
            hidden: false,
            set,
            impossible: false,
            dlc_locked: false,
        }
    }

    fn game_with_sets(list: Vec<Achievement>) -> Game {
        Game {
            appid: 7,
            name: "Seven".into(),
            playtime_minutes: 0,
            last_played: 0,
            achievements: Some(list),
            stale: false,
            image: String::new(),
            rarity_loaded: true,
            schema_loaded: true,
            sets: vec![
                AchievementSet { id: 1, name: "Pack A".into(), dlc: 100 },
                AchievementSet { id: 2, name: "Pack B".into(), dlc: 200 },
                AchievementSet { id: 3, name: "Season".into(), dlc: 0 },
            ],
            info_version: INFO_VERSION,
            checked_at: 0,
            added: None,
            hidden: false,
        }
    }

    #[test]
    fn dlc_you_dont_own_does_not_count() {
        let library_with = |choices: &Choices| {
            let mut lib = Library {
                steam_id: String::new(),
                synced_at: 0,
                persona: String::new(),
                avatar: String::new(),
                country: String::new(),
                games: vec![game_with_sets(vec![
                    ach("base1", 0, true),
                    ach("base2", 0, true),
                    ach("a1", 1, false), // Pack A: nothing unlocked, not owned
                    ach("b1", 2, true),  // Pack B: one unlocked, so it's yours
                    ach("b2", 2, false),
                    ach("s1", 3, false), // a set without a DLC counts for everyone
                ])],
            };
            apply_choices(&mut lib, choices);
            lib
        };
        let lib = library_with(&Choices::default());
        let g = &lib.games[0];
        assert_eq!(locked_sets(g, &BTreeSet::new()), BTreeSet::from([1]));
        assert_eq!((g.unlocked(), g.total()), (3, 5), "Pack A is left out");
        // You say you own Pack A: it counts.
        let owned = Choices { dlc_owned: BTreeSet::from([100]), ..Default::default() };
        let lib = library_with(&owned);
        assert_eq!((lib.games[0].unlocked(), lib.games[0].total()), (3, 6));
        // Base game done and no DLC owned: 100%, like Steam.
        let mut done = game_with_sets(vec![ach("base1", 0, true), ach("a1", 1, false), ach("b1", 2, false)]);
        let locked = locked_sets(&done, &BTreeSet::new());
        for a in done.achievements.as_mut().unwrap() {
            a.dlc_locked = locked.contains(&a.set);
        }
        assert!(done.is_perfect());
    }

    #[test]
    fn pins_end_when_you_get_the_achievement() {
        let lib = Library {
            steam_id: String::new(),
            synced_at: 0,
            persona: String::new(),
            avatar: String::new(),
            country: String::new(),
            games: vec![game_with_sets(vec![ach("got", 0, true), ach("todo", 0, false)])],
        };
        assert!(pin_open(&lib, "7/todo"));
        assert!(!pin_open(&lib, "7/got"), "already unlocked");
        assert!(!pin_open(&lib, "7/gone"), "not in the game anymore");
        assert!(!pin_open(&lib, "8/todo"), "not in the library");
        assert!(!pin_open(&lib, "7"), "a game, not an achievement");
    }

    #[test]
    fn old_files_load_without_the_new_fields() {
        let g: Game = serde_json::from_str(
            r#"{"appid":1,"name":"A","playtime_minutes":5,"last_played":0,"achievements":[{"api_name":"x","name":"X","description":"","unlocked":true,"unlock_time":1,"global_percent":2.5}]}"#,
        )
        .unwrap();
        assert_eq!(g.info_version, 0, "loaded again once");
        assert!(g.sets.is_empty() && g.added.is_none());
        let a = &g.achievement_list()[0];
        assert!(!a.hidden && a.set == 0);
        // Nothing new is written for plain games.
        let text = serde_json::to_string(&g).unwrap();
        assert!(!text.contains("sets") && !text.contains("\"set\"") && !text.contains("hidden") && !text.contains("added"));
        let c: Choices = serde_json::from_str(r#"{"hidden":[1]}"#).unwrap();
        assert!(c.notes.is_empty() && c.pinned.is_empty() && c.dlc_owned.is_empty());
        assert_eq!(note_key(5, None), "5");
        assert_eq!(note_key(5, Some("ACH_1")), "5/ACH_1");
        assert_eq!(note_key(5, Some("")), "5");
    }

    #[test]
    fn play_log_keeps_400_days() {
        let day = 86_400;
        let now = 1000 * day;
        let entry = |t, appid| PlayEntry { t, from: 0, appid, minutes: 30 };
        let old = PlayLog { since: now - 600 * day, entries: vec![entry(now - 500 * day, 1), entry(now - 10 * day, 2)] };
        let merged = merge_play(old, &[entry(now - day, 3)], now - 2 * day, now);
        assert_eq!(merged.entries.iter().map(|e| e.appid).collect::<Vec<_>>(), vec![2, 3]);
        assert_eq!(merged.since, now - 400 * day, "the log can't start before what it keeps");
        // A new log starts at the refresh before (the first entries are from after it).
        let first = merge_play(PlayLog::default(), &[entry(now - 60, 4)], now - day, now);
        assert_eq!(first.since, now - day);
        // The very first refresh: the log starts now, with nothing in it.
        let empty = merge_play(PlayLog::default(), &[], 0, now);
        assert_eq!((empty.since, empty.entries.len()), (now, 0));
        // Old files without "from" load.
        let e: PlayEntry = serde_json::from_str(r#"{"t":5,"appid":1,"minutes":2}"#).unwrap();
        assert_eq!(e.from, 0);
    }

    #[test]
    fn old_length_fields_are_ignored() {
        let l: Lengths = serde_json::from_str(r#"{"10":{"name":"A","hours":4.5,"source":"igdb","count":7}}"#).unwrap();
        assert_eq!(l[&10], LengthEntry { name: "A".into(), hours: 4.5 });
    }

    /// A file in the system's temp folder that is removed again after the test.
    struct TempFile(PathBuf);
    impl TempFile {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("completionist-test-{}-{name}", std::process::id()));
            let _ = fs::remove_file(&path);
            TempFile(path)
        }
    }
    impl Drop for TempFile {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
            let _ = fs::remove_file(self.0.with_extension("json.tmp"));
        }
    }

    #[test]
    fn full_error_log_with_odd_letters_is_cut_safely() {
        // A big log full of letters that take more than one byte ("→", "é"). Cutting it used to
        // land in the middle of such a letter, and the app crashed on the next error.
        let file = TempFile::new("errors.log");
        let line = "2026-12-18 12:00 UTC  Could not load Pokémon → “Café” game ✓\n";
        let big: String = line.repeat(LOG_MAX_BYTES / line.len() + 50);
        for extra in 0..line.len() {
            // A last line one byte longer each time moves the cut point through every byte of a
            // line, so it surely lands inside a letter.
            fs::write(&file.0, format!("{big}{}\n", "x".repeat(extra))).unwrap();
            append_log(&file.0, "New error → here", 86_400).unwrap();
            let text = fs::read_to_string(&file.0).unwrap();
            assert!(text.len() <= LOG_MAX_BYTES / 2 + 100, "the oldest half is gone");
            assert!(text.starts_with("2026-12-18"), "it starts at the beginning of a line");
            assert!(text.ends_with("1970-01-02 00:00 UTC  New error → here\n"));
        }
    }

    #[test]
    fn error_log_skips_empty_lines_and_hides_keys() {
        let file = TempFile::new("errors2.log");
        append_log(&file.0, "  \r\n ", 0).unwrap();
        assert!(!file.0.exists(), "nothing to write");
        append_log(&file.0, "bad\nkey 0123456789ABCDEF0123456789abcdef", 0).unwrap();
        assert_eq!(fs::read_to_string(&file.0).unwrap(), "1970-01-01 00:00 UTC  bad key [key]\n");
    }

    #[test]
    fn saving_from_two_places_at_once_keeps_the_file_whole() {
        let file = TempFile::new("same.json");
        let size = |n: usize| 500 + n * 300;
        let threads: Vec<_> = (0..8)
            .map(|n| {
                let path = file.0.clone();
                std::thread::spawn(move || {
                    // Every thread saves a different length: a mix of two saves is broken JSON.
                    let value: Vec<String> = (0..size(n)).map(|i| format!("thread {n} item {i}")).collect();
                    for _ in 0..5 {
                        write_json_file(&path, &value).expect("every save works");
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let saved: Vec<String> = serde_json::from_str(&fs::read_to_string(&file.0).unwrap()).expect("whole JSON");
        let n: usize = saved[0].split(' ').nth(1).unwrap().parse().unwrap();
        assert_eq!(saved.len(), size(n));
        assert!(saved.iter().all(|s| s.starts_with(&format!("thread {n} "))), "one save, not two mixed");
    }
}
