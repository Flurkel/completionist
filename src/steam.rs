//! Talking to the Steam Web API.
//! Docs: https://developer.valvesoftware.com/wiki/Steam_Web_API

use reqwest::blocking::Client;
use reqwest::{StatusCode, Url};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use std::collections::HashMap;
use std::sync::Mutex;
use std::thread::sleep;
use std::time::Duration;

const API: &str = "https://api.steampowered.com";
const ACHIEVEMENT_ICONS: &str = "https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps";

/// How many Steam requests go in one server request (the server's `steam` function).
pub const BATCH: usize = 25;

type Answer = Result<(StatusCode, String), String>;

pub struct Steam {
    http: Client,
    /// Your own Steam API key (empty when the server is used).
    key: String,
    /// The Completionist server and your sign-in token: the server adds its own key.
    server: Option<(String, String)>,
    /// Answers asked ahead in big server requests (`prefetch`), used once by `get`.
    ahead: Mutex<HashMap<String, Answer>>,
}

/// Steam calls that work without any key: these never go through the server, so they
/// cost the server nothing (and work the same with your own key).
const NO_KEY_NEEDED: [&str; 5] = [
    "/IStoreBrowseService/GetItems/v1/",
    "/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/",
    "/IPlayerService/GetGameAchievements/v1/",
    "/IStoreQueryService/Query/v1/",
    "/IStoreService/GetTagList/v1/",
];

const PLAYER_ACHIEVEMENTS: &str = "/ISteamUserStats/GetPlayerAchievements/v1/";
const OWNED_GAMES: &str = "/IPlayerService/GetOwnedGames/v1/";

/// One achievement of a game, from Steam's public list (no key needed): names, icons and
/// how many players have it.
#[derive(Debug, Clone, Default)]
pub struct GameAchievement {
    pub name: String,
    pub description: String,
    pub icon: String,
    pub icon_gray: String,
    pub percent: Option<f64>,
}

/// The same text for the same request, so an answer asked ahead can be found again.
fn ahead_key(path: &str, params: &[(&str, &str)]) -> String {
    let mut key = path.to_string();
    for (k, v) in params {
        key.push('&');
        key.push_str(k);
        key.push('=');
        key.push_str(v);
    }
    key
}

/// A percent from Steam: sometimes a number, sometimes text.
fn percent(value: &serde_json::Value) -> Option<f64> {
    match value {
        serde_json::Value::Number(n) => n.as_f64(),
        serde_json::Value::String(s) => s.parse().ok(),
        _ => None,
    }
    .filter(|p: &f64| p.is_finite())
}

#[derive(Deserialize, Debug)]
pub struct OwnedGame {
    pub appid: u32,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub playtime_forever: u64,
    #[serde(default)]
    pub rtime_last_played: u64,
    /// Steam only sends this when it is true. Games without it have no achievements.
    #[serde(default)]
    pub has_community_visible_stats: bool,
    /// Minutes played in the last two weeks.
    #[serde(default)]
    pub playtime_2weeks: u64,
    /// File name of the game's small icon (see `game_icon_url`).
    #[serde(default)]
    pub img_icon_url: String,
}

