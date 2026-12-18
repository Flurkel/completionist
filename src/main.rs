// In the finished app, don't show a black console window next to the app window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! The desktop app. The window shows the pages in the ui/ folder; the buttons there
//! call the `#[tauri::command]` functions below.

use serde::Serialize;
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use steam_tracker::steam::{Steam, looks_like_profile};
use steam_tracker::release::{self, Feedback, Role};
use steam_tracker::store::{self, Goal, GoalKind, LengthEntry, Library};
use steam_tracker::sync::{self, SyncEvent};
use steam_tracker::{dashboard, friends, openid, profile, server, suggest, together};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

/// True while a sync is running, so it can't run twice at the same time.
static SYNCING: AtomicBool = AtomicBool::new(false);

/// "Start with Windows" opens the app with this, so it starts minimized.
const MINIMIZED_ARG: &str = "--minimized";

/// The newest crash inside the app (message + place in the code), for error reports.
static LAST_PANIC: Mutex<String> = Mutex::new(String::new());

/// Remembers crashes. `background` turns them into "Something went wrong inside the app.";
/// the window can then ask `last_panic` what it was (only sent when error reports are on).
fn remember_panics() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let message = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "unknown problem".into());
        let place = info.location().map(|l| format!(" ({}:{})", l.file(), l.line())).unwrap_or_default();
        if let Ok(mut last) = LAST_PANIC.lock() {
            *last = format!("{message}{place}");
        }
        default(info);
    }));
}

fn main() {
    remember_panics();
    tauri::Builder::default()
        // Must be first: opening the app a second time shows the open window instead.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_autostart::Builder::new().args([MINIMIZED_ARG]).build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            store::set_data_dir(app.path().app_data_dir()?);
            if std::env::args().any(|a| a == MINIMIZED_ARG)
                && let Some(window) = app.get_webview_window("main")
            {
                let _ = window.minimize();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_setup,
            sign_in,
            use_profile_link,
            open_key_page,
            save_key,
            sync_now,
            get_dashboard,
            get_game,
            set_length,
            refresh_lengths,
            remove_key,
            connect_server,
            accept_terms,
            my_server_data,
            delete_server_data,
            set_play_time,
            set_plan_choice,
            open_store_page,
            play_game,
            open_guides_page,
            open_achievement_guide,
            open_length_lookup,
            open_profile,
            open_privacy_page,
            open_help_page,
            set_hidden,
            set_impossible,
            add_goal,
            remove_goal,
            get_suggestions,
            find_suggestions,
            get_friends,
            refresh_friends,
            friends_for_game,
            compare_friend,
            play_together,
            friends_status,
            get_profile,
            load_profile,
            find_profile,
            get_app_info,
            set_autostart,
            check_update,
            install_update,
            get_role,
            github_downloads,
            set_channel,
            save_feedback,
            get_feedback,
            open_data_folder,
            server_hello,
            server_api,
            last_panic,
            sign_out,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}

/// Runs slow work (internet, files) on its own thread, so the window never freezes.
async fn background<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let joined = tauri::async_runtime::spawn_blocking(move || {
        std::thread::spawn(work).join().unwrap_or_else(|_| Err("Something went wrong inside the app.".into()))
    })
    .await;
    joined.unwrap_or_else(|e| Err(e.to_string()))
}

/// Opens a web page in the normal browser.
fn open_in_browser(url: &str) -> Result<(), String> {
    let result = if cfg!(windows) {
        std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn()
    } else if cfg!(target_os = "macos") {
        std::process::Command::new("open").arg(url).spawn()
    } else {
        std::process::Command::new("xdg-open").arg(url).spawn()
    };
    result.map(|_| ()).map_err(|e| format!("Could not open the browser: {e}"))
}

fn open_search(base: &str, param: &str, query: &str) -> Result<(), String> {
    let url = reqwest::Url::parse_with_params(base, &[(param, query)]).map_err(|e| e.to_string())?;
    open_in_browser(url.as_str())
}

