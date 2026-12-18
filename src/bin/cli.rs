//! Command-line version, mostly for testing. Uses the `data/` folder and the `.env` file.
//! Run with: cargo run --bin cli -- <command>

use clap::{Parser, Subcommand, ValueEnum};
use std::io::Write;
use std::process::ExitCode;
use steam_tracker::store::{self, Game, LengthEntry, Library};
use steam_tracker::sync::SyncEvent;
use steam_tracker::text::{bar, date, fit, hours, percent};
use steam_tracker::{dashboard, stats, steam, suggest, sync};

/// Steam achievement tracker: your road to 100% in every game.
#[derive(Parser)]
#[command(name = "cli")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Download your games and achievements from Steam (run this first, and again after playing)
    Sync {
        /// Reload every game, not only the games you played since the last sync
        #[arg(long)]
        full: bool,
    },
    /// List your games with playtime and completion
    Games {
        #[arg(long, value_enum, default_value_t = SortBy::Playtime)]
        sort: SortBy,
        /// Only show games that have achievements
        #[arg(short, long)]
        achievements: bool,
        /// Show at most this many games
        #[arg(short = 'n', long)]
        limit: Option<usize>,
    },
    /// Show all achievements of one game
    Game {
        /// Game name (or a part of it), or the Steam app id
        #[arg(required = true, num_args = 1..)]
        name: Vec<String>,
    },
    /// Show your overall progress
    Progress,
    /// Recommend which games to play next (games that are easiest to finish)
    Next {
        #[arg(short = 'n', long, default_value_t = 15)]
        count: usize,
    },
    /// Split unfinished games into short ones (weekdays) and long ones (weekends)
    Plan {
        /// Games with at most this many hours left count as weekday games
        #[arg(long, default_value_t = 8.0)]
        weekday_max: f64,
        #[arg(short = 'n', long, default_value_t = 10)]
        count: usize,
    },
    /// Save how many hours a game takes to 100% (example: set-length Portal 2 --hours 20)
    SetLength {
        /// Game name (or a part of it), or the Steam app id
        #[arg(required = true, num_args = 1..)]
        name: Vec<String>,
        /// Hours to get 100%. Use 0 to remove.
        #[arg(long)]
        hours: f64,
    },
    /// Print the data the desktop app shows, as JSON (for testing)
    #[command(hide = true)]
    DashboardJson {
        /// Also print the details of this game (app id)
        #[arg(long)]
        game: Option<u32>,
    },
    /// Look for games to buy and print them as JSON (for testing; needs the internet)
    #[command(hide = true)]
    SuggestJson,
    /// "Play together" for you + friends (from data/friends.json), as JSON (for testing)
    #[command(hide = true)]
    TogetherJson {
        /// Friends' SteamIDs, comma separated
        #[arg(long, value_delimiter = ',')]
        with: Vec<String>,
        /// Or: the first N friends with public game details
        #[arg(long)]
        first: Option<usize>,
    },
    /// Load someone's profile (link, name or SteamID) and print it as JSON (for testing)
    #[command(hide = true)]
    ProfileJson { who: String },
    /// Tests the Completionist server: Steam sign-in in the browser, then Steam data and game
    /// lengths through the server. Prints results only, never the sign-in token.
    #[command(hide = true)]
    ServerTest,
}

#[derive(Clone, Copy, ValueEnum)]
enum SortBy {
    Playtime,
    Name,
    Completion,
    Recent,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli.command) {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("\nError: {msg}");
            ExitCode::FAILURE
        }
    }
}

