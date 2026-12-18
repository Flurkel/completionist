//! Downloads your library and achievements from Steam and saves them in library.json.
//! Only games you played since the last sync are loaded again (unless `full` is true),
//! so the second sync is much faster than the first. Games at 100% are checked once a week
//! for achievements Steam added (updates, DLC), with one small request each.

use crate::pool::run_parallel;
use crate::steam::{GameAchievement, GameInfo, PRIVATE_HELP, PlayerAchievements, SchemaAchievement, Steam};
use crate::store::{self, Achievement, AchievementSet, Added, Game, Library, PlayEntry};
use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

/// Games at 100% are checked for new achievements this often.
const CHECK_EVERY: u64 = 7 * 86_400;
/// At most this many of those weekly checks per refresh (the rest wait for the next one).
const MAX_WEEKLY_CHECKS: usize = 60;

/// What the sync is doing right now, so the app (or terminal) can show it.
pub enum SyncEvent {
    Status(String),
    Progress { done: usize, total: usize },
}

pub struct SyncSummary {
    pub library: Library,
    /// Games left out because the player marked them as private on Steam.
    pub private_left_out: usize,
    /// Games that could not be loaded this time (tried again next sync).
    pub failed: Vec<String>,
}

/// One game to load. `known_icons` holds the icons we already have (so we don't ask again).
struct Job {
    index: usize,
    appid: u32,
    known_icons: Option<HashMap<String, (String, String)>>,
}

