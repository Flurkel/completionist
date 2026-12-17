//! Talking to the Completionist server (Supabase edge functions, code in `supabase/`).
//!
//! - `login`: the app sends Steam's sign-in answer, the server checks it with Steam and
//!   gives back a token. With that token the user needs no Steam API key of their own.
//! - `steam`: Steam Web API calls go through the server, which adds its own key
//!   (see `Steam::via_server`).
//! - `lengths`: how long games take, from all players (median) and from IGDB.
//! - `account`: see or delete your own data on the server.
//! - `app`: hello (version, role, switches, messages), tickets (bug reports, ideas,
//!   questions), the idea board, tester feedback, error reports and tester codes.
//! - `admin`: the admin panel (the server checks the role itself).
//!
//! The window calls `app` and `admin` through [`api`] (command `server_api`).
//!
//! When `SERVER` is empty (and COMPLETIONIST_SERVER is not set), the server is off and
//! the app works like before: every user needs their own Steam API key.

use crate::steam::Steam;
use crate::store::{CommunityLengths, LengthEntry, Lengths, Library, Settings};
use reqwest::StatusCode;
use reqwest::blocking::{Client, Response};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

/// The server's address: "https://<project>.supabase.co/functions/v1". Empty = no server.
pub const SERVER: &str = "https://iotgkigxzwrtkbexakrr.supabase.co/functions/v1";

/// The server address, or None when there is no server.
/// The environment variable COMPLETIONIST_SERVER wins (for testing).
pub fn base() -> Option<String> {
    let url = std::env::var("COMPLETIONIST_SERVER").ok().filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| SERVER.to_string());
    let url = url.trim().trim_end_matches('/').to_string();
    (!url.is_empty()).then_some(url)
}

pub fn enabled() -> bool {
    base().is_some()
}

/// The Steam connection for these settings: your own key if you have one, else the server.
pub fn steam_for(settings: &Settings) -> Result<Steam, String> {
    if !settings.api_key.is_empty() {
        return Steam::new(settings.api_key.clone());
    }
    match base() {
        Some(base) if !settings.server_token.is_empty() => Steam::via_server(base, settings.server_token.clone()),
        _ => Err("Finish the setup first.".into()),
    }
}

/// Does this user have a way to talk to Steam (own key, or signed in to the server)?
pub fn ready(settings: &Settings) -> bool {
    !settings.api_key.is_empty() || (enabled() && !settings.server_token.is_empty())
}

fn client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(60))
        .user_agent(concat!("completionist/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Could not start the web client: {e}"))
}

/// The server's own error message (it sets the header `x-completionist-error`), if any.
pub fn server_error(status: StatusCode, has_header: bool, body: &str) -> Option<String> {
    if !has_header {
        return None;
    }
    #[derive(Deserialize)]
    struct E {
        error: String,
    }
    Some(serde_json::from_str::<E>(body).map(|e| e.error).unwrap_or_else(|_| format!("The server answered {status}.")))
}

fn read(resp: Response) -> Result<(StatusCode, bool, String), String> {
    let status = resp.status();
    let has_header = resp.headers().contains_key("x-completionist-error");
    let body = resp.text().map_err(|e| format!("Could not read the server's answer: {}", e.without_url()))?;
    Ok((status, has_header, body))
}

// ---------- Sign in ----------

pub struct Session {
    pub steam_id: String,
    pub token: String,
}

pub enum LoginError {
    /// The server could not be reached or is broken: sign in without it.
    Unreachable(String),
    /// The server checked the sign-in and said no.
    Refused(String),
}