fn run(command: Command) -> Result<(), String> {
    match command {
        Command::Sync { full } => {
            let (key, profile) = read_settings()?;
            let steam = steam::Steam::new(key)?;
            let summary = sync::run(&steam, &profile, full, &mut |event| match event {
                SyncEvent::Status(text) => println!("{text}"),
                SyncEvent::Progress { done, total } if total > 0 => {
                    print!("\r  {done}/{total}");
                    let _ = std::io::stdout().flush();
                    if done == total {
                        println!();
                    }
                }
                SyncEvent::Progress { .. } => {}
            })?;
            if summary.private_left_out > 0 {
                println!("Left out {} game(s) that are private on Steam.", summary.private_left_out);
            }
            if !summary.failed.is_empty() {
                println!("Could not load {} game(s) (tried again next sync):", summary.failed.len());
                for line in summary.failed.iter().take(5) {
                    println!("  - {line}");
                }
            }
            println!("Saved. Try `cargo run --bin cli -- progress`.");
        }
        Command::Games { sort, achievements, limit } => show_games(&store::require_library()?, sort, achievements, limit),
        Command::Game { name } => show_game(&store::require_library()?, &name.join(" "))?,
        Command::Progress => show_progress(&store::require_library()?),
        Command::Next { count } => show_next(&store::require_library()?, count),
        Command::Plan { weekday_max, count } => show_plan(&store::require_library()?, weekday_max, count)?,
        Command::SetLength { name, hours } => set_length(&store::require_library()?, &name.join(" "), hours)?,
        Command::DashboardJson { game } => {
            let library = store::require_library()?;
            let lengths = store::load_lengths()?;
            let value = match game {
                Some(appid) => dashboard::game_detail(&library, &lengths, appid).ok_or("No such game")?,
                None => dashboard::build(&library, &lengths, &store::load_choices()?, store::load_settings()?.play_time, sync::now()),
            };
            println!("{value}");
        }
        Command::SuggestJson => {
            let (key, _) = read_settings()?;
            let steam = steam::Steam::new(key)?;
            let library = store::require_library()?;
            let found = suggest::find(&steam, &library, &mut |text| eprintln!("{text}"))?;
            println!("{}", serde_json::to_string(&found).map_err(|e| e.to_string())?);
        }
        Command::TogetherJson { mut with, first } => {
            let (key, _) = read_settings()?;
            let steam = steam::Steam::new(key)?;
            let library = store::require_library()?;
            let friends = steam_tracker::friends::load()?;
            if let Some(n) = first {
                with = friends.friends.iter().filter(|f| !f.private).take(n).map(|f| f.steam_id.clone()).collect();
            }
            let found = steam_tracker::together::find(&steam, &library, &friends, &with, &mut |text| eprintln!("{text}"))?;
            println!("{}", serde_json::to_string(&found).map_err(|e| e.to_string())?);
        }
        Command::ProfileJson { who } => {
            use steam_tracker::profile;
            let (key, _) = read_settings()?;
            let steam = steam::Steam::new(key)?;
            let library = store::require_library()?;
            let id = steam.resolve_steam_id(&who)?;
            let p = profile::load(&steam, &library, &id, &mut |done, total| eprint!("\r{done}/{total}  "))?;
            eprintln!();
            let mut v = serde_json::to_value(&p).map_err(|e| e.to_string())?;
            v["stats"] = serde_json::to_value(profile::stats(&p)).map_err(|e| e.to_string())?;
            println!("{v}");
        }
        Command::ServerTest => server_test()?,
    }
    Ok(())
}

