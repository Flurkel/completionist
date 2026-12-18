//! Turns the library into the JSON data that the app window (ui/app.js) shows.

use crate::history::{self, goal_progress};
use crate::level::{self, Tier};
use crate::stats;
use crate::store::{Achievement, Choices, Game, GoalKind, Lengths, Library, PlayTime};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// Where a game's time to 100% comes from, best first: the time you typed in yourself, the
/// time friends who got 100% played, or a guess from your own playtime (stats::guess_hours).
#[derive(Default)]
pub struct Times {
    pub own: Lengths,
    /// (hours, how many friends) per game, from friends::hundred_percent_hours.
    pub friends: BTreeMap<u32, (f64, usize)>,
}

/// One game's time to 100%: the hours, the hours left (unfinished games), where it comes from.
struct Estimate {
    hours: f64,
    left: Option<f64>,
    from: &'static str,
    friends: usize,
}

impl Times {
    fn for_game(&self, g: &Game) -> Option<Estimate> {
        let unfinished = g.has_achievements() && !g.is_perfect();
        let left = |h: f64| unfinished.then(|| stats::remaining_hours(g, h));
        if let Some(l) = self.own.get(&g.appid) {
            return Some(Estimate { hours: l.hours, left: left(l.hours), from: "own", friends: 0 });
        }
        if let Some(&(h, n)) = self.friends.get(&g.appid) {
            return Some(Estimate { hours: h, left: left(h), from: "friends", friends: n });
        }
        stats::guess_hours(g).map(|(hours, left)| Estimate { hours, left: Some(left), from: "guess", friends: 0 })
    }
}

/// Achievements this rare (in % of players) are probably impossible (removed events, bugs).
pub const MAYBE_IMPOSSIBLE_BELOW: f64 = 0.05;

/// `play_time`: the hours per day the user has (the Plan tab makes the week plan from it).
pub fn build(library: &Library, times: &Times, choices: &Choices, play_time: PlayTime, now: u64) -> Value {
    let p = stats::progress(library);
    let known: BTreeSet<u32> = library.games.iter().filter(|g| times.for_game(g).is_some()).map(|g| g.appid).collect();
    let no_length = stats::without_length(library, |id| known.contains(&id));
    let next: Vec<u32> = stats::recommend(library).iter().take(12).map(|r| r.game.appid).collect();
    let h = history::history(library, now, 40);
    let lv = level::summary(library, 8);

    let games: Vec<Value> = library.games.iter().map(|g| game_row(g, times)).collect();
    let goals: Vec<Value> = choices
        .goals
        .iter()
        .map(|goal| {
            let gp = goal_progress(library, goal, now);
            let reward = match &goal.kind {
                GoalKind::FinishGame { reward: Some(r), .. } => json!(r),
                _ => Value::Null,
            };
            json!({
                "id": goal.id,
                "type": match goal.kind {
                    GoalKind::FinishGame { .. } => "finishGame",
                    GoalKind::PerfectGames { .. } => "perfectGames",
                    GoalKind::Achievements { .. } => "achievements",
                },
                "title": gp.title,
                "current": gp.current,
                "target": gp.target,
                "complete": gp.complete,
                "appid": gp.appid,
                "reward": reward,
            })
        })
        .collect();

    json!({
        "steamId": library.steam_id,
        "persona": library.persona,
        "avatar": library.avatar,
        "syncedAt": library.synced_at,
        "playTime": { "weekday": play_time.weekday, "weekend": play_time.weekend },
        "planFirst": choices.plan_first,
        "planSkip": choices.plan_skip,
        "progress": {
            "totalGames": p.total_games,
            "playedGames": p.played_games,
            "withAchievements": p.with_achievements,
            "started": p.started,
            "perfect": p.perfect,
            "averageCompletion": p.average_completion,
            "achievementsUnlocked": p.achievements_unlocked,
            "achievementsTotal": p.achievements_total,
            "totalMinutes": p.total_minutes,
            "buckets": p.buckets,
            "notLoaded": p.not_loaded,
            "hidden": library.games.iter().filter(|g| g.hidden).count(),
        },
        "history": {
            "months": h.months.iter().map(|m| json!({
                "key": m.key, "achievements": m.achievements, "perfectGames": m.perfect_games,
            })).collect::<Vec<_>>(),
            "streak": h.streak,
            "bestStreak": h.best_streak,
            "thisWeek": h.this_week,
            "thisMonth": h.this_month,
            "thisYear": h.this_year,
            "recent": h.recent.iter().map(|r| json!({
                "appid": r.game.appid,
                "game": r.game.name,
                "name": r.achievement.name,
                "icon": r.achievement.icon,
                "time": r.achievement.unlock_time,
                "percent": r.achievement.global_percent,
            })).collect::<Vec<_>>(),
        },
        // Completionist level (src/level.rs): XP from achievements (rarer = more) and 100% games.
        "level": {
            "level": lv.level.level,
            "xp": lv.level.xp,
            "into": lv.level.into,
            "need": lv.level.need,
        },
        "tiers": {
            "common": lv.tiers[Tier::Common as usize],
            "uncommon": lv.tiers[Tier::Uncommon as usize],
            "rare": lv.tiers[Tier::Rare as usize],
            "epic": lv.tiers[Tier::Epic as usize],
            "legendary": lv.tiers[Tier::Legendary as usize],
            "unknown": lv.unknown,
        },
        "rarest": lv.rarest.iter().map(|(g, a)| json!({
            "appid": g.appid,
            "game": g.name,
            "name": a.name,
            "description": a.description,
            "icon": a.icon,
            "time": a.unlock_time,
            "percent": a.global_percent,
        })).collect::<Vec<_>>(),
        "goals": goals,
        "next": next,
        "noLength": no_length.iter().map(|g| g.appid).collect::<Vec<_>>(),
        "games": games,
    })
}