/// True for a SteamID64 (17 numbers) or a Steam profile link
/// (steamcommunity.com/id/<name> or steamcommunity.com/profiles/<id>).
/// The top-bar search only accepts these; friends are found by name in the app.
pub fn looks_like_profile(text: &str) -> bool {
    let t = text.trim().trim_end_matches('/');
    if t.len() == 17 && t.chars().all(|c| c.is_ascii_digit()) {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    let Some(pos) = lower.find("steamcommunity.com/") else { return false };
    let rest = &lower[pos + "steamcommunity.com/".len()..];
    let mut parts = rest.split('/');
    matches!((parts.next(), parts.next()), (Some("id" | "profiles"), Some(name)) if !name.is_empty())
}

/// The small (32 px) icon of a game, from the hash GetOwnedGames gives.
pub fn game_icon_url(appid: u32, hash: &str) -> String {
    if hash.is_empty() {
        return String::new();
    }
    format!("https://media.steampowered.com/steamcommunity/public/images/apps/{appid}/{hash}.jpg")
}

#[derive(Deserialize, Debug)]
pub struct RawAchievement {
    pub apiname: String,
    pub achieved: u8,
    #[serde(default)]
    pub unlocktime: u64,
    pub name: Option<String>,
    pub description: Option<String>,
}

pub enum PlayerAchievements {
    List(Vec<RawAchievement>),
    NoAchievements,
    /// The profile's "Game details" are not public.
    Private,
}

impl Steam {
    fn client() -> Result<Client, String> {
        Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent("steam-tracker/0.1")
            .build()
            .map_err(|e| format!("Could not start the web client: {e}"))
    }

    /// Talks to Steam directly with your own API key.
    pub fn new(key: String) -> Result<Self, String> {
        Ok(Self { http: Self::client()?, key, server: None, ahead: Mutex::default() })
    }

    /// Talks to Steam through the Completionist server (`base` = server address,
    /// `token` = your sign-in token). You need no key of your own.
    pub fn via_server(base: String, token: String) -> Result<Self, String> {
        Ok(Self { http: Self::client()?, key: String::new(), server: Some((base, token)), ahead: Mutex::default() })
    }

    /// True when the server is used (no own key).
    pub fn uses_server(&self) -> bool {
        self.server.is_some()
    }

    /// How many jobs to do between two `prefetch` calls: through the server a few big
    /// requests at a time (so progress still moves), with your own key all at once.
    pub fn part_size(&self) -> usize {
        if self.uses_server() { BATCH * 4 } else { usize::MAX }
    }

    /// Through the server: asks Steam these requests in a few big server requests (25 each)
    /// and keeps the answers, so the `get` calls that follow are answered from memory. That
    /// costs the server 25 times fewer function calls. With your own key it does nothing:
    /// talking to Steam directly costs nobody anything.
    fn prefetch(&self, path: &str, many: &[Vec<(&str, String)>]) {
        let Some((base, token)) = &self.server else { return };
        if NO_KEY_NEEDED.contains(&path) || many.is_empty() {
            return;
        }
        let batches: Vec<&[Vec<(&str, String)>]> = many.chunks(BATCH).collect();
        crate::pool::run_parallel(
            &batches,
            |batch| {
                let calls: Vec<serde_json::Value> = batch
                    .iter()
                    .map(|params| {
                        let map: serde_json::Map<String, serde_json::Value> =
                            params.iter().map(|(k, v)| (k.to_string(), serde_json::Value::from(v.as_str()))).collect();
                        serde_json::json!({ "path": path, "params": map })
                    })
                    .collect();
                self.http
                    .post(format!("{base}/steam"))
                    .bearer_auth(token)
                    .timeout(Duration::from_secs(120))
                    .json(&serde_json::json!({ "calls": calls }))
                    .send()
            },
            |i, answer| {
                let keys = batches[i].iter().map(|params| {
                    let pairs: Vec<(&str, &str)> = params.iter().map(|(k, v)| (*k, v.as_str())).collect();
                    ahead_key(path, &pairs)
                });
                let Ok(resp) = answer else { return true }; // not reached: ask one by one later
                let status = resp.status();
                let from_server = resp.headers().contains_key("x-completionist-error");
                let body = resp.text().unwrap_or_default();
                let mut ahead = self.ahead.lock().unwrap_or_else(|e| e.into_inner());
                // The server's own "no" (signed out, blocked, daily limit, server full): the same
                // for all. Other server errors (like an older server without batches): ask one by one.
                if let Some(message) = crate::server::server_error(status, from_server, &body) {
                    if matches!(status.as_u16(), 401 | 403 | 429) {
                        for key in keys {
                            ahead.insert(key, Err(message.clone()));
                        }
                    }
                    return true;
                }
                if !status.is_success() {
                    return true;
                }
                #[derive(Deserialize)]
                struct Batch {
                    #[serde(default)]
                    results: Vec<Item>,
                }
                #[derive(Deserialize)]
                struct Item {
                    status: u16,
                    #[serde(default)]
                    body: serde_json::Value,
                }
                let Ok(parsed) = serde_json::from_str::<Batch>(&body) else { return true };
                for (key, item) in keys.zip(parsed.results) {
                    let Ok(code) = StatusCode::from_u16(item.status) else { continue };
                    // Steam busy for this one: leave it out, `get` asks again (and waits).
                    if code == StatusCode::TOO_MANY_REQUESTS || code.is_server_error() {
                        continue;
                    }
                    let text = match item.body {
                        serde_json::Value::String(s) => s,
                        other => other.to_string(),
                    };
                    ahead.insert(key, Ok((code, text)));
                }
                true
            },
        );
    }

    /// Asks ahead (through the server) the achievements of these (player, game) pairs.
    pub fn prefetch_player_achievements(&self, pairs: &[(&str, u32)]) {
        if !self.uses_server() {
            return;
        }
        let many: Vec<Vec<(&str, String)>> = pairs
            .iter()
            .map(|(steam_id, appid)| vec![("steamid", steam_id.to_string()), ("appid", appid.to_string())])
            .collect();
        self.prefetch(PLAYER_ACHIEVEMENTS, &many);
    }

    /// How many answers asked ahead are waiting to be used (for `cli server-test`).
    pub fn asked_ahead(&self) -> usize {
        self.ahead.lock().map(|a| a.len()).unwrap_or(0)
    }

    /// Asks ahead (through the server) the game lists of these players.
    pub fn prefetch_owned_games(&self, steam_ids: &[&str]) {
        if !self.uses_server() {
            return;
        }
        let many: Vec<Vec<(&str, String)>> = steam_ids.iter().map(|id| owned_params(id)).collect();
        self.prefetch(OWNED_GAMES, &many);
    }

    /// Does a GET request. Tries again a few times when Steam is busy.
    /// Errors never contain the URL, because the URL contains the API key.
    fn get(&self, path: &str, params: &[(&str, &str)]) -> Result<(StatusCode, String), String> {
        if self.server.is_some() {
            let asked = self.ahead.lock().unwrap_or_else(|e| e.into_inner()).remove(&ahead_key(path, params));
            if let Some(answer) = asked {
                return answer;
            }
        }
        let (url, token) = match &self.server {
            Some((base, token)) if !NO_KEY_NEEDED.contains(&path) => {
                let mut all = vec![("path", path)];
                all.extend_from_slice(params);
                (Url::parse_with_params(&format!("{base}/steam"), &all).map_err(|e| e.to_string())?, Some(token))
            }
            Some(_) => (Url::parse_with_params(&format!("{API}{path}"), params).map_err(|e| e.to_string())?, None),
            None => {
                let mut all = vec![("key", self.key.as_str())];
                all.extend_from_slice(params);
                (Url::parse_with_params(&format!("{API}{path}"), &all).map_err(|e| e.to_string())?, None)
            }
        };

        let mut wait = Duration::from_secs(2);
        let mut attempt = 0;
        loop {
            attempt += 1;
            let last_try = attempt >= 4;
            let mut request = self.http.get(url.clone());
            if let Some(token) = token {
                request = request.bearer_auth(token);
            }
            match request.send() {
                Ok(resp) => {
                    let status = resp.status();
                    let from_server = resp.headers().contains_key("x-completionist-error");
                    let busy = status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error();
                    // The server's own "no" (signed out, daily limit) won't change by trying again.
                    if busy && !last_try && !(from_server && status == StatusCode::TOO_MANY_REQUESTS) {
                        sleep(wait);
                        wait *= 2;
                        continue;
                    }
                    let body = resp.text().map_err(|e| {
                        format!("Could not read the answer from Steam: {}", e.without_url())
                    })?;
                    if let Some(message) = crate::server::server_error(status, from_server, &body) {
                        return Err(message);
                    }
                    return Ok((status, body));
                }
                Err(_) if !last_try => {
                    sleep(wait);
                    wait *= 2;
                }
                Err(e) => return Err(format!("Could not reach Steam: {}", e.without_url())),
            }
        }
    }

    fn get_json<T: DeserializeOwned>(&self, path: &str, params: &[(&str, &str)], what: &str) -> Result<T, String> {
        let (status, body) = self.get(path, params)?;
        serde_json::from_str(&body).map_err(|_| {
            if (status == StatusCode::FORBIDDEN || status == StatusCode::UNAUTHORIZED) && self.server.is_some() {
                format!("Steam refused to give {what} ({status}).")
            } else if status == StatusCode::FORBIDDEN || status == StatusCode::UNAUTHORIZED {
                format!("Steam refused to give {what} ({status}). Check that your Steam API key is correct.")
            } else {
                format!("Steam gave an unexpected answer for {what} ({status}).")
            }
        })
    }

    /// Turns a custom profile name, a profile URL, or a SteamID64 into a SteamID64.
    pub fn resolve_steam_id(&self, profile: &str) -> Result<String, String> {
        let mut name = profile.trim().trim_end_matches('/');
        // A link: the part right after /id/ or /profiles/ (links can go on, like .../games).
        let lower = name.to_ascii_lowercase();
        if let Some(pos) = ["/id/", "/profiles/"].iter().find_map(|k| lower.find(k).map(|p| p + k.len())) {
            name = name[pos..].split(['/', '?', '#']).next().unwrap_or("");
        } else if let Some(pos) = name.rfind('/') {
            name = &name[pos + 1..];
        }
        if name.len() == 17 && name.chars().all(|c| c.is_ascii_digit()) {
            return Ok(name.to_string());
        }

        #[derive(Deserialize)]
        struct Resp {
            response: Inner,
        }
        #[derive(Deserialize)]
        struct Inner {
            success: u32,
            steamid: Option<String>,
        }
        let resp: Resp = self.get_json(
            "/ISteamUser/ResolveVanityURL/v1/",
            &[("vanityurl", name)],
            "your Steam ID",
        )?;
        match (resp.response.success, resp.response.steamid) {
            (1, Some(id)) => Ok(id),
            _ => Err(format!("Steam could not find the profile '{name}'. Check the profile link.")),
        }
    }

    /// The header picture URL of each game, from the Steam store (100 games per request).
    /// Newer games have their pictures at addresses with a code in them, so we must ask.
    pub fn header_images(&self, appids: &[u32]) -> HashMap<u32, String> {
        #[derive(Deserialize)]
        struct Resp {
            response: Inner,
        }
        #[derive(Deserialize)]
        struct Inner {
            #[serde(default)]
            store_items: Vec<Item>,
        }
        #[derive(Deserialize)]
        struct Item {
            #[serde(default)]
            appid: u32,
            assets: Option<Assets>,
        }
        #[derive(Deserialize)]
        struct Assets {
            asset_url_format: Option<String>,
            header: Option<String>,
        }

        let mut images = HashMap::new();
        for chunk in appids.chunks(100) {
            let ids: Vec<_> = chunk.iter().map(|id| serde_json::json!({ "appid": id })).collect();
            let input = serde_json::json!({
                "ids": ids,
                "context": { "language": "english", "country_code": "US" },
                "data_request": { "include_assets": true },
            })
            .to_string();
            let Ok(resp) = self.get_json::<Resp>(
                "/IStoreBrowseService/GetItems/v1/",
                &[("input_json", input.as_str())],
                "game pictures",
            ) else {
                continue; // Pictures are nice to have; never fail the sync for them.
            };
            for item in resp.response.store_items {
                if let Some(Assets { asset_url_format: Some(format), header: Some(header) }) = item.assets {
                    images.insert(item.appid, asset_url(&format, &header));
                }
            }
        }
        images
    }

    /// Display name and avatar picture URL.
    pub fn player_summary(&self, steam_id: &str) -> Result<(String, String), String> {
        let player = self
            .player_summaries(&[steam_id.to_string()])?
            .into_iter()
            .next()
            .ok_or_else(|| "Steam could not find this Steam account.".to_string())?;
        Ok((player.personaname, player.avatarfull))
    }

    /// The Steam level of an account (None when Steam doesn't say: private profile).
    pub fn steam_level(&self, steam_id: &str) -> Result<Option<u32>, String> {
        #[derive(Deserialize)]
        struct Resp {
            response: Inner,
        }
        #[derive(Deserialize)]
        struct Inner {
            player_level: Option<u32>,
        }
        let resp: Resp = self.get_json("/IPlayerService/GetSteamLevel/v1/", &[("steamid", steam_id)], "Steam level")?;
        Ok(resp.response.player_level)
    }

    /// Names and avatars of many accounts (100 per request).
    pub fn player_summaries(&self, steam_ids: &[String]) -> Result<Vec<Player>, String> {
        #[derive(Deserialize)]
        struct Resp {
            response: Inner,
        }
        #[derive(Deserialize)]
        struct Inner {
            #[serde(default)]
            players: Vec<Player>,
        }
        let mut all = Vec::new();
        for chunk in steam_ids.chunks(100) {
            let ids = chunk.join(",");
            let resp: Resp = self.get_json("/ISteamUser/GetPlayerSummaries/v2/", &[("steamids", &ids)], "profiles")?;
            all.extend(resp.response.players);
        }
        Ok(all)
    }

    /// The SteamIDs of your friends. Needs your friends list to be public.
    pub fn friend_list(&self, steam_id: &str) -> Result<Vec<String>, String> {
        #[derive(Deserialize)]
        struct Resp {
            friendslist: Inner,
        }
        #[derive(Deserialize)]
        struct Inner {
            #[serde(default)]
            friends: Vec<Friend>,
        }
        #[derive(Deserialize)]
        struct Friend {
            steamid: String,
        }
        let (status, body) =
            self.get("/ISteamUser/GetFriendList/v1/", &[("steamid", steam_id), ("relationship", "friend")])?;
        if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
            return Err(FRIENDS_PRIVATE_HELP.to_string());
        }
        let resp: Resp = serde_json::from_str(&body)
            .map_err(|_| format!("Steam gave an unexpected answer for your friends list ({status})."))?;
        Ok(resp.friendslist.friends.into_iter().map(|f| f.steamid).collect())
    }

    /// Icons, names and descriptions (also of hidden achievements) of a game's achievements.
    pub fn achievement_schema(&self, appid: u32) -> Result<HashMap<String, SchemaAchievement>, String> {
        #[derive(Deserialize)]
        struct Resp {
            #[serde(default)]
            game: Game,
        }
        #[derive(Deserialize, Default)]
        struct Game {
            #[serde(default, rename = "availableGameStats")]
            stats: Stats,
        }
        #[derive(Deserialize, Default)]
        struct Stats {
            #[serde(default)]
            achievements: Vec<SchemaAchievement>,
        }
        let appid_text = appid.to_string();
        let (status, body) = self.get(
            "/ISteamUserStats/GetSchemaForGame/v2/",
            &[("appid", &appid_text), ("l", "english")],
        )?;
        if status.is_client_error() && status != StatusCode::TOO_MANY_REQUESTS {
            return Ok(HashMap::new()); // no schema for this game
        }
        let resp: Resp = serde_json::from_str(&body)
            .map_err(|_| format!("Steam gave an unexpected answer for achievement icons ({status})."))?;
        Ok(resp.game.stats.achievements.into_iter().map(|a| (a.name.clone(), a)).collect())
    }

    /// Store details (picture, price, reviews, tags, features) for many games, 100 per request.
    pub fn store_items(&self, appids: &[u32], country: &str) -> Result<Vec<StoreItem>, String> {
        #[derive(Deserialize)]
        struct Resp {
            response: Inner,
        }
        #[derive(Deserialize)]
        struct Inner {
            #[serde(default)]
            store_items: Vec<StoreItem>,
        }
        let mut all = Vec::new();
        for chunk in appids.chunks(100) {
            let ids: Vec<_> = chunk.iter().map(|id| serde_json::json!({ "appid": id })).collect();
            let input = serde_json::json!({
                "ids": ids,
                "context": { "language": "english", "country_code": country },
                "data_request": {
                    "include_assets": true, "include_basic_info": true, "include_reviews": true,
                    "include_tag_count": 12, "include_all_purchase_options": true,
                },
            })
            .to_string();
            let resp: Resp =
                self.get_json("/IStoreBrowseService/GetItems/v1/", &[("input_json", &input)], "store details")?;
            all.extend(resp.response.store_items);
        }
        Ok(all)
    }

    /// Popular, released games in the store that have ALL these tags (app ids, best sellers first).
    /// `free_only`: only free-to-play games.
    pub fn store_games_with_tags(&self, tagids: &[u32], count: u32, free_only: bool, country: &str) -> Result<Vec<u32>, String> {
        #[derive(Deserialize)]
        struct Resp {
            response: Inner,
        }
        #[derive(Deserialize)]
        struct Inner {
            #[serde(default)]
            ids: Vec<Id>,
        }
        #[derive(Deserialize)]
        struct Id {
            appid: u32,
        }
        // Each group in tagids_must_match must match (AND), so one group per tag.
        let groups: Vec<_> = tagids.iter().map(|t| serde_json::json!({ "tagids": [t] })).collect();
        let mut filters = serde_json::json!({
            "released_only": true,
            "type_filters": { "include_games": true },
            "tagids_must_match": groups,
        });
        if free_only {
            filters["price_filters"] = serde_json::json!({ "only_free_items": true });
        }
        let input = serde_json::json!({
            "query": { "start": 0, "count": count, "sort": 12, "filters": filters }, // 12 = best sellers
            "context": { "language": "english", "country_code": country },
        })
        .to_string();
        let resp: Resp = self.get_json("/IStoreQueryService/Query/v1/", &[("input_json", &input)], "store search")?;
        Ok(resp.response.ids.into_iter().map(|i| i.appid).collect())
    }

    /// Names of the store tags (like "Puzzle"), by tag id.
    pub fn tag_names(&self) -> Result<HashMap<u32, String>, String> {
        #[derive(Deserialize)]
        struct Resp {
            response: Inner,
        }
        #[derive(Deserialize)]
        struct Inner {
            #[serde(default)]
            tags: Vec<Tag>,
        }
        #[derive(Deserialize)]
        struct Tag {
            tagid: u32,
            name: String,
        }
        let resp: Resp = self.get_json("/IStoreService/GetTagList/v1/", &[("language", "english")], "store tags")?;
        Ok(resp.response.tags.into_iter().map(|t| (t.tagid, t.name)).collect())
    }

    pub fn owned_games(&self, steam_id: &str) -> Result<Vec<OwnedGame>, String> {
        #[derive(Deserialize)]
        struct Resp {
            response: Inner,
        }
        #[derive(Deserialize)]
        struct Inner {
            game_count: Option<u32>,
            #[serde(default)]
            games: Vec<OwnedGame>,
        }
        let params = owned_params(steam_id);
        let pairs: Vec<(&str, &str)> = params.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let resp: Resp = self.get_json(OWNED_GAMES, &pairs, "your game list")?;
        if resp.response.game_count.is_none() {
            return Err(PRIVATE_HELP.to_string());
        }
        Ok(resp.response.games)
    }

    pub fn player_achievements(&self, steam_id: &str, appid: u32) -> Result<PlayerAchievements, String> {
        #[derive(Deserialize)]
        struct Resp {
            playerstats: Stats,
        }
        #[derive(Deserialize)]
        struct Stats {
            #[serde(default)]
            success: bool,
            error: Option<String>,
            achievements: Option<Vec<RawAchievement>>,
        }
        let appid_text = appid.to_string();
        // Names and descriptions come from Steam's public list (`game_achievements`). Through
        // the server we leave them out: the answer is 3 to 4 times smaller (server data limit).
        let mut params = vec![("steamid", steam_id), ("appid", appid_text.as_str())];
        if !self.uses_server() {
            params.push(("l", "english"));
        }
        let (status, body) = self.get(PLAYER_ACHIEVEMENTS, &params)?;
        let Ok(resp) = serde_json::from_str::<Resp>(&body) else {
            return Err(format!("unexpected answer from Steam ({status})"));
        };
        let stats = resp.playerstats;
        let error = stats.error.unwrap_or_default().to_lowercase();
        if error.contains("not public") {
            return Ok(PlayerAchievements::Private);
        }
        if error.contains("no stats") {
            return Ok(PlayerAchievements::NoAchievements);
        }
        match stats.achievements {
            Some(list) if !list.is_empty() => Ok(PlayerAchievements::List(list)),
            _ if stats.success => Ok(PlayerAchievements::NoAchievements),
            _ if !error.is_empty() => Err(error),
            _ => Err(format!("unexpected answer from Steam ({status})")),
        }
    }

    /// For each achievement: the percent of all players who unlocked it.
    pub fn global_percentages(&self, appid: u32) -> Result<HashMap<String, f64>, String> {
        #[derive(Deserialize)]
        struct Resp {
            achievementpercentages: Inner,
        }
        #[derive(Deserialize)]
        struct Inner {
            #[serde(default)]
            achievements: Vec<Entry>,
        }
        #[derive(Deserialize)]
        struct Entry {
            name: String,
            // Steam sometimes sends a number and sometimes a string.
            percent: serde_json::Value,
        }
        let appid_text = appid.to_string();
        let (status, body) = self.get(
            "/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/",
            &[("gameid", &appid_text)],
        )?;
        if status.is_client_error() && status != StatusCode::TOO_MANY_REQUESTS {
            // Steam has no rarity data for this game. That's an answer, not an error.
            // (429 "too many requests" is different: then we try again next sync.)
            return Ok(HashMap::new());
        }
        let resp: Resp = serde_json::from_str(&body)
            .map_err(|_| format!("Steam gave an unexpected answer for achievement percentages ({status})."))?;
        Ok(resp
            .achievementpercentages
            .achievements
            .into_iter()
            .filter_map(|e| percent(&e.percent).map(|p| (e.name, p)))
            .collect())
    }

    /// Every achievement of a game with its name, description (hidden ones too), icons and
    /// how many players have it, in ONE request that needs no key (so never through the
    /// server). Empty when Steam has no list for this game.
    pub fn game_achievements(&self, appid: u32) -> Result<HashMap<String, GameAchievement>, String> {
        #[derive(Deserialize)]
        struct Resp {
            #[serde(default)]
            response: Inner,
        }
        #[derive(Deserialize, Default)]
        struct Inner {
            #[serde(default)]
            achievements: Vec<Entry>,
        }
        #[derive(Deserialize)]
        struct Entry {
            internal_name: String,
            #[serde(default)]
            localized_name: String,
            #[serde(default)]
            localized_desc: String,
            #[serde(default)]
            icon: String,
            #[serde(default)]
            icon_gray: String,
            #[serde(default)]
            player_percent_unlocked: serde_json::Value,
        }
        let appid_text = appid.to_string();
        let (status, body) = self.get(
            "/IPlayerService/GetGameAchievements/v1/",
            &[("appid", &appid_text), ("language", "english")],
        )?;
        if status.is_client_error() && status != StatusCode::TOO_MANY_REQUESTS {
            return Ok(HashMap::new());
        }
        let resp: Resp = serde_json::from_str(&body)
            .map_err(|_| format!("Steam gave an unexpected answer for the achievement list ({status})."))?;
        let url = |file: &str| {
            if file.is_empty() { String::new() } else { format!("{ACHIEVEMENT_ICONS}/{appid}/{file}") }
        };
        Ok(resp
            .response
            .achievements
            .into_iter()
            .map(|e| {
                let a = GameAchievement {
                    name: e.localized_name,
                    description: e.localized_desc,
                    icon: url(&e.icon),
                    icon_gray: url(&e.icon_gray),
                    percent: percent(&e.player_percent_unlocked),
                };
                (e.internal_name, a)
            })
            .collect())
    }
}