/// The Steam connection and your SteamID, for features that need the internet.
fn steam_and_library() -> Result<(Steam, Library), String> {
    let settings = store::load_settings()?;
    let steam = server::steam_for(&settings)?;
    let library = store::load_library()?.ok_or("Load your games first.")?;
    Ok((steam, library))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Setup {
    has_profile: bool,
    /// Can talk to Steam: your own key, or signed in to the server.
    has_key: bool,
    /// Your own Steam API key is saved.
    own_key: bool,
    /// Signed in to the Completionist server.
    server: bool,
    /// This version of the app has a server at all.
    server_available: bool,
    has_library: bool,
    /// Accepted the current terms + privacy text.
    terms_accepted: bool,
    /// Accepted an older version: the window says what changed.
    terms_old: bool,
    persona: String,
    avatar: String,
}

#[tauri::command]
async fn get_setup() -> Result<Setup, String> {
    background(|| {
        let settings = store::load_settings()?;
        let library = store::load_library()?;
        Ok(Setup {
            has_profile: !settings.profile.is_empty(),
            has_key: server::ready(&settings),
            own_key: !settings.api_key.is_empty(),
            server: server::enabled() && !settings.server_token.is_empty(),
            server_available: server::enabled(),
            has_library: library.is_some(),
            terms_accepted: settings.terms_accepted == server::TERMS_VERSION,
            terms_old: !settings.terms_accepted.is_empty() && settings.terms_accepted != server::TERMS_VERSION,
            persona: library.as_ref().map(|l| l.persona.clone()).unwrap_or_default(),
            avatar: library.map(|l| l.avatar).unwrap_or_default(),
        })
    })
    .await
}

/// "Sign in with Steam". With the server, this is all a user needs (no API key).
/// Returns whether the server sign-in worked.
#[tauri::command]
async fn sign_in() -> Result<Value, String> {
    background(|| {
        check_terms()?;
        let mut token = None;
        let steam_id = openid::sign_in(open_in_browser, |answer| {
            match server::login(&answer.params) {
                Ok(session) => {
                    token = Some(session.token);
                    return Ok(session.steam_id);
                }
                Err(server::LoginError::Refused(message)) => return Err(message),
                Err(server::LoginError::Unreachable(_)) => {} // no server: check it ourselves
            }
            openid::check_with_steam(answer)
        })?;
        let mut settings = store::load_settings()?;
        settings.profile = steam_id.clone();
        if let Some(token) = &token {
            settings.server_token = token.clone();
        }
        store::save_settings(&settings)?;
        Ok(json!({ "steamId": steam_id, "server": token.is_some() }))
    })
    .await
}

/// For users who already use the app (with their own key): sign in through Steam once more
/// to connect to the Completionist server, for shared game lengths. Keeps the key and the
/// account; refuses a different Steam account than the one the app shows.
#[tauri::command]
async fn connect_server() -> Result<(), String> {
    background(|| {
        if !server::enabled() {
            return Err("This version of the app has no server.".into());
        }
        check_terms()?;
        let mut token = None;
        let steam_id = openid::sign_in(open_in_browser, |answer| match server::login(&answer.params) {
            Ok(session) => {
                token = Some(session.token);
                Ok(session.steam_id)
            }
            Err(server::LoginError::Refused(message)) => Err(message),
            Err(server::LoginError::Unreachable(message)) => {
                Err(format!("The Completionist server can't be reached right now. {message}"))
            }
        })?;
        let token = token.ok_or("The server did not answer.")?;
        let mut settings = store::load_settings()?;
        let current = match store::load_library()? {
            Some(library) => library.steam_id,
            None => settings.profile.clone(),
        };
        let is_id = |s: &str| s.len() == 17 && s.chars().all(|c| c.is_ascii_digit());
        if is_id(&current) && current != steam_id {
            return Err("You signed in with a different Steam account than the one in the app. Sign in with the same account, or sign out first to switch accounts.".into());
        }
        if settings.profile.is_empty() {
            settings.profile = steam_id;
        }
        settings.server_token = token;
        store::save_settings(&settings)
    })
    .await
}

/// Accepting the terms + privacy text must come before signing in.
fn check_terms() -> Result<(), String> {
    if store::load_settings()?.terms_accepted == server::TERMS_VERSION {
        Ok(())
    } else {
        Err("Please accept the terms and privacy rules first.".into())
    }
}

/// Saves that the user accepted the current terms + privacy text.
#[tauri::command]
async fn accept_terms() -> Result<(), String> {
    background(|| {
        let mut settings = store::load_settings()?;
        settings.terms_accepted = server::TERMS_VERSION.to_string();
        store::save_settings(&settings)
    })
    .await
}

fn server_token() -> Result<String, String> {
    let settings = store::load_settings()?;
    if !server::enabled() || settings.server_token.is_empty() {
        return Err("You are not signed in to the Completionist server, so it has no data about you.".into());
    }
    Ok(settings.server_token)
}

/// Everything the Completionist server has stored about you.
#[tauri::command]
async fn my_server_data() -> Result<Value, String> {
    background(|| server::my_data(&server_token()?)).await
}

/// Deletes your account and everything that belongs to it on the server. With your own API
/// key the app keeps working (it talks to Steam directly); without one, the app signs out.
/// Returns true when the app signed out.
#[tauri::command]
async fn delete_server_data() -> Result<bool, String> {
    background(|| {
        server::delete_account(&server_token()?)?;
        let mut settings = store::load_settings()?;
        settings.server_token.clear();
        settings.server_role.clear();
        if settings.api_key.is_empty() {
            sign_out_now()?;
            return Ok(true);
        }
        store::save_settings(&settings)?;
        Ok(false)
    })
    .await
}

/// Backup for "Sign in with Steam": paste a profile link instead.
#[tauri::command]
async fn use_profile_link(link: String) -> Result<(), String> {
    background(move || {
        check_terms()?;
        let link = link.trim().to_string();
        if !link.contains("steamcommunity.com/") && !(link.len() == 17 && link.chars().all(|c| c.is_ascii_digit())) {
            return Err("Paste a link like https://steamcommunity.com/id/yourname".into());
        }
        let mut settings = store::load_settings()?;
        settings.profile = link;
        store::save_settings(&settings)
    })
    .await
}

#[tauri::command]
fn open_key_page() -> Result<(), String> {
    open_in_browser("https://steamcommunity.com/dev/apikey")
}

#[tauri::command]
fn open_store_page(appid: u32) -> Result<(), String> {
    open_in_browser(&format!("https://store.steampowered.com/app/{appid}"))
}

/// Starts the game in Steam (Steam offers to install it first when it isn't installed).
#[tauri::command]
fn play_game(appid: u32) -> Result<(), String> {
    open_in_browser(&format!("steam://rungameid/{appid}"))
        .map_err(|_| "Could not start Steam. Is Steam installed on this computer?".to_string())
}

#[tauri::command]
fn open_guides_page(appid: u32) -> Result<(), String> {
    open_in_browser(&format!("https://steamcommunity.com/app/{appid}/guides/?requiredtags[]=Achievements"))
}

/// Searches a guide for one achievement: on YouTube (`video`) or the web.
#[tauri::command]
fn open_achievement_guide(game: String, achievement: String, video: bool) -> Result<(), String> {
    let query = format!("{game} \"{achievement}\" achievement guide");
    if video {
        open_search("https://www.youtube.com/results", "search_query", &query)
    } else {
        open_search("https://www.google.com/search", "q", &query)
    }
}

/// Searches the game on HowLongToBeat, to find how long it takes to 100%.
#[tauri::command]
fn open_length_lookup(name: String) -> Result<(), String> {
    open_search("https://howlongtobeat.com/", "q", &name)
}

#[tauri::command]
fn open_profile(steam_id: String) -> Result<(), String> {
    if steam_id.len() != 17 || !steam_id.chars().all(|c| c.is_ascii_digit()) {
        return Err("Not a SteamID.".into());
    }
    open_in_browser(&format!("https://steamcommunity.com/profiles/{steam_id}"))
}

/// A page of the app's GitHub project: "" (home), "issues" (questions) or "releases".
#[tauri::command]
fn open_help_page(page: String) -> Result<(), String> {
    if !["", "issues", "releases"].contains(&page.as_str()) {
        return Err("Unknown page.".into());
    }
    open_in_browser(&format!("https://github.com/{}/{page}", release::REPO))
}

/// Steam's privacy settings page (to make the friends list public).
#[tauri::command]
fn open_privacy_page() -> Result<(), String> {
    open_in_browser("https://steamcommunity.com/my/edit/settings")
}

/// Checks the key with Steam and saves it. Returns the Steam display name.
#[tauri::command]
async fn save_key(key: String) -> Result<String, String> {
    background(move || {
        let key = key.trim().to_string();
        if key.len() != 32 || !key.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("That doesn't look like a Steam API key. It should be 32 letters and numbers.".into());
        }
        let mut settings = store::load_settings()?;
        if settings.profile.is_empty() {
            return Err("Sign in with Steam first.".into());
        }
        let steam = Steam::new(key.clone())?;
        let steam_id = steam
            .resolve_steam_id(&settings.profile)
            .map_err(|e| format!("Steam did not accept this key. {e}"))?;
        let (persona, _) = steam
            .player_summary(&steam_id)
            .map_err(|e| format!("Steam did not accept this key. {e}"))?;
        settings.api_key = key;
        settings.profile = steam_id;
        store::save_settings(&settings)?;
        Ok(persona)
    })
    .await
}