/// Sends Steam's sign-in answer to the server. The server checks it with Steam.
pub fn login(params: &[(String, String)]) -> Result<Session, LoginError> {
    let base = base().ok_or_else(|| LoginError::Unreachable("no server".into()))?;
    let map: BTreeMap<&str, &str> = params.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let resp = client()
        .map_err(LoginError::Unreachable)?
        .post(format!("{base}/login"))
        .json(&serde_json::json!({ "params": map }))
        .send()
        .map_err(|e| LoginError::Unreachable(format!("Could not reach the server: {}", e.without_url())))?;
    let (status, has_header, body) = read(resp).map_err(LoginError::Unreachable)?;
    if status.is_server_error() || (!status.is_success() && !has_header) {
        return Err(LoginError::Unreachable(format!("The server answered {status}.")));
    }
    if let Some(message) = server_error(status, has_header, &body) {
        return Err(LoginError::Refused(message));
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Answer {
        steam_id: String,
        token: String,
    }
    let a: Answer = serde_json::from_str(&body).map_err(|_| LoginError::Unreachable("The server gave an unexpected answer.".into()))?;
    Ok(Session { steam_id: a.steam_id, token: a.token })
}

// ---------- Your account ----------

/// The version of the terms and privacy text (ui/legal.js). Raise it when they change a lot:
/// then everyone is asked to accept again. "2" = tickets, idea board, error reports, tester
/// codes and the app version + Windows version on the server (0.5.0-beta.4).
pub const TERMS_VERSION: &str = "2";

/// Sends an account request (GET = show my data, DELETE = delete it).
fn account_request(token: &str, delete: bool) -> Result<serde_json::Value, String> {
    let base = base().ok_or("There is no server.")?;
    let http = client()?;
    let request = if delete { http.delete(format!("{base}/account")) } else { http.get(format!("{base}/account")) };
    let resp = request
        .bearer_auth(token)
        .send()
        .map_err(|e| format!("Could not reach the server: {}", e.without_url()))?;
    let (status, has_header, body) = read(resp)?;
    if let Some(message) = server_error(status, has_header, &body) {
        return Err(message);
    }
    if status == StatusCode::NOT_FOUND {
        return Err("The server can't do this yet. Try again after the next update, or ask on the GitHub page.".into());
    }
    if !status.is_success() {
        return Err(format!("The server answered {status}."));
    }
    serde_json::from_str(&body).map_err(|_| "The server gave an unexpected answer.".into())
}

/// Everything the server has stored about you.
pub fn my_data(token: &str) -> Result<serde_json::Value, String> {
    account_request(token, false)
}

/// Deletes your account and everything that belongs to it on the server.
pub fn delete_account(token: &str) -> Result<(), String> {
    account_request(token, true).map(|_| ())
}

// ---------- App and admin requests ----------

/// Paths the window may ask for: "health", or something under "app/" or "admin/", with
/// only plain characters (a query like "?version=0.5.0" is fine). No "%" before the "?":
/// "%2e%2e" would become ".." and point at another server function.
pub fn valid_path(path: &str) -> bool {
    let (route, query) = path.split_once('?').unwrap_or((path, ""));
    let route_ok = route.chars().all(|c| c.is_ascii_alphanumeric() || "/_-.".contains(c))
        && !route.split('/').any(|part| part.is_empty() || part == "." || part == "..");
    let query_ok = query.chars().all(|c| c.is_ascii_alphanumeric() || "_-.=&%".contains(c));
    let place = route == "health" || route.starts_with("app/") || route.starts_with("admin/");
    route_ok && query_ok && place && path.len() <= 200
}

/// One request to the server's `app`, `admin` or `health` function. `token` = your sign-in
/// (None: anonymous, only for "health" and "app/hello"). Answers the JSON, or the server's
/// own error message.
pub fn api(token: Option<&str>, method: &str, path: &str, body: Option<&serde_json::Value>) -> Result<serde_json::Value, String> {
    let base = base().ok_or("This version of the app has no server.")?;
    if !valid_path(path) {
        return Err("The app asked the server something strange.".into());
    }
    let http = client()?;
    let url = format!("{base}/{path}");
    let mut request = match method {
        "GET" => http.get(&url),
        "POST" => http.post(&url),
        "DELETE" => http.delete(&url),
        _ => return Err("Unknown request.".into()),
    };
    if let Some(token) = token.filter(|t| !t.is_empty()) {
        request = request.bearer_auth(token);
    }
    if let Some(body) = body {
        request = request.json(body);
    }
    let resp = request.send().map_err(|e| {
        if e.is_timeout() {
            "The server took too long to answer. Try again in a minute.".to_string()
        } else {
            format!("Could not reach the Completionist server. Check your internet connection. ({})", e.without_url())
        }
    })?;
    let (status, has_header, text) = read(resp)?;
    if let Some(message) = server_error(status, has_header, &text) {
        return Err(message);
    }
    if status == StatusCode::NOT_FOUND {
        return Err("The server can't do this yet. Try again later.".into());
    }
    if !status.is_success() {
        return Err(format!("The server answered {status}."));
    }
    if text.trim().is_empty() {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_str(&text).map_err(|_| "The server gave an unexpected answer.".into())
}

/// "Windows 11 (build 26100)": sent with the app's hello, error reports and tickets.
#[cfg(windows)]
pub fn os_name() -> String {
    #[repr(C)]
    struct OsVersionInfo {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
    }
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn RtlGetVersion(info: *mut OsVersionInfo) -> i32;
    }
    let mut info = OsVersionInfo {
        size: std::mem::size_of::<OsVersionInfo>() as u32,
        major: 0,
        minor: 0,
        build: 0,
        platform: 0,
        service_pack: [0; 128],
    };
    // SAFETY: RtlGetVersion only fills in the struct we pass, and `size` tells it how big it is.
    // (GetVersionEx would lie about Windows 10 and 11 without an app manifest; this doesn't.)
    if unsafe { RtlGetVersion(&mut info) } != 0 {
        return "Windows".into();
    }
    windows_name(info.major, info.minor, info.build)
}

#[cfg(not(windows))]
pub fn os_name() -> String {
    std::env::consts::OS.to_string()
}

/// Windows 11 still says version 10.0: build 22000 and newer is Windows 11.
pub fn windows_name(major: u32, minor: u32, build: u32) -> String {
    let name = match (major, minor) {
        (10, _) if build >= 22000 => "Windows 11".to_string(),
        (10, _) => "Windows 10".to_string(),
        (6, 3) => "Windows 8.1".to_string(),
        (6, 2) => "Windows 8".to_string(),
        (6, 1) => "Windows 7".to_string(),
        _ => format!("Windows {major}.{minor}"),
    };
    format!("{name} (build {build})")
}

// ---------- Game lengths ----------

/// Times in minutes (None = nobody filled it in).
#[derive(Deserialize, Serialize, Debug, Clone, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerTimes {
    pub main: Option<u32>,
    #[serde(default)]
    pub main_count: u32,
    pub extras: Option<u32>,
    #[serde(default)]
    pub extras_count: u32,
    pub full: Option<u32>,
    #[serde(default)]
    pub full_count: u32,
}

