//! Compare with Steam friends. Needs your friends list to be public; friends with a
//! private profile are shown as "private" and skipped.

use crate::pool::run_parallel;
use crate::steam::{OwnedGame, PRIVATE_HELP, PlayerAchievements, Steam};
use crate::store::{self, Library};
use crate::sync::now;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Achievement results are reused for this long before we ask Steam again.
const FRESH_FOR: u64 = 6 * 3600;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct FriendsData {
    /// Whose friends these are (sign in as someone else → start over).
    pub owner: String,
    pub synced_at: u64,
    /// When the online status was last updated.
    #[serde(default)]
    pub status_at: u64,
    pub friends: Vec<Friend>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Friend {
    pub steam_id: String,
    pub name: String,
    pub avatar: String,
    /// Their game details are private: we can't see their games.
    pub private: bool,
    /// (app id, minutes played)
    pub games: Vec<(u32, u64)>,
    /// Their achievements per game, as far as we loaded them.
    #[serde(default)]
    pub progress: BTreeMap<u32, FriendProgress>,
    /// Online status (see `steam::Player::personastate`), as of `status_at`.
    #[serde(default)]
    pub state: u32,
    /// The game they were playing ("" = none).
    #[serde(default)]
    pub playing: String,
    /// Unix seconds when they were last online (0 = unknown).
    #[serde(default)]
    pub last_online: u64,
    /// Minutes played in the last two weeks.
    #[serde(default)]
    pub recent_minutes: u64,
    /// Their most played games.
    #[serde(default)]
    pub top: Vec<TopGame>,
    /// Per game: the achievements (api names) they still miss. Only for games whose window you
    /// opened ("Hunt together"); kept fresh together with `progress`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub missing: BTreeMap<u32, Vec<String>>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TopGame {
    pub appid: u32,
    pub name: String,
    pub minutes: u64,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
pub struct FriendProgress {
    pub unlocked: usize,
    pub total: usize,
    pub checked_at: u64,
}

impl Friend {
    pub fn owns(&self, appid: u32) -> bool {
        self.games.iter().any(|(id, _)| *id == appid)
    }

    /// Minutes they played this game (0 when they don't own it).
    pub fn minutes_in(&self, appid: u32) -> u64 {
        self.games.iter().find(|(id, _)| *id == appid).map_or(0, |(_, m)| *m)
    }
}

pub fn load() -> Result<FriendsData, String> {
    store::read_data("friends.json")
}

/// How long friends who got 100% played each game: (middle value in hours, how many friends).
/// Only from what is already saved (a game's friends load when you open its window): no
/// extra Steam requests. Their playtime can include playing on after 100%, so it is a top limit.
pub fn hundred_percent_hours(data: &FriendsData, my_id: &str) -> BTreeMap<u32, (f64, usize)> {
    let mut times: BTreeMap<u32, Vec<u64>> = BTreeMap::new();
    if data.owner != my_id {
        return BTreeMap::new();
    }
    for friend in data.friends.iter().filter(|f| !f.private) {
        for (appid, p) in &friend.progress {
            let minutes = friend.minutes_in(*appid);
            if p.total > 0 && p.unlocked >= p.total && minutes >= 30 {
                times.entry(*appid).or_default().push(minutes);
            }
        }
    }
    times
        .into_iter()
        .map(|(appid, mut list)| {
            list.sort_unstable();
            let n = list.len();
            let middle = if n % 2 == 1 { list[n / 2] as f64 } else { (list[n / 2 - 1] + list[n / 2]) as f64 / 2.0 };
            (appid, ((middle / 60.0 * 2.0).round() / 2.0, n))
        })
        .collect()
}

fn save(data: &FriendsData) -> Result<(), String> {
    store::write_data("friends.json", data)
}

pub fn delete() -> Result<(), String> {
    store::remove_data("friends.json")
}

/// Loads your friends list, their names and their games. Keeps achievement results we
/// already have. `on_progress(done, total)` is called while it works.
pub fn refresh(steam: &Steam, my_id: &str, on_progress: &mut dyn FnMut(usize, usize)) -> Result<FriendsData, String> {
    let ids = steam.friend_list(my_id)?;
    let players = steam.player_summaries(&ids)?;
    let mut old: BTreeMap<String, Friend> = match load() {
        Ok(d) if d.owner == my_id => d.friends.into_iter().map(|f| (f.steam_id.clone(), f)).collect(),
        _ => BTreeMap::new(),
    };

    let total = players.len();
    let mut friends: Vec<Option<Friend>> = vec![None; total];
    let mut done = 0;
    on_progress(0, total);
    run_parallel(
        &players,
        |p| steam.owned_games(&p.steamid),
        |i, owned| {
            let p = &players[i];
            let before = old.remove(&p.steamid);
            let (private, recent_minutes, top, games) = games_from(owned, before.as_ref());
            let (progress, missing) = before.map(|f| (f.progress, f.missing)).unwrap_or_default();
            friends[i] = Some(Friend {
                steam_id: p.steamid.clone(),
                name: p.personaname.clone(),
                avatar: p.avatarfull.clone(),
                private,
                recent_minutes,
                top,
                games,
                progress,
                missing,
                state: p.personastate,
                playing: p.gameextrainfo.clone().unwrap_or_default(),
                last_online: p.lastlogoff.unwrap_or(0),
            });
            done += 1;
            on_progress(done, total);
            true
        },
    );
    let mut friends: Vec<Friend> = friends.into_iter().flatten().collect();
    friends.sort_by_key(|f| (f.private, f.name.to_lowercase()));
    let t = now();
    let data = FriendsData { owner: my_id.to_string(), synced_at: t, status_at: t, friends };
    save(&data)?;
    Ok(data)
}

/// A friend's games from Steam's answer: (private, minutes in the last 2 weeks, most played,
/// all games). When Steam could not be asked now (no internet, Steam busy), the games we had
/// stay: that is no reason to show a friend as private for 6 hours.
fn games_from(owned: Result<Vec<OwnedGame>, String>, before: Option<&Friend>) -> (bool, u64, Vec<TopGame>, Vec<(u32, u64)>) {
    let mut owned = match owned {
        Ok(list) => list,
        Err(e) if e == PRIVATE_HELP => return (true, 0, Vec::new(), Vec::new()),
        Err(_) => {
            return match before {
                Some(f) => (f.private, f.recent_minutes, f.top.clone(), f.games.clone()),
                None => (true, 0, Vec::new(), Vec::new()),
            };
        }
    };
    owned.sort_by_key(|g| std::cmp::Reverse(g.playtime_forever));
    let recent = owned.iter().map(|g| g.playtime_2weeks).sum();
    let top = owned
        .iter()
        .filter(|g| g.playtime_forever > 0)
        .take(5)
        .map(|g| TopGame { appid: g.appid, name: g.name.clone(), minutes: g.playtime_forever })
        .collect();
    let games = owned.into_iter().map(|g| (g.appid, g.playtime_forever)).collect();
    (false, recent, top, games)
}

/// Only the online status, names and avatars (1 request per 100 friends): quick.
pub fn update_status(steam: &Steam, my_id: &str) -> Result<FriendsData, String> {
    let mut data = load()?;
    if data.owner != my_id || data.friends.is_empty() {
        return Ok(data);
    }
    let ids: Vec<String> = data.friends.iter().map(|f| f.steam_id.clone()).collect();
    for p in steam.player_summaries(&ids)? {
        if let Some(f) = data.friends.iter_mut().find(|f| f.steam_id == p.steamid) {
            f.name = p.personaname;
            f.avatar = p.avatarfull;
            f.state = p.personastate;
            f.playing = p.gameextrainfo.unwrap_or_default();
            f.last_online = p.lastlogoff.unwrap_or(f.last_online);
        }
    }
    data.status_at = now();
    save(&data)?;
    Ok(data)
}

/// Does this (friend, game) pair need asking again? Not loaded yet or older than `FRESH_FOR`;
/// with `with_missing` also when we don't know yet which achievements they miss.
fn needs_progress(f: &Friend, appid: u32, with_missing: bool, t: u64) -> bool {
    match f.progress.get(&appid) {
        None => true,
        Some(p) => {
            t.saturating_sub(p.checked_at) > FRESH_FOR
                || (with_missing && p.unlocked < p.total && !f.missing.contains_key(&appid))
        }
    }
}

/// Loads (if needed) the achievements of these (friend, game) pairs and saves them.
/// `with_missing`: also remember which achievements they miss (only for one game's window, so
/// friends.json stays small; lists we already have are kept fresh either way).
fn load_progress(
    steam: &Steam,
    data: &mut FriendsData,
    pairs: Vec<(usize, u32)>,
    with_missing: bool,
    on_progress: &mut dyn FnMut(usize, usize),
) {
    let t = now();
    let todo: Vec<(usize, u32, String)> = pairs
        .into_iter()
        .filter(|&(fi, appid)| needs_progress(&data.friends[fi], appid, with_missing, t))
        .map(|(fi, appid)| (fi, appid, data.friends[fi].steam_id.clone()))
        .collect();
    let total = todo.len();
    let mut done = 0;
    on_progress(0, total);
    run_parallel(
        &todo,
        |(_, appid, id)| steam.player_achievements(id, *appid),
        |i, result| {
            let (fi, appid, _) = todo[i];
            if let Ok(PlayerAchievements::List(list)) = result {
                let friend = &mut data.friends[fi];
                let unlocked = list.iter().filter(|a| a.achieved == 1).count();
                friend.progress.insert(appid, FriendProgress { unlocked, total: list.len(), checked_at: t });
                if with_missing || friend.missing.contains_key(&appid) {
                    let names: Vec<String> = list.iter().filter(|a| a.achieved != 1).map(|a| a.apiname.clone()).collect();
                    if names.is_empty() {
                        friend.missing.remove(&appid);
                    } else {
                        friend.missing.insert(appid, names);
                    }
                }
            }
            done += 1;
            on_progress(done, total);
            true
        },
    );
}

/// Your friends who own this game, with their achievement progress. Most played first.
pub fn for_game(steam: &Steam, my_id: &str, appid: u32) -> Result<Vec<(Friend, Option<FriendProgress>)>, String> {
    let mut data = load()?;
    if data.owner != my_id || data.friends.is_empty() {
        return Ok(Vec::new());
    }
    let pairs: Vec<(usize, u32)> =
        data.friends.iter().enumerate().filter(|(_, f)| !f.private && f.owns(appid)).map(|(i, _)| (i, appid)).collect();
    load_progress(steam, &mut data, pairs, true, &mut |_, _| {});
    save(&data)?;
    let mut list: Vec<(Friend, Option<FriendProgress>)> = data
        .friends
        .into_iter()
        .filter(|f| !f.private && f.owns(appid))
        .map(|f| {
            let p = f.progress.get(&appid).copied();
            (f, p)
        })
        .collect();
    list.sort_by(|a, b| {
        let pct = |p: &Option<FriendProgress>| p.map(|p| p.unlocked as f64 / p.total.max(1) as f64).unwrap_or(-1.0);
        b.0.minutes_in(appid).cmp(&a.0.minutes_in(appid)).then(pct(&b.1).total_cmp(&pct(&a.1)))
    });
    Ok(list)
}

pub struct CompareRow {
    pub appid: u32,
    pub name: String,
    pub image: String,
    pub mine: (usize, usize),
    pub theirs: Option<FriendProgress>,
}

/// Every game you both own (that has achievements): you vs. your friend.
pub fn compare(
    steam: &Steam,
    library: &Library,
    friend_id: &str,
    on_progress: &mut dyn FnMut(usize, usize),
) -> Result<(Friend, Vec<CompareRow>), String> {
    let mut data = load()?;
    if data.owner != library.steam_id {
        return Err("Load your friends first.".into());
    }
    let fi = data.friends.iter().position(|f| f.steam_id == friend_id).ok_or("Friend not found.")?;
    if data.friends[fi].private {
        return Err(format!("{}'s game details are private.", data.friends[fi].name));
    }
    let shared: Vec<u32> = library
        .games
        .iter()
        .filter(|g| !g.hidden && g.has_achievements() && data.friends[fi].owns(g.appid))
        .map(|g| g.appid)
        .collect();
    load_progress(steam, &mut data, shared.iter().map(|&id| (fi, id)).collect(), false, on_progress);
    save(&data)?;
    let friend = data.friends.swap_remove(fi);
    let rows = shared
        .into_iter()
        .filter_map(|appid| {
            let g = library.games.iter().find(|g| g.appid == appid)?;
            Some(CompareRow {
                appid,
                name: g.name.clone(),
                image: g.image.clone(),
                mine: (g.unlocked(), g.total()),
                theirs: friend.progress.get(&appid).copied(),
            })
        })
        .collect();
    Ok((friend, rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hiccup_does_not_make_a_friend_private() {
        let before = Friend {
            steam_id: "1".into(),
            name: "A".into(),
            avatar: String::new(),
            private: false,
            games: vec![(10, 600)],
            progress: BTreeMap::new(),
            state: 0,
            playing: String::new(),
            last_online: 0,
            recent_minutes: 30,
            top: vec![TopGame { appid: 10, name: "Ten".into(), minutes: 600 }],
            missing: BTreeMap::new(),
        };
        // No internet or Steam busy: what we had stays.
        let (private, recent, top, games) = games_from(Err("Could not reach Steam.".into()), Some(&before));
        assert!(!private);
        assert_eq!((recent, top.len(), games), (30, 1, vec![(10, 600)]));
        // Steam says their game details are private: no games.
        let (private, _, _, games) = games_from(Err(PRIVATE_HELP.into()), Some(&before));
        assert!(private && games.is_empty());
        // Their list loaded: the new list counts.
        let (private, recent, _, games) = games_from(Ok(Vec::new()), Some(&before));
        assert!(!private && recent == 0 && games.is_empty());
    }

    #[test]
    fn hunt_together_asks_once_for_what_friends_miss() {
        let t = 100_000;
        let mut f = Friend {
            steam_id: "1".into(),
            name: "A".into(),
            avatar: String::new(),
            private: false,
            games: vec![(10, 600), (20, 60)],
            progress: BTreeMap::new(),
            state: 0,
            playing: String::new(),
            last_online: 0,
            recent_minutes: 0,
            top: Vec::new(),
            missing: BTreeMap::new(),
        };
        assert!(needs_progress(&f, 10, false, t), "never loaded");
        f.progress.insert(10, FriendProgress { unlocked: 3, total: 5, checked_at: t - 60 });
        f.progress.insert(20, FriendProgress { unlocked: 5, total: 5, checked_at: t - 60 });
        assert!(!needs_progress(&f, 10, false, t), "fresh is enough for Compare");
        assert!(needs_progress(&f, 10, true, t), "a game window wants to know what they miss");
        assert!(!needs_progress(&f, 20, true, t), "at 100% they miss nothing");
        f.missing.insert(10, vec!["X".into(), "Y".into()]);
        assert!(!needs_progress(&f, 10, true, t));
        assert!(needs_progress(&f, 10, true, t + FRESH_FOR + 61), "old again after 6 hours");
        // Old friends.json files load without the new field.
        let old: Friend = serde_json::from_str(
            r#"{"steam_id":"1","name":"A","avatar":"","private":false,"games":[[10,600]],"progress":{"10":{"unlocked":1,"total":2,"checked_at":5}}}"#,
        )
        .unwrap();
        assert!(old.missing.is_empty() && old.progress[&10].total == 2);
    }
}