/// The parameters of GetOwnedGames (the same for a single request and for a batch).
fn owned_params(steam_id: &str) -> Vec<(&'static str, String)> {
    vec![
        ("steamid", steam_id.to_string()),
        ("include_appinfo", "1".into()),
        ("include_played_free_games", "1".into()),
    ]
}

#[derive(Deserialize, Debug, Clone)]
pub struct Player {
    pub steamid: String,
    #[serde(default)]
    pub personaname: String,
    #[serde(default)]
    pub avatarfull: String,
    /// Two-letter country code, only when the profile shows it.
    #[serde(default)]
    pub loccountrycode: Option<String>,
    /// 0 = offline, 1 = online, 2 = busy, 3 = away, 4 = snooze, 5/6 = looking to trade/play.
    #[serde(default)]
    pub personastate: u32,
    /// The game they are playing right now (only for public profiles).
    #[serde(default)]
    pub gameextrainfo: Option<String>,
    /// Unix seconds when they were last online.
    #[serde(default)]
    pub lastlogoff: Option<u64>,
    /// Unix seconds when the account was made (only for public profiles).
    #[serde(default)]
    pub timecreated: Option<u64>,
    #[serde(default)]
    pub profileurl: String,
}

#[derive(Deserialize, Debug, Clone)]
pub struct SchemaAchievement {
    /// The api name.
    pub name: String,
    #[serde(default, rename = "displayName")]
    pub display_name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub icongray: String,
}