#[derive(Deserialize, Serialize, Debug, Clone, Default, PartialEq)]
pub struct IgdbTimes {
    pub main: Option<u32>,
    pub extras: Option<u32>,
    pub full: Option<u32>,
    #[serde(default)]
    pub votes: u32,
}

#[derive(Deserialize, Serialize, Debug, Clone, Default, PartialEq)]
pub struct GameTimes {
    pub players: Option<PlayerTimes>,
    pub igdb: Option<IgdbTimes>,
}

#[derive(Deserialize, Serialize, Debug, Clone, Default)]
pub struct OwnTimes {
    pub main: Option<u32>,
    pub extras: Option<u32>,
    pub full: Option<u32>,
}

#[derive(Deserialize, Debug, Default)]
pub struct LengthsAnswer {
    #[serde(default)]
    pub games: HashMap<u32, GameTimes>,
    /// Your own times as the server has them (also from your other computers).
    #[serde(default)]
    pub mine: HashMap<u32, OwnTimes>,
}

/// Asks the server how long these games take. Also sends your own 100% times
/// (`mine`, in minutes) and the ones you removed.
pub fn lengths(token: &str, appids: &[u32], mine: &HashMap<u32, u32>, remove: &[u32]) -> Result<LengthsAnswer, String> {
    let base = base().ok_or("There is no server.")?;
    let mine: HashMap<String, serde_json::Value> =
        mine.iter().map(|(id, m)| (id.to_string(), serde_json::json!({ "full": m }))).collect();
    let resp = client()?
        .post(format!("{base}/lengths"))
        .bearer_auth(token)
        .json(&serde_json::json!({ "appids": appids, "mine": mine, "remove": remove }))
        .send()
        .map_err(|e| format!("Could not reach the server: {}", e.without_url()))?;
    let (status, has_header, body) = read(resp)?;
    if let Some(message) = server_error(status, has_header, &body) {
        return Err(message);
    }
    if !status.is_success() {
        return Err(format!("The server answered {status}."));
    }
    serde_json::from_str(&body).map_err(|_| "The server gave an unexpected answer for game lengths.".into())
}

/// Enough players agree: then their median wins over IGDB.
pub const TRUSTED_PLAYER_COUNT: u32 = 3;