/// Forgets your own Steam API key (only when you are signed in to the server,
/// so the app can still reach Steam).
#[tauri::command]
async fn remove_key() -> Result<(), String> {
    background(|| {
        let mut settings = store::load_settings()?;
        if !server::enabled() || settings.server_token.is_empty() {
            return Err("Without your key the app can't reach Steam. Sign in with Steam to use the server first.".into());
        }
        settings.api_key.clear();
        store::save_settings(&settings)
    })
    .await
}

/// Downloads everything from Steam. Sends "sync-event" messages to the window while it works.
#[tauri::command]
async fn sync_now(app: AppHandle, full: bool) -> Result<Value, String> {
    if SYNCING.swap(true, Ordering::SeqCst) {
        return Err("Already loading.".into());
    }
    let result = background(move || {
        let settings = store::load_settings()?;
        if settings.profile.is_empty() {
            return Err("Finish the setup first.".into());
        }
        let steam = server::steam_for(&settings)?;
        let summary = sync::run(&steam, &settings.profile, full, &mut |event| {
            let payload = match event {
                SyncEvent::Status(text) => json!({ "status": text }),
                SyncEvent::Progress { done, total } => json!({ "done": done, "total": total }),
            };
            let _ = app.emit("sync-event", payload);
        })?;
        let choices = store::load_choices()?;
        let mut library = summary.library;
        store::apply_choices(&mut library, &choices);
        let mut data = dashboard::build(&library, &all_lengths()?, &choices, settings.play_time, sync::now());
        data["syncInfo"] = json!({
            "privateLeftOut": summary.private_left_out,
            "failed": summary.failed,
        });
        Ok(data)
    })
    .await;
    SYNCING.store(false, Ordering::SeqCst);
    result
}

