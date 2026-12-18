//! "Play together": pick a group of friends, then see
//! - the multiplayer games EVERYONE in the group owns, and
//! - multiplayer games at least half of the group owns, cheapest first, so the others
//!   can buy them ("buy together").
//!
//! Single-player-only games are never shown: the Steam store says which games are
//! multiplayer. Store details are cached in `store_cache.json` for a few days.

use crate::friends::FriendsData;
use crate::pool::run_parallel;
use crate::steam::{Steam, StoreItem};
use crate::store::{self, Library};
use crate::sync::now;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

/// Store details (prices!) are reused for this long.
const FRESH_FOR: u64 = 3 * 24 * 3600;
/// At most this many "buy together" games are looked up in the store.
const MAX_LOOKUPS: usize = 400;
/// At most this many "buy together" games are shown.
const KEEP_BUY: usize = 40;
/// A game is "cheap" at this price or less (in cents of the user's currency).
pub const CHEAP_CENTS: u64 = 1000;

// Steam store "player" categories (supported_player_categoryids).
const MULTI: u32 = 1;
const COOP: u32 = 9;
const MMO: u32 = 20;
const SPLIT: u32 = 24;
const CROSS_PLATFORM: u32 = 27;
const ONLINE_PVP: u32 = 36;
const SPLIT_PVP: u32 = 37;
const ONLINE_COOP: u32 = 38;
const SPLIT_COOP: u32 = 39;
const LAN_PVP: u32 = 47;
const LAN_COOP: u32 = 48;
const PVP: u32 = 49;
// Steam store feature category: Remote Play Together (play a local game over the internet).
const REMOTE_PLAY: u32 = 44;

/// What we keep of a store game.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct StoreInfo {
    pub name: String,
    pub image: String,
    /// A game in the store (false: not found, or a tool/demo/DLC).
    pub game: bool,
    pub players: Vec<u32>,
    pub features: Vec<u32>,
    pub price: String,
    pub price_cents: Option<u64>,
    pub free: bool,
    pub review_percent: f64,
    pub review_count: u64,
    pub checked_at: u64,
}

impl StoreInfo {
    fn from_item(item: &StoreItem, t: u64) -> StoreInfo {
        let cats = item.categories.clone().unwrap_or_default();
        let review = item.reviews.as_ref().and_then(|r| r.summary_filtered.clone()).unwrap_or_default();
        StoreInfo {
            name: item.name.clone(),
            image: item.header_url(),
            game: item.item_type == 0,
            players: cats.supported_player_categoryids,
            features: cats.feature_categoryids,
            price: item.price_text(),
            price_cents: item.price_cents(),
            free: item.is_free,
            review_percent: review.percent_positive,
            review_count: review.review_count,
            checked_at: t,
        }
    }

    /// Can you buy (or download for free) this game?
    fn buyable(&self) -> bool {
        self.free || self.price_cents.is_some()
    }
}

/// How a game can be played together.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Modes {
    /// Short labels like "Online co-op", "Split screen", "Remote Play Together".
    pub labels: Vec<&'static str>,
    pub coop: bool,
    pub pvp: bool,
}

/// The multiplayer modes of a game, or None when friends can't play it together over
/// the internet (single-player only, or only on one screen / one network).
pub fn modes(players: &[u32], features: &[u32]) -> Option<Modes> {
    let has = |c: u32| players.contains(&c);
    let split = has(SPLIT) || has(SPLIT_COOP) || has(SPLIT_PVP);
    let lan = has(LAN_COOP) || has(LAN_PVP);
    let remote = features.contains(&REMOTE_PLAY);
    // "Multi-player" alone (old games often only have this) counts as online.
    let online =
        has(ONLINE_COOP) || has(ONLINE_PVP) || has(MMO) || has(CROSS_PLATFORM) || (has(MULTI) && !split && !lan);
    if !online && !remote {
        return None;
    }
    let coop = has(COOP) || has(ONLINE_COOP) || has(SPLIT_COOP) || has(LAN_COOP);
    let pvp = has(PVP) || has(ONLINE_PVP) || has(SPLIT_PVP) || has(LAN_PVP);
    let mut labels = Vec::new();
    if has(ONLINE_COOP) {
        labels.push("Online co-op");
    } else if online && has(COOP) && !split && !lan {
        labels.push("Co-op");
    }
    if has(ONLINE_PVP) {
        labels.push("Online PvP");
    } else if online && has(PVP) && !split && !lan {
        labels.push("PvP");
    }
    if has(MMO) {
        labels.push("MMO");
    }
    if online && labels.is_empty() {
        labels.push("Multiplayer");
    }
    if split {
        labels.push("Split screen");
    }
    if lan {
        labels.push("LAN");
    }
    if remote {
        labels.push("Remote Play Together");
    }
    Some(Modes { labels, coop, pvp })
}

