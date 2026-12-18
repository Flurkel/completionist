//! Turns the library into the JSON data that the app window (ui/app.js) shows.

use crate::history::{self, goal_progress};
use crate::level::{self, Tier};
use crate::stats;
use crate::store::{self, Achievement, Choices, Game, GoalKind, Lengths, Library, PlayLog, PlayTime, note_key};
use crate::win;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// What the window shows besides the library: Steam on this computer and the play log.
#[derive(Default)]
pub struct Local {
    /// Steam is installed on this computer (only then "installed" means something).
    pub steam_here: bool,
    /// The games installed on this computer: app id → size on disk (bytes).
    pub installed: BTreeMap<u32, u64>,
    pub play_log: PlayLog,
}

impl Local {
    /// Reads Steam's files on this computer (no internet) and the play log.
    pub fn read() -> Local {
        Local { steam_here: win::steam_here(), installed: win::installed_games(), play_log: store::load_play_log() }
    }
}

/// "New achievements" stays on a game this long after the app noticed them.
const ADDED_SHOWN_FOR: u64 = 30 * 86_400;
/// The play log the window gets (the Plan looks back 4 weeks).
const PLAY_LOG_SHOWN: u64 = 35 * 86_400;
/// "Easy wins" per list (all games / games you started).
const EASY_WINS: usize = 40;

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
pub fn build(library: &Library, times: &Times, choices: &Choices, play_time: PlayTime, local: &Local, now: u64) -> Value {
    let p = stats::progress(library);
    let known: BTreeSet<u32> = library.games.iter().filter(|g| times.for_game(g).is_some()).map(|g| g.appid).collect();
    let no_length = stats::without_length(library, |id| known.contains(&id));
    let next: Vec<u32> = stats::recommend(library).iter().take(12).map(|r| r.game.appid).collect();
    let h = history::history(library, now, 40);
    let lv = level::summary(library, 8);

    let games: Vec<Value> = library.games.iter().map(|g| game_row(g, times, local, now)).collect();
    // Achievements you pinned ("Working on"), until you get them.
    let pinned: Vec<Value> = choices
        .pinned
        .iter()
        .filter_map(|key| {
            let (appid, api) = key.split_once('/')?;
            let g = library.games.iter().find(|g| g.appid.to_string() == appid && !g.hidden)?;
            let a = g.achievement_list().iter().find(|a| a.api_name == api && !a.unlocked)?;
            let mut v = achievement_json(a);
            v["appid"] = json!(g.appid);
            v["game"] = json!(g.name);
            v["img"] = json!(g.image);
            v["note"] = json!(choices.notes.get(key));
            v["pinned"] = json!(true);
            Some(v)
        })
        .collect();
    // The easiest achievements you still need ("Easy wins"): over all games, and only in games
    // you started.
    let easy = |started_only: bool| -> Vec<Value> {
        stats::easy_wins(library, started_only, EASY_WINS)
            .into_iter()
            .map(|(g, a)| {
                let mut v = achievement_json(a);
                v["appid"] = json!(g.appid);
                v["game"] = json!(g.name);
                v["pinned"] = json!(choices.pinned.contains(&note_key(g.appid, Some(&a.api_name))));
                v
            })
            .collect()
    };
    let log_from = now.saturating_sub(PLAY_LOG_SHOWN);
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
        "pinned": pinned,
        "easyWins": { "all": easy(false), "started": easy(true) },
        // Steam is on this computer: the app sees installed games and the game you play.
        "localSteam": local.steam_here,
        // What you played per refresh (the Plan's "planned vs played"). Days before `since`
        // are unknown.
        "playLog": {
            "since": local.play_log.since,
            "entries": local.play_log.entries.iter().filter(|e| e.t >= log_from).map(|e| json!({
                "t": e.t, "from": e.from, "appid": e.appid, "minutes": e.minutes,
            })).collect::<Vec<_>>(),
        },
    })
}

fn game_row(g: &Game, times: &Times, local: &Local, now: u64) -> Value {
    let est = times.for_game(g);
    json!({
        "id": g.appid,
        "name": g.name,
        "img": g.image,
        "minutes": g.playtime_minutes,
        "lastPlayed": g.last_played,
        "loaded": g.achievements.is_some(),
        "hidden": g.hidden,
        "installed": local.installed.contains_key(&g.appid),
        "unlocked": g.unlocked(),
        "total": g.total(),
        "impossible": g.achievement_list().iter().filter(|a| !a.counts() && !a.dlc_locked).count(),
        // Achievements of DLC you don't own (not counted, like on Steam).
        "dlcLocked": g.achievement_list().iter().filter(|a| !a.counts() && a.dlc_locked).count(),
        // Steam added achievements to this game lately (updates, DLC).
        "added": g.added.filter(|a| now.saturating_sub(a.at) <= ADDED_SHOWN_FOR).map(|a| json!({ "count": a.count, "at": a.at })),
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
        // Steam keeps it secret until you get it: the window can hide the description.
        "hidden": a.hidden,
        "set": a.set,
    })
}

