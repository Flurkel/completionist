//! Discover tab: games to buy, free games, and games you already own but never played.
//!
//! How it decides:
//! 1. Your taste: the Steam tags of the games you like (many hours, high completion,
//!    and a bit more for games you played lately).
//! 2. Search the store: best sellers for each favourite tag, and for PAIRS of favourite tags
//!    (a pair like "Roguelike + Deckbuilding" is much more personal than "Action" alone),
//!    and the same for free games.
//! 3. Keep good games with achievements. Rank them by how well they fit your taste, their
//!    reviews and how easy 100% is. Very famous games get a small minus: you know them already.
//! 4. Pick a varied list: no near-copies, at most 2 games "because of" the same game of yours.
//! 5. Games shown last time count a bit less, so "Find new suggestions" brings new ones.

use crate::pool::run_parallel;
use crate::stats::{self, visible};
use crate::steam::{Steam, StoreItem};
use crate::store::{self, Library};
use crate::sync::now;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Tags that fit almost every game; they make bad searches (still used for matching).
const TOO_GENERAL: [u32; 3] = [492, 4182, 3859]; // Indie, Singleplayer, Multiplayer
const MIN_REVIEWS: u64 = 200;
const MIN_POSITIVE: f64 = 75.0;
/// Free games get many quick reviews: ask a bit more of them.
const MIN_REVIEWS_FREE: u64 = 500;
const MIN_POSITIVE_FREE: f64 = 70.0;
const KEEP_BUY: usize = 12;
const KEEP_FREE: usize = 6;
const KEEP_OWNED: usize = 6;
/// Up to this price (in cents) a game counts as cheap.
const CHEAP_CENTS: u64 = 1000;
/// Games with this many reviews are known by everybody.
const FAMOUS: u64 = 300_000;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Suggestions {
    pub owner: String,
    pub created: u64,
    pub items: Vec<Suggestion>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub appid: u32,
    pub name: String,
    pub image: String,
    pub price: String,
    pub review_percent: f64,
    pub review_count: u64,
    pub difficulty: Option<f64>,
    pub achievements: usize,
    /// The game of yours it is most like.
    pub because_appid: u32,
    pub because_name: String,
    /// A few tags you like that this game has, like ["Puzzle", "Relaxing"].
    pub tags: Vec<String>,
    /// "buy", "free" or "owned" (in your library, never played).
    #[serde(default = "default_group")]
    pub group: String,
    /// How well it fits your taste, 0-100.
    #[serde(default)]
    pub match_percent: u32,
}

fn default_group() -> String {
    "buy".into()
}

pub fn load() -> Result<Suggestions, String> {
    store::read_data("suggestions.json")
}

/// Tag weights of a store game, scaled so the strongest tag is 1.0.
fn tag_vector(item: &StoreItem) -> HashMap<u32, f64> {
    let max = item.tags.iter().map(|t| t.weight).fold(0.0, f64::max);
    if max <= 0.0 {
        return item.tagids.iter().map(|&t| (t, 1.0)).collect();
    }
    item.tags.iter().map(|t| (t.tagid, t.weight / max)).collect()
}

/// How alike two tag lists are: 0 (nothing in common) to 1 (the same).
fn similarity(a: &HashMap<u32, f64>, b: &HashMap<u32, f64>) -> f64 {
    let dot: f64 = a.iter().filter_map(|(t, w)| b.get(t).map(|v| w * v)).sum();
    let len = |v: &HashMap<u32, f64>| v.values().map(|w| w * w).sum::<f64>().sqrt();
    let l = len(a) * len(b);
    if l == 0.0 { 0.0 } else { dot / l }
}

/// Good reviews, and enough of them to trust: 0 to 1.
fn quality(percent: f64, count: u64) -> f64 {
    let trust = ((count.max(1) as f64).log10() / 4.0).min(1.0); // 10,000 reviews = full trust
    percent / 100.0 * trust
}

/// A candidate with its score, before the varied pick.
struct Scored {
    score: f64,
    tags: HashMap<u32, f64>,
    suggestion: Suggestion,
}

/// Takes the best `keep`, but each next pick loses points when it looks like a game already
/// picked, and a 3rd game "because of" the same game of yours is (almost) never taken.
fn pick_varied(mut list: Vec<Scored>, keep: usize) -> Vec<Suggestion> {
    let mut out: Vec<Scored> = Vec::new();
    while out.len() < keep && !list.is_empty() {
        let best = list
            .iter()
            .enumerate()
            .map(|(i, c)| {
                let alike = out.iter().map(|o| similarity(&o.tags, &c.tags)).fold(0.0, f64::max);
                let same_reason =
                    out.iter().filter(|o| o.suggestion.because_appid == c.suggestion.because_appid).count();
                let cap = if same_reason >= 2 { 1.0 } else { 0.0 };
                (i, c.score - 0.15 * alike - cap)
            })
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(i, _)| i)
            .unwrap_or(0);
        out.push(list.swap_remove(best));
    }
    out.into_iter().map(|c| c.suggestion).collect()
}

