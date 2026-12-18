# Privacy policy

*Last changed: 18 December 2026.* The same text is in the app: profile menu → **Privacy & terms**.

## The short version

- The app never asks for your Steam password. You sign in on Steam's own website.
- Everything stays on your computer: your SteamID, your Steam API key, your games, achievements, goals and settings.
- Completionist has no server. Nothing about you is stored anywhere else, and nobody (not even the maker) can see
  your data.
- No ads, no tracking, no selling of data. Ever.

## Who makes this

Completionist is a free hobby project by Flurkel. The code is public on GitHub (Flurkel/completionist).
It is not made by, supported by or connected to Valve or Steam.

## What is saved on your computer

In the folder `%APPDATA%\com.flurkel.completionist`:

- Your SteamID and your own Steam API key (the key in Windows' Credential Manager, locked to your Windows user).
- Your games, playtime and achievements, your friends' public game data, and profiles you looked at.
- Game times you typed in, hidden games, goals, your notes on games and achievements, pinned achievements, the DLC
  you said you own, and your look settings.
- How long you played on which day (from your playtime on Steam, the last 400 days), for the Plan.
- Your thumbs and notes on test versions (only if you use beta versions).
- A small error log (the newest error messages, without keys or SteamIDs), so you can add it to a bug report.

"Save a backup" (Settings) writes a file with your goals, game times, notes and choices (no key) to your Documents
folder. It only goes somewhere else if you move it yourself.

"Sign out" removes your account, key, games, play history, friends and profiles from this computer. To remove
everything, uninstall the app and delete that folder.

## Steam

The app reads your Steam data with the Steam Web API, using your own key: your games, playtime, achievements,
friends list and public profile. Your computer asks Steam directly; nothing goes through anyone else.
To show what you are playing, the app reads from Steam on this computer which game runs and which games are installed.
That stays on your computer. Without Steam on this computer, the app asks Steam every 2 minutes which game you are in
(only yours). While you play, it loads that game's achievements again every 2 minutes (you can turn this off in
Settings). For multiplayer games, it asks Steam how many people play them right now.
Pictures, store information and achievement lists (names, icons, how rare they are) also come straight from Steam.
[Steam's own privacy policy](https://store.steampowered.com/privacy_agreement/) applies to Steam.

## GitHub

The app is published on GitHub. It asks GitHub for updates when it starts and when you press "Check for updates",
and it reads a small news file there (notice.json), so the maker can show a message in the app or pause a part that
broke. GitHub sees your IP address, like any website you visit. Nothing about you is sent.

Help & feedback and "Send them to the team" open a GitHub page in your browser with your text already filled in
(ideas go to the idea board, where people can vote). Nothing is sent until you press "Submit" there yourself.
Everyone can read it on GitHub, so don't put private things in it.

## Your browser

Buttons like "Look up", "Guide" or "Store page" open YouTube, Google, HowLongToBeat or Steam in your browser.
Their own privacy rules apply there.

## Older versions

Versions 0.4.0 to 0.5.0-beta.5 had an optional Completionist server (on Supabase, in the EU) for players without
their own key. This version doesn't use it, and forgets the old server sign-in on your computer. That server is
being switched off, and everything on it will be deleted.

## What we never do

- Ask for or save your Steam password.
- Show ads, use tracking or analytics, or sell or share your data.
- Keep your data on a server.

## Your rights

Your data is on your own computer, so you are in control: you can look at the files, and delete them at any time
(Sign out, or delete the folder above). Questions? Ask on the GitHub page
([Issues](https://github.com/Flurkel/completionist/issues)).

## Changes

If this text changes in an important way, the app shows it again and asks you to accept it.

---

# Terms of use

By using Completionist you agree to these simple rules.

1. **Free, as it is.** The app is free. It is a hobby project and comes "as is": there is no promise that it always
   works or that everything it shows is correct. As far as the law allows, the maker is not responsible for any loss
   or damage from using it.
2. **Not Valve.** Completionist is not made by, supported by or connected to Valve Corporation. Steam and the Steam
   logo are trademarks of Valve. Game names and pictures belong to their owners.
3. **Your Steam account and key.** You sign in with your own Steam account, on Steam's website, and use your own
   Steam API key. Keep your key secret: never share it or post it anywhere (also not in a bug report). You must be
   old enough to have a Steam account; if you are younger than 16, ask a parent first. Steam's own rules (the Steam
   Subscriber Agreement and the Steam Web API Terms of Use) still apply.
4. **Feedback on GitHub.** Reports and ideas you post on GitHub can be seen by everyone. Be fair and friendly: no
   spam, no hate, no personal information about other people, and nothing illegal. Don't put private things in a
   screenshot. Sending an idea doesn't mean it will be made.
5. **Test versions.** Beta versions are for trying new things first and can have bugs. You can go back to normal
   versions at any time in Settings → App.
6. **Tips are only tips.** Difficulty, game times, "Play next" and game suggestions are guesses and can be wrong.
   Always check the price in the Steam store before you buy something.
7. **Changes.** If these rules change in an important way, the app shows them again and asks you to accept them.