/// How one game can be played together (for the game window), from the store details: cached
/// for 3 days, else one store request. None: single-player only, not a store game, or the
/// store could not be reached.
pub fn modes_of(steam: &Steam, appid: u32, country: &str) -> Option<Modes> {
    let mut cache: BTreeMap<u32, StoreInfo> = store::read_data("store_cache.json").unwrap_or_default();
    let t = now();
    if cache.get(&appid).is_none_or(|i| t.saturating_sub(i.checked_at) > FRESH_FOR)
        && let Ok(items) = steam.store_items(&[appid], country)
    {
        // Not in the answer = not in the store: remember that too.
        cache.insert(appid, StoreInfo { checked_at: t, ..Default::default() });
        for item in &items {
            cache.insert(item.appid, StoreInfo::from_item(item, t));
        }
        let _ = store::write_data("store_cache.json", &cache);
    }
    let info = cache.get(&appid).filter(|i| i.game)?;
    modes(&info.players, &info.features)
}

/// One person in the group: their games (app id → minutes played).
pub struct Member {
    pub steam_id: String,
    pub games: HashMap<u32, u64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TogetherGame {
    pub appid: u32,
    pub name: String,
    pub image: String,
    pub modes: Modes,
    /// SteamIDs of the group members who own it.
    pub owners: Vec<String>,
    /// SteamIDs of the group members who don't.
    pub missing: Vec<String>,
    /// Minutes played, per owner.
    pub minutes: BTreeMap<String, u64>,
    pub price: String,
    pub free: bool,
    pub cheap: bool,
    pub review_percent: f64,
    pub review_count: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Together {
    /// Everyone owns these. Most played by the group first.
    pub everyone: Vec<TogetherGame>,
    /// At least half of the group owns these; the rest can buy them. Best deals first.
    pub buy: Vec<TogetherGame>,
}

/// Which games to look up: everything everyone owns, plus the most promising
/// "at least half owns it" games.
fn candidates(members: &[Member]) -> (Vec<u32>, Vec<u32>) {
    let size = members.len();
    let mut owners: HashMap<u32, (usize, u64)> = HashMap::new(); // appid → (owners, minutes)
    for m in members {
        for (&appid, &minutes) in &m.games {
            let e = owners.entry(appid).or_default();
            e.0 += 1;
            e.1 += minutes;
        }
    }
    let mut everyone: Vec<u32> = owners.iter().filter(|(_, o)| o.0 == size).map(|(id, _)| *id).collect();
    everyone.sort_unstable();
    let mut most: Vec<(u32, usize, u64)> = owners
        .iter()
        .filter(|(_, o)| o.0 < size && o.0 * 2 >= size)
        .map(|(id, o)| (*id, o.0, o.1))
        .collect();
    most.sort_by(|a, b| b.1.cmp(&a.1).then(b.2.cmp(&a.2)).then(a.0.cmp(&b.0)));
    (everyone, most.into_iter().take(MAX_LOOKUPS).map(|(id, _, _)| id).collect())
}

/// Puts the lists together from the group and the store details (no internet).
pub fn build(members: &[Member], cache: &BTreeMap<u32, StoreInfo>) -> Together {
    let (everyone_ids, buy_ids) = candidates(members);
    let game = |appid: u32| -> Option<TogetherGame> {
        let info = cache.get(&appid).filter(|i| i.game)?;
        let modes = modes(&info.players, &info.features)?;
        let (owners, missing): (Vec<&Member>, Vec<&Member>) = members.iter().partition(|m| m.games.contains_key(&appid));
        Some(TogetherGame {
            appid,
            name: info.name.clone(),
            image: info.image.clone(),
            modes,
            minutes: owners.iter().map(|m| (m.steam_id.clone(), m.games[&appid])).collect(),
            owners: owners.iter().map(|m| m.steam_id.clone()).collect(),
            missing: missing.iter().map(|m| m.steam_id.clone()).collect(),
            price: info.price.clone(),
            free: info.free,
            cheap: info.free || info.price_cents.is_some_and(|c| c <= CHEAP_CENTS),
            review_percent: info.review_percent,
            review_count: info.review_count,
        })
    };
    let total = |g: &TogetherGame| g.minutes.values().sum::<u64>();

    let mut everyone: Vec<TogetherGame> = everyone_ids.into_iter().filter_map(game).collect();
    everyone.sort_by(|a, b| total(b).cmp(&total(a)).then_with(|| a.name.cmp(&b.name)));

    let mut buy: Vec<TogetherGame> =
        buy_ids.into_iter().filter(|id| cache.get(id).is_some_and(|i| i.buyable())).filter_map(game).collect();
    // Most owners first. Then the best deal: cheap, actually played by the owners, good reviews.
    let deal = |g: &TogetherGame| {
        let cents = cache.get(&g.appid).and_then(|i| i.price_cents).unwrap_or(0);
        let cost = if g.free { 1.0 } else if g.cheap { 0.7 } else if cents <= 2 * CHEAP_CENTS { 0.4 } else { 0.1 };
        let played = ((1.0 + total(g) as f64 / 60.0).ln() / 501f64.ln()).min(1.0); // 500 h = 1
        0.4 * cost + 0.35 * played + 0.25 * g.review_percent / 100.0
    };
    buy.sort_by(|a, b| b.owners.len().cmp(&a.owners.len()).then(deal(b).total_cmp(&deal(a))));
    buy.truncate(KEEP_BUY);
    Together { everyone, buy }
}

/// The group: you plus these friends (friends with private game details are skipped).
pub fn group(library: &Library, friends: &FriendsData, ids: &[String]) -> Result<Vec<Member>, String> {
    if friends.owner != library.steam_id {
        return Err("Load your friends first.".into());
    }
    let me = Member {
        steam_id: library.steam_id.clone(),
        games: library.games.iter().map(|g| (g.appid, g.playtime_minutes)).collect(),
    };
    let mut members = vec![me];
    for id in ids {
        if let Some(f) = friends.friends.iter().find(|f| &f.steam_id == id && !f.private) {
            members.push(Member { steam_id: f.steam_id.clone(), games: f.games.iter().copied().collect() });
        }
    }
    if members.len() < 2 {
        return Err("Pick at least one friend (with public game details).".into());
    }
    Ok(members)
}

/// Looks up the store details that are missing or old, then builds the lists.
pub fn find(
    steam: &Steam,
    library: &Library,
    friends: &FriendsData,
    ids: &[String],
    on_status: &mut dyn FnMut(&str),
) -> Result<Together, String> {
    let members = group(library, friends, ids)?;
    let (everyone, buy) = candidates(&members);
    let mut cache: BTreeMap<u32, StoreInfo> = store::read_data("store_cache.json")?;
    let t = now();
    let todo: Vec<u32> = everyone
        .iter()
        .chain(&buy)
        .copied()
        .filter(|id| cache.get(id).is_none_or(|i| t.saturating_sub(i.checked_at) > FRESH_FOR))
        .collect();
    if !todo.is_empty() {
        on_status(&format!("Checking {} games in the Steam store…", todo.len()));
        let country = if library.country.is_empty() { "US" } else { library.country.as_str() };
        let chunks: Vec<&[u32]> = todo.chunks(100).collect();
        let mut failed = None;
        run_parallel(
            &chunks,
            |chunk| steam.store_items(chunk, country),
            |i, result| {
                match result {
                    Ok(items) => {
                        // Not in the answer = not in the store: remember that too.
                        for &id in chunks[i] {
                            cache.insert(id, StoreInfo { checked_at: t, ..Default::default() });
                        }
                        for item in &items {
                            cache.insert(item.appid, StoreInfo::from_item(item, t));
                        }
                    }
                    Err(e) => failed = Some(e),
                }
                true
            },
        );
        store::write_data("store_cache.json", &cache)?;
        if let Some(e) = failed {
            // Show what we have; only fail when we have nothing at all.
            if everyone.iter().chain(&buy).all(|id| !cache.contains_key(id)) {
                return Err(e);
            }
        }
    }
    Ok(build(&members, &cache))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multiplayer_modes() {
        // Portal: single-player only.
        assert_eq!(modes(&[2], &[22]), None);
        // Portal 2: co-op online and split screen, Remote Play Together.
        let p2 = modes(&[2, 1, 9, 38, 39, 24], &[22, 44]).unwrap();
        assert_eq!(p2.labels, vec!["Online co-op", "Split screen", "Remote Play Together"]);
        assert!(p2.coop && !p2.pvp);
        // Apex Legends: online co-op + PvP.
        let apex = modes(&[1, 49, 36, 9, 38], &[]).unwrap();
        assert_eq!(apex.labels, vec!["Online co-op", "Online PvP"]);
        assert!(apex.coop && apex.pvp);
        // Split screen only, no Remote Play: friends far away can't play it.
        assert_eq!(modes(&[1, 9, 39, 24], &[]), None);
        // ...but with Remote Play Together they can.
        assert_eq!(modes(&[1, 9, 39, 24], &[44]).unwrap().labels, vec!["Split screen", "Remote Play Together"]);
        // Old game with only "Multi-player".
        assert_eq!(modes(&[1], &[]).unwrap().labels, vec!["Multiplayer"]);
    }

    fn member(id: &str, games: &[(u32, u64)]) -> Member {
        Member { steam_id: id.into(), games: games.iter().copied().collect() }
    }

    fn info(players: &[u32], cents: Option<u64>, free: bool) -> StoreInfo {
        StoreInfo {
            name: "x".into(),
            game: true,
            players: players.to_vec(),
            price_cents: cents,
            free,
            ..Default::default()
        }
    }

    #[test]
    fn groups_and_ranks() {
        let members = vec![
            member("me", &[(1, 600), (2, 60), (3, 0), (5, 10), (6, 10), (7, 10)]),
            member("a", &[(1, 30), (2, 0), (3, 10), (5, 0), (6, 0), (7, 0)]),
            member("b", &[(1, 0), (2, 900), (4, 5)]),
            member("c", &[(1, 1), (8, 1)]),
        ];
        let cache: BTreeMap<u32, StoreInfo> = [
            (1, info(&[1, 38], Some(1999), false)), // everyone, multiplayer
            (2, info(&[1, 36], Some(2999), false)), // 3 of 4 own it
            (3, info(&[2], Some(500), false)),      // single-player: never
            (5, info(&[38], Some(2500), false)),    // 2 of 4, expensive
            (6, info(&[38], None, true)),           // 2 of 4, free
            (7, info(&[38], Some(499), false)),     // 2 of 4, cheap
        ]
        .into();
        let t = build(&members, &cache);
        assert_eq!(t.everyone.iter().map(|g| g.appid).collect::<Vec<_>>(), vec![1]);
        assert_eq!(t.everyone[0].missing.len(), 0);
        // Most owners first, then free, cheap, expensive. Game 4 and 8: only 1 owner (< half).
        assert_eq!(t.buy.iter().map(|g| g.appid).collect::<Vec<_>>(), vec![2, 6, 7, 5]);
        assert_eq!(t.buy[0].missing, vec!["c".to_string()]);
        assert!(t.buy[1].cheap && t.buy[2].cheap && !t.buy[3].cheap);
    }

    #[test]
    fn a_played_cheap_game_beats_an_unplayed_free_one() {
        let members = vec![member("me", &[(1, 0), (2, 300 * 60)]), member("a", &[])];
        let mut played = info(&[38], Some(799), false);
        played.review_percent = 95.0;
        let mut free = info(&[38], None, true);
        free.review_percent = 70.0;
        let cache: BTreeMap<u32, StoreInfo> = [(1, free), (2, played)].into();
        let t = build(&members, &cache);
        assert_eq!(t.buy.iter().map(|g| g.appid).collect::<Vec<_>>(), vec![2, 1]);
    }
}
