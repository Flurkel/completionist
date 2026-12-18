//! Shared code for the desktop app (src/main.rs) and the command-line tool (src/bin/cli.rs).
//! Everything runs on the player's own computer: the app talks to Steam (with the player's
//! own API key) and to GitHub (updates), never to a server of its own.

pub mod dashboard;
pub mod friends;
pub mod history;
pub mod level;
pub mod suggest;
pub mod openid;
pub mod pool;
pub mod profile;
pub mod release;
pub mod stats;
pub mod steam;
pub mod store;
pub mod sync;
pub mod text;
pub mod together;
pub mod win;
