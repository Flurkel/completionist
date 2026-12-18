//! A profile page for any Steam player (a friend, someone you searched, or you):
//! their games, hours and completionist stats.
//!
//! Achievements are loaded per game (one request each), but only for games they played.
//! Next time only games with new playtime are asked again: achievements can only change
//! while playing. Results are kept in `profiles.json` (the last 40 profiles).

use crate::pool::run_in_parts;
use crate::steam::{self, PlayerAchievements, Steam};
use crate::store::{self, Library};
use crate::sync::now;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const KEEP_PROFILES: usize = 40;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub steam_id: String,
    pub name: String,
    pub avatar: String,
    pub profile_url: String,
    pub country: String,
    /// Online status (see `steam::Player::personastate`).
    pub state: u32,
    pub playing: String,
    pub last_online: u64,
    /// When the account was made (0 = unknown).
    pub created: u64,
    pub level: Option<u32>,
    /// Their game details are private: no games.
    pub private: bool,
    pub is_me: bool,
    pub games: Vec<ProfileGame>,
    /// When the games and achievements were loaded.
    pub loaded_at: u64,
    /// Played games with achievements we could not see (games they made private).
    pub unknown: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProfileGame {
    pub appid: u32,
    pub name: String,
    /// Small icon URL ("" = unknown).
    pub icon: String,
    pub minutes: u64,
    pub recent_minutes: u64,
    /// Unix seconds, 0 = never / unknown.
    pub last_played: u64,
    /// The game has achievements (as far as we know).
    pub stats: bool,
    pub unlocked: Option<usize>,
    pub total: Option<usize>,
}