/// Your taste: tag weights from the games you like, and those games' own tag lists.
struct Taste {
    tags: HashMap<u32, f64>,
    liked: Vec<(u32, HashMap<u32, f64>)>,
    names: HashMap<u32, String>,
}

impl Taste {
    /// The game of yours this one is most like.
    fn because(&self, v: &HashMap<u32, f64>) -> (u32, String) {
        let (id, _) = self
            .liked
            .iter()
            .map(|(id, lv)| (*id, similarity(lv, v)))
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap_or((0, 0.0));
        (id, self.names.get(&id).cloned().unwrap_or_default())
    }

    /// Up to 3 tag names you like that this game has, strongest first.
    fn shared_tags(&self, v: &HashMap<u32, f64>, tag_names: &HashMap<u32, String>) -> Vec<String> {
        let mut shared: Vec<(&u32, &f64)> =
            v.iter().filter(|(t, _)| self.tags.contains_key(t) && !TOO_GENERAL.contains(t)).collect();
        shared.sort_by(|a, b| b.1.total_cmp(a.1));
        shared.into_iter().filter_map(|(t, _)| tag_names.get(t).cloned()).take(3).collect()
    }
}

fn taste(steam: &Steam, library: &Library, country: &str) -> Result<Taste, String> {
    let t = now();
    let mut liked: Vec<(u32, f64)> = visible(library)
        .filter(|g| g.playtime_minutes >= 120)
        .map(|g| {
            let lately = if g.last_played > 0 && t.saturating_sub(g.last_played) < 60 * 86400 { 1.3 } else { 1.0 };
            (g.appid, (1.0 + g.playtime_minutes as f64 / 60.0).ln() * (0.5 + g.completion()) * lately)
        })
        .collect();
    liked.sort_by(|a, b| b.1.total_cmp(&a.1));
    liked.truncate(25);
    if liked.is_empty() {
        return Err("Play a few games first (at least 2 hours), then I can find games like them.".into());
    }
    let items = steam.store_items(&liked.iter().map(|(id, _)| *id).collect::<Vec<_>>(), country)?;
    let vectors: Vec<(u32, HashMap<u32, f64>)> = items.iter().map(|i| (i.appid, tag_vector(i))).collect();
    let mut tags: HashMap<u32, f64> = HashMap::new();
    for (appid, weight) in &liked {
        if let Some((_, v)) = vectors.iter().find(|(id, _)| id == appid) {
            for (tag, w) in v {
                *tags.entry(*tag).or_default() += weight * w;
            }
        }
    }
    let names = library
        .games
        .iter()
        .filter(|g| liked.iter().any(|(id, _)| *id == g.appid))
        .map(|g| (g.appid, g.name.clone()))
        .collect();
    Ok(Taste { tags, liked: vectors, names })
}

/// The store searches: (tags that must all match, how many, free only).
fn searches(top: &[u32]) -> Vec<(Vec<u32>, u32, bool)> {
    let mut out: Vec<(Vec<u32>, u32, bool)> = top.iter().take(6).map(|&t| (vec![t], 50, false)).collect();
    // Pairs of the 5 strongest tags, strongest pairs first (top is sorted already).
    let mut pairs = Vec::new();
    for (i, &a) in top.iter().take(5).enumerate() {
        for &b in top.iter().take(5).skip(i + 1) {
            pairs.push(vec![a, b]);
        }
    }
    out.extend(pairs.iter().take(6).map(|p| (p.clone(), 30, false)));
    out.extend(top.iter().take(5).map(|&t| (vec![t], 30, true)));
    out.extend(pairs.iter().take(3).map(|p| (p.clone(), 20, true)));
    out
}

