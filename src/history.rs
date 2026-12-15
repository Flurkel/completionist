//! Progress over time and goals. Everything is calculated from the unlock dates Steam
//! gives for each achievement, so the history goes back years, not only since you
//! installed the app. Dates use UTC.

use crate::stats::visible;
use crate::store::{Game, Goal, GoalKind, Library, Period};
use crate::text::{civil_from_days, days_from_civil};
use std::collections::{BTreeSet, HashMap};

const DAY: u64 = 86_400;

pub struct Month {
    /// "2026-03"
    pub key: String,
    pub achievements: usize,
    pub perfect_games: usize,
}

pub struct Recent<'a> {
    pub game: &'a Game,
    pub achievement: &'a crate::store::Achievement,
}

pub struct History<'a> {
    /// The last 12 months, oldest first.
    pub months: Vec<Month>,
    /// Days in a row (up to today or yesterday) with at least one achievement.
    pub streak: usize,
    pub best_streak: usize,
    pub this_week: usize,
    pub this_month: usize,
    pub this_year: usize,
    /// Newest unlocks first.
    pub recent: Vec<Recent<'a>>,
}

/// Unix seconds when the current week (Monday), month or year started.
pub fn period_start(period: Period, now: u64) -> u64 {
    let today = (now / DAY) as i64;
    let (y, m, _) = civil_from_days(today);
    let start_day = match period {
        // 1970-01-01 was a Thursday, so (days + 3) % 7 is 0 on Mondays.
        Period::Week => today - (today + 3).rem_euclid(7),
        Period::Month => days_from_civil(y, m, 1),
        Period::Year => days_from_civil(y, 1, 1),
    };
    start_day.max(0) as u64 * DAY
}

fn month_key(unix: u64) -> String {
    let (y, m, _) = civil_from_days((unix / DAY) as i64);
    format!("{y:04}-{m:02}")
}

pub fn history(library: &Library, now: u64, recent_count: usize) -> History<'_> {
    let mut unlocks: Vec<Recent> = Vec::new();
    for game in visible(library) {
        for a in game.counted().filter(|a| a.unlocked && a.unlock_time > 0) {
            unlocks.push(Recent { game, achievement: a });
        }
    }
    unlocks.sort_by_key(|r| std::cmp::Reverse(r.achievement.unlock_time));

    // The last 12 months.
    let (mut y, mut m, _) = civil_from_days((now / DAY) as i64);
    let mut keys = Vec::new();
    for _ in 0..12 {
        keys.push(format!("{y:04}-{m:02}"));
        if m == 1 {
            y -= 1;
            m = 12;
        } else {
            m -= 1;
        }
    }
    keys.reverse();
    let mut per_month: HashMap<String, (usize, usize)> = keys.iter().map(|k| (k.clone(), (0, 0))).collect();
    for r in &unlocks {
        if let Some(entry) = per_month.get_mut(&month_key(r.achievement.unlock_time)) {
            entry.0 += 1;
        }
    }
    for game in visible(library) {
        if let Some(t) = game.perfect_since()
            && let Some(entry) = per_month.get_mut(&month_key(t))
        {
            entry.1 += 1;
        }
    }
    let months = keys
        .into_iter()
        .map(|key| {
            let (achievements, perfect_games) = per_month[&key];
            Month { key, achievements, perfect_games }
        })
        .collect();

    // Streaks: days with at least one unlock.
    let days: BTreeSet<u64> = unlocks.iter().map(|r| r.achievement.unlock_time / DAY).collect();
    let mut best_streak = 0;
    let mut run = 0;
    let mut prev: Option<u64> = None;
    for &d in &days {
        run = if prev == Some(d.wrapping_sub(1)) { run + 1 } else { 1 };
        best_streak = best_streak.max(run);
        prev = Some(d);
    }
    let today = now / DAY;
    // A streak still counts if your last unlock was yesterday (today isn't over yet).
    let mut streak = 0;
    let mut day = if days.contains(&today) { Some(today) } else { today.checked_sub(1) };
    while let Some(d) = day.filter(|d| days.contains(d)) {
        streak += 1;
        day = d.checked_sub(1);
    }

    let count_since = |start: u64| unlocks.iter().filter(|r| r.achievement.unlock_time >= start).count();
    let this_week = count_since(period_start(Period::Week, now));
    let this_month = count_since(period_start(Period::Month, now));
    let this_year = count_since(period_start(Period::Year, now));

    unlocks.truncate(recent_count);
    History { months, streak, best_streak, this_week, this_month, this_year, recent: unlocks }
}

pub struct GoalProgress {
    pub current: usize,
    pub target: usize,
    pub complete: bool,
    /// Short text like "100% Lyca" or "Unlock 50 achievements this month".
    pub title: String,
    /// The game of a "finish this game" goal, when it's in the library.
    pub appid: Option<u32>,
}

pub fn goal_progress(library: &Library, goal: &Goal, now: u64) -> GoalProgress {
    let period_text = |p: Period| match p {
        Period::Week => "this week",
        Period::Month => "this month",
        Period::Year => "this year",
    };
    match &goal.kind {
        GoalKind::FinishGame { appid, .. } => match library.games.iter().find(|g| g.appid == *appid) {
            Some(g) => GoalProgress {
                current: g.unlocked(),
                target: g.total().max(1),
                complete: g.is_perfect(),
                title: format!("100% {}", g.name),
                appid: Some(g.appid),
            },
            None => GoalProgress {
                current: 0,
                target: 1,
                complete: false,
                title: "A game that is not in your library anymore".into(),
                appid: None,
            },
        },
        GoalKind::PerfectGames { count, period } => {
            let start = period_start(*period, now);
            let done = visible(library).filter_map(|g| g.perfect_since()).filter(|&t| t >= start).count();
            GoalProgress {
                current: done,
                target: *count as usize,
                complete: done >= *count as usize,
                title: format!("100% {count} game{} {}", if *count == 1 { "" } else { "s" }, period_text(*period)),
                appid: None,
            }
        }
        GoalKind::Achievements { count, period } => {
            let start = period_start(*period, now);
            let done = visible(library)
                .flat_map(|g| g.counted())
                .filter(|a| a.unlocked && a.unlock_time >= start)
                .count();
            GoalProgress {
                current: done,
                target: *count as usize,
                complete: done >= *count as usize,
                title: format!("Unlock {count} achievement{} {}", if *count == 1 { "" } else { "s" }, period_text(*period)),
                appid: None,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn period_starts() {
        // 2026-12-16 is a Wednesday.
        let wed = days_from_civil(2026, 12, 16) as u64 * DAY + 15 * 3600;
        assert_eq!(period_start(Period::Week, wed), days_from_civil(2026, 12, 14) as u64 * DAY);
        assert_eq!(period_start(Period::Month, wed), days_from_civil(2026, 12, 1) as u64 * DAY);
        assert_eq!(period_start(Period::Year, wed), days_from_civil(2026, 1, 1) as u64 * DAY);
        // On a Monday, the week starts that same day.
        let mon = days_from_civil(2026, 12, 14) as u64 * DAY + 60;
        assert_eq!(period_start(Period::Week, mon), days_from_civil(2026, 12, 14) as u64 * DAY);
    }
}
