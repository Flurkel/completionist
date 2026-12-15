//! Suggests games to buy: similar to the games you play most, well reviewed,
//! with achievements, and not too hard to 100%.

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
const KEEP: usize = 15;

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

pub fn find(steam: &Steam, library: &Library, on_status: &mut dyn FnMut(&str)) -> Result<Suggestions, String> {
    let country = if library.country.is_empty() { "US" } else { library.country.as_str() };

    // 1. The games you like: played a lot, and even more when you completed much of them.
    on_status("Looking at the games you like…");
    let mut liked: Vec<(u32, f64)> = visible(library)
        .filter(|g| g.playtime_minutes >= 120)
        .map(|g| (g.appid, (1.0 + g.playtime_minutes as f64 / 60.0).ln() * (0.5 + g.completion())))
        .collect();
    liked.sort_by(|a, b| b.1.total_cmp(&a.1));
    liked.truncate(15);
    if liked.is_empty() {
        return Err("Play a few games first (at least 2 hours), then I can find games like them.".into());
    }
    let liked_items = steam.store_items(&liked.iter().map(|(id, _)| *id).collect::<Vec<_>>(), country)?;
    let liked_vectors: Vec<(u32, HashMap<u32, f64>)> = liked_items.iter().map(|i| (i.appid, tag_vector(i))).collect();

    let mut taste: HashMap<u32, f64> = HashMap::new();
    for (appid, weight) in &liked {
        if let Some((_, v)) = liked_vectors.iter().find(|(id, _)| id == appid) {
            for (tag, w) in v {
                *taste.entry(*tag).or_default() += weight * w;
            }
        }
    }
    let mut top_tags: Vec<(u32, f64)> =
        taste.iter().filter(|(t, _)| !TOO_GENERAL.contains(t)).map(|(t, w)| (*t, *w)).collect();
    top_tags.sort_by(|a, b| b.1.total_cmp(&a.1));
    top_tags.truncate(5);

    // 2. Popular store games with those tags that you don't own yet.
    on_status("Searching the Steam store…");
    let owned: HashSet<u32> = library.games.iter().map(|g| g.appid).collect();
    let mut candidates: Vec<u32> = Vec::new();
    for (tag, _) in &top_tags {
        for appid in steam.store_games_with_tag(*tag, 60, country).unwrap_or_default() {
            if !owned.contains(&appid) && !candidates.contains(&appid) {
                candidates.push(appid);
            }
        }
    }
    let items = steam.store_items(&candidates, country)?;

    // 3. Keep good games with achievements, and rank them by how much they fit your taste.
    let mut ranked: Vec<(f64, StoreItem, HashMap<u32, f64>)> = items
        .into_iter()
        .filter(|i| i.item_type == 0 && i.visible && i.has_achievements() && !i.is_adult())
        .filter_map(|i| {
            let r = i.reviews.as_ref()?.summary_filtered.as_ref()?;
            (r.review_count >= MIN_REVIEWS && r.percent_positive >= MIN_POSITIVE).then_some(())?;
            let v = tag_vector(&i);
            let score = similarity(&taste, &v) * r.percent_positive / 100.0;
            Some((score, i, v))
        })
        .collect();
    ranked.sort_by(|a, b| b.0.total_cmp(&a.0));
    ranked.truncate(30);

    // 4. How hard is 100% in each of them?
    on_status("Checking how hard their achievements are…");
    let mut rarity: Vec<Option<(Option<f64>, usize)>> = vec![None; ranked.len()];
    run_parallel(
        &ranked,
        |(_, item, _)| steam.global_percentages(item.appid),
        |i, result| {
            if let Ok(p) = result {
                rarity[i] = Some((stats::rate(p.values().map(|&v| Some(v))), p.len()));
            }
            true
        },
    );

    let names = steam.tag_names().unwrap_or_default();
    let liked_names: HashMap<u32, String> =
        library.games.iter().filter(|g| liked.iter().any(|(id, _)| *id == g.appid)).map(|g| (g.appid, g.name.clone())).collect();

    let mut items: Vec<(f64, Suggestion)> = ranked
        .into_iter()
        .zip(rarity)
        .filter_map(|((fit, item, v), rarity)| {
            let (difficulty, achievements) = rarity?;
            if achievements == 0 {
                return None;
            }
            let ease = difficulty.map(|d| (10.0 - d) / 9.0).unwrap_or(0.4);
            let r = item.reviews.as_ref()?.summary_filtered.as_ref()?;
            let score = 0.55 * fit + 0.25 * r.percent_positive / 100.0 + 0.2 * ease;
            let (because_appid, _) = liked_vectors
                .iter()
                .map(|(id, lv)| (*id, similarity(lv, &v)))
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .unwrap_or((0, 0.0));
            let mut shared: Vec<(&u32, &f64)> =
                v.iter().filter(|(t, _)| taste.contains_key(t) && !TOO_GENERAL.contains(t)).collect();
            shared.sort_by(|a, b| b.1.total_cmp(a.1));
            let tags = shared.into_iter().filter_map(|(t, _)| names.get(t).cloned()).take(3).collect();
            Some((
                score,
                Suggestion {
                    appid: item.appid,
                    name: item.name.clone(),
                    image: item.header_url(),
                    price: item.price_text(),
                    review_percent: r.percent_positive,
                    review_count: r.review_count,
                    difficulty,
                    achievements,
                    because_appid,
                    because_name: liked_names.get(&because_appid).cloned().unwrap_or_default(),
                    tags,
                },
            ))
        })
        .collect();
    items.sort_by(|a, b| b.0.total_cmp(&a.0));
    let suggestions = Suggestions {
        owner: library.steam_id.clone(),
        created: now(),
        items: items.into_iter().take(KEEP).map(|(_, s)| s).collect(),
    };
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
}
