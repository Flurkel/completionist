//! Calculations: overall progress, what to play next, and the weekday/weekend plan.

use crate::store::{Achievement, Game, Lengths, Library};

pub struct Progress {
    pub total_games: usize,
    pub played_games: usize,
    pub with_achievements: usize,
    /// Games with achievements where you unlocked at least one.
    pub started: usize,
    pub perfect: usize,
    /// Average completion of started games (the same way Steam calculates it).
    pub average_completion: f64,
    pub achievements_unlocked: usize,
    pub achievements_total: usize,
    pub total_minutes: u64,
    /// Games with achievements, grouped: 0%, 1-49%, 50-89%, 90-99%, 100%.
    pub buckets: [usize; 5],
    /// Games whose achievements could not be loaded yet.
    pub not_loaded: usize,
}

/// The games that count: everything except the games you hid.
pub fn visible(library: &Library) -> impl Iterator<Item = &Game> {
    library.games.iter().filter(|g| !g.hidden)
}

pub fn progress(library: &Library) -> Progress {
    let games: Vec<&Game> = visible(library).collect();
    let with: Vec<&Game> = games.iter().copied().filter(|g| g.has_achievements()).collect();
    let started: Vec<&&Game> = with.iter().filter(|g| g.unlocked() > 0).collect();

    let mut buckets = [0; 5];
    for g in &with {
        let pct = g.completion() * 100.0;
        let i = if g.unlocked() == 0 {
            0
        } else if g.is_perfect() {
            4
        } else if pct >= 90.0 {
            3
        } else if pct >= 50.0 {
            2
        } else {
            1
        };
        buckets[i] += 1;
    }

    Progress {
        total_games: games.len(),
        played_games: games.iter().filter(|g| g.playtime_minutes > 0).count(),
        with_achievements: with.len(),
        started: started.len(),
        perfect: buckets[4],
        average_completion: if started.is_empty() {
            0.0
        } else {
            started.iter().map(|g| g.completion()).sum::<f64>() / started.len() as f64
        },
        achievements_unlocked: with.iter().map(|g| g.unlocked()).sum(),
        achievements_total: with.iter().map(|g| g.total()).sum(),
        total_minutes: games.iter().map(|g| g.playtime_minutes).sum(),
        buckets,
        not_loaded: games.iter().filter(|g| g.achievements.is_none()).count(),
    }
}

/// How hard it is to get 100% in a game, from 1 (very easy) to 10 (very hard).
///
/// Based on Steam's worldwide stats: for every achievement, the % of all players who have it.
/// To get 100% you need every achievement, so the score follows the rarest one
/// (on a log scale: 50% ≈ 2, 10% = 4, 1% = 7, 0.1% = 10), plus up to +1 for very long
/// achievement lists (grind). `None` when Steam has no stats for most achievements.
/// Achievements you marked as impossible are left out.
pub fn difficulty(game: &Game) -> Option<f64> {
    rate(game.counted().map(|a| a.global_percent))
}

/// The same rating, but only for the achievements you still need.
pub fn difficulty_left(game: &Game) -> Option<f64> {
    rate(game.counted().filter(|a| !a.unlocked).map(|a| a.global_percent))
}

/// The rating for a list of global unlock percentages (also used for store games).
pub fn rate(percents: impl Iterator<Item = Option<f64>>) -> Option<f64> {
    let all: Vec<Option<f64>> = percents.collect();
    let known: Vec<f64> = all.iter().flatten().copied().collect();
    // Only rate when we know (almost) every achievement.
    if known.is_empty() || (known.len() as f64) < all.len() as f64 * 0.8 {
        return None;
    }
    // To get 100% you need ALL achievements, so the rarest one decides how hard it is.
    let rarest = known.iter().copied().fold(f64::INFINITY, f64::min);
    let base = rarity_score(rarest);
    let grind = ((all.len() as f64 - 50.0) / 150.0).clamp(0.0, 1.0);
    Some(((base + grind).clamp(1.0, 10.0) * 10.0).round() / 10.0)
}

/// 100% of players → 1, 10% → 4, 1% → 7, 0.1% or less → 10.
fn rarity_score(percent: f64) -> f64 {
    let p = percent.clamp(0.1, 100.0);
    (1.0 + 9.0 * (2.0 - p.log10()) / 3.0).clamp(1.0, 10.0)
}

