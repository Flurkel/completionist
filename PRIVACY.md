# Privacy policy

*Last changed: 17 December 2026.* The same text is in the app: profile menu → **Privacy & terms**.

## The short version

- The app never asks for your Steam password. You sign in on Steam's own website.
- Your games, achievements, goals and settings stay on your computer.
- The Completionist server keeps your account (SteamID, Steam name and picture), your app and Windows version,
  the days you used the app, the game times you type in, and what you send yourself: bug reports, ideas,
  questions, votes and tester feedback.
- Error reports are only sent if you turn them on.
- No ads, no tracking, no selling of data. Ever.
- You can see and delete your server data at any time, in the app.

## Who makes this

Completionist is a free hobby project by Flurkel. The code is public on GitHub (Flurkel/completionist).
It is not made by, supported by or connected to Valve or Steam.

## What is saved on your computer

In the folder `%APPDATA%\com.flurkel.completionist`:

- Your SteamID, your own Steam API key (only if you added one) and your sign-in for the Completionist server.
- Your games, playtime and achievements, your friends' public game data, and profiles you looked at.
- Game lengths you typed in, hidden games, goals, your look settings, and tester feedback (only for testers).

"Sign out" removes your account, games, friends and profiles from this computer. To remove everything,
uninstall the app and delete that folder.

## Steam

The app reads your Steam data with the Steam Web API: your games, playtime, achievements, friends list and public
profile. With your own API key, your computer asks Steam directly. Without a key, the request goes through the
Completionist server, which adds its own key and passes Steam's answer back to you. The server does not keep
Steam's answers (your games and achievements are not saved there). Pictures, store information and achievement lists (names, icons, how rare they are) come straight
from Steam. [Steam's own privacy policy](https://store.steampowered.com/privacy_agreement/) applies to Steam.

## The Completionist server

The server runs on [Supabase](https://supabase.com/), in Frankfurt (Germany, EU). When you sign in with Steam, it saves:

- **Your account:** SteamID, Steam name, link to your Steam picture, when you first signed in and when you last
  used the app, and your role (player, tester or admin).
- **Your app:** the app version, the Windows version (like "Windows 11, build 26100") and the update channel
  (normal or beta). This shows which versions are used and helps to fix bugs.
- **The days you used the app** (only the date, kept for about 13 months), to see how many people use the app.
- **Game times you type in** (hours to 100%), per game. Other players only see the middle value of all players
  and how many players entered a time. They never see your name or SteamID next to your time.
- **How many Steam requests you made per day**, to keep everyone within the daily limit.

## What you send yourself

- **Bug reports, ideas and questions** (Help & feedback): your text, a screenshot if you add one, the page you
  were on, your app and Windows version, and the last error message you saw (you can leave that out). The team's
  answers and your replies are saved with it. If you delete a ticket, it is gone.
- **The idea board:** if you put your idea on the idea board, all players can see its title and text, but never
  your name. Your thumbs up on ideas are saved; others only see the total.
- **Tester feedback** (only for testers): your thumbs up / down and notes on the changes in "What's new".
- **Error reports** (only if you turn them on in Settings → App): the error message, where in the app it happened,
  and your app and Windows version. Keys, sign-ins, SteamIDs and your Windows user name are removed before
  sending. They are deleted after 90 days.
- **Tester codes** you used to join the beta.

## Who can see it

The admins of Completionist (Flurkel and people he chooses) can see the list of players (Steam name, picture,
versions, when you used the app), tickets, error reports and tester feedback, to answer players and fix the app.
They can't see your games, achievements or settings, because those are not on the server.

The server also saves used sign-in codes for one day (without your SteamID), so nobody can use the same sign-in
twice. Like every website, it keeps short technical logs (IP address, time, and which address was asked, which can
contain your SteamID). Only Flurkel and Supabase can see them, and they are deleted automatically after a short time.

## Other services

- **IGDB** (from Twitch): the server asks IGDB how long games take. It only sends Steam game numbers, nothing about you.
- **GitHub**: updates and the list of testers are downloaded from GitHub. GitHub sees your IP address, like any
  website you visit.
- **Your browser**: buttons like "Look up", "Guide" or "Store page" open YouTube, Google, HowLongToBeat or Steam in
  your browser. Their own privacy rules apply there.

## What we never do

- Ask for or save your Steam password.
- Show ads, use tracking or analytics, or sell or share your data.
- Save your games and achievements on the server.

## Your rights

In the app (profile menu → **Privacy & terms**) you can see everything the server has about you, and delete it.
Deleting removes your account and everything above right away: game times, request counts, tickets, votes,
feedback and error reports. You can also ask questions in Help & feedback or by
[opening an issue](https://github.com/Flurkel/completionist/issues). If you live in the EU, the GDPR gives you
these rights, and you can also complain to your data protection authority.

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
3. **Your Steam account.** You sign in with your own Steam account, on Steam's website. You must be old enough to have
   a Steam account; if you are younger than 16, ask a parent first. Steam's own rules (the Steam Subscriber Agreement)
   still apply.
4. **Use the server fairly.** The server is shared by everyone, so please don't misuse it: no scripts or bots, no
   trying to break in or overload it, and no using someone else's sign-in. There is a daily limit. Accounts that
   misuse the server can be blocked.
5. **Game times you share.** Only type in honest times. The times you share are used, without your name, to show all
   players how long games take. You can change or remove them at any time. The team can remove times that are
   clearly wrong.
6. **Reports, ideas and feedback.** Be fair and friendly. No spam, no hate, no personal information about other
   people, and nothing illegal. Don't put private things in a screenshot. Ideas you put on the idea board can be
   seen by all players (without your name). The team can delete reports and ideas that break these rules, and block
   accounts that keep doing it. Sending an idea doesn't mean it will be made.
7. **Test versions.** Test versions (beta) are for trying new things and can have bugs. Tester codes are for the
   person who got them: don't post them in public. The team can make you a normal player again at any time.
8. **The server can change or stop.** The server can be down, change, or stop one day. Parts of the app can be
   turned off for a while. The app then still works with your own free Steam API key.
9. **Tips are only tips.** Difficulty, game lengths (from players and IGDB), "Play next" and game suggestions are
   guesses and can be wrong. Always check the price in the Steam store before you buy something.
10. **Changes.** If these rules change in an important way, the app shows them again and asks you to accept them.