/// The best known "hours to 100%" for a game without your own time:
/// players' median (3+ players) → IGDB → players' median (1-2 players).
pub fn best_community_length(t: &GameTimes) -> Option<LengthEntry> {
    let players = t.players.as_ref().and_then(|p| p.full.map(|m| (m, p.full_count)));
    let igdb = t.igdb.as_ref().and_then(|i| i.full.map(|m| (m, i.votes)));
    let entry = |(minutes, count): (u32, u32), source: &str| LengthEntry {
        name: String::new(),
        hours: (minutes as f64 / 60.0 * 10.0).round() / 10.0,
        source: source.into(),
        count,
    };
    match (players, igdb) {
        (Some(p), _) if p.1 >= TRUSTED_PLAYER_COUNT => Some(entry(p, "players")),
        (_, Some(i)) => Some(entry(i, "igdb")),
        (Some(p), None) => Some(entry(p, "players")),
        _ => None,
    }
    .filter(|e| e.hours > 0.0)
}

/// Your own lengths, plus the community's for games you have no time for.
pub fn merged_lengths(own: &Lengths, community: &CommunityLengths) -> Lengths {
    let mut all = own.clone();
    for (appid, times) in &community.games {
        if !all.contains_key(appid)
            && let Some(entry) = best_community_length(times)
        {
            all.insert(*appid, entry);
        }
    }
    all
}

fn to_minutes(hours: f64) -> u32 {
    (hours * 60.0).round().clamp(1.0, 600_000.0) as u32
}

/// Gets the newest lengths for all your games from the server, and sends your own times.
/// Times you entered on another computer are added to `own`. Returns true when `own` changed.
pub fn refresh_lengths(
    token: &str,
    library: &Library,
    own: &mut Lengths,
    community: &mut CommunityLengths,
    now: u64,
) -> Result<bool, String> {
    let appids: Vec<u32> = library.games.iter().map(|g| g.appid).collect();
    let mine: HashMap<u32, u32> = own.iter().map(|(id, l)| (*id, to_minutes(l.hours))).collect();
    let answer = lengths(token, &appids, &mine, &community.pending_remove)?;
    let removed: Vec<u32> = std::mem::take(&mut community.pending_remove);
    community.games = answer.games.into_iter().filter(|(_, t)| t.players.is_some() || t.igdb.is_some()).collect();
    community.fetched_at = now;

    let mut changed = false;
    for (appid, times) in answer.mine {
        let Some(full) = times.full else { continue };
        if own.contains_key(&appid) || removed.contains(&appid) {
            continue;
        }
        let name = library.games.iter().find(|g| g.appid == appid).map(|g| g.name.clone()).unwrap_or_default();
        own.insert(appid, LengthEntry { name, hours: (full as f64 / 60.0 * 100.0).round() / 100.0, ..Default::default() });
        changed = true;
    }
    Ok(changed)
}