pub fn difficulty_label(score: f64) -> &'static str {
    match score {
        s if s <= 2.5 => "Very easy",
        s if s <= 4.5 => "Easy",
        s if s <= 6.5 => "Medium",
        s if s <= 8.5 => "Hard",
        _ => "Very hard",
    }
}

pub struct Recommendation<'a> {
    pub game: &'a Game,
    pub score: f64,
}

/// Picks unfinished games that look easiest to finish:
/// high completion, few achievements left, and the ones left are not too rare.
pub fn recommend(library: &Library) -> Vec<Recommendation<'_>> {
    let mut list: Vec<Recommendation> = visible(library)
        .filter(|g| g.has_achievements() && !g.is_perfect())
        .map(|game| Recommendation { game, score: score(game) })
        .collect();
    list.sort_by(|a, b| b.score.total_cmp(&a.score));
    list
}

fn score(game: &Game) -> f64 {
    let completion = game.completion() * 100.0; // 0-100
    // "Ease": the average global unlock % of the achievements you still need.
    let percents: Vec<f64> = game.counted().filter(|a| !a.unlocked).filter_map(|a| a.global_percent).collect();
    let ease = if percents.is_empty() {
        25.0
    } else {
        percents.iter().sum::<f64>() / percents.len() as f64
    };
    let left_penalty = game.remaining().min(50) as f64 * 0.5;
    let rare_penalty = match game.rarest_left() {
        Some(p) if p < 1.0 => 15.0,
        Some(p) if p < 5.0 => 5.0,
        _ => 0.0,
    };
    0.6 * completion + 0.4 * ease - left_penalty - rare_penalty
}

pub struct PlanEntry<'a> {
    pub game: &'a Game,
    /// Hours to 100% (from game_lengths.json).
    pub length_hours: f64,
    /// Estimated hours still needed.
    pub remaining_hours: f64,
}

pub struct Plan<'a> {
    pub weekday: Vec<PlanEntry<'a>>,
    pub weekend: Vec<PlanEntry<'a>>,
    /// Unfinished games without a length yet, best candidates first.
    pub unknown: Vec<&'a Game>,
}

/// Remaining time = length x the part of the achievements you still need.
pub fn remaining_hours(game: &Game, length_hours: f64) -> f64 {
    if game.is_perfect() {
        return 0.0;
    }
    (length_hours * (1.0 - game.completion())).max(0.5)
}

/// A guess of how long a game takes to 100%, from your own playtime: the hours you played so
/// far, divided by the part of the work you did. Rarer achievements count as more work (their
/// XP), so a game where only the hard ones are left gets a longer guess.
/// Gives (hours to 100%, hours left). None when there is too little to go on: less than an
/// hour played, fewer than 2 achievements, or less than 5% of the work done. At least
/// 10 minutes per achievement still needed: idle games unlock a lot with little playtime, and
/// the last achievements are rarely the quick ones.
pub fn guess_hours(game: &Game) -> Option<(f64, f64)> {
    if !game.has_achievements() || game.is_perfect() {
        return None;
    }
    let played = game.playtime_minutes as f64 / 60.0;
    let (mut done, mut all) = (0.0, 0.0);
    for a in game.counted() {
        let work = crate::level::achievement_xp(a) as f64;
        all += work;
        if a.unlocked {
            done += work;
        }
    }
    if played < 1.0 || game.unlocked() < 2 || all <= 0.0 || done / all < 0.05 {
        return None;
    }
    let still_needed = game.counted().filter(|a| !a.unlocked).count() as f64;
    // At most 5000 hours LEFT. (Capping the total instead gave "0.5 h left" for games
    // played more than 5000 hours.)
    let left = (played / (done / all) - played).max(still_needed / 6.0).min(5000.0);
    let round = |h: f64| (h * 2.0).round() / 2.0;
    Some((round(played + left).max(0.5), round(left).max(0.5)))
}

/// The easiest achievements you still need (the ones most players have first), over all games
/// you didn't hide. `started_only`: only in games where you have at least one achievement.
/// Only achievements that count and that Steam has a % for.
pub fn easy_wins(library: &Library, started_only: bool, count: usize) -> Vec<(&Game, &Achievement)> {
    let mut list: Vec<(&Game, &Achievement, f64)> = visible(library)
        .filter(|g| !started_only || g.unlocked() > 0)
        .flat_map(|g| g.counted().filter(|a| !a.unlocked).filter_map(move |a| a.global_percent.map(|p| (g, a, p))))
        .collect();
    list.sort_by(|a, b| b.2.total_cmp(&a.2).then_with(|| a.0.name.cmp(&b.0.name)));
    list.into_iter().take(count).map(|(g, a, _)| (g, a)).collect()
}

