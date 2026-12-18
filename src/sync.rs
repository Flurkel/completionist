//! Downloads your library and achievements from Steam and saves them in library.json.
//! Only games you played since the last sync are loaded again (unless `full` is true),
//! so the second sync is much faster than the first.

use crate::pool::run_parallel;
use crate::steam::{GameAchievement, PRIVATE_HELP, PlayerAchievements, SchemaAchievement, Steam};
use crate::store::{self, Achievement, Game, Library};
use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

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
    Done { list: Vec<Achievement>, rarity_loaded: bool, schema_loaded: bool },
    Private,
    Failed(String),
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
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

    let old_library = store::load_library()?.filter(|lib| lib.steam_id == steam_id);
    let old_country = old_library.as_ref().map(|l| l.country.clone()).unwrap_or_default();
    let mut old: HashMap<u32, Game> =
        old_library.map(|lib| lib.games.into_iter().map(|g| (g.appid, g)).collect()).unwrap_or_default();

    let mut games = Vec::with_capacity(owned.len());
    let mut jobs: Vec<Job> = Vec::new();
    for o in owned {
        let prev = old.remove(&o.appid);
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
                Outcome::Done { list, rarity_loaded, schema_loaded } => {
                    let game = &mut games[index];
                    game.achievements = Some(list);
                    game.rarity_loaded = rarity_loaded;
                    game.schema_loaded = schema_loaded;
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
    Ok(SyncSummary { library, private_left_out: private_games.len(), failed })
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
            return Outcome::Done { list: Vec::new(), rarity_loaded: true, schema_loaded: true };
        }
        Ok(PlayerAchievements::Private) => return Outcome::Private,
        Err(msg) => return Outcome::Failed(msg),
    };

    // Names, descriptions (also of hidden achievements), icons and rarity (how many players
    // have each achievement: used for the difficulty and "easiest first") come from Steam's
    // public list: one request per game.
    let (info, rarity_loaded, schema_loaded) = match steam.game_achievements(appid) {
        Ok(list) if !list.is_empty() => (list, true, true),
        // No public list for this game (rare): the older two requests. If they fail,
        // the next sync tries again.
        _ => older_info(steam, appid, known_icons.is_some()),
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
                impossible: false,
                api_name: a.apiname,
            }
        })
        .collect();
    Outcome::Done { list, rarity_loaded, schema_loaded }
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
}
