//! Test versions ("beta") and roles:
//! - Roles come from the Completionist server (admin panel → Players, or a tester code).
//!   The app remembers the last one in `Settings.server_role`.
//! - `testers.json` in the GitHub project is the old list. It still counts (the higher role
//!   wins), for players who use their own Steam key without the server.
//! - Normal versions are GitHub releases; beta versions are GitHub "pre-releases"
//!   (a version with a dash, like 0.4.0-beta.1).
//! - Feedback from testers is saved in `feedback.json` on this computer and sent to the server.
//!
//! Note: inside the app the role only decides what is shown and who gets beta updates.
//! Beta installers on GitHub can be downloaded by anyone who finds them. Everything on the
//! server (admin panel, tester feedback) is checked by the server itself.

use crate::store;
use crate::sync::now;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// The GitHub project ("user/project").
pub const REPO: &str = "Flurkel/completionist";

/// The creator(s) of the app: always admin, even without a tester list.
pub const CREATORS: &[&str] = &["76561199045347775"];

pub fn repo_ready() -> bool {
    !REPO.starts_with("GITHUB-NAME")
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct TesterList {
    #[serde(default)]
    pub admins: Vec<Person>,
    #[serde(default)]
    pub testers: Vec<Person>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub steam_id: String,
    /// Only to make the file easy to read.
    #[serde(default)]
    pub name: String,
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    User,
    Tester,
    Admin,
    Creator,
}

pub fn role_of(steam_id: &str, list: &TesterList) -> Role {
    let has = |people: &[Person]| people.iter().any(|p| p.steam_id == steam_id);
    if steam_id.is_empty() {
        Role::User
    } else if CREATORS.contains(&steam_id) {
        Role::Creator
    } else if has(&list.admins) {
        Role::Admin
    } else if has(&list.testers) {
        Role::Tester
    } else {
        Role::User
    }
}

/// The role the server gave ("player", "tester", "admin", "creator"; anything else = User).
pub fn server_role(role: &str) -> Role {
    match role {
        "creator" => Role::Creator,
        "admin" => Role::Admin,
        "tester" => Role::Tester,
        _ => Role::User,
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

/// The tester list from GitHub. Falls back to the copy saved last time (offline).
/// The second value is false when the online list could not be loaded.
pub fn load_testers() -> (TesterList, bool) {
    if repo_ready() {
        let url = format!("https://raw.githubusercontent.com/{REPO}/main/testers.json");
        let fresh = http()
            .and_then(|c| c.get(&url).send().map_err(|e| e.without_url().to_string()))
            .and_then(|r| r.error_for_status().map_err(|e| e.without_url().to_string()))
            .and_then(|r| r.json::<TesterList>().map_err(|e| e.without_url().to_string()));
        if let Ok(list) = fresh {
            let _ = store::write_data("testers_cache.json", &list);
            return (list, true);
        }
    }
    (store::read_data("testers_cache.json").unwrap_or_default(), false)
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

/// Downloads of one version on GitHub (the admin panel's "Downloads", no server needed).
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
        let list = TesterList {
            admins: vec![Person { steam_id: "1".into(), name: String::new() }],
            testers: vec![Person { steam_id: "2".into(), name: String::new() }],
        };
        assert_eq!(role_of(CREATORS[0], &list), Role::Creator);
        assert_eq!(role_of("1", &list), Role::Admin);
        assert_eq!(role_of("2", &list), Role::Tester);
        assert_eq!(role_of("3", &list), Role::User);
        assert_eq!(role_of("", &list), Role::User);
    }

    #[test]
    fn server_roles() {
        assert_eq!(server_role("creator"), Role::Creator);
        assert_eq!(server_role("admin"), Role::Admin);
        assert_eq!(server_role("tester"), Role::Tester);
        assert_eq!(server_role("player"), Role::User);
        assert_eq!(server_role(""), Role::User);
        assert_eq!(server_role("Admin"), Role::User, "only the exact names count");
        // The higher of the two roles wins.
        assert_eq!(server_role("tester").max(Role::Admin), Role::Admin);
    }
}