/// Unfinished games without a time to 100% (`known` says which have one): started games first
/// (they are the ones you can plan soonest), then the best candidates to finish.
pub fn without_length(library: &Library, known: impl Fn(u32) -> bool) -> Vec<&Game> {
    let mut list: Vec<&Game> = recommend(library)
        .into_iter()
        .map(|r| r.game)
        .filter(|g| !known(g.appid))
        .collect();
    // Stable sort: keeps the recommendation order inside both groups.
    list.sort_by_key(|g| g.unlocked() == 0);
    list
}

pub fn plan<'a>(library: &'a Library, lengths: &Lengths, weekday_max: f64) -> Plan<'a> {
    let mut plan = Plan { weekday: Vec::new(), weekend: Vec::new(), unknown: Vec::new() };
    for rec in recommend(library) {
        let game = rec.game;
        match lengths.get(&game.appid) {
            Some(len) => {
                let entry = PlanEntry {
                    game,
                    length_hours: len.hours,
                    remaining_hours: remaining_hours(game, len.hours),
                };
                if entry.remaining_hours <= weekday_max {
                    plan.weekday.push(entry);
                } else {
                    plan.weekend.push(entry);
                }
            }
            None => plan.unknown.push(game),
        }
    }
    plan.weekday.sort_by(|a, b| a.remaining_hours.total_cmp(&b.remaining_hours));
    plan.weekend.sort_by(|a, b| a.remaining_hours.total_cmp(&b.remaining_hours));
    plan
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Achievement;

    fn game(percents: &[(f64, bool)]) -> Game {
        Game {
            appid: 1,
            name: "Test".into(),
            playtime_minutes: 0,
            last_played: 0,
            achievements: Some(
                percents
                    .iter()
                    .enumerate()
                    .map(|(i, &(p, unlocked))| Achievement {
                        api_name: format!("A{i}"),
                        name: format!("A{i}"),
                        description: String::new(),
                        unlocked,
                        unlock_time: 0,
                        global_percent: Some(p),
                        icon: String::new(),
                        icon_gray: String::new(),
                        hidden: false,
                        set: 0,
                        impossible: false,
                        dlc_locked: false,
                    })
                    .collect(),
            ),
            stale: false,
            image: String::new(),
            rarity_loaded: true,
            schema_loaded: true,
            sets: Vec::new(),
            info_version: crate::store::INFO_VERSION,
            checked_at: 0,
            added: None,
            hidden: false,
        }
    }

    #[test]
    fn rarity_scale() {
        assert!((rarity_score(100.0) - 1.0).abs() < 1e-9);
        assert!((rarity_score(10.0) - 4.0).abs() < 1e-9);
        assert!((rarity_score(1.0) - 7.0).abs() < 1e-9);
        assert!((rarity_score(0.1) - 10.0).abs() < 1e-9);
        assert!((rarity_score(0.0) - 10.0).abs() < 1e-9);
    }

    #[test]
    fn easy_and_hard_games() {
        let easy = game(&[(80.0, true), (70.0, true), (60.0, false)]);
        let hard = game(&[(80.0, true), (5.0, false), (0.2, false)]);
        let d_easy = difficulty(&easy).unwrap();
        let d_hard = difficulty(&hard).unwrap();
        assert!(d_easy < 2.5, "easy was {d_easy}");
        assert!(d_hard > 7.5, "hard was {d_hard}");
        assert_eq!(difficulty_label(d_easy), "Very easy");
        // Only the 60% achievement is left, so what's left is very easy.
        assert!(difficulty_left(&easy).unwrap() < 2.5);
    }

    #[test]
    fn no_rating_without_stats() {
        let mut g = game(&[(50.0, false), (50.0, false)]);
        for a in g.achievements.as_mut().unwrap() {
            a.global_percent = None;
        }
        assert_eq!(difficulty(&g), None);
        assert_eq!(difficulty(&game(&[])), None);
    }

    #[test]
    fn grind_adds_a_little() {
        let few = game(&[(30.0, false); 10]);
        let many = game(&[(30.0, false); 200]);
        let diff = difficulty(&many).unwrap() - difficulty(&few).unwrap();
        assert!((diff - 1.0).abs() < 0.11, "diff was {diff}");
    }

    #[test]
    fn games_without_length_started_first() {
        let with_id = |appid, percents: &[(f64, bool)]| Game { appid, ..game(percents) };
        let library = Library {
            steam_id: String::new(),
            synced_at: 0,
            persona: String::new(),
            avatar: String::new(),
            country: String::new(),
            games: vec![
                with_id(1, &[(90.0, false), (90.0, false)]),             // not started
                with_id(2, &[(50.0, true), (20.0, false)]),              // started
                with_id(3, &[(50.0, true), (20.0, false)]),              // started, has a length
                with_id(4, &[(50.0, true), (20.0, true)]),               // 100%: not in the plan
            ],
        };
        let mut lengths = Lengths::new();
        lengths.insert(3, crate::store::LengthEntry { name: "x".into(), hours: 5.0 });
        let ids: Vec<u32> = without_length(&library, |id| lengths.contains_key(&id)).iter().map(|g| g.appid).collect();
        assert_eq!(ids, vec![2, 1]);
    }

    #[test]
    fn guesses_from_playtime() {
        let with_time = |minutes, percents: &[(f64, bool)]| Game { playtime_minutes: minutes, ..game(percents) };
        // 10 h for half the work (all achievements the same rarity): 20 h in total, 10 h left.
        let half = with_time(600, &[(50.0, true), (50.0, true), (50.0, false), (50.0, false)]);
        assert_eq!(guess_hours(&half), Some((20.0, 10.0)));
        // Rarer achievements left = more work left.
        let rare_left = with_time(600, &[(50.0, true), (50.0, true), (0.5, false), (0.5, false)]);
        assert!(guess_hours(&rare_left).unwrap().1 > 10.0);
        // An idle game: 1 h played, 30 of 40 done. Not 20 minutes: at least 10 minutes per
        // achievement still needed (10 left = 1.7 h, rounded to 1.5).
        let mut list = vec![(50.0, true); 30];
        list.extend(vec![(50.0, false); 10]);
        assert_eq!(guess_hours(&with_time(60, &list)), Some((2.5, 1.5)));
        // Played 10,000 hours, half done: still a long way to go, not "0.5 h left".
        let long = [(50.0, true), (50.0, true), (50.0, false), (50.0, false)];
        assert_eq!(guess_hours(&with_time(600_000, &long)), Some((15000.0, 5000.0)));
        assert_eq!(guess_hours(&with_time(240_000, &long)), Some((8000.0, 4000.0)));
        // Too little to go on: under an hour, or nothing done yet.
        assert_eq!(guess_hours(&with_time(30, &[(50.0, true), (50.0, true), (50.0, false)])), None);
        assert_eq!(guess_hours(&with_time(600, &[(50.0, false), (50.0, false)])), None);
    }

    #[test]
    fn easy_wins_most_players_first() {
        let with_id = |appid, name: &str, percents: &[(f64, bool)]| Game { appid, name: name.into(), ..game(percents) };
        let mut hidden_game = with_id(4, "Hidden", &[(99.0, false)]);
        hidden_game.hidden = true;
        let mut impossible = with_id(5, "Broken", &[(98.0, false), (10.0, true)]);
        impossible.achievements.as_mut().unwrap()[0].impossible = true;
        let library = Library {
            steam_id: String::new(),
            synced_at: 0,
            persona: String::new(),
            avatar: String::new(),
            country: String::new(),
            games: vec![
                with_id(1, "Started", &[(80.0, true), (60.0, false), (5.0, false)]),
                with_id(2, "New", &[(90.0, false), (70.0, false)]),
                with_id(3, "Done", &[(50.0, true)]),
                hidden_game,
                impossible,
            ],
        };
        let all: Vec<(u32, f64)> = easy_wins(&library, false, 10).iter().map(|(g, a)| (g.appid, a.global_percent.unwrap())).collect();
        assert_eq!(all, vec![(2, 90.0), (2, 70.0), (1, 60.0), (1, 5.0)]);
        let started: Vec<u32> = easy_wins(&library, true, 1).iter().map(|(g, _)| g.appid).collect();
        assert_eq!(started, vec![1]);
    }

    #[test]
    fn old_settings_get_default_play_time() {
        let s: crate::store::Settings = serde_json::from_str(r#"{"profile":"x","weekday_max":8.0}"#).unwrap();
        assert_eq!(s.play_time, crate::store::PlayTime::default());
        assert!(s.play_time.is_valid());
        assert!(!crate::store::PlayTime { weekday: 25.0, weekend: 1.0 }.is_valid());
        assert!(!crate::store::PlayTime { weekday: f64::NAN, weekend: 1.0 }.is_valid());
    }
}
