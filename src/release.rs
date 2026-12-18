//! Updates from GitHub, test versions ("beta") and roles. No server: everything here talks
//! only to GitHub, or to nothing at all.
//! - Normal versions are GitHub releases; beta versions are GitHub "pre-releases"
//!   (a version with a dash, like 0.4.0-beta.1). Anyone can choose beta updates in
//!   Settings → App.
//! - Roles only decide what the window shows: the creator (Flurkel's SteamID below), testers
//!   (everyone who chose beta updates, or who runs a beta) and normal players.
//! - Tester feedback (thumbs and notes in "What's new") is saved in `feedback.json` on this
//!   computer. The window can put it in a GitHub issue for the team.

use crate::store;
use crate::sync::now;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// The GitHub project ("user/project").
pub const REPO: &str = "Flurkel/completionist";

/// The creator(s) of the app.
pub const CREATORS: &[&str] = &["76561199045347775"];

pub fn repo_ready() -> bool {
    !REPO.starts_with("GITHUB-NAME")
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    User,
    Tester,
    Creator,
}

/// The role of this player: the creator, a tester (beta updates chosen, or this app is a
/// beta version itself) or a normal player.
pub fn role_of(steam_id: &str, beta_channel: bool, beta_version: bool) -> Role {
    if !steam_id.is_empty() && CREATORS.contains(&steam_id) {
        Role::Creator
    } else if beta_channel || beta_version {
        Role::Tester
    } else {
        Role::User
    }
}

/// A web client for GitHub (GitHub wants a User-Agent).
fn http() -> Result<Client, String> {
    Client::builder()
        .user_agent("Completionist")
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())
}

/// The longest web address the app opens. Windows (ShellExecute) cuts longer ones without a
/// word: its limit is 2,083 characters, and some browsers already stop near 2,048.
pub const MAX_URL: usize = 2000;

/// The text of the GitHub issue when the report is too long for a link: the window put the
/// report on the clipboard first.
pub const PASTE_HINT: &str = "Completionist copied your text, because it is too long for a link. \
     Click in this box, press Ctrl+A and then Ctrl+V to paste it here.";

/// The address of a new GitHub issue with this title and text filled in (Help & feedback,
/// tester feedback), or with `idea` a new discussion in the "Ideas" category (where players
/// can vote). The player checks it in the browser and presses "Submit" there: nothing is
/// sent by the app itself. `None` when the address would be longer than `MAX_URL`.
pub fn new_issue_url(title: &str, body: &str, idea: bool) -> Result<Option<String>, String> {
    let title: String = title.trim().chars().take(200).collect();
    let body = body.trim();
    let mut pairs = vec![];
    if idea {
        pairs.push(("category", "ideas"));
    }
    pairs.push(("title", title.as_str()));
    if !body.is_empty() {
        pairs.push(("body", body));
    }
    let page = if idea { "discussions/new" } else { "issues/new" };
    let url = reqwest::Url::parse_with_params(&format!("https://github.com/{REPO}/{page}"), &pairs)
        .map_err(|e| e.to_string())?;
    Ok((url.as_str().len() <= MAX_URL).then(|| url.to_string()))
}

/// "Windows 11 (build 26100)": shown in Settings and added to bug reports.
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

#[derive(Deserialize, Debug)]
pub struct GhRelease {
    pub tag_name: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub prerelease: bool,
    #[serde(default)]
    pub assets: Vec<GhAsset>,
    #[serde(default)]
    pub published_at: String,
}

#[derive(Deserialize, Debug)]
pub struct GhAsset {
    pub name: String,
    pub browser_download_url: String,
    #[serde(default)]
    pub download_count: u64,
}