enum Outcome {
    Done { list: Vec<Achievement>, rarity_loaded: bool, schema_loaded: bool, sets: Vec<AchievementSet> },
    Private,
    Failed(String),
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// The icons a game already has, by api name.
fn icons_of(game: &Game) -> HashMap<String, (String, String)> {
    game.achievement_list().iter().map(|a| (a.api_name.clone(), (a.icon.clone(), a.icon_gray.clone()))).collect()
}

pub fn run(
    steam: &Steam,
    profile: &str,
    full: bool,
    on_event: &mut dyn FnMut(SyncEvent),
) -> Result<SyncSummary, String> {
    on_event(SyncEvent::Status("Looking up your Steam profile…".into()));
    let steam_id = steam.resolve_steam_id(profile)?;
    let me = steam.player_summaries(std::slice::from_ref(&steam_id)).ok().and_then(|p| p.into_iter().next());

    on_event(SyncEvent::Status("Loading your game library…".into()));
    let owned = steam.owned_games(&steam_id)?;
    let t = now();

    let old_library = store::load_library()?.filter(|lib| lib.steam_id == steam_id);
    let old_country = old_library.as_ref().map(|l| l.country.clone()).unwrap_or_default();
    let last_refresh = old_library.as_ref().map_or(0, |l| l.synced_at);
    let mut old: HashMap<u32, Game> =
        old_library.map(|lib| lib.games.into_iter().map(|g| (g.appid, g)).collect()).unwrap_or_default();

    let mut games = Vec::with_capacity(owned.len());
    let mut jobs: Vec<Job> = Vec::new();
    // What you played since the last refresh (for the Plan's "planned vs played").
    let mut played: Vec<PlayEntry> = Vec::new();
    for o in owned {
        let prev = old.remove(&o.appid);
        if let Some(p) = &prev
            && o.playtime_forever > p.playtime_minutes
        {
            let when = if o.rtime_last_played > 0 { o.rtime_last_played.min(t) } else { t };
            let minutes = o.playtime_forever - p.playtime_minutes;
            played.push(PlayEntry { t: when, from: last_refresh.min(when), appid: o.appid, minutes });
        }
        let needs_fetch = o.has_community_visible_stats
            && match &prev {
                None => true,
                Some(p) => {
                    full || p.stale
                        || p.achievements.is_none()
                        || p.playtime_minutes != o.playtime_forever
                        || (p.has_achievements() && (!p.rarity_loaded || !p.schema_loaded))
                }
            };
        let image = prev.as_ref().map(|p| p.image.clone()).unwrap_or_default();
        let rarity_loaded = prev.as_ref().is_some_and(|p| p.rarity_loaded);
        let schema_loaded = prev.as_ref().is_some_and(|p| p.schema_loaded);
        let (sets, info_version, checked_at, added) = prev
            .as_ref()
            .map(|p| (p.sets.clone(), p.info_version, p.checked_at, p.added))
            .unwrap_or_default();
        let achievements = if !o.has_community_visible_stats {
            Some(Vec::new())
        } else {
            prev.and_then(|p| p.achievements)
        };
        if needs_fetch {
            // Icons almost never change, so keep the ones we have instead of asking again.
            let known_icons = (schema_loaded && !full).then(|| {
                achievements
                    .iter()
                    .flatten()
                    .map(|a| (a.api_name.clone(), (a.icon.clone(), a.icon_gray.clone())))
                    .collect()
            });
            jobs.push(Job { index: games.len(), appid: o.appid, known_icons });
        }
        games.push(Game {
            appid: o.appid,
            name: if o.name.is_empty() { format!("App {}", o.appid) } else { o.name },
            playtime_minutes: o.playtime_forever,
            last_played: o.rtime_last_played,
            achievements,
            stale: false,
            image,
            rarity_loaded,
            schema_loaded,
            sets,
            info_version,
            checked_at,
            added,
            hidden: false,
        });
    }

    let missing: Vec<u32> = games.iter().filter(|g| g.image.is_empty()).map(|g| g.appid).collect();
    if !missing.is_empty() {
        on_event(SyncEvent::Status("Loading game pictures…".into()));
        let images = steam.header_images(&missing);
        for game in games.iter_mut() {
            if let Some(url) = images.get(&game.appid) {
                game.image = url.clone();
            }
        }
    }

    // Games we don't load now, but whose list of achievements we ask for (one request each):
    // older data without Steam's Achievement Sets, and games at 100% once a week (did Steam add
    // achievements?). Only a changed list loads your achievements for that game again.
    let asked: HashSet<usize> = jobs.iter().map(|j| j.index).collect();
    let checks = games_to_check(&games, &asked, t);
    if !checks.is_empty() {
        on_event(SyncEvent::Status(format!("Checking {} games for new achievements…", checks.len())));
        let total = checks.len();
        let mut done = 0;
        on_event(SyncEvent::Progress { done, total });
        let mut extra: Vec<Job> = Vec::new();
        run_parallel(
            &checks,
            |&(_, appid)| steam.game_achievements(appid),
            |k, result| {
                done += 1;
                on_event(SyncEvent::Progress { done, total });
                let (index, appid) = checks[k];
                let game = &mut games[index];
                match result {
                    Ok(info) if !info.list.is_empty() => {
                        if same_list(game.achievement_list(), &info) {
                            apply_info(game, info, t);
                        } else {
                            extra.push(Job { index, appid, known_icons: Some(icons_of(game)) });
                        }
                    }
                    // Steam has no public list for this game: nothing more to know.
                    Ok(_) => {
                        game.info_version = store::INFO_VERSION;
                        game.checked_at = t;
                    }
                    Err(_) => {} // tried again at the next refresh
                }
                true
            },
        );
        jobs.extend(extra);
    }

    // Up to 3 games that loaded before and are not asked again now. If every game we ask says
    // "not public", these tell if the whole profile is private or only those games.
    let asked: HashSet<usize> = jobs.iter().map(|j| j.index).collect();
    let witnesses: Vec<u32> = games
        .iter()
        .enumerate()
        .filter(|(i, g)| !asked.contains(i) && g.achievements.as_ref().is_some_and(|a| !a.is_empty()))
        .map(|(_, g)| g.appid)
        .take(3)
        .collect();

    let total = jobs.len();
    on_event(SyncEvent::Status(if total == 0 {
        format!("Found {} games. Nothing changed since last time.", games.len())
    } else {
        format!("Found {} games. Loading achievements for {total} of them…", games.len())
    }));
    on_event(SyncEvent::Progress { done: 0, total });

    let mut private = false;
    let mut failed: Vec<String> = Vec::new();
    // Games the player has marked as private on Steam. They are left out of the library.
    let mut private_games: HashSet<usize> = HashSet::new();
    let mut done = 0;
    let mut loaded = 0;

    run_parallel(
        &jobs,
        |job| fetch_game(steam, &steam_id, job.appid, job.known_icons.as_ref()),
        |i, outcome| {
            done += 1;
            on_event(SyncEvent::Progress { done, total });
            let index = jobs[i].index;
            match outcome {
                Outcome::Done { list, rarity_loaded, schema_loaded, sets } => {
                    store_loaded(&mut games[index], list, rarity_loaded, schema_loaded, sets, t);
                    loaded += 1;
                }
                // Steam says "not public" for games the player marked as private,
                // even when the profile itself is public. Leave those games out.
                // Only when EVERY game says so is the whole profile private.
                Outcome::Private => {
                    private_games.insert(index);
                    if witnesses.is_empty() && loaded == 0 && private_games.len() >= 25 {
                        private = true;
                        return false; // stop: the whole profile is private
                    }
                }
                Outcome::Failed(msg) => {
                    games[index].stale = true;
                    failed.push(format!("{} (app id {}): {msg}", games[index].name, games[index].appid));
                }
            }
            true
        },
    );
    let still_public = || {
        witnesses.iter().any(|&appid| matches!(steam.player_achievements(&steam_id, appid), Ok(PlayerAchievements::List(_))))
    };
    if private || whole_profile_private(total, loaded, private_games.len(), still_public) {
        return Err(PRIVATE_HELP.to_string());
    }
    if !private_games.is_empty() {
        let mut index = 0;
        games.retain(|_| {
            index += 1;
            !private_games.contains(&(index - 1))
        });
    }

    let (persona, avatar, country) = match me {
        Some(p) => (p.personaname, p.avatarfull, p.loccountrycode.unwrap_or(old_country)),
        None => (String::new(), String::new(), old_country),
    };
    let library = Library { steam_id, synced_at: now(), persona, avatar, country, games };
    store::save_library(&library)?;
    // Only a log for the Plan: a problem saving it is no reason to fail the refresh.
    let _ = store::add_play(&played, last_refresh, t);
    Ok(SyncSummary { library, private_left_out: private_games.len(), failed })
}

/// Loads one game again (the game you are playing, every few minutes), saves the library and
/// says if anything changed. Playtime is not updated here: the normal refresh after you stop
/// playing does that.
pub fn refresh_game(steam: &Steam, library: &mut Library, appid: u32) -> Result<bool, String> {
    let index = library.games.iter().position(|g| g.appid == appid).ok_or("This game is not in your library yet.")?;
    let known = library.games[index].schema_loaded.then(|| icons_of(&library.games[index]));
    match fetch_game(steam, &library.steam_id, appid, known.as_ref()) {
        Outcome::Done { list, rarity_loaded, schema_loaded, sets } => {
            let game = &mut library.games[index];
            let before: Vec<(String, bool)> = game.achievement_list().iter().map(|a| (a.api_name.clone(), a.unlocked)).collect();
            store_loaded(game, list, rarity_loaded, schema_loaded, sets, now());
            let after: Vec<(String, bool)> = game.achievement_list().iter().map(|a| (a.api_name.clone(), a.unlocked)).collect();
            if before == after {
                return Ok(false);
            }
            store::save_library(library)?;
            Ok(true)
        }
        Outcome::Private => Err("This game's achievements are private on Steam.".into()),
        Outcome::Failed(msg) => Err(msg),
    }
}

/// Puts a freshly loaded list of achievements in a game, and notes how many Steam added.
fn store_loaded(game: &mut Game, list: Vec<Achievement>, rarity_loaded: bool, schema_loaded: bool, sets: Vec<AchievementSet>, t: u64) {
    let new = new_achievements(game.achievements.as_deref(), &list);
    if new > 0 {
        game.added = Some(Added { count: new as u32, at: t });
    }
    game.achievements = Some(list);
    game.rarity_loaded = rarity_loaded;
    game.schema_loaded = schema_loaded;
    game.sets = sets;
    game.info_version = store::INFO_VERSION;
    game.checked_at = t;
    game.stale = false;
}

/// How many achievements of the new list we didn't know (0 the first time a game loads).
fn new_achievements(old: Option<&[Achievement]>, new: &[Achievement]) -> usize {
    let Some(old) = old.filter(|o| !o.is_empty()) else { return 0 };
    let known: HashSet<&str> = old.iter().map(|a| a.api_name.as_str()).collect();
    new.iter().filter(|a| !known.contains(a.api_name.as_str())).count()
}

/// The games (index, app id) whose list of achievements we ask for, besides the games we load:
/// every game with info from before Achievement Sets, and the games at 100% not checked for a
/// week (the longest ago first, at most `MAX_WEEKLY_CHECKS`).
fn games_to_check(games: &[Game], asked: &HashSet<usize>, t: u64) -> Vec<(usize, u32)> {
    let mut checks = Vec::new();
    let mut weekly = Vec::new();
    for (i, g) in games.iter().enumerate() {
        if asked.contains(&i) || g.achievement_list().is_empty() {
            continue;
        }
        if g.info_version < store::INFO_VERSION {
            checks.push((i, g.appid));
        } else if g.is_perfect() && t.saturating_sub(g.checked_at) >= CHECK_EVERY {
            weekly.push((g.checked_at, i, g.appid));
        }
    }
    weekly.sort_unstable();
    checks.extend(weekly.into_iter().take(MAX_WEEKLY_CHECKS).map(|(_, i, appid)| (i, appid)));
    checks
}

/// Does Steam's list have exactly the achievements we know? (Added or removed ones: load the
/// game again.)
fn same_list(known: &[Achievement], info: &GameInfo) -> bool {
    known.len() == info.list.len() && known.iter().all(|a| info.list.contains_key(&a.api_name))
}

/// Fresh rarity, hidden marks and Achievement Sets from Steam's list, for a game we didn't load.
fn apply_info(game: &mut Game, info: GameInfo, t: u64) {
    if let Some(list) = game.achievements.as_mut() {
        for a in list {
            if let Some(i) = info.list.get(&a.api_name) {
                a.global_percent = i.percent.or(a.global_percent);
                a.hidden = i.hidden;
                a.set = i.set;
                if a.icon.is_empty() && !i.icon.is_empty() {
                    a.icon = i.icon.clone();
                    a.icon_gray = i.icon_gray.clone();
                }
            }
        }
    }
    game.sets = info.sets;
    game.info_version = store::INFO_VERSION;
    game.checked_at = t;
}

/// Is the whole profile private? Only when every game we asked says "not public" and the games
/// that loaded before don't load anymore either (`still_public` asks Steam, only when needed).
/// Games the player marked as private say "not public" too, even on a public profile: when
/// nothing else changed, those are the only games asked, and that is no reason for an error.
fn whole_profile_private(asked: usize, loaded: usize, private: usize, still_public: impl FnOnce() -> bool) -> bool {
    asked > 0 && loaded == 0 && private == asked && !still_public()
}

fn fetch_game(
    steam: &Steam,
    steam_id: &str,
    appid: u32,
    known_icons: Option<&HashMap<String, (String, String)>>,
) -> Outcome {
    let raw = match steam.player_achievements(steam_id, appid) {
        Ok(PlayerAchievements::List(list)) => list,
        Ok(PlayerAchievements::NoAchievements) => {
            return Outcome::Done { list: Vec::new(), rarity_loaded: true, schema_loaded: true, sets: Vec::new() };
        }
        Ok(PlayerAchievements::Private) => return Outcome::Private,
        Err(msg) => return Outcome::Failed(msg),
    };

    // Names, descriptions (also of hidden achievements), icons, rarity (how many players
    // have each achievement: used for the difficulty and "easiest first") and the Achievement
    // Sets come from Steam's public list: one request per game.
    let (info, sets, rarity_loaded, schema_loaded) = match steam.game_achievements(appid) {
        Ok(game) if !game.list.is_empty() => (game.list, game.sets, true, true),
        // No public list for this game (rare): the older two requests. If they fail,
        // the next sync tries again.
        _ => {
            let (info, rarity, schema) = older_info(steam, appid, known_icons.is_some());
            (info, Vec::new(), rarity, schema)
        }
    };

    let list = raw
        .into_iter()
        .map(|a| {
            let info = info.get(&a.apiname);
            let (icon, icon_gray) = match (info.filter(|s| !s.icon.is_empty()), known_icons.and_then(|k| k.get(&a.apiname))) {
                (Some(s), _) => (s.icon.clone(), s.icon_gray.clone()),
                (None, Some((icon, gray))) => (icon.clone(), gray.clone()),
                (None, None) => (String::new(), String::new()),
            };
            let name = a
                .name
                .filter(|n| !n.is_empty())
                .or_else(|| info.map(|s| s.name.clone()).filter(|n| !n.is_empty()))
                .unwrap_or_else(|| a.apiname.clone());
            let description = a
                .description
                .filter(|d| !d.is_empty())
                .or_else(|| info.map(|s| s.description.clone()))
                .unwrap_or_default();
            Achievement {
                global_percent: info.and_then(|s| s.percent),
                name,
                description,
                unlocked: a.achieved == 1,
                unlock_time: a.unlocktime,
                icon,
                icon_gray,
                hidden: info.is_some_and(|s| s.hidden),
                set: info.map_or(0, |s| s.set),
                impossible: false,
                dlc_locked: false,
                api_name: a.apiname,
            }
        })
        .collect();
    Outcome::Done { list, rarity_loaded, schema_loaded, sets }
}

/// For a game without Steam's public achievement list: rarity from the global percentages
/// and, when we have no icons yet, the game's "schema". Answers (info, rarity loaded,
/// schema loaded).
fn older_info(steam: &Steam, appid: u32, have_icons: bool) -> (HashMap<String, GameAchievement>, bool, bool) {
    let mut info: HashMap<String, GameAchievement> = HashMap::new();
    let rarity_loaded = match steam.global_percentages(appid) {
        Ok(p) => {
            for (name, pct) in p {
                info.entry(name).or_default().percent = Some(pct);
            }
            true
        }
        Err(_) => false,
    };
    let schema: Result<HashMap<String, SchemaAchievement>, String> =
        if have_icons { Ok(HashMap::new()) } else { steam.achievement_schema(appid) };
    let schema_loaded = match schema {
        Ok(s) => {
            for (name, s) in s {
                let a = info.entry(name).or_default();
                a.name = s.display_name;
                a.description = s.description;
                a.icon = s.icon;
                a.icon_gray = s.icongray;
                a.hidden = s.hidden == 1;
            }
            true
        }
        Err(_) => false,
    };
    (info, rarity_loaded, schema_loaded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_games_alone_do_not_make_the_profile_private() {
        // Nothing changed since last time: only the games marked as private are asked, and all
        // of them say "not public". A game that loaded before still loads: no error.
        assert!(!whole_profile_private(3, 0, 3, || true));
        // The profile really became private: the game that loaded before says "not public" too.
        assert!(whole_profile_private(3, 0, 3, || false));
        // First sync of a private profile: no game loaded before, every game says "not public".
        assert!(whole_profile_private(40, 0, 40, || false));
        // Some games loaded, some failed, or nothing was asked: never private, and Steam is not
        // asked again.
        assert!(!whole_profile_private(10, 7, 3, || panic!("no need to ask")));
        assert!(!whole_profile_private(5, 0, 3, || panic!("no need to ask")));
        assert!(!whole_profile_private(0, 0, 0, || panic!("no need to ask")));
    }

    fn ach(name: &str, unlocked: bool) -> Achievement {
        Achievement {
            api_name: name.into(),
            name: name.into(),
            description: String::new(),
            unlocked,
            unlock_time: 0,
            global_percent: Some(10.0),
            icon: String::new(),
            icon_gray: String::new(),
            hidden: false,
            set: 0,
            impossible: false,
            dlc_locked: false,
        }
    }

    fn game(appid: u32, list: Vec<Achievement>, info_version: u8, checked_at: u64) -> Game {
        Game {
            appid,
            name: format!("Game {appid}"),
            playtime_minutes: 60,
            last_played: 0,
            achievements: Some(list),
            stale: false,
            image: String::new(),
            rarity_loaded: true,
            schema_loaded: true,
            sets: Vec::new(),
            info_version,
            checked_at,
            added: None,
            hidden: false,
        }
    }

    #[test]
    fn counts_new_achievements() {
        let old = vec![ach("A", true), ach("B", true)];
        let new = vec![ach("A", true), ach("B", true), ach("C", false), ach("D", false)];
        assert_eq!(new_achievements(Some(&old), &new), 2);
        assert_eq!(new_achievements(Some(&old), &old), 0);
        // The first time a game loads, nothing is "added".
        assert_eq!(new_achievements(None, &new), 0);
        assert_eq!(new_achievements(Some(&[]), &new), 0);
    }

    #[test]
    fn picks_games_to_check() {
        let day = 86_400;
        let t = 100 * day;
        let v = store::INFO_VERSION;
        let games = vec![
            game(1, vec![ach("A", true)], 0, 0),                    // old info: always checked
            game(2, vec![ach("A", true)], v, t - 8 * day),           // 100%, checked 8 days ago
            game(3, vec![ach("A", true)], v, t - 2 * day),           // 100%, checked 2 days ago
            game(4, vec![ach("A", false)], v, 0),                    // unfinished: not weekly
            game(5, Vec::new(), 0, 0),                               // no achievements
            game(6, vec![ach("A", true)], 0, 0),                     // old info, but loaded anyway
            game(7, vec![ach("A", true)], v, t - 30 * day),          // 100%, the longest ago
        ];
        let asked = HashSet::from([5usize]);
        let ids: Vec<u32> = games_to_check(&games, &asked, t).iter().map(|&(_, id)| id).collect();
        assert_eq!(ids, vec![1, 7, 2]);
    }

    #[test]
    fn same_list_notices_added_and_removed() {
        let info = |names: &[&str]| GameInfo {
            list: names.iter().map(|n| (n.to_string(), GameAchievement::default())).collect(),
            sets: Vec::new(),
        };
        let known = vec![ach("A", true), ach("B", false)];
        assert!(same_list(&known, &info(&["B", "A"])));
        assert!(!same_list(&known, &info(&["A", "B", "C"])));
        assert!(!same_list(&known, &info(&["A", "C"])));
    }

    #[test]
    fn checked_list_brings_fresh_rarity_and_sets() {
        let mut g = game(1, vec![ach("A", true), ach("B", true)], 0, 0);
        let mut list = HashMap::new();
        list.insert("A".to_string(), GameAchievement { percent: Some(55.0), hidden: true, set: 0, ..Default::default() });
        list.insert("B".to_string(), GameAchievement { percent: None, set: 2, ..Default::default() });
        let sets = vec![AchievementSet { id: 2, name: "Pack".into(), dlc: 9 }];
        apply_info(&mut g, GameInfo { list, sets: sets.clone() }, 77);
        let a = &g.achievement_list()[0];
        let b = &g.achievement_list()[1];
        assert_eq!((a.global_percent, a.hidden), (Some(55.0), true));
        assert_eq!((b.global_percent, b.set), (Some(10.0), 2), "an unknown % keeps the old one");
        assert_eq!((g.sets.clone(), g.info_version, g.checked_at), (sets, store::INFO_VERSION, 77));
    }
}