/// Your own game lengths plus the server's (players + IGDB) for the other games.
fn all_lengths() -> Result<store::Lengths, String> {
    let own = store::load_lengths()?;
    let community = store::load_community_lengths().unwrap_or_default();
    Ok(server::merged_lengths(&own, &community))
}

fn current_dashboard() -> Result<Option<Value>, String> {
    let settings = store::load_settings()?;
    let lengths = all_lengths().unwrap_or_default();
    let choices = store::load_choices()?;
    Ok(store::load_library()?
        .map(|lib| dashboard::build(&lib, &lengths, &choices, settings.play_time, sync::now())))
}

#[tauri::command]
async fn get_dashboard() -> Result<Option<Value>, String> {
    background(current_dashboard).await
}

#[tauri::command]
async fn get_game(appid: u32) -> Result<Value, String> {
    background(move || game_json(appid)).await
}

fn game_json(appid: u32) -> Result<Value, String> {
    let library = store::require_library()?;
    let own = store::load_lengths()?;
    let community = store::load_community_lengths().unwrap_or_default();
    let mut row = dashboard::game_detail(&library, &server::merged_lengths(&own, &community), appid)
        .ok_or("Game not found.")?;
    // Everything known about the length, for the box in the game window.
    let times = community.games.get(&appid);
    row["times"] = json!({
        "server": server::enabled() && !store::load_settings()?.server_token.is_empty(),
        "mine": own.get(&appid).map(|l| l.hours),
        "players": times.and_then(|t| t.players.clone()),
        "igdb": times.and_then(|t| t.igdb.clone()),
    });
    Ok(row)
}

/// Saves how many hours a game takes to 100% (0 = remove), and shares it with the server.
/// Returns the new dashboard.
#[tauri::command]
async fn set_length(appid: u32, hours: f64) -> Result<Option<Value>, String> {
    background(move || {
        if !hours.is_finite() || !(0.0..=10_000.0).contains(&hours) {
            return Err("Hours must be between 0 and 10000.".into());
        }
        let library = store::require_library()?;
        let game = library.games.iter().find(|g| g.appid == appid).ok_or("Game not found.")?;
        let mut lengths = store::load_lengths()?;
        if hours == 0.0 {
            lengths.remove(&appid);
        } else {
            lengths.insert(appid, LengthEntry { name: game.name.clone(), hours, ..Default::default() });
        }
        store::save_lengths(&lengths)?;
        let settings = store::load_settings()?;
        if server::enabled() && !settings.server_token.is_empty() {
            let mut community = store::load_community_lengths().unwrap_or_default();
            // Not reachable now? Then it goes with the next refresh.
            let _ = server::push_length(&settings.server_token, appid, hours, &mut community);
            store::save_community_lengths(&community)?;
        }
        current_dashboard()
    })
    .await
}

/// Gets the newest game lengths from the server (all players + IGDB) and shares yours.
/// Without `force` it does nothing when the last update is less than 6 hours old.
/// Returns the new dashboard, or None when nothing was done.
#[tauri::command]
async fn refresh_lengths(force: bool) -> Result<Option<Value>, String> {
    background(move || {
        let settings = store::load_settings()?;
        if !server::enabled() || settings.server_token.is_empty() {
            return Ok(None);
        }
        let Some(library) = store::load_library()? else { return Ok(None) };
        let mut community = store::load_community_lengths().unwrap_or_default();
        let now = sync::now();
        if !force && now.saturating_sub(community.fetched_at) < 6 * 3600 {
            return Ok(None);
        }
        let mut own = store::load_lengths()?;
        if server::refresh_lengths(&settings.server_token, &library, &mut own, &mut community, now)? {
            store::save_lengths(&own)?;
        }
        store::save_community_lengths(&community)?;
        current_dashboard()
    })
    .await
}

/// Saves how many hours a day the user has to play (Plan tab). The window makes the
/// plan itself, so nothing comes back.
#[tauri::command]
async fn set_play_time(weekday: f64, weekend: f64) -> Result<(), String> {
    background(move || {
        let play_time = store::PlayTime { weekday, weekend };
        if !play_time.is_valid() {
            return Err("Hours per day must be between 0 and 24.".into());
        }
        let mut settings = store::load_settings()?;
        settings.play_time = play_time;
        store::save_settings(&settings)
    })
    .await
}