/// The whole server path, like the app uses it, with a real Steam sign-in.
fn server_test() -> Result<(), String> {
    use steam_tracker::{openid, server};
    let base = server::base().ok_or("This build has no server address.")?;
    println!("Server: {base}");
    println!("1. Opening the Steam sign-in page in your browser. Click \"Sign In\" there (5 minutes max).");
    let mut token = None;
    let steam_id = openid::sign_in(
        |url| {
            std::process::Command::new("rundll32")
                .args(["url.dll,FileProtocolHandler", url])
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("Could not open the browser: {e}"))
        },
        |answer| match server::login(&answer.params) {
            Ok(session) => {
                token = Some(session.token);
                Ok(session.steam_id)
            }
            Err(server::LoginError::Refused(m)) => Err(format!("server refused the sign-in: {m}")),
            Err(server::LoginError::Unreachable(m)) => Err(format!("server not reachable: {m}")),
        },
    )?;
    let token = token.ok_or("no token")?;
    println!("   OK: the server checked the sign-in with Steam. Account {steam_id}, token received (not shown).");

    let steam = steam::Steam::via_server(base, token.clone())?;
    let (name, _) = steam.player_summary(&steam_id)?;
    println!("2. Steam through the server: name = {name}");
    let mut games = steam.owned_games(&steam_id)?;
    println!("   OK: {} games in the library.", games.len());
    games.sort_by_key(|g| std::cmp::Reverse(g.playtime_forever));
    if let Some(g) = games.iter().find(|g| g.has_community_visible_stats && g.playtime_forever > 0) {
        match steam.player_achievements(&steam_id, g.appid)? {
            steam::PlayerAchievements::List(list) => {
                let done = list.iter().filter(|a| a.achieved == 1).count();
                println!("   OK: achievements of {}: {done} of {} unlocked.", g.name, list.len());
            }
            steam::PlayerAchievements::NoAchievements => println!("   OK: {} has no achievements.", g.name),
            steam::PlayerAchievements::Private => println!("   {} is private.", g.name),
        }
    }

    // Batches: 30 games' achievements in 2 server requests instead of 30.
    let played: Vec<u32> =
        games.iter().filter(|g| g.has_community_visible_stats && g.playtime_forever > 0).take(30).map(|g| g.appid).collect();
    let pairs: Vec<(&str, u32)> = played.iter().map(|&a| (steam_id.as_str(), a)).collect();
    steam.prefetch_player_achievements(&pairs);
    let ahead = steam.asked_ahead();
    let mut loaded = 0;
    for &appid in &played {
        if matches!(steam.player_achievements(&steam_id, appid), Ok(steam::PlayerAchievements::List(_))) {
            loaded += 1;
        }
    }
    println!(
        "   Batches: {ahead} of {} answers came in {} server requests; {loaded} games with achievements read.",
        played.len(),
        played.len().div_ceil(steam::BATCH)
    );
    if ahead < played.len() {
        println!("   NOTE: not every answer came from a batch (the rest was asked one by one).");
    }

    let top: Vec<u32> = games.iter().take(40).map(|g| g.appid).collect();
    let answer = server::lengths(&token, &top, &Default::default(), &[])?;
    let igdb = answer.games.values().filter(|t| t.igdb.is_some()).count();
    let players = answer.games.values().filter(|t| t.players.is_some()).count();
    println!("3. Game lengths for your 40 most played games: {igdb} from IGDB, {players} with player times.");
    let hours = |m: Option<u32>| m.map(|m| format!("{:.0} h", m as f64 / 60.0)).unwrap_or_else(|| "?".into());
    for g in games.iter().take(40).filter(|g| answer.games.get(&g.appid).is_some_and(|t| t.igdb.is_some())).take(6) {
        let i = answer.games[&g.appid].igdb.clone().unwrap_or_default();
        println!("   {}: story {} · story + extras {} · 100% {} ({} votes)", g.name, hours(i.main), hours(i.extras), hours(i.full), i.votes);
    }
    println!("   Your own times on the server: {}", answer.mine.len());
    println!("All server tests passed.");
    Ok(())
}

/// Reads STEAM_API_KEY and STEAM_PROFILE from the .env file.
fn read_settings() -> Result<(String, String), String> {
    let _ = dotenvy::dotenv();
    let key = std::env::var("STEAM_API_KEY").unwrap_or_default().trim().to_string();
    if key.is_empty() || key.contains("paste") {
        return Err("No Steam API key found.
1. Get a key at https://steamcommunity.com/dev/apikey (domain name: type anything, like 'localhost').
2. Open the file .env in this folder and put it after STEAM_API_KEY=
   Example:  STEAM_API_KEY=ABC123DEF456..."
            .to_string());
    }
    let profile = std::env::var("STEAM_PROFILE").map_err(|_| {
        "No Steam profile set. Put your profile name, profile URL or SteamID64 \
         after STEAM_PROFILE= in the file .env"
            .to_string()
    })?;
    Ok((key, profile))
}

fn pick_one<'a>(library: &'a Library, query: &str) -> Result<&'a Game, String> {
    let found = store::find_games(library, query);
    match found.len() {
        0 => Err(format!("No game found for '{query}'.")),
        1 => Ok(found[0]),
        n => {
            let mut msg = format!("{n} games match '{query}'. Be more specific, or use the app id:\n");
            for g in found.iter().take(15) {
                msg.push_str(&format!("  {:>8}  {}\n", g.appid, g.name));
            }
            Err(msg)
        }
    }
}

fn achievements_column(game: &Game) -> String {
    match &game.achievements {
        None => "not loaded".to_string(),
        Some(list) if list.is_empty() => "-".to_string(),
        Some(_) => format!("{}/{}", game.unlocked(), game.total()),
    }
}