fn game_row(g: &Game, times: &Times) -> Value {
    let est = times.for_game(g);
    json!({
        "id": g.appid,
        "name": g.name,
        "img": g.image,
        "minutes": g.playtime_minutes,
        "lastPlayed": g.last_played,
        "loaded": g.achievements.is_some(),
        "hidden": g.hidden,
        "unlocked": g.unlocked(),
        "total": g.total(),
        "impossible": g.achievement_list().iter().filter(|a| !a.counts()).count(),
        "rarestLeft": g.rarest_left(),
        // 1 (very easy) to 10 (very hard) to get 100%; and the same for what you still need.
        "difficulty": stats::difficulty(g),
        "difficultyLeft": if g.is_perfect() { None } else { stats::difficulty_left(g) },
        "rarest": g.rarest(),
        // Time to 100%: "own" (typed in), "friends" (friends who got 100%) or "guess" (from
        // your playtime). The Plan uses `left`.
        "length": est.as_ref().map(|e| e.hours),
        "lengthFrom": est.as_ref().map(|e| e.from),
        "friendsDone": est.as_ref().filter(|e| e.from == "friends").map(|e| e.friends),
        "ownLength": times.own.get(&g.appid).map(|l| l.hours),
        "left": est.as_ref().and_then(|e| e.left),
        // When it reached 100% (unix seconds), for the trophy case.
        "perfectAt": g.perfect_since(),
        "xp": level::game_xp(g),
        "xpLeft": level::game_xp_left(g),
    })
}

fn achievement_json(a: &Achievement) -> Value {
    json!({
        "apiName": a.api_name,
        "name": a.name,
        "description": a.description,
        "unlocked": a.unlocked,
        "unlockTime": a.unlock_time,
        "percent": a.global_percent,
        "xp": level::achievement_xp(a),
        "icon": if a.unlocked || a.icon_gray.is_empty() { &a.icon } else { &a.icon_gray },
        "impossible": a.impossible && !a.unlocked,
        // Probably impossible: (almost) nobody has it. The user decides.
        "maybeImpossible": !a.unlocked && !a.impossible
            && a.global_percent.is_some_and(|p| p < MAYBE_IMPOSSIBLE_BELOW),
    })
}

/// Everything about one game, including the achievement list.
pub fn game_detail(library: &Library, times: &Times, appid: u32) -> Option<Value> {
    let g = library.games.iter().find(|g| g.appid == appid)?;

    // Still to do: most common (= probably easiest) first; impossible ones last.
    let mut locked: Vec<&Achievement> = g.achievement_list().iter().filter(|a| !a.unlocked).collect();
    locked.sort_by(|a, b| {
        a.impossible
            .cmp(&b.impossible)
            .then(b.global_percent.unwrap_or(-1.0).total_cmp(&a.global_percent.unwrap_or(-1.0)))
    });
    let mut unlocked: Vec<&Achievement> = g.achievement_list().iter().filter(|a| a.unlocked).collect();
    unlocked.sort_by_key(|a| std::cmp::Reverse(a.unlock_time));

    let mut row = game_row(g, times);
    // Suggestions for the time editor, whatever the time now comes from.
    row["friendsHours"] = json!(times.friends.get(&appid).map(|&(h, n)| json!({ "hours": h, "count": n })));
    row["guessHours"] = json!(stats::guess_hours(g).map(|(h, _)| h));
    row["locked"] = locked.into_iter().map(achievement_json).collect();
    row["unlockedList"] = unlocked.into_iter().map(achievement_json).collect();
    Some(row)
}