/// Plan tab: "first" = play this game before the others, "skip" = leave it out of the
/// plan for now, "" = normal again. Returns the new dashboard.
#[tauri::command]
async fn set_plan_choice(appid: u32, choice: String) -> Result<Option<Value>, String> {
    background(move || {
        let mut choices = store::load_choices()?;
        choices.plan_first.remove(&appid);
        choices.plan_skip.remove(&appid);
        match choice.as_str() {
            "first" => { choices.plan_first.insert(appid); }
            "skip" => { choices.plan_skip.insert(appid); }
            "" => {}
            _ => return Err("Unknown plan choice.".into()),
        }
        store::save_choices(&choices)?;
        current_dashboard()
    })
    .await
}

/// Hides a game from all lists and counts (or shows it again). Returns the new dashboard.
#[tauri::command]
async fn set_hidden(appid: u32, hidden: bool) -> Result<Option<Value>, String> {
    background(move || {
        let mut choices = store::load_choices()?;
        if hidden {
            choices.hidden.insert(appid);
        } else {
            choices.hidden.remove(&appid);
        }
        store::save_choices(&choices)?;
        current_dashboard()
    })
    .await
}

/// Marks an achievement as impossible to get, so it doesn't count (or counts again).
/// Returns `{ dashboard, game }`.
#[tauri::command]
async fn set_impossible(appid: u32, api_name: String, impossible: bool) -> Result<Value, String> {
    background(move || {
        let mut choices = store::load_choices()?;
        let set = choices.impossible.entry(appid).or_default();
        if impossible {
            set.insert(api_name);
        } else {
            set.remove(&api_name);
        }
        if set.is_empty() {
            choices.impossible.remove(&appid);
        }
        store::save_choices(&choices)?;
        Ok(json!({ "dashboard": current_dashboard()?, "game": game_json(appid)? }))
    })
    .await
}

/// Adds a goal. A "finish this game" goal for a game that already has one replaces it
/// (keeping the old reward when the new one has none). Returns the new dashboard.
#[tauri::command]
async fn add_goal(goal: GoalKind) -> Result<Option<Value>, String> {
    background(move || {
        let mut choices = store::load_choices()?;
        let mut kind = goal;
        match &mut kind {
            GoalKind::PerfectGames { count, .. } | GoalKind::Achievements { count, .. } => {
                if !(1..=100_000).contains(count) {
                    return Err("Pick a number between 1 and 100000.".into());
                }
            }
            GoalKind::FinishGame { appid, reward } => {
                let library = store::require_library()?;
                let game = library.games.iter().find(|g| g.appid == *appid).ok_or("Game not found.")?;
                if !game.has_achievements() {
                    return Err("This game has no achievements.".into());
                }
                let appid = *appid;
                if let Some(pos) = choices
                    .goals
                    .iter()
                    .position(|g| matches!(g.kind, GoalKind::FinishGame { appid: a, .. } if a == appid))
                {
                    let old = choices.goals.remove(pos);
                    if reward.is_none()
                        && let GoalKind::FinishGame { reward: old_reward, .. } = old.kind
                    {
                        *reward = old_reward;
                    }
                }
            }
        }
        let id = choices.goals.iter().map(|g| g.id).max().unwrap_or(0) + 1;
        choices.goals.push(Goal { id, created: sync::now(), kind });
        store::save_choices(&choices)?;
        current_dashboard()
    })
    .await
}

#[tauri::command]
async fn remove_goal(id: u64) -> Result<Option<Value>, String> {
    background(move || {
        let mut choices = store::load_choices()?;
        choices.goals.retain(|g| g.id != id);
        store::save_choices(&choices)?;
        current_dashboard()
    })
    .await
}

/// Suggestions for the window: leaves out games you bought since they were made, and
/// "never played" games you have started playing since.
fn suggestions_json(data: suggest::Suggestions, library: &Library) -> Value {
    let items: Vec<&suggest::Suggestion> = data
        .items
        .iter()
        .filter(|s| {
            let mine = library.games.iter().find(|g| g.appid == s.appid);
            if s.group == "owned" { mine.is_some_and(|g| g.playtime_minutes < 60) } else { mine.is_none() }
        })
        .collect();
    json!({ "created": data.created, "items": items })
}

/// The last saved suggestions (no internet), or null.
#[tauri::command]
async fn get_suggestions() -> Result<Option<Value>, String> {
    background(|| {
        let Some(library) = store::load_library()? else { return Ok(None) };
        let data = suggest::load()?;
        if data.owner != library.steam_id || data.items.is_empty() {
            return Ok(None);
        }
        Ok(Some(suggestions_json(data, &library)))
    })
    .await
}

/// Looks for new games to buy. Sends "suggest-status" messages while it works.
#[tauri::command]
async fn find_suggestions(app: AppHandle) -> Result<Value, String> {
    background(move || {
        let (steam, library) = steam_and_library()?;
        let data = suggest::find(&steam, &library, &mut |text| {
            let _ = app.emit("suggest-status", text);
        })?;
        Ok(suggestions_json(data, &library))
    })
    .await
}