fn show_games(library: &Library, sort: SortBy, achievements_only: bool, limit: Option<usize>) {
    let mut games: Vec<&Game> = library
        .games
        .iter()
        .filter(|g| !achievements_only || g.has_achievements())
        .collect();
    match sort {
        SortBy::Playtime => games.sort_by_key(|g| std::cmp::Reverse(g.playtime_minutes)),
        SortBy::Name => games.sort_by_key(|g| g.name.to_lowercase()),
        SortBy::Recent => games.sort_by_key(|g| std::cmp::Reverse(g.last_played)),
        SortBy::Completion => games.sort_by(|a, b| {
            b.has_achievements()
                .cmp(&a.has_achievements())
                .then(b.completion().total_cmp(&a.completion()))
                .then(b.playtime_minutes.cmp(&a.playtime_minutes))
        }),
    }
    let shown = limit.unwrap_or(games.len()).min(games.len());

    println!("{}  {:>10}  {:>12}  Done", fit("Game", 42), "Playtime", "Achievements");
    println!("{}", "─".repeat(84));
    for g in &games[..shown] {
        let done = if g.has_achievements() {
            format!("{} {:>4}", bar(g.completion(), 10), percent(g.completion()))
        } else {
            String::new()
        };
        println!(
            "{}  {:>10}  {:>12}  {}",
            fit(&g.name, 42),
            hours(g.playtime_minutes),
            achievements_column(g),
            done
        );
    }
    println!("{}", "─".repeat(84));
    println!("Showing {shown} of {} games. Last sync: {}", games.len(), date(library.synced_at));
}

fn show_game(library: &Library, query: &str) -> Result<(), String> {
    let g = pick_one(library, query)?;
    println!("{}  (app id {})", g.name, g.appid);
    println!("Playtime: {}   Last played: {}", hours(g.playtime_minutes), date(g.last_played));
    if let Some(len) = store::load_lengths()?.get(&g.appid) {
        println!(
            "Length to 100%: {:.0} h   Estimated time left: {:.1} h",
            len.hours,
            stats::remaining_hours(g, len.hours)
        );
    }
    if let Some(d) = stats::difficulty(g) {
        print!("Difficulty to 100%: {d:.1}/10 ({})", stats::difficulty_label(d));
        match stats::difficulty_left(g) {
            Some(left) if !g.is_perfect() && g.unlocked() > 0 => {
                println!("   What you still need: {left:.1}/10 ({})", stats::difficulty_label(left))
            }
            _ => println!(),
        }
    }
    match &g.achievements {
        None => {
            println!("Achievements not loaded yet. Run `cargo run --bin cli -- sync`.");
            return Ok(());
        }
        Some(list) if list.is_empty() => {
            println!("This game has no achievements.");
            return Ok(());
        }
        Some(_) => {}
    }
    println!(
        "Achievements: {}/{}  {} {}\n",
        g.unlocked(),
        g.total(),
        bar(g.completion(), 20),
        percent(g.completion())
    );

    let mut locked: Vec<_> = g.achievement_list().iter().filter(|a| !a.unlocked).collect();
    // Most common (= probably easiest) first.
    locked.sort_by(|a, b| b.global_percent.unwrap_or(-1.0).total_cmp(&a.global_percent.unwrap_or(-1.0)));
    if !locked.is_empty() {
        println!("STILL TO DO ({}), easiest first. % = how many players have it:", locked.len());
        for a in locked {
            let pct = a.global_percent.map(|p| format!("{p:5.1}%")).unwrap_or_else(|| "    ? ".to_string());
            let desc = if a.description.is_empty() { "(hidden achievement)" } else { &a.description };
            println!("  [ ] {pct}  {}  - {}", a.name, desc);
        }
        println!();
    }

    let mut unlocked: Vec<_> = g.achievement_list().iter().filter(|a| a.unlocked).collect();
    unlocked.sort_by_key(|a| std::cmp::Reverse(a.unlock_time));
    if !unlocked.is_empty() {
        println!("UNLOCKED ({}), newest first:", unlocked.len());
        for a in unlocked {
            println!("  [x] {}  {}", date(a.unlock_time), a.name);
        }
    }
    Ok(())
}