#[derive(Deserialize, Debug, Clone, Default)]
pub struct StoreItem {
    #[serde(default)]
    pub appid: u32,
    #[serde(default)]
    pub name: String,
    /// 0 = game.
    #[serde(default, rename = "type")]
    pub item_type: u32,
    #[serde(default)]
    pub visible: bool,
    #[serde(default)]
    pub tagids: Vec<u32>,
    #[serde(default)]
    pub tags: Vec<StoreTag>,
    #[serde(default)]
    pub content_descriptorids: Vec<u32>,
    #[serde(default)]
    pub categories: Option<StoreCategories>,
    #[serde(default)]
    pub reviews: Option<StoreReviews>,
    #[serde(default)]
    pub best_purchase_option: Option<StorePrice>,
    #[serde(default)]
    pub is_free: bool,
    #[serde(default)]
    pub assets: Option<StoreAssets>,
}

#[derive(Deserialize, Debug, Clone, Default)]
pub struct StoreTag {
    pub tagid: u32,
    #[serde(default)]
    pub weight: f64,
}

#[derive(Deserialize, Debug, Clone, Default)]
pub struct StoreCategories {
    #[serde(default)]
    pub feature_categoryids: Vec<u32>,
    /// Single-player (2), multi-player (1), co-op, PvP, split screen, ... (see together.rs).
    #[serde(default)]
    pub supported_player_categoryids: Vec<u32>,
}