fn friend_summary(f: &friends::Friend, library: &Library, stats: Option<&profile::ProfileStats>) -> Value {
    let shared = library.games.iter().filter(|g| !g.hidden && g.has_achievements() && f.owns(g.appid)).count();
    let both = library.games.iter().filter(|g| f.owns(g.appid)).count();
    let perfect = f.progress.values().filter(|p| p.total > 0 && p.unlocked == p.total).count();
    json!({
        "steamId": f.steam_id,
        "name": f.name,
        "avatar": f.avatar,
        "private": f.private,
        "games": f.games.len(),
        "minutes": f.games.iter().map(|(_, m)| m).sum::<u64>(),
        "recentMinutes": f.recent_minutes,
        "shared": shared,
        "bothOwn": both,
        "perfectKnown": perfect,
        "state": f.state,
        "playing": f.playing,
        "lastOnline": f.last_online,
        "top": f.top.iter().map(|t| json!({ "appid": t.appid, "name": t.name, "minutes": t.minutes })).collect::<Vec<_>>(),
        // Completionist stats, when their profile was opened before.
        "stats": stats,
    })
}

fn friends_json(data: &friends::FriendsData, library: &Library) -> Value {
    let stats = profile::cached_stats();
    let list: Vec<Value> = data.friends.iter().map(|f| friend_summary(f, library, stats.get(&f.steam_id))).collect();
    json!({ "syncedAt": data.synced_at, "statusAt": data.status_at, "friends": list })
}

/// Only the online status of your friends (quick). Returns the same as get_friends.
#[tauri::command]
async fn friends_status() -> Result<Option<Value>, String> {
    background(|| {
        let (steam, library) = steam_and_library()?;
        let data = friends::update_status(&steam, &library.steam_id)?;
        if data.owner != library.steam_id || data.synced_at == 0 {
            return Ok(None);
        }
        Ok(Some(friends_json(&data, &library)))
    })
    .await
}

fn profile_json(p: &profile::Profile) -> Value {
    let mut v = serde_json::to_value(p).unwrap_or(Value::Null);
    v["stats"] = json!(profile::stats(p));
    v
}

/// A player's profile as saved before (no internet), or null. Your own: from your library.
#[tauri::command]
async fn get_profile(steam_id: String) -> Result<Option<Value>, String> {
    background(move || {
        let Some(library) = store::load_library()? else { return Ok(None) };
        if steam_id == library.steam_id {
            return Ok(Some(profile_json(&profile::mine(&library))));
        }
        Ok(profile::cached(&steam_id).map(|p| profile_json(&p)))
    })
    .await
}

/// Loads a player's profile from Steam. Sends "profile-progress" messages
/// ({ steamId, done, total }) while their achievements load.
#[tauri::command]
async fn load_profile(app: AppHandle, steam_id: String) -> Result<Value, String> {
    background(move || {
        let (steam, library) = steam_and_library()?;
        let id = steam_id.clone();
        let p = profile::load(&steam, &library, &steam_id, &mut |done, total| {
            let _ = app.emit("profile-progress", json!({ "steamId": id, "done": done, "total": total }));
        })?;
        Ok(profile_json(&p))
    })
    .await
}

/// Finds a Steam account from a profile link or a SteamID64 (17 numbers).
/// Friends are found by name in the app itself (the search drop-down).
#[tauri::command]
async fn find_profile(text: String) -> Result<String, String> {
    background(move || {
        let text = text.trim();
        if !looks_like_profile(text) {
            return Err("Paste a Steam profile link (steamcommunity.com/id/... or /profiles/...) or a SteamID (17 numbers).".into());
        }
        let (steam, _) = steam_and_library()?;
        steam.resolve_steam_id(text).map_err(|_| format!("Steam could not find a profile called “{text}”."))
    })
    .await
}

/// The last saved friends list (no internet), or null.
#[tauri::command]
async fn get_friends() -> Result<Option<Value>, String> {
    background(|| {
        let Some(library) = store::load_library()? else { return Ok(None) };
        let data = friends::load()?;
        if data.owner != library.steam_id || data.synced_at == 0 {
            return Ok(None);
        }
        Ok(Some(friends_json(&data, &library)))
    })
    .await
}

/// Downloads your friends list and their games. Sends "friends-progress" messages.
#[tauri::command]
async fn refresh_friends(app: AppHandle) -> Result<Value, String> {
    background(move || {
        let (steam, library) = steam_and_library()?;
        let data = friends::refresh(&steam, &library.steam_id, &mut |done, total| {
            let _ = app.emit("friends-progress", json!({ "done": done, "total": total }));
        })?;
        Ok(friends_json(&data, &library))
    })
    .await
}

/// Your friends who own this game, with their progress in it.
#[tauri::command]
async fn friends_for_game(appid: u32) -> Result<Value, String> {
    background(move || {
        let (steam, library) = steam_and_library()?;
        let list = friends::for_game(&steam, &library.steam_id, appid)?;
        let rows: Vec<Value> = list
            .iter()
            .map(|(f, p)| {
                json!({
                    "steamId": f.steam_id,
                    "name": f.name,
                    "avatar": f.avatar,
                    "minutes": f.minutes_in(appid),
                    "unlocked": p.map(|p| p.unlocked),
                    "total": p.map(|p| p.total),
                })
            })
            .collect();
        Ok(json!({ "loaded": friends::load()?.synced_at > 0, "friends": rows }))
    })
    .await
}