impl ProfileGame {
    fn known(&self) -> Option<(usize, usize)> {
        Some((self.unlocked?, self.total?)).filter(|(_, t)| *t > 0)
    }
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileStats {
    pub games: usize,
    /// Games with any playtime.
    pub played: usize,
    pub minutes: u64,
    pub recent_minutes: u64,
    pub achievements: usize,
    /// Games at 100%.
    pub perfect: usize,
    /// Games with at least one achievement unlocked.
    pub started: usize,
    /// Average completion of the started games, 0.0 to 1.0.
    pub avg_completion: f64,
}

pub fn stats(p: &Profile) -> ProfileStats {
    let known: Vec<(usize, usize)> = p.games.iter().filter_map(ProfileGame::known).collect();
    let started: Vec<&(usize, usize)> = known.iter().filter(|(u, _)| *u > 0).collect();
    ProfileStats {
        games: p.games.len(),
        played: p.games.iter().filter(|g| g.minutes > 0).count(),
        minutes: p.games.iter().map(|g| g.minutes).sum(),
        recent_minutes: p.games.iter().map(|g| g.recent_minutes).sum(),
        achievements: known.iter().map(|(u, _)| u).sum(),
        perfect: known.iter().filter(|(u, t)| u == t).count(),
        started: started.len(),
        avg_completion: if started.is_empty() {
            0.0
        } else {
            started.iter().map(|(u, t)| *u as f64 / *t as f64).sum::<f64>() / started.len() as f64
        },
    }
}

fn load_all() -> BTreeMap<String, Profile> {
    store::read_data("profiles.json").unwrap_or_default()
}

/// The saved profile of this player (no internet), if we loaded it before.
pub fn cached(steam_id: &str) -> Option<Profile> {
    load_all().remove(steam_id)
}

/// Saved stats for many players at once (for the friends list).
pub fn cached_stats() -> BTreeMap<String, ProfileStats> {
    load_all().iter().filter(|(_, p)| !p.private).map(|(id, p)| (id.clone(), stats(p))).collect()
}

pub fn delete_all() -> Result<(), String> {
    store::remove_data("profiles.json")
}

/// Your own profile, from your library (no internet).
pub fn mine(library: &Library) -> Profile {
    Profile {
        steam_id: library.steam_id.clone(),
        name: library.persona.clone(),
        avatar: library.avatar.clone(),
        is_me: true,
        state: 1,
        loaded_at: library.synced_at,
        games: library
            .games
            .iter()
            .map(|g| ProfileGame {
                appid: g.appid,
                name: g.name.clone(),
                icon: String::new(),
                minutes: g.playtime_minutes,
                recent_minutes: 0,
                last_played: g.last_played,
                stats: g.has_achievements(),
                unlocked: g.achievements.as_ref().map(|_| g.unlocked()),
                total: g.achievements.as_ref().map(|_| g.total()),
            })
            .collect(),
        ..Default::default()
    }
}

/// Loads a player's profile from Steam. For you, the games come from your library.
/// `on_progress(done, total)` is called while achievements load.
pub fn load(
    steam: &Steam,
    library: &Library,
    steam_id: &str,
    on_progress: &mut dyn FnMut(usize, usize),
) -> Result<Profile, String> {
    let player = steam
        .player_summaries(&[steam_id.to_string()])?
        .into_iter()
        .next()
        .ok_or("Steam could not find this Steam account.")?;
    let level = steam.steam_level(steam_id).ok().flatten();
    let base = Profile {
        steam_id: steam_id.to_string(),
        name: player.personaname,
        avatar: player.avatarfull,
        profile_url: player.profileurl,
        country: player.loccountrycode.unwrap_or_default(),
        state: player.personastate,
        playing: player.gameextrainfo.unwrap_or_default(),
        last_online: player.lastlogoff.unwrap_or(0),
        created: player.timecreated.unwrap_or(0),
        level,
        ..Default::default()
    };
    if steam_id == library.steam_id {
        return Ok(Profile { games: mine(library).games, is_me: true, loaded_at: library.synced_at, ..base });
    }

    let Ok(owned) = steam.owned_games(steam_id) else {
        let p = Profile { private: true, loaded_at: now(), ..base };
        save(&p)?;
        return Ok(p);
    };
    let old: BTreeMap<u32, ProfileGame> =
        cached(steam_id).map(|p| p.games.into_iter().map(|g| (g.appid, g)).collect()).unwrap_or_default();
    let mut games: Vec<ProfileGame> = owned
        .into_iter()
        .map(|g| {
            let mut game = ProfileGame {
                appid: g.appid,
                icon: steam::game_icon_url(g.appid, &g.img_icon_url),
                name: g.name,
                minutes: g.playtime_forever,
                recent_minutes: g.playtime_2weeks,
                last_played: g.rtime_last_played,
                stats: g.has_community_visible_stats,
                unlocked: None,
                total: None,
            };
            // Same playtime as last time: the achievements can't have changed.
            if let Some(o) = old.get(&game.appid).filter(|o| o.minutes == game.minutes) {
                game.unlocked = o.unlocked;
                game.total = o.total;
                game.stats = o.stats;
            }
            game
        })
        .collect();
    games.sort_by_key(|g| std::cmp::Reverse(g.minutes));

    let todo: Vec<usize> = (0..games.len())
        .filter(|&i| games[i].stats && games[i].minutes > 0 && games[i].total.is_none())
        .collect();
    let mut unknown = 0;
    let total = todo.len();
    let mut done = 0;
    on_progress(0, total);
    let jobs: Vec<u32> = todo.iter().map(|&i| games[i].appid).collect();
    run_in_parts(
        &jobs,
        steam.part_size(),
        |part| steam.prefetch_player_achievements(&part.iter().map(|appid| (steam_id, *appid)).collect::<Vec<_>>()),
        |appid| steam.player_achievements(steam_id, *appid),
        |j, result| {
            let g = &mut games[todo[j]];
            match result {
                Ok(PlayerAchievements::List(list)) => {
                    g.unlocked = Some(list.iter().filter(|a| a.achieved == 1).count());
                    g.total = Some(list.len());
                }
                Ok(PlayerAchievements::NoAchievements) => {
                    g.stats = false;
                    g.total = Some(0);
                    g.unlocked = Some(0);
                }
                Ok(PlayerAchievements::Private) | Err(_) => unknown += 1,
            }
            done += 1;
            on_progress(done, total);
            true
        },
    );
    let p = Profile { games, unknown, loaded_at: now(), ..base };
    save(&p)?;
    Ok(p)
}

fn save(p: &Profile) -> Result<(), String> {
    let mut all = load_all();
    all.insert(p.steam_id.clone(), p.clone());
    // Keep the most recently loaded profiles only.
    while all.len() > KEEP_PROFILES {
        let oldest = all.iter().min_by_key(|(_, p)| p.loaded_at).map(|(id, _)| id.clone());
        match oldest {
            Some(id) => all.remove(&id),
            None => break,
        };
    }
    store::write_data("profiles.json", &all)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(minutes: u64, unlocked: Option<usize>, total: Option<usize>) -> ProfileGame {
        ProfileGame { minutes, unlocked, total, stats: total.is_some(), ..Default::default() }
    }

    #[test]
    fn profile_stats() {
        let p = Profile {
            games: vec![
                game(600, Some(10), Some(10)), // 100%
                game(120, Some(5), Some(20)),  // 25%
                game(30, Some(0), Some(50)),   // not started
                game(0, None, None),           // never played
                game(90, Some(0), Some(0)),    // no achievements
            ],
            ..Default::default()
        };
        let s = stats(&p);
        assert_eq!(s.games, 5);
        assert_eq!(s.played, 4);
        assert_eq!(s.minutes, 840);
        assert_eq!(s.achievements, 15);
        assert_eq!(s.perfect, 1);
        assert_eq!(s.started, 2);
        assert!((s.avg_completion - 0.625).abs() < 1e-9);
    }
}