/// Sends one changed time to the server (`hours` 0 = removed) and stores the game's new
/// community numbers. When the server can't be reached, a removal is remembered for later
/// (a new or changed time is sent with the next refresh anyway).
pub fn push_length(token: &str, appid: u32, hours: f64, community: &mut CommunityLengths) -> Result<(), String> {
    let (mine, remove) = if hours > 0.0 {
        (HashMap::from([(appid, to_minutes(hours))]), vec![])
    } else {
        (HashMap::new(), vec![appid])
    };
    match lengths(token, &[appid], &mine, &remove) {
        Ok(answer) => {
            community.pending_remove.retain(|id| *id != appid);
            match answer.games.get(&appid) {
                Some(t) if t.players.is_some() || t.igdb.is_some() => community.games.insert(appid, t.clone()),
                _ => community.games.remove(&appid),
            };
            Ok(())
        }
        Err(e) => {
            if hours == 0.0 && !community.pending_remove.contains(&appid) {
                community.pending_remove.push(appid);
            }
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn times(players: Option<(u32, u32)>, igdb: Option<u32>) -> GameTimes {
        GameTimes {
            players: players.map(|(m, n)| PlayerTimes { full: Some(m), full_count: n, ..Default::default() }),
            igdb: igdb.map(|m| IgdbTimes { full: Some(m), votes: 7, ..Default::default() }),
        }
    }

    #[test]
    fn picks_the_best_length() {
        // 3+ players beat IGDB.
        let e = best_community_length(&times(Some((600, 3)), Some(900))).unwrap();
        assert_eq!((e.hours, e.source.as_str(), e.count), (10.0, "players", 3));
        // Fewer players: IGDB first.
        let e = best_community_length(&times(Some((600, 2)), Some(900))).unwrap();
        assert_eq!((e.hours, e.source.as_str(), e.count), (15.0, "igdb", 7));
        // No IGDB: even one player helps.
        let e = best_community_length(&times(Some((90, 1)), None)).unwrap();
        assert_eq!((e.hours, e.source.as_str()), (1.5, "players"));
        assert!(best_community_length(&times(None, None)).is_none());
    }

    #[test]
    fn own_lengths_win() {
        let mut own = Lengths::new();
        own.insert(10, LengthEntry { name: "Mine".into(), hours: 4.0, ..Default::default() });
        let mut community = CommunityLengths::default();
        community.games.insert(10, times(Some((600, 5)), None));
        community.games.insert(20, times(None, Some(120)));
        let all = merged_lengths(&own, &community);
        assert_eq!(all[&10].hours, 4.0);
        assert_eq!(all[&10].source, "");
        assert_eq!((all[&20].hours, all[&20].source.as_str()), (2.0, "igdb"));
    }

    #[test]
    fn terms_start_unaccepted() {
        // settings.json from before the terms existed: not accepted yet, so the app asks once.
        let s: Settings = serde_json::from_str(r#"{"profile":"76561198000000000","api_key":"","weekday_max":8.0}"#).unwrap();
        assert_ne!(s.terms_accepted, TERMS_VERSION);
        assert!(!serde_json::to_string(&s).unwrap().contains("terms_accepted"));
        let s = Settings { terms_accepted: TERMS_VERSION.into(), ..s };
        let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(back.terms_accepted, TERMS_VERSION);
    }

    #[test]
    fn only_safe_paths() {
        for ok in ["health", "app/hello", "app/tickets/12/reply", "admin/feedback?version=0.5.0-beta.4", "admin/invites/ABCD-EFGH-JKLM"] {
            assert!(valid_path(ok), "{ok}");
        }
        for bad in [
            "", "login", "steam?path=x", "account", "app", "admin", "app/", "/app/hello", "app/../login", "app//x",
            "app/./x", "app/%2e%2e/login", "app/%2E%2E/login", "app/tickets 1", "app/x#y", "app/x?a=1?b=2",
            "https://evil.example/app/x", "app/\u{e9}",
        ] {
            assert!(!valid_path(bad), "{bad}");
        }
        assert!(!valid_path(&format!("app/{}", "x".repeat(200))));
    }

    #[test]
    fn names_windows() {
        assert_eq!(windows_name(10, 0, 26100), "Windows 11 (build 26100)");
        assert_eq!(windows_name(10, 0, 22000), "Windows 11 (build 22000)");
        assert_eq!(windows_name(10, 0, 19045), "Windows 10 (build 19045)");
        assert_eq!(windows_name(6, 1, 7601), "Windows 7 (build 7601)");
        assert!(os_name().starts_with(if cfg!(windows) { "Windows" } else { "" }));
    }

    #[test]
    fn reads_server_errors() {
        let body = r#"{"error":"Your sign-in has expired."}"#;
        assert_eq!(server_error(StatusCode::UNAUTHORIZED, true, body).as_deref(), Some("Your sign-in has expired."));
        assert_eq!(server_error(StatusCode::FORBIDDEN, false, body), None, "Steam's own answers pass through");
        assert_eq!(server_error(StatusCode::BAD_GATEWAY, true, "oops").as_deref(), Some("The server answered 502 Bad Gateway."));
    }

    #[test]
    fn reads_lengths_answer() {
        let body = r#"{"games":{"10":{"players":{"main":null,"mainCount":0,"extras":null,"extrasCount":0,"full":600,"fullCount":3},
            "igdb":{"main":120,"extras":200,"full":900,"votes":12}},"20":{"players":null,"igdb":null}},
            "mine":{"10":{"main":null,"extras":null,"full":540}}}"#;
        let a: LengthsAnswer = serde_json::from_str(body).unwrap();
        assert_eq!(a.games[&10].players.as_ref().unwrap().full, Some(600));
        assert_eq!(a.games[&10].igdb.as_ref().unwrap().full, Some(900));
        assert_eq!(a.games[&20], GameTimes::default());
        assert_eq!(a.mine[&10].full, Some(540));
    }
}