/// You vs. one friend, in every game you both own. Sends "friends-progress" messages.
#[tauri::command]
async fn compare_friend(app: AppHandle, steam_id: String) -> Result<Value, String> {
    background(move || {
        let (steam, library) = steam_and_library()?;
        let (friend, rows) = friends::compare(&steam, &library, &steam_id, &mut |done, total| {
            let _ = app.emit("friends-progress", json!({ "done": done, "total": total }));
        })?;
        let rows: Vec<Value> = rows
            .iter()
            .map(|r| {
                json!({
                    "appid": r.appid,
                    "name": r.name,
                    "image": r.image,
                    "mine": { "unlocked": r.mine.0, "total": r.mine.1 },
                    "theirs": r.theirs.map(|p| json!({ "unlocked": p.unlocked, "total": p.total })),
                })
            })
            .collect();
        Ok(json!({ "friend": friend_summary(&friend, &library, None), "rows": rows }))
    })
    .await
}

/// Multiplayer games for you + these friends: what everyone owns, and what to buy
/// together. Sends "together-status" messages while it checks the store.
#[tauri::command]
async fn play_together(app: AppHandle, steam_ids: Vec<String>) -> Result<together::Together, String> {
    background(move || {
        let (steam, library) = steam_and_library()?;
        let friends = friends::load()?;
        together::find(&steam, &library, &friends, &steam_ids, &mut |text| {
            let _ = app.emit("together-status", text);
        })
    })
    .await
}

/// App version, Windows version and whether it starts with Windows (Settings window, reports).
#[tauri::command]
fn get_app_info(app: AppHandle) -> Value {
    json!({
        "version": app.package_info().version.to_string(),
        "os": server::os_name(),
        "autostart": app.autolaunch().is_enabled().unwrap_or(false),
    })
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let manager = app.autolaunch();
    let result = if enabled { manager.enable() } else { manager.disable() };
    result.map_err(|e| format!("Could not change this setting: {e}"))?;
    manager.is_enabled().map_err(|e| e.to_string())
}

/// Your role (creator, admin, tester or user): the higher of the one the server gave last
/// time and the old testers.json list. Also: was the online list reachable, and your SteamID.
fn current_role() -> Result<(Role, bool, String), String> {
    let settings = store::load_settings()?;
    let steam_id = match store::load_library()? {
        Some(lib) => lib.steam_id,
        None => settings.profile.clone(),
    };
    let (list, online) = release::load_testers();
    let role = release::role_of(&steam_id, &list).max(release::server_role(&settings.server_role));
    Ok((role, online, steam_id))
}

/// Only testers (and admins) get beta versions, even if the setting says beta.
fn uses_beta() -> Result<bool, String> {
    Ok(store::load_settings()?.wants_beta() && current_role()?.0 >= Role::Tester)
}

/// Downloads per version from GitHub's public numbers (admin panel → Overview). Costs the
/// server nothing: also counts players without a Completionist account.
#[tauri::command]
async fn github_downloads() -> Result<Value, String> {
    background(|| Ok(json!(release::downloads()?))).await
}

/// Your role and version info, for the admin / beta panel.
#[tauri::command]
async fn get_role(app: AppHandle) -> Result<Value, String> {
    let version = app.package_info().version.to_string();
    background(move || {
        let (role, online, steam_id) = current_role()?;
        let settings = store::load_settings()?;
        Ok(json!({
            "role": role,
            "serverRole": settings.server_role,
            "steamId": steam_id,
            "channel": if role >= Role::Tester && settings.wants_beta() { "beta" } else { "stable" },
            "version": version,
            "isBeta": version.contains('-'),
            "repoReady": release::repo_ready(),
            "listOnline": online,
            "feedbackCount": release::load_feedback()?.len(),
        }))
    })
    .await
}

/// The server sign-in for requests the window makes (tickets, idea board, admin panel).
fn api_token() -> Result<String, String> {
    if !server::enabled() {
        return Err("This version of the app has no server.".into());
    }
    let settings = store::load_settings()?;
    if settings.server_token.is_empty() {
        return Err("Connect to the Completionist server first: Settings → App → Steam connection.".into());
    }
    Ok(settings.server_token)
}

/// Says hello to the server when the app starts (and every few minutes): app version, update
/// channel and Windows version. Answers your role, the switches, messages from the team and
/// new replies to your tickets. Without a server sign-in it only gets the switches and
/// messages, and nothing is saved on the server.
#[tauri::command]
async fn server_hello(app: AppHandle) -> Result<Value, String> {
    let version = app.package_info().version.to_string();
    background(move || {
        if !server::enabled() {
            return Ok(json!({ "connected": false, "off": true }));
        }
        let mut settings = store::load_settings()?;
        // Before you accept the (new) privacy text, the server gets nothing that says who you are.
        let token = if settings.terms_accepted == server::TERMS_VERSION { settings.server_token.clone() } else { String::new() };
        let body = json!({
            "version": version,
            "channel": if settings.wants_beta() { "beta" } else { "stable" },
            "os": server::os_name(),
        });
        let answer = server::api(Some(&token), "POST", "app/hello", Some(&body))?;
        // Remember the role, so beta updates and the panels also work offline.
        if !token.is_empty()
            && let Some(role) = answer["role"].as_str()
            && settings.server_role != role
        {
            settings.server_role = role.to_string();
            store::save_settings(&settings)?;
        }
        Ok(answer)
    })
    .await
}