fn show_progress(library: &Library) {
    let p = stats::progress(library);
    let total_ach = p.achievements_total.max(1);
    println!("YOUR PROGRESS  (last sync: {})\n", date(library.synced_at));
    println!("Games owned:              {}", p.total_games);
    println!("Games played:             {}", p.played_games);
    println!("Total playtime:           {}", hours(p.total_minutes));
    println!("Games with achievements:  {}", p.with_achievements);
    println!(
        "100% complete:            {} of {}  {} {}",
        p.perfect,
        p.with_achievements,
        bar(p.perfect as f64 / p.with_achievements.max(1) as f64, 20),
        percent(p.perfect as f64 / p.with_achievements.max(1) as f64)
    );
    println!(
        "Achievements unlocked:    {} of {}  {} {}",
        p.achievements_unlocked,
        p.achievements_total,
        bar(p.achievements_unlocked as f64 / total_ach as f64, 20),
        percent(p.achievements_unlocked as f64 / total_ach as f64)
    );
    println!(
        "Average completion:       {}  (of the {} games you started, like Steam shows it)",
        percent(p.average_completion),
        p.started
    );
    println!("\nGames by completion:");
    let labels = ["Not started (0%)", "1 - 49%", "50 - 89%", "90 - 99% (almost!)", "100% done"];
    let max = *p.buckets.iter().max().unwrap_or(&1).max(&1);
    for (label, count) in labels.iter().zip(p.buckets) {
        println!("  {}  {:>5}  {}", fit(label, 20), count, bar(count as f64 / max as f64, 30));
    }
    if p.not_loaded > 0 {
        println!("\nNote: achievements not loaded yet for {} game(s). Run `cargo run --bin cli -- sync` again.", p.not_loaded);
    }
}

fn show_next(library: &Library, count: usize) {
    let recs = stats::recommend(library);
    if recs.is_empty() {
        println!("Nothing to recommend: every game with achievements is 100%. Amazing!");
        return;
    }
    println!("PLAY NEXT: unfinished games that look easiest to finish\n");
    println!("{}  {:>5}  {:>5}  {:>12}  {:>9}", fit("Game", 42), "Done", "Left", "Rarest left", "Playtime");
    println!("{}", "─".repeat(82));
    for r in recs.iter().take(count) {
        let g = r.game;
        let rarest = g.rarest_left().map(|p| format!("{p:.1}%")).unwrap_or_else(|| "?".to_string());
        println!(
            "{}  {:>5}  {:>5}  {:>12}  {:>9}",
            fit(&g.name, 42),
            percent(g.completion()),
            g.remaining(),
            rarest,
            hours(g.playtime_minutes)
        );
    }
    println!("\n'Rarest left' = how many players have your hardest missing achievement.");
    println!("Very low (under 1%) usually means hard or grindy. See details: cargo run --bin cli -- game <name>");
}

fn show_plan(library: &Library, weekday_max: f64, count: usize) -> Result<(), String> {
    let lengths = store::load_lengths()?;
    let plan = stats::plan(library, &lengths, weekday_max);

    let print_list = |title: &str, list: &[stats::PlanEntry]| {
        println!("{title}");
        if list.is_empty() {
            println!("  (none yet)\n");
            return;
        }
        println!("  {}  {:>5}  {:>8}  {:>9}", fit("Game", 42), "Done", "Length", "Time left");
        for e in list.iter().take(count) {
            println!(
                "  {}  {:>5}  {:>6.0} h  {:>7.1} h",
                fit(&e.game.name, 42),
                percent(e.game.completion()),
                e.length_hours,
                e.remaining_hours
            );
        }
        if list.len() > count {
            println!("  ... and {} more", list.len() - count);
        }
        println!();
    };
    print_list(&format!("WEEKDAY GAMES (at most {weekday_max} hours left), shortest first:"), &plan.weekday);
    print_list("WEEKEND GAMES (longer), shortest first:", &plan.weekend);

    if !plan.unknown.is_empty() {
        println!(
            "{} unfinished games have no length yet. Steam does not know game length, so add it yourself.",
            plan.unknown.len()
        );
        println!("Tip: look up the 'Completionist' time on howlongtobeat.com. Best games to add first:");
        for g in plan.unknown.iter().take(5) {
            println!("  cargo run --bin cli -- set-length {} --hours ??    ({})", g.appid, g.name);
        }
    }
    Ok(())
}

fn set_length(library: &Library, query: &str, hours: f64) -> Result<(), String> {
    if !hours.is_finite() || hours < 0.0 {
        return Err("Hours must be 0 or more.".to_string());
    }
    let game = pick_one(library, query)?;
    let mut lengths = store::load_lengths()?;
    if hours == 0.0 {
        lengths.remove(&game.appid);
        println!("Removed the length of {}.", game.name);
    } else {
        lengths.insert(game.appid, LengthEntry { name: game.name.clone(), hours, ..Default::default() });
        print!("Saved: {} takes {hours} hours to 100%.", game.name);
        if game.is_perfect() {
            println!(" You already have 100%!");
        } else {
            println!(" About {:.1} hours left for you.", stats::remaining_hours(game, hours));
        }
    }
    store::save_lengths(&lengths)
}
