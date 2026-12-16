//! "Sign in through Steam" without a server.
//!
//! How it works:
//! 1. We listen on a free port on this computer only (127.0.0.1).
//! 2. We open Steam's official login page in the normal browser. The password is
//!    typed on steamcommunity.com, never in this app.
//! 3. After login, Steam sends the browser back to http://127.0.0.1:<port>/callback
//!    with a signed answer that says which account it is.
//! 4. Someone asks Steam if that answer is real (check_authentication): the Completionist
//!    server (which then gives a sign-in token), or this app itself when there is no server.
//!    Steam answers that question only once per sign-in.
//!
//! Note: this only tells us WHO you are. It does not give an API key.

use reqwest::Url;
use reqwest::blocking::Client;
use reqwest::header::CONTENT_TYPE;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

const STEAM_LOGIN: &str = "https://steamcommunity.com/openid/login";
const OPENID_NS: &str = "http://specs.openid.net/auth/2.0";
const SELECT: &str = "http://specs.openid.net/auth/2.0/identifier_select";
const CLAIMED_PREFIX: &str = "https://steamcommunity.com/openid/id/";
const TIMEOUT: Duration = Duration::from_secs(300);

/// Steam's signed answer after a sign-in (not checked with Steam yet).
pub struct Answer {
    /// All the `openid.*` values Steam sent.
    pub params: Vec<(String, String)>,
    /// The account it claims to be.
    pub steam_id: String,
}

/// Opens the Steam login in the browser (using `open_browser`) and waits for the answer.
/// `check` makes sure the answer is real (the server, or `check_with_steam`) and returns
/// the SteamID64. The browser tab shows whether it worked.
pub fn sign_in(
    open_browser: impl FnOnce(&str) -> Result<(), String>,
    mut check: impl FnMut(&Answer) -> Result<String, String>,
) -> Result<String, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Could not start sign-in: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let realm = format!("http://127.0.0.1:{port}/");
    let return_to = format!("http://127.0.0.1:{port}/callback");

    let login_url = Url::parse_with_params(
        STEAM_LOGIN,
        &[
            ("openid.ns", OPENID_NS),
            ("openid.mode", "checkid_setup"),
            ("openid.return_to", return_to.as_str()),
            ("openid.realm", realm.as_str()),
            ("openid.identity", SELECT),
            ("openid.claimed_id", SELECT),
        ],
    )
    .map_err(|e| e.to_string())?;
    open_browser(login_url.as_str())?;

    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let started = Instant::now();
    loop {
        if started.elapsed() > TIMEOUT {
            return Err("Sign-in took too long (5 minutes). Please try again.".into());
        }
        match listener.accept() {
            Ok((stream, _)) => {
                if let Some(result) = handle_connection(stream, &return_to, &mut check) {
                    return result;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(format!("Sign-in failed: {e}")),
        }
    }
}

/// Returns `None` for requests that are not the Steam answer (like /favicon.ico).
fn handle_connection(
    mut stream: TcpStream,
    return_to: &str,
    check: &mut impl FnMut(&Answer) -> Result<String, String>,
) -> Option<Result<String, String>> {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut request_line = String::new();
    BufReader::new(&stream).read_line(&mut request_line).ok()?;
    // Example: "GET /callback?openid.ns=...&openid.mode=id_res... HTTP/1.1"
    let path = request_line.split_whitespace().nth(1).unwrap_or("");
    if !path.starts_with("/callback") {
        respond(&mut stream, "404 Not Found", "Not found");
        return None;
    }

    let url = Url::parse(&format!("http://127.0.0.1{path}")).ok()?;
    let params: Vec<(String, String)> = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    let result = read_answer(params, return_to).and_then(|answer| check(&answer));
    let page = match &result {
        Ok(_) => "<h2>Signed in!</h2><p>You can close this tab and go back to Completionist.</p>",
        Err(_) => "<h2>Sign-in did not work.</h2><p>Go back to Completionist and try again.</p>",
    };
    respond(&mut stream, "200 OK", page);
    Some(result)
}

fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let html = format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>Completionist</title></head>\
         <body style=\"font-family:Segoe UI,sans-serif;background:#0f1419;color:#e6edf3;text-align:center;padding-top:80px\">\
         {body}</body></html>"
    );
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
        html.len()
    );
}

/// Checks that this is a sign-in answer for this app, and which account it claims.
fn read_answer(params: Vec<(String, String)>, return_to: &str) -> Result<Answer, String> {
    let get = |key: &str| params.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str());

    if get("openid.mode") != Some("id_res") {
        return Err("Sign-in was cancelled.".into());
    }
    if get("openid.return_to") != Some(return_to) {
        return Err("Sign-in answer was not meant for this app.".into());
    }
    let claimed = get("openid.claimed_id").unwrap_or("");
    let steam_id = claimed
        .strip_prefix(CLAIMED_PREFIX)
        .filter(|id| id.len() == 17 && id.chars().all(|c| c.is_ascii_digit()))
        .ok_or("Steam did not send a valid account id.")?
        .to_string();
    let params = params.into_iter().filter(|(k, _)| k.starts_with("openid.")).collect();
    Ok(Answer { params, steam_id })
}

/// Asks Steam if this answer is really from Steam (without the server).
pub fn check_with_steam(answer: &Answer) -> Result<String, String> {
    let mut check: Vec<(String, String)> =
        answer.params.iter().filter(|(k, _)| k != "openid.mode").cloned().collect();
    check.push(("openid.mode".into(), "check_authentication".into()));
    let mut form = Url::parse("http://form/").map_err(|e| e.to_string())?;
    form.query_pairs_mut().extend_pairs(check);
    let body = form.query().unwrap_or("").to_string();

    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let answer_text = client
        .post(STEAM_LOGIN)
        .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .and_then(|r| r.text())
        .map_err(|e| format!("Could not check the sign-in with Steam: {}", e.without_url()))?;

    if answer_text.lines().any(|line| line.trim() == "is_valid:true") {
        Ok(answer.steam_id.clone())
    } else {
        Err("Steam said this sign-in is not valid. Please try again.".into())
    }
}