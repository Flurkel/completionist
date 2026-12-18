//! The Completionist level: XP for every achievement you unlock (rarer ones give more)
//! and a bonus for every game you get to 100%. XP never runs out and is never taken
//! away for playing less: it only grows. (Hiding a game leaves its XP out, like every count.)
//!
//! Rarity tiers use the colors gamers know from loot: Common (grey), Uncommon (green),
//! Rare (blue), Epic (purple), Legendary (orange). Same limits as `TIERS` in ui/app.js.

use crate::stats;
use crate::store::{Achievement, Game, Library};

/// How rare an achievement is, from the share of all players who have it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Tier {
    Common,
    Uncommon,
    Rare,
    Epic,
    Legendary,
}

impl Tier {
    pub const ALL: [Tier; 5] = [Tier::Common, Tier::Uncommon, Tier::Rare, Tier::Epic, Tier::Legendary];

    /// 50% of players or more: Common. 20%: Uncommon. 5%: Rare. 1%: Epic. Less: Legendary.
    pub fn of(percent: f64) -> Tier {
        match percent {
            p if p >= 50.0 => Tier::Common,
            p if p >= 20.0 => Tier::Uncommon,
            p if p >= 5.0 => Tier::Rare,
            p if p >= 1.0 => Tier::Epic,
            _ => Tier::Legendary,
        }
    }

    pub fn xp(self) -> u64 {
        match self {
            Tier::Common => 10,
            Tier::Uncommon => 20,
            Tier::Rare => 40,
            Tier::Epic => 80,
            Tier::Legendary => 150,
        }
    }

    /// The name used in the JSON for the app window.
    pub fn key(self) -> &'static str {
        match self {
            Tier::Common => "common",
            Tier::Uncommon => "uncommon",
            Tier::Rare => "rare",
            Tier::Epic => "epic",
            Tier::Legendary => "legendary",
        }
    }
}

/// XP for an achievement when Steam has no stats for it.
pub const UNKNOWN_XP: u64 = 10;
/// 100% bonus when the game has no difficulty rating.
pub const PERFECT_BONUS_UNRATED: u64 = 50;

pub fn achievement_xp(a: &Achievement) -> u64 {
    a.global_percent.map_or(UNKNOWN_XP, |p| Tier::of(p).xp())
}

/// Bonus for a game at 100%: 25 XP per difficulty point, so 25 (very easy) to 250 (very hard).
pub fn perfect_bonus(game: &Game) -> u64 {
    stats::difficulty(game).map_or(PERFECT_BONUS_UNRATED, |d| (d * 25.0).round() as u64)
}

/// XP you earned in a game.
pub fn game_xp(game: &Game) -> u64 {
    let unlocked: u64 = game.counted().filter(|a| a.unlocked).map(achievement_xp).sum();
    unlocked + if game.is_perfect() { perfect_bonus(game) } else { 0 }
}

/// XP still to earn in a game: its missing achievements plus the 100% bonus.
pub fn game_xp_left(game: &Game) -> u64 {
    if !game.has_achievements() || game.is_perfect() {
        return 0;
    }
    game.counted().filter(|a| !a.unlocked).map(achievement_xp).sum::<u64>() + perfect_bonus(game)
}

/// XP needed to go from `level` to the next one: 100, 150, 200, 250 … (early levels are quick).
pub fn level_cost(level: u32) -> u64 {
    100 + 50 * (u64::from(level.max(1)) - 1)
}

#[derive(Debug, PartialEq, Eq)]
pub struct Level {
    pub level: u32,
    /// All XP together.
    pub xp: u64,
    /// XP already earned toward the next level.
    pub into: u64,
    /// XP the next level costs in total.
    pub need: u64,
}

pub fn level_for(xp: u64) -> Level {
    let (mut level, mut rest) = (1u32, xp);
    while rest >= level_cost(level) {
        rest -= level_cost(level);
        level += 1;
    }
    Level { level, xp, into: rest, need: level_cost(level) }
}

pub struct Summary<'a> {
    pub level: Level,
    /// Unlocked achievements per tier, Common first (same order as `Tier::ALL`).
    pub tiers: [usize; 5],
    /// Unlocked achievements without stats.
    pub unknown: usize,
    /// Your rarest unlocked achievements, rarest first.
    pub rarest: Vec<(&'a Game, &'a Achievement)>,
}