/// The newest release that has an update file (latest.json). Beta (pre-release)
/// versions only count when `include_beta` is true.
pub fn pick_newest(releases: &[GhRelease], include_beta: bool) -> Option<(semver::Version, String)> {
    releases
        .iter()
        .filter(|r| !r.draft && (include_beta || !r.prerelease))
        .filter_map(|r| {
            let version = semver::Version::parse(r.tag_name.trim_start_matches('v')).ok()?;
            let asset = r.assets.iter().find(|a| a.name == "latest.json")?;
            Some((version, asset.browser_download_url.clone()))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
}

/// Where the updater finds the newest version for this channel.
pub fn manifest_url(beta: bool) -> Result<String, String> {
    if !repo_ready() {
        return Err("Updates are not set up yet (the app is not on GitHub yet).".into());
    }
    if !beta {
        return Ok(format!("https://github.com/{REPO}/releases/latest/download/latest.json"));
    }
    pick_newest(&releases()?, true)
        .map(|(_, url)| url)
        .ok_or_else(|| NO_VERSIONS.into())
}

pub const NO_VERSIONS: &str =
    "There is no version on GitHub yet, so there is nothing to update to. This starts working after the first release.";

/// The releases on GitHub (newest 30).
fn releases() -> Result<Vec<GhRelease>, String> {
    let url = format!("https://api.github.com/repos/{REPO}/releases?per_page=30");
    http()?
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not ask GitHub for versions: {}", e.without_url()))?
        .json()
        .map_err(|e| format!("GitHub gave an unexpected answer: {}", e.without_url()))
}

/// Downloads of one version on GitHub (only the creator sees these, in Settings → App).
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Downloads {
    pub version: String,
    pub beta: bool,
    pub published: String,
    /// Installer downloads: new installs AND automatic updates (the updater downloads it too).
    pub installers: u64,
    /// Downloads of latest.json: every app start checks for updates once, so about the
    /// number of times the app was opened while this was the newest version of its channel.
    pub checks: u64,
}

/// Downloads per version (newest 30 releases), from GitHub's public numbers.
pub fn downloads() -> Result<Vec<Downloads>, String> {
    Ok(releases()?
        .into_iter()
        .filter(|r| !r.draft)
        .map(|r| {
            let count = |pick: &dyn Fn(&str) -> bool| -> u64 {
                r.assets.iter().filter(|a| pick(&a.name)).map(|a| a.download_count).sum()
            };
            Downloads {
                version: r.tag_name.trim_start_matches('v').to_string(),
                beta: r.prerelease,
                published: r.published_at.clone(),
                installers: count(&|n| n.ends_with("-setup.exe")),
                checks: count(&|n| n == "latest.json"),
            }
        })
        .collect())
}

/// True when GitHub has no version yet for this channel (used to explain a failed update check).
pub fn no_versions_yet(beta: bool) -> bool {
    releases().is_ok_and(|list| pick_newest(&list, beta).is_none())
}

/// A GET to GitHub's public API (no account: GitHub allows 60 of these an hour per computer).
fn github_api<T: serde::de::DeserializeOwned>(path: &str) -> Result<T, String> {
    http()?
        .get(format!("https://api.github.com/repos/{REPO}{path}"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not reach GitHub: {}", e.without_url()))?
        .json()
        .map_err(|e| format!("GitHub gave an unexpected answer: {}", e.without_url()))
}

/// Are GitHub Discussions on for the project? Then ideas go there (with votes), not to issues.
pub fn discussions_on() -> Result<bool, String> {
    #[derive(Deserialize)]
    struct Repo {
        #[serde(default)]
        has_discussions: bool,
    }
    Ok(github_api::<Repo>("")?.has_discussions)
}

/// An open issue on GitHub (a bug report, idea, question or tester feedback).
#[derive(Serialize, Deserialize, Debug)]
pub struct Issue {
    pub number: u64,
    pub title: String,
    #[serde(default)]
    pub created_at: String,
}

/// The newest open issues (no pull requests), for the creator's bell.
pub fn open_issues() -> Result<Vec<Issue>, String> {
    #[derive(Deserialize)]
    struct Raw {
        number: u64,
        title: String,
        #[serde(default)]
        created_at: String,
        #[serde(default)]
        pull_request: Option<serde_json::Value>,
    }
    let list: Vec<Raw> = github_api("/issues?state=open&sort=created&direction=desc&per_page=50")?;
    Ok(list
        .into_iter()
        .filter(|r| r.pull_request.is_none())
        .map(|r| Issue { number: r.number, title: r.title, created_at: r.created_at })
        .collect())
}

/// News from the maker: `notice.json` in the GitHub project (main branch). Messages show as a
/// bar at the top of the app; `off` pauses a part of the app that broke (with the reason).
/// It is only read: nothing is sent. Anything odd in the file is left out.
pub fn notice() -> Result<serde_json::Value, String> {
    const PARTS: [&str; 5] = ["friends", "together", "discover", "plan", "celebrate"];
    let url = format!("https://raw.githubusercontent.com/{REPO}/main/notice.json");
    let raw: serde_json::Value = http()?
        .get(url)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not reach GitHub: {}", e.without_url()))?
        .json()
        .map_err(|_| "notice.json on GitHub is broken.".to_string())?;
    let text = |v: &serde_json::Value, max: usize| -> Option<String> {
        v.as_str().map(|s| s.trim().chars().take(max).collect::<String>()).filter(|s| !s.is_empty())
    };
    let messages: Vec<serde_json::Value> = raw["messages"]
        .as_array()
        .map(|list| {
            list.iter()
                .take(5)
                .filter_map(|m| {
                    Some(serde_json::json!({
                        "id": text(&m["id"], 60)?,
                        "text": text(&m["text"], 300)?,
                        "warn": m["style"].as_str() == Some("warn"),
                        "betaOnly": m["betaOnly"].as_bool().unwrap_or(false),
                        "until": text(&m["until"], 10).unwrap_or_default(),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();
    let off: serde_json::Map<String, serde_json::Value> = PARTS
        .iter()
        .filter_map(|part| text(&raw["off"][*part], 300).map(|why| (part.to_string(), why.into())))
        .collect();
    Ok(serde_json::json!({ "messages": messages, "off": off }))
}

/// One tester's opinion about one change in the changelog.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Feedback {
    pub version: String,
    /// The change's id in ui/changelog.js.
    pub change: String,
    /// The change's title (so the file is easy to read).
    #[serde(default)]
    pub title: String,
    /// 1 = like, -1 = don't like, 0 = no vote.
    #[serde(default)]
    pub vote: i8,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub time: u64,
}

/// Longest feedback note in characters (same limit as `NOTE_MAX` in ui/beta.js).
pub const NOTE_MAX: usize = 500;

pub fn load_feedback() -> Result<Vec<Feedback>, String> {
    store::read_data("feedback.json")
}

/// Saves (or replaces) the feedback for one change. An empty vote and note removes it.
pub fn save_feedback(mut item: Feedback) -> Result<Vec<Feedback>, String> {
    let mut list = load_feedback()?;
    list.retain(|f| !(f.version == item.version && f.change == item.change));
    item.note = item.note.trim().chars().take(NOTE_MAX).collect();
    item.vote = item.vote.clamp(-1, 1);
    if item.vote != 0 || !item.note.is_empty() {
        item.time = now();
        list.push(item);
    }
    store::write_data("feedback.json", &list)?;
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, pre: bool, has_json: bool) -> GhRelease {
        GhRelease {
            tag_name: tag.into(),
            draft: false,
            prerelease: pre,
            published_at: String::new(),
            assets: if has_json {
                vec![GhAsset { name: "latest.json".into(), browser_download_url: format!("https://x/{tag}/latest.json"), download_count: 0 }]
            } else {
                Vec::new()
            },
        }
    }

    #[test]
    fn picks_the_right_version() {
        let list = vec![
            release("v0.3.0", false, true),
            release("v0.4.0-beta.2", true, true),
            release("v0.4.0-beta.1", true, true),
            release("v0.5.0-beta.1", true, false), // no update file yet: skip
        ];
        assert_eq!(pick_newest(&list, false).unwrap().0.to_string(), "0.3.0");
        assert_eq!(pick_newest(&list, true).unwrap().0.to_string(), "0.4.0-beta.2");
        // When the beta becomes a normal version, testers get the normal one.
        let mut list = list;
        list.push(release("v0.4.0", false, true));
        assert_eq!(pick_newest(&list, true).unwrap().0.to_string(), "0.4.0");
    }

    #[test]
    fn roles() {
        assert_eq!(role_of(CREATORS[0], false, false), Role::Creator);
        assert_eq!(role_of(CREATORS[0], true, true), Role::Creator);
        assert_eq!(role_of("76561198000000001", true, false), Role::Tester);
        assert_eq!(role_of("76561198000000001", false, true), Role::Tester);
        assert_eq!(role_of("76561198000000001", false, false), Role::User);
        assert_eq!(role_of("", false, false), Role::User);
    }

    #[test]
    fn issue_links() {
        let idea = new_issue_url("Idea: dark mode", "x", true).unwrap().unwrap();
        assert!(idea.starts_with("https://github.com/Flurkel/completionist/discussions/new?category=ideas&title=Idea"));
        let url = new_issue_url("Bug: the plan is wrong", "Line one\nLine two & more #1", false).unwrap().unwrap();
        assert!(url.starts_with("https://github.com/Flurkel/completionist/issues/new?title=Bug"));
        let parsed = reqwest::Url::parse(&url).unwrap();
        let pairs: Vec<(String, String)> = parsed.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        assert_eq!(pairs[0], ("title".into(), "Bug: the plan is wrong".into()));
        assert_eq!(pairs[1], ("body".into(), "Line one\nLine two & more #1".into()));
        // Too long for Windows to open (also when every letter becomes several characters in
        // the address): no link; the window copies the text and opens one with the paste hint.
        for text in ["a".repeat(2_000), "é\n".repeat(300)] {
            assert_eq!(new_issue_url("x", &text, false).unwrap(), None);
        }
        let hint = new_issue_url(&"Ü".repeat(130), PASTE_HINT, true).unwrap().unwrap();
        assert!(hint.len() <= MAX_URL, "{}", hint.len());
    }

    #[test]
    fn names_windows() {
        assert_eq!(windows_name(10, 0, 26100), "Windows 11 (build 26100)");
        assert_eq!(windows_name(10, 0, 22000), "Windows 11 (build 22000)");
        assert_eq!(windows_name(10, 0, 19045), "Windows 10 (build 19045)");
        assert_eq!(windows_name(6, 1, 7601), "Windows 7 (build 7601)");
        assert!(os_name().starts_with(if cfg!(windows) { "Windows" } else { "" }));
    }
}