#[derive(Deserialize, Debug, Clone, Default)]
pub struct StoreReviews {
    pub summary_filtered: Option<ReviewSummary>,
}

#[derive(Deserialize, Debug, Clone, Default)]
pub struct ReviewSummary {
    #[serde(default)]
    pub review_count: u64,
    #[serde(default)]
    pub percent_positive: f64,
}

#[derive(Deserialize, Debug, Clone, Default)]
pub struct StorePrice {
    #[serde(default)]
    pub formatted_final_price: String,
    /// Price in cents, as text.
    #[serde(default)]
    pub final_price_in_cents: Option<String>,
}

#[derive(Deserialize, Debug, Clone, Default)]
pub struct StoreAssets {
    pub asset_url_format: Option<String>,
    pub header: Option<String>,
}

impl StoreItem {
    /// Store feature 22 = "Steam Achievements".
    pub fn has_achievements(&self) -> bool {
        self.categories.as_ref().is_some_and(|c| c.feature_categoryids.contains(&22))
    }

    /// Content descriptors 1, 3 and 4 are nudity / adult sexual content.
    pub fn is_adult(&self) -> bool {
        self.content_descriptorids.iter().any(|d| matches!(d, 1 | 3 | 4))
    }

    pub fn header_url(&self) -> String {
        match &self.assets {
            Some(StoreAssets { asset_url_format: Some(format), header: Some(header) }) => asset_url(format, header),
            _ => String::new(),
        }
    }

