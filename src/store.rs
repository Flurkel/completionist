//! The data we keep on disk. The app uses the user's app data folder
//! (under %APPDATA%); the command-line tool uses `data/`.
//! - `settings.json`: Steam account + API key (private to this computer user)
//! - `library.json`: your games and achievements (a copy of what Steam told us)
//! - `game_lengths.json`: how many hours each game takes to 100% (you fill this in)

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;

static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Call once at startup to choose where data is saved. Default: `data/`.
pub fn set_data_dir(dir: PathBuf) {
    let _ = DATA_DIR.set(dir);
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
    /// The user hid this game (from choices.json; not saved in library.json).
    #[serde(skip)]
    pub hidden: bool,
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
    /// The user marked this as impossible to get (from choices.json; not saved here).
    #[serde(skip)]
    pub impossible: bool,
}

impl Achievement {
    /// Does this achievement count for completion? Impossible ones don't,
    /// unless you got it anyway.
    pub fn counts(&self) -> bool {
        self.unlocked || !self.impossible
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
    let path = data_file(name);
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    // Write to a temporary file first, so a crash never leaves a half-written file.
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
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

/// Marks hidden games and impossible achievements, so all counting skips them.
pub fn apply_choices(library: &mut Library, choices: &Choices) {
    for game in &mut library.games {
        game.hidden = choices.hidden.contains(&game.appid);
        let impossible = choices.impossible.get(&game.appid);
        if let Some(list) = game.achievements.as_mut() {
            for a in list {
                a.impossible = impossible.is_some_and(|set| set.contains(&a.api_name));
            }
        }
    }
}

/// Things the user decides: hidden games, impossible achievements and goals.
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

pub fn load_settings() -> Result<Settings, String> {
    Ok(read_json("settings.json")?.unwrap_or_default())
}

pub fn save_settings(settings: &Settings) -> Result<(), String> {
    write_json("settings.json", settings)
}

pub fn delete_settings() -> Result<(), String> {
    remove_file("settings.json")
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
    fn old_length_fields_are_ignored() {
        let l: Lengths = serde_json::from_str(r#"{"10":{"name":"A","hours":4.5,"source":"igdb","count":7}}"#).unwrap();
        assert_eq!(l[&10], LengthEntry { name: "A".into(), hours: 4.5 });
    }
}