/// One request to the server's `app` or `admin` function (tickets, idea board, tester codes,
/// admin panel...). The server checks who you are and what your role allows.
#[tauri::command]
async fn server_api(method: String, path: String, body: Option<Value>) -> Result<Value, String> {
    background(move || {
        let token = if path == "health" { String::new() } else { api_token()? };
        server::api(Some(&token), &method, &path, body.as_ref())
    })
    .await
}

/// The newest crash inside the app ("" when there was none since the last ask).
#[tauri::command]
fn last_panic() -> String {
    LAST_PANIC.lock().map(|mut last| std::mem::take(&mut *last)).unwrap_or_default()
}

/// "stable" or "beta". Only for testers and admins.
#[tauri::command]
async fn set_channel(channel: String) -> Result<(), String> {
    background(move || {
        if channel != "stable" && channel != "beta" {
            return Err("Unknown channel.".into());
        }
        if channel == "beta" && current_role()?.0 < Role::Tester {
            return Err("Only testers can use beta versions.".into());
        }
        let mut settings = store::load_settings()?;
        settings.channel = if channel == "beta" { channel } else { String::new() };
        store::save_settings(&settings)
    })
    .await
}

/// Finds the version to update to. `switch` = changing channel: then an older version
/// is allowed too (going back from a beta to the normal version).
async fn find_update(app: &AppHandle, switch: bool) -> Result<Option<Update>, String> {
    let beta = background(uses_beta).await?;
    let url = background(move || release::manifest_url(beta)).await?;
    let url = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    let mut builder = app.updater_builder().endpoints(vec![url]).map_err(|e| e.to_string())?;
    if switch {
        builder = builder.version_comparator(|current, remote| remote.version != current);
    }
    match builder.build().map_err(|e| e.to_string())?.check().await {
        Ok(update) => Ok(update),
        Err(e) => {
            // Usually this means: nothing published on GitHub yet. Say that plainly.
            let none = background(move || Ok(release::no_versions_yet(beta))).await.unwrap_or(false);
            Err(if none { release::NO_VERSIONS.to_string() } else { format!("Could not check for updates right now ({e}).") })
        }
    }
}

/// Asks GitHub if there is another version for your channel.
/// Returns `{ version, notes, beta }` or null.
#[tauri::command]
async fn check_update(app: AppHandle, switch: Option<bool>) -> Result<Option<Value>, String> {
    let beta = background(uses_beta).await?;
    Ok(find_update(&app, switch.unwrap_or(false))
        .await?
        .map(|u| json!({ "version": u.version, "notes": u.body, "beta": beta })))
}

/// Downloads and installs the version for your channel, then restarts the app.
/// Sends "update-progress" messages (bytes downloaded, total) while downloading.
#[tauri::command]
async fn install_update(app: AppHandle, switch: Option<bool>) -> Result<(), String> {
    let update = find_update(&app, switch.unwrap_or(false))
        .await?
        .ok_or("You already have the newest version.")?;
    let mut downloaded = 0usize;
    update
        .download_and_install(
            |chunk, total| {
                downloaded += chunk;
                let _ = app.emit("update-progress", json!({ "done": downloaded, "total": total }));
            },
            || {},
        )
        .await
        .map_err(|e| format!("The update failed ({e}). Try again later."))?;
    app.restart();
}

/// Saves a tester's vote (like / don't like) and note for one change in the changelog.
#[tauri::command]
async fn save_feedback(item: Feedback) -> Result<Vec<Feedback>, String> {
    background(move || release::save_feedback(item)).await
}

#[tauri::command]
async fn get_feedback() -> Result<Vec<Feedback>, String> {
    background(release::load_feedback).await
}

/// Opens the folder with the app's data files (feedback.json is there) in Explorer.
#[tauri::command]
fn open_data_folder() -> Result<(), String> {
    let dir = store::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::process::Command::new("explorer").arg(&dir).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Forgets the account, key, downloaded games, friends, profiles and suggestions.
/// Game lengths and your choices (hidden games, goals) are kept.
#[tauri::command]
async fn sign_out() -> Result<(), String> {
    background(sign_out_now).await
}

fn sign_out_now() -> Result<(), String> {
    store::delete_settings()?;
    store::delete_library()?;
    friends::delete()?;
    profile::delete_all()?;
    store::remove_data("suggestions.json")?;
    store::remove_data("community_lengths.json")
}