/// Level, tier counts and rarest unlocks over all games you didn't hide.
pub fn summary(library: &Library, rarest_count: usize) -> Summary<'_> {
    let mut xp = 0;
    let mut tiers = [0; 5];
    let mut unknown = 0;
    let mut rare: Vec<(&Game, &Achievement, f64)> = Vec::new();
    for game in stats::visible(library) {
        xp += game_xp(game);
        for a in game.counted().filter(|a| a.unlocked) {
            match a.global_percent {
                Some(p) => {
                    tiers[Tier::of(p) as usize] += 1;
                    rare.push((game, a, p));
                }
                None => unknown += 1,
            }
        }
    }
    // Rarest first; between equally rare ones, the newest first.
    rare.sort_by(|a, b| a.2.total_cmp(&b.2).then(b.1.unlock_time.cmp(&a.1.unlock_time)));
    Summary {
        level: level_for(xp),
        tiers,
        unknown,
        rarest: rare.into_iter().take(rarest_count).map(|(g, a, _)| (g, a)).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ach(percent: Option<f64>, unlocked: bool, time: u64) -> Achievement {
        Achievement {
            api_name: format!("A{time}"),
            name: format!("A{time}"),
            description: String::new(),
            unlocked,
            unlock_time: time,
            global_percent: percent,
            icon: String::new(),
            icon_gray: String::new(),
            hidden: false,
            set: 0,
            impossible: false,
            dlc_locked: false,
        }
    }

    fn game(appid: u32, list: Vec<Achievement>) -> Game {
        Game {
            appid,
            name: format!("Game {appid}"),
            playtime_minutes: 0,
            last_played: 0,
            achievements: Some(list),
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

    fn library(games: Vec<Game>) -> Library {
        Library { steam_id: String::new(), synced_at: 0, persona: String::new(), avatar: String::new(), country: String::new(), games }
    }

    #[test]
    fn tiers_follow_the_limits() {
        assert_eq!(Tier::of(100.0), Tier::Common);
        assert_eq!(Tier::of(50.0), Tier::Common);
        assert_eq!(Tier::of(49.9), Tier::Uncommon);
        assert_eq!(Tier::of(20.0), Tier::Uncommon);
        assert_eq!(Tier::of(5.0), Tier::Rare);
        assert_eq!(Tier::of(1.0), Tier::Epic);
        assert_eq!(Tier::of(0.99), Tier::Legendary);
        assert_eq!(Tier::of(0.0), Tier::Legendary);
        // Rarer is worth more.
        let xp: Vec<u64> = Tier::ALL.iter().map(|t| t.xp()).collect();
        assert!(xp.windows(2).all(|w| w[0] < w[1]));
    }

    #[test]
    fn levels_get_slower() {
        assert_eq!(level_for(0), Level { level: 1, xp: 0, into: 0, need: 100 });
        assert_eq!(level_for(99).level, 1);
        assert_eq!(level_for(100), Level { level: 2, xp: 100, into: 0, need: 150 });
        assert_eq!(level_for(249), Level { level: 2, xp: 249, into: 149, need: 150 });
        assert_eq!(level_for(250).level, 3);
        assert!(level_cost(50) > level_cost(10));
        // A big library still gives a sensible number, and quickly.
        let big = level_for(10_000_000);
        assert!(big.level > 500 && big.level < 700, "level was {}", big.level);
        assert!(big.into < big.need);
    }

    #[test]
    fn xp_for_achievements_and_100_percent() {
        // 80% (common, 10) + 30% (uncommon, 20) unlocked; 3% (epic, 80) still to do.
        let started = game(1, vec![ach(Some(80.0), true, 1), ach(Some(30.0), true, 2), ach(Some(3.0), false, 0)]);
        assert_eq!(game_xp(&started), 30);
        let bonus = perfect_bonus(&started);
        assert!((25..=250).contains(&bonus));
        assert_eq!(game_xp_left(&started), 80 + bonus);

        let mut done = started.clone();
        done.achievements.as_mut().unwrap()[2].unlocked = true;
        assert_eq!(game_xp(&done), 110 + perfect_bonus(&done));
        assert_eq!(game_xp_left(&done), 0);

        // No stats: every achievement still gives a little.
        let unrated = game(2, vec![ach(None, true, 1)]);
        assert_eq!(game_xp(&unrated), UNKNOWN_XP + PERFECT_BONUS_UNRATED);
    }

    #[test]
    fn summary_counts_tiers_and_finds_the_rarest() {
        let mut hidden = game(3, vec![ach(Some(0.01), true, 9)]);
        hidden.hidden = true;
        let lib = library(vec![
            game(1, vec![ach(Some(60.0), true, 1), ach(Some(0.5), true, 2), ach(None, true, 3), ach(Some(2.0), false, 0)]),
            game(2, vec![ach(Some(0.5), true, 5), ach(Some(10.0), true, 4)]),
            hidden,
        ]);
        let s = summary(&lib, 2);
        assert_eq!(s.tiers, [1, 0, 1, 0, 2]);
        assert_eq!(s.unknown, 1);
        // The hidden game's 0.01% achievement is left out; of the two 0.5% ones the newest is first.
        let rarest: Vec<u64> = s.rarest.iter().map(|(_, a)| a.unlock_time).collect();
        assert_eq!(rarest, vec![5, 2]);
        // Game 2 is 100%, game 1 is not; the hidden game gives nothing.
        let expected = (10 + 150 + UNKNOWN_XP) + (150 + 40 + perfect_bonus(&lib.games[1]));
        assert_eq!(s.level.xp, expected);
    }
}
