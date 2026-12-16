<p align="center">
  <img src="icons/logo.svg" width="112" alt="Completionist logo">
</p>

<h1 align="center">Completionist</h1>

<p align="center">
  <b>Your road to 100% in every Steam game.</b><br>
  A free Windows app that shows all your Steam achievements in one place, tells you which games are easiest
  to finish, and plans your week so you actually get there.
</p>

<p align="center">
  <a href="https://github.com/Flurkel/completionist/releases/latest"><img alt="Latest version" src="https://img.shields.io/github/v/release/Flurkel/completionist?label=version&color=4cc38a"></a>
  <a href="https://github.com/Flurkel/completionist/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/Flurkel/completionist/total?color=f2b544"></a>
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-243444">
  <img alt="Free" src="https://img.shields.io/badge/price-free-4cc38a">
</p>

<p align="center">
  <a href="https://github.com/Flurkel/completionist/releases/latest"><b>Download for Windows</b></a>
  &nbsp;·&nbsp;
  <a href="#features">Features</a>
  &nbsp;·&nbsp;
  <a href="#download-and-install">Install</a>
  &nbsp;·&nbsp;
  <a href="#faq">FAQ</a>
  &nbsp;·&nbsp;
  <a href="PRIVACY.md">Privacy</a>
</p>

<p align="center">
  <img src="docs/screenshots/overview.jpg" alt="The Overview: your total completion, the games you are playing now and the games that are easiest to finish">
</p>

## Why Completionist?

Steam shows your achievements one game at a time. Completionist puts them all together and answers the
question every completionist has: **which game can I get to 100% next, and when?**

- **Sign in with Steam and you are done.** No API key, no password, nothing to pay.
- **Every game gets a difficulty from 1 to 10**, based on how rare its hardest achievement is.
- **Tips on what to play next**: games that are almost done, where the missing achievements are not too rare.
- **A plan for your week**: tell it how much time you have, and it shows which games you can finish and when.

## Features

| | |
|---|---|
| **Overview** | Your total completion, games at 100%, this week and month, your streak, the games you are playing now and "Play next" tips. |
| **Difficulty 1-10** | For every game, from how rare its hardest achievement is (plus a little extra for a long grind). Filter on "Easy to 100%". |
| **Game details** | Missing achievements, easiest first, with how many players have them. Guide buttons (YouTube / Google) for every achievement, and which friends own the game. |
| **Plan** | Click how many hours you play on weekdays and in the weekend. You get your week, day by day, and the date each game reaches 100%. Mark a game "Play first" or "Not now". |
| **Game lengths** | How long a game takes to 100%: your own time, the middle value of other players, or data from IGDB. |
| **Progress** | Streaks, this week / month / year, achievements per month, and what you unlocked recently. |
| **Goals** | "Unlock 30 achievements this month" or "100% this game", with a new game as a reward. |
| **Friends** | What your friends play, compare achievements, open their profile, and find multiplayer games you **all** own ("Play together"). |
| **Discover** | Games like the ones you love, with achievements and good reviews. Also free games, and games you own but never played. |
| **Profiles** | Look up any Steam player by profile link and see their games and completion. |
| **Your look** | Themes, accent color, background picture, text size and compact mode. Mouse back/forward buttons work everywhere. |

<p align="center">
  <img src="docs/screenshots/plan.jpg" width="49%" alt="Plan tab: pick your hours per day and see your week">
  <img src="docs/screenshots/game.jpg" width="49%" alt="Game details: difficulty, time to 100% and the missing achievements">
</p>
<p align="center">
  <img src="docs/screenshots/progress.jpg" width="49%" alt="Progress tab: streaks and achievements per month">
  <img src="docs/screenshots/discover.jpg" width="49%" alt="Discover tab: games you might like">
</p>

## Download and install

1. Go to the [latest release](https://github.com/Flurkel/completionist/releases/latest).
2. Download the file that ends in **`_x64-setup.exe`**.
3. Open it. Windows may show "Windows protected your PC", because the app is new and not signed with a paid
   certificate. Click **More info**, then **Run anyway**.
4. Open Completionist, tick "I agree", and click **Sign in with Steam**.
5. Click **Load my games**. The first time takes a minute or two.

The app **updates itself**: when a new version is out, you see an update button at the top.

**Needs:** Windows 10 or 11 (64-bit). Your Steam profile and **Game details** must be set to **Public**
([Steam privacy settings](https://steamcommunity.com/my/edit/settings)), otherwise Steam doesn't share your achievements.

## Privacy, in short

- You sign in on **Steam's own website**. The app never sees or asks for your Steam password.
- Almost everything is saved **only on your computer**.
- The small Completionist server keeps only your SteamID, Steam name and picture, the game times you type in,
  and a daily request count. Your games and achievements are **not** saved there.
- No ads, no tracking, no selling of data.
- In the app (profile menu → **Privacy & terms**, or Settings → **Your data**) you can see your server data and delete it with one click.

Read the full [privacy policy](PRIVACY.md).

## FAQ

**Is it free?**
Yes. No ads, no payments, no password. Your Steam account is your account.

**Do I need a Steam API key?**
No. The Completionist server reads Steam for you. If you want, you can still add your own free key in
Settings → App, then the app talks to Steam directly from your computer.

**Why don't I see my achievements?**
Set your Steam profile and **Game details** to Public in your
[Steam privacy settings](https://steamcommunity.com/my/edit/settings), then click **Refresh**.
Games you marked as private on Steam are left out.

**Why don't I see my friends?**
Your **Friends list** must be public too. Friends only show their games if their own game details are public.

**How is the difficulty worked out?**
From the share of players who have the rarest achievement: 100% of players → 1, 10% → 4, 1% → 7, 0.1% or less → 10.
Games with very many achievements get a small extra for the grind.

**Where do the game lengths come from?**
Your own time first. Then the middle value of what other Completionist players typed in (when at least 3 players did),
then [IGDB](https://www.igdb.com/). You can always type in your own time.

**How does the plan work?**
You pick your hours per day. Short games are played in one go on weekdays, long games in parts, mostly in the
weekend. "Play first" gives a game half of your time every day; "Not now" leaves it out.

**Is this made by Valve?**
No. Completionist is a fan-made hobby project and is not connected to Valve or Steam.

**I found a bug / I have an idea.**
Please [open an issue](https://github.com/Flurkel/completionist/issues). Thank you!

## Build it yourself

You need [Rust](https://rustup.rs/) and Windows (the app uses WebView2, which is built into Windows 10/11).

```powershell
git clone https://github.com/Flurkel/completionist.git
cd completionist
cargo run                 # start the app (debug build)
cargo test                # run the tests
cargo install tauri-cli   # once, for the installer
cargo tauri build         # installer in target\release\bundle\nsis
```

How the code is organised:

- `src/`: the Rust side (Steam Web API, sign-in through Steam OpenID, sync, stats, difficulty, plan, friends, server connection).
- `ui/`: the app window in plain HTML, CSS and JavaScript (no build step).
- `supabase/`: the small server (database tables and edge functions for sign-in, Steam requests and game lengths).
- `icons/logo.svg`: the logo. All icon sizes are made from it.

Built with [Tauri 2](https://tauri.app/) and Rust. Game length data from [IGDB](https://www.igdb.com/).

---

<sub>Completionist is not made by, supported by or connected to Valve Corporation. Steam and the Steam logo are trademarks
of Valve Corporation. Game names and pictures belong to their owners.</sub>