/// Everything about one game, including the achievement list, your notes and pins.
pub fn game_detail(library: &Library, times: &Times, choices: &Choices, local: &Local, appid: u32, now: u64) -> Option<Value> {
    let g = library.games.iter().find(|g| g.appid == appid)?;

    // Still to do: most common (= probably easiest) first; impossible ones last. Achievements
    // of DLC you don't own are a list of their own.
    let mut locked: Vec<&Achievement> = g.achievement_list().iter().filter(|a| !a.unlocked && !a.dlc_locked).collect();
    locked.sort_by(|a, b| {
        a.impossible
            .cmp(&b.impossible)
            .then(b.global_percent.unwrap_or(-1.0).total_cmp(&a.global_percent.unwrap_or(-1.0)))
    });
    let mut dlc: Vec<&Achievement> = g.achievement_list().iter().filter(|a| !a.unlocked && a.dlc_locked).collect();
    dlc.sort_by(|a, b| a.set.cmp(&b.set).then(b.global_percent.unwrap_or(-1.0).total_cmp(&a.global_percent.unwrap_or(-1.0))));
    let mut unlocked: Vec<&Achievement> = g.achievement_list().iter().filter(|a| a.unlocked).collect();
    unlocked.sort_by_key(|a| std::cmp::Reverse(a.unlock_time));

    let pinned: BTreeSet<&str> = choices.pinned.iter().map(String::as_str).collect();
    let with_mine = |a: &Achievement| {
        let key = note_key(appid, Some(&a.api_name));
        let mut v = achievement_json(a);
        v["pinned"] = json!(pinned.contains(key.as_str()));
        v["note"] = json!(choices.notes.get(&key));
        v
    };

    let mut row = game_row(g, times, local, now);
    // Suggestions for the time editor, whatever the time now comes from.
    row["friendsHours"] = json!(times.friends.get(&appid).map(|&(h, n)| json!({ "hours": h, "count": n })));
    row["guessHours"] = json!(stats::guess_hours(g).map(|(h, _)| h));
    row["locked"] = locked.into_iter().map(with_mine).collect();
    row["dlcList"] = dlc.into_iter().map(with_mine).collect();
    row["unlockedList"] = unlocked.into_iter().map(with_mine).collect();
    row["sets"] = sets_json(g, choices);
    row["note"] = json!(choices.notes.get(&note_key(appid, None)));
    row["pinCount"] = json!(choices.pinned.iter().filter(|k| store::pin_open(library, k)).count());
    row["installedSize"] = json!(local.installed.get(&appid));
    row["localSteam"] = json!(local.steam_here);
    Some(row)
}

/// "PowerWash Simulator – Shrek Special Pack" → "Shrek Special Pack": in the game's own window
/// the game's name is not needed.
fn short_set_name(game: &str, set: &str) -> String {
    let n = game.len();
    if n > 0 && set.len() > n && set.is_char_boundary(n) && set[..n].eq_ignore_ascii_case(game) {
        let rest = set[n..].trim_start_matches([' ', '-', '–', '—', ':', '|']).trim();
        if !rest.is_empty() {
            return rest.to_string();
        }
    }
    set.to_string()
}

/// The game's Achievement Sets with your progress in each (empty for games without sets).
/// The base game comes first (id 0). `counts` = part of 100%; `owned` = you ticked "I own it";
/// `mine` = you have an achievement of it (so it counts anyway).
fn sets_json(g: &Game, choices: &Choices) -> Value {
    if g.sets.is_empty() {
        return json!([]);
    }
    let base = store::AchievementSet { id: 0, name: "Base game".into(), dlc: 0 };
    let list: Vec<Value> = std::iter::once(&base)
        .chain(&g.sets)
        .map(|s| {
            let all: Vec<&Achievement> = g.achievement_list().iter().filter(|a| a.set == s.id).collect();
            let unlocked = all.iter().filter(|a| a.unlocked).count();
            let counted = all.iter().filter(|a| a.counts()).count();
            json!({
                "id": s.id,
                "name": short_set_name(&g.name, &s.name),
                "dlc": s.dlc,
                "unlocked": unlocked,
                "total": all.len(),
                "counted": counted,
                "counts": all.iter().all(|a| !a.dlc_locked),
                "owned": s.dlc != 0 && choices.dlc_owned.contains(&s.dlc),
                "mine": unlocked > 0,
            })
        })
        .filter(|s| s["total"].as_u64().unwrap_or(0) > 0)
        .collect();
    json!(list)
}

#[cfg(test)]
mod tests {
    use super::short_set_name;

    #[test]
    fn set_names_without_the_game_name() {
        assert_eq!(short_set_name("PowerWash Simulator", "PowerWash Simulator – Shrek Special Pack"), "Shrek Special Pack");
        assert_eq!(short_set_name("Portal 2", "Portal 2: Peer Review"), "Peer Review");
        assert_eq!(short_set_name("DREDGE", "Dredge - The Pale Reach"), "The Pale Reach");
        // Nothing to cut, or nothing left after cutting: the name stays.
        assert_eq!(short_set_name("Brotato", "Abyssal Terrors"), "Abyssal Terrors");
        assert_eq!(short_set_name("Brotato", "Brotato"), "Brotato");
        assert_eq!(short_set_name("Café", "Café – Extra"), "Extra");
        assert_eq!(short_set_name("", "Pack"), "Pack");
    }
}