pub fn find(steam: &Steam, library: &Library, on_status: &mut dyn FnMut(&str)) -> Result<Suggestions, String> {
    let country = if library.country.is_empty() { "US" } else { library.country.as_str() };
    let shown_before: HashSet<u32> = match load() {
        Ok(old) if old.owner == library.steam_id => old.items.iter().map(|s| s.appid).collect(),
        _ => HashSet::new(),
    };

    // 1. Your taste.
    on_status("Looking at the games you like…");
    let taste = taste(steam, library, country)?;
    let mut top: Vec<(u32, f64)> =
        taste.tags.iter().filter(|(t, _)| !TOO_GENERAL.contains(t)).map(|(t, w)| (*t, *w)).collect();
    top.sort_by(|a, b| b.1.total_cmp(&a.1));
    let top: Vec<u32> = top.into_iter().take(8).map(|(t, _)| t).collect();

    // 2. Search the store (a few searches at the same time).
    on_status("Searching the Steam store…");
    let owned: HashSet<u32> = library.games.iter().map(|g| g.appid).collect();
    let queries = searches(&top);
    let mut from_pair: HashSet<u32> = HashSet::new();
    let mut candidates: Vec<u32> = Vec::new();
    run_parallel(
        &queries,
        |(tags, count, free)| steam.store_games_with_tags(tags, *count, *free, country),
        |i, result| {
            for appid in result.unwrap_or_default() {
                if owned.contains(&appid) {
                    continue;
                }
                if queries[i].0.len() > 1 {
                    from_pair.insert(appid);
                }
                if !candidates.contains(&appid) {
                    candidates.push(appid);
                }
            }
            true
        },
    );
    let items = steam.store_items(&candidates, country)?;

    // 3. Keep good games with achievements; a first ranking (before the slower difficulty check).
    let mut buy: Vec<(f64, StoreItem, HashMap<u32, f64>)> = Vec::new();
    let mut free: Vec<(f64, StoreItem, HashMap<u32, f64>)> = Vec::new();
    for item in items {
        if item.item_type != 0 || !item.visible || !item.has_achievements() || item.is_adult() {
            continue;
        }
        let Some(r) = item.reviews.as_ref().and_then(|r| r.summary_filtered.as_ref()) else { continue };
        let (min_count, min_pct) = if item.is_free { (MIN_REVIEWS_FREE, MIN_POSITIVE_FREE) } else { (MIN_REVIEWS, MIN_POSITIVE) };
        if r.review_count < min_count || r.percent_positive < min_pct {
            continue;
        }
        let v = tag_vector(&item);
        let pair = if from_pair.contains(&item.appid) { 0.05 } else { 0.0 };
        let score = 0.65 * similarity(&taste.tags, &v) + 0.25 * quality(r.percent_positive, r.review_count) + pair;
        if item.is_free { free.push((score, item, v)) } else { buy.push((score, item, v)) }
    }
    for list in [&mut buy, &mut free] {
        list.sort_by(|a, b| b.0.total_cmp(&a.0));
    }
    buy.truncate(36);
    free.truncate(18);

    // 4. How hard is 100% in each of them?
    on_status("Checking how hard their achievements are…");
    let checked: Vec<(bool, StoreItem, HashMap<u32, f64>)> = buy
        .into_iter()
        .map(|(_, i, v)| (false, i, v))
        .chain(free.into_iter().map(|(_, i, v)| (true, i, v)))
        .collect();
    let mut rarity: Vec<Option<(Option<f64>, usize)>> = vec![None; checked.len()];
    run_parallel(
        &checked,
        |(_, item, _)| steam.global_percentages(item.appid),
        |i, result| {
            if let Ok(p) = result {
                rarity[i] = Some((stats::rate(p.values().map(|&v| Some(v))), p.len()));
            }
            true
        },
    );

    let tag_names = steam.tag_names().unwrap_or_default();
    let mut scored_buy = Vec::new();
    let mut scored_free = Vec::new();
    for ((is_free, item, v), rarity) in checked.into_iter().zip(rarity) {
        let Some((difficulty, achievements)) = rarity else { continue };
        let Some(r) = item.reviews.as_ref().and_then(|r| r.summary_filtered.as_ref()) else { continue };
        if achievements == 0 {
            continue;
        }
        let fit = similarity(&taste.tags, &v);
        let ease = difficulty.map(|d| (10.0 - d) / 9.0).unwrap_or(0.4);
        let mut score = 0.55 * fit + 0.2 * quality(r.percent_positive, r.review_count) + 0.15 * ease;
        if from_pair.contains(&item.appid) {
            score += 0.04;
        }
        if !is_free && item.price_cents().is_some_and(|c| c <= CHEAP_CENTS) {
            score += 0.03;
        }
        if r.review_count >= FAMOUS {
            score -= 0.05;
        }
        if shown_before.contains(&item.appid) {
            score *= 0.85;
        }
        let (because_appid, because_name) = taste.because(&v);
        let suggestion = Suggestion {
            appid: item.appid,
            name: item.name.clone(),
            image: item.header_url(),
            price: item.price_text(),
            review_percent: r.percent_positive,
            review_count: r.review_count,
            difficulty,
            achievements,
            because_appid,
            because_name,
            tags: taste.shared_tags(&v, &tag_names),
            group: if is_free { "free" } else { "buy" }.into(),
            match_percent: (fit * 100.0).round() as u32,
        };
        let s = Scored { score, tags: v, suggestion };
        if is_free { scored_free.push(s) } else { scored_buy.push(s) }
    }

    // 5. Games you own but never played (no store search needed, only their tags).
    on_status("Looking for games you own but never played…");
    let unplayed: Vec<&store::Game> = visible(library)
        .filter(|g| g.has_achievements() && g.playtime_minutes < 60 && !g.is_perfect())
        .collect();
    let mut scored_owned = Vec::new();
    if !unplayed.is_empty() {
        let ids: Vec<u32> = unplayed.iter().map(|g| g.appid).collect();
        for item in steam.store_items(&ids, country).unwrap_or_default() {
            let Some(g) = unplayed.iter().find(|g| g.appid == item.appid) else { continue };
            let v = tag_vector(&item);
            let fit = similarity(&taste.tags, &v);
            let difficulty = stats::difficulty(g);
            let ease = difficulty.map(|d| (10.0 - d) / 9.0).unwrap_or(0.4);
            let review = item.reviews.as_ref().and_then(|r| r.summary_filtered.as_ref());
            let q = review.map_or(0.5, |r| quality(r.percent_positive, r.review_count));
            let (because_appid, because_name) = taste.because(&v);
            let suggestion = Suggestion {
                appid: g.appid,
                name: g.name.clone(),
                image: if g.image.is_empty() { item.header_url() } else { g.image.clone() },
                price: String::new(),
                review_percent: review.map_or(0.0, |r| r.percent_positive),
                review_count: review.map_or(0, |r| r.review_count),
                difficulty,
                achievements: g.total(),
                because_appid,
                because_name,
                tags: taste.shared_tags(&v, &tag_names),
                group: "owned".into(),
                match_percent: (fit * 100.0).round() as u32,
            };
            scored_owned.push(Scored { score: 0.6 * fit + 0.25 * ease + 0.15 * q, tags: v, suggestion });
        }
    }

    let mut items = Vec::new();
    for (mut list, keep) in [(scored_buy, KEEP_BUY), (scored_free, KEEP_FREE), (scored_owned, KEEP_OWNED)] {
        list.sort_by(|a, b| b.score.total_cmp(&a.score));
        items.extend(pick_varied(list, keep));
    }
    let suggestions = Suggestions { owner: library.steam_id.clone(), created: now(), items };
    store::write_data("suggestions.json", &suggestions)?;
    Ok(suggestions)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn similarity_range() {
        let a: HashMap<u32, f64> = [(1, 1.0), (2, 0.5)].into();
        let b: HashMap<u32, f64> = [(3, 1.0)].into();
        assert!((similarity(&a, &a) - 1.0).abs() < 1e-9);
        assert_eq!(similarity(&a, &b), 0.0);
        assert_eq!(similarity(&a, &HashMap::new()), 0.0);
    }

    fn scored(appid: u32, because: u32, score: f64, tag: u32) -> Scored {
        Scored {
            score,
            tags: [(tag, 1.0)].into(),
            suggestion: Suggestion {
                appid,
                name: String::new(),
                image: String::new(),
                price: String::new(),
                review_percent: 0.0,
                review_count: 0,
                difficulty: None,
                achievements: 1,
                because_appid: because,
                because_name: String::new(),
                tags: Vec::new(),
                group: default_group(),
                match_percent: 0,
            },
        }
    }

    #[test]
    fn varied_pick_limits_same_reason() {
        // Four great games all "because of" game 1, and one weaker game because of game 2.
        let list = vec![
            scored(10, 1, 0.9, 5),
            scored(11, 1, 0.89, 6),
            scored(12, 1, 0.88, 7),
            scored(13, 1, 0.87, 8),
            scored(20, 2, 0.5, 9),
        ];
        let picked: Vec<u32> = pick_varied(list, 3).iter().map(|s| s.appid).collect();
        assert_eq!(picked, vec![10, 11, 20]);
    }

    #[test]
    fn pair_searches_come_after_single_tags() {
        let q = searches(&[1, 2, 3, 4, 5, 6]);
        assert_eq!(q[0].0, vec![1]);
        assert!(q.iter().any(|(tags, _, free)| tags == &vec![1, 2] && !free));
        assert!(q.iter().any(|(_, _, free)| *free));
    }

    #[test]
    fn quality_needs_enough_reviews() {
        assert!(quality(95.0, 20) < quality(85.0, 20_000));
    }
}