    /// The price in cents (None when free or not for sale).
    pub fn price_cents(&self) -> Option<u64> {
        self.best_purchase_option.as_ref()?.final_price_in_cents.as_ref()?.parse().ok()
    }

    pub fn price_text(&self) -> String {
        if self.is_free {
            return "Free".into();
        }
        self.best_purchase_option.as_ref().map(|p| p.formatted_final_price.clone()).unwrap_or_default()
    }
}

/// A store picture URL from the asset format ("steam/apps/1/${FILENAME}?t=…") and a file name.
pub fn asset_url(format: &str, file: &str) -> String {
    format!("https://shared.akamai.steamstatic.com/store_item_assets/{}", format.replace("${FILENAME}", file))
}

pub const FRIENDS_PRIVATE_HELP: &str = "Steam did not give your friends list. It is probably private.
Fix: open https://steamcommunity.com/my/edit/settings and set 'Friends List' to Public.";

pub const PRIVATE_HELP: &str = "Steam did not return your games. Your profile or game details are probably private.
Fix: open https://steamcommunity.com/my/edit/settings and set both
'My profile' and 'Game details' to Public. Then try again.";

#[cfg(test)]
mod batch_tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A tiny fake server: answers every POST /steam batch with one answer per call
    /// (game 2 "busy", the rest 2 of 3 unlocked), and counts the requests.
    fn fake_server() -> (String, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let count = Arc::new(AtomicUsize::new(0));
        let seen = count.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                seen.fetch_add(1, Ordering::SeqCst);
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut first = String::new();
                reader.read_line(&mut first).unwrap();
                let mut length = 0;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = v.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let request: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
                let results: Vec<serde_json::Value> = request["calls"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .iter()
                    .map(|c| {
                        assert_eq!(c["path"], PLAYER_ACHIEVEMENTS);
                        assert!(c["params"].get("l").is_none(), "no names through the server");
                        if c["params"]["appid"] == "2" {
                            serde_json::json!({ "status": 503, "body": "" })
                        } else {
                            serde_json::json!({ "status": 200, "body": { "playerstats": { "success": true, "achievements": [
                                { "apiname": "A", "achieved": 1, "unlocktime": 5 },
                                { "apiname": "B", "achieved": 1, "unlocktime": 6 },
                                { "apiname": "C", "achieved": 0, "unlocktime": 0 }] } } })
                        }
                    })
                    .collect();
                let text = serde_json::json!({ "results": results }).to_string();
                let answer = if first.starts_with("POST /steam ") {
                    format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}", text.len())
                } else {
                    "HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".to_string()
                };
                let _ = stream.write_all(answer.as_bytes());
            }
        });
        (base, count)
    }

    #[test]
    fn batches_answer_later_requests() {
        let (base, count) = fake_server();
        let steam = Steam::via_server(base, "token".into()).unwrap();
        let pairs: Vec<(&str, u32)> = (1..=30).map(|a| ("76561198000000001", a)).collect();
        steam.prefetch_player_achievements(&pairs);
        assert_eq!(count.load(Ordering::SeqCst), 2, "30 games = 2 server requests");
        assert_eq!(steam.asked_ahead(), 29, "the busy one is left out");
        match steam.player_achievements("76561198000000001", 7).unwrap() {
            PlayerAchievements::List(list) => assert_eq!(list.iter().filter(|a| a.achieved == 1).count(), 2),
            _ => panic!("expected a list"),
        }
        assert_eq!(count.load(Ordering::SeqCst), 2, "answered from memory, no new request");
        assert_eq!(steam.asked_ahead(), 28, "each answer is used once");
    }

    #[test]
    fn own_key_asks_nothing_ahead() {
        let steam = Steam::new("x".into()).unwrap();
        steam.prefetch_player_achievements(&[("76561198000000001", 1)]);
        assert_eq!(steam.asked_ahead(), 0);
        assert_eq!(steam.part_size(), usize::MAX);
    }
}

#[cfg(test)]
mod tests {
    use super::looks_like_profile;

    #[test]
    fn profile_links_and_ids() {
        assert!(looks_like_profile("76561199045347775"));
        assert!(looks_like_profile(" https://steamcommunity.com/id/flurkel/ "));
        assert!(looks_like_profile("steamcommunity.com/profiles/76561199045347775"));
        assert!(looks_like_profile("https://steamcommunity.com/id/someone/games/?tab=all"));
        assert!(!looks_like_profile("flurkel"));
        assert!(!looks_like_profile("7656119904534777"));
        assert!(!looks_like_profile("https://steamcommunity.com/"));
        assert!(!looks_like_profile("https://store.steampowered.com/app/10"));
    }
}
