# Changelog

What changed in each version of VHS Time. Versions follow [semantic versioning](https://semver.org): a new **minor** version (1.**1**.0) adds features and keeps working with your existing `.env` and database; a new **major** version (**2**.0.0) would need changes on your side, explained here.

Before updating, read the **Upgrade notes** of every version since yours.

---

## 1.17.0 (2026-12-10)

An official Docker image, published with each release, and an Unraid template.

### Upgrade notes

- **Nothing changes for your Compose setup.** It still builds the image from the app's files. To use the published image instead, see the comment at the top of `docker-compose.yml`.
- **After pushing, before releasing:** test the image build once (Actions tab > **Publish image** > **Run workflow**). After the first release, **make the package public** (Packages > vhs-time > Package settings > Change visibility). The steps are in `docs/releasing.md`, "The published image".
- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`.
- `.env`, the database and how the app runs are unchanged. The Dockerfile gains defaults (below), which don't change anything for Compose.

### Added

- **The Publish image workflow** (`.github/workflows/publish.yml`): every published release builds the image for 64-bit Intel/AMD and ARM and publishes it to `ghcr.io/abdiesel23/vhs-time`, tagged with the version (`1.17.0`), its minor line (`1.17`) and `latest`. It needs no secrets: it uses the repository's own token. A pre-release doesn't become `latest`. It can also be run by hand from the Actions tab, which builds `main` and tags it `main`, for testing.
- **An Unraid template** (`unraid/vhs-time.xml`): Unraid's normal Add Container page with the published image. It has the required fields at the top (folders, sign-in, admin group or email lists, time zone) and everything else under "Show more settings", with the same defaults as `.env.example`. Secrets are hidden on screen. The optional folders (a separate backups folder, your movie library, an Intel/AMD GPU device) can be left empty. It also sets the same security and log-size limits as the Compose file. `docs/unraid.md` explains installing it, NVIDIA and Intel/AMD graphics cards, updating, and moving from the Compose stack.
- **The Dockerfile sets the folder defaults** (`LIBRARY_DIR=/library`, and `NVIDIA_DRIVER_CAPABILITIES` for HDR tone mapping on NVIDIA), so the image runs the same without the Compose file.
- `test/unraid-template.test.js`: every setting in the template is one the app reads, every folder is one it uses, secrets are hidden, and the app starts with the template's defaults, blanks included.

---

## 1.16.0 (2026-12-10)

Admins are emailed about every backup.

### Upgrade notes

- **On by default:** after updating, every admin with an email address gets an email each time a backup is attempted. To stop them, add `BACKUP_EMAIL_ADMINS=no` to `.env`. They need email to be set up (Settings > Email); without it, nothing is sent.
- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`.
- Compose Down / Compose Up as usual. `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Added

- **`BACKUP_EMAIL_ADMINS`** (default `yes`): an email to every admin each time a backup is attempted, from the button or the schedule.
  - **Saved:** the backup's name and size, who started it ("Ann, from Settings" or "the backup schedule"), any older backups removed to stay within the limits, and how many backups there are now and how much space they take.
  - **Failed:** "backup FAILED" in the subject, the reason (for example no permission to write in the folder, or a full disk) and who started it.
  - The email's last line says it's switched on or off in `.env`, not in Settings.
  - Members never get these. `yes`/`no` (also `true`/`false`, `on`/`off`, `1`/`0`); anything else stops the app from starting, with the reason in the log.
- `test/backup-email.test.js` and `test/backup-email-off.test.js`.

---

## 1.15.0 (2026-12-10)

Optional limits for backups: how many, and how much space in all.

### Upgrade notes

- **Backups are no longer limited to 5 by default: every backup is kept unless you set a limit.** To limit them, add either or both to `.env` (the new `.env.example` has them commented out):
  ```
  BACKUP_MAX_COUNT=20
  BACKUP_MAX_TOTAL_MB=500
  ```
  If your `.env` already has `KEEP_BACKUPS`, it keeps working as the count limit.
- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`.
- Compose Down / Compose Up as usual. `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Added

- **`BACKUP_MAX_COUNT`:** how many backups to keep. When a new one makes one too many, the oldest is deleted.
- **`BACKUP_MAX_TOTAL_MB`:** how much space all backups may take up. When a new one goes over, the oldest are deleted until they fit. The new backup is always kept, even if it's bigger than the limit on its own; the card and the log say so.
- **Blank or left out means no limit.** A value that isn't a whole number of 1 or more (say `500MB` or `0`) stops the app from starting, with the reason in the log, so a typo can't quietly mean "no limit".
- **The Backups card shows the limits and the space used** ("Keeps up to 20 backups and 500 MB in all… Now: 4 backups, 9.2 MB"). Without limits it says every backup is kept and how to set one. The list shows the newest ten, with a count of the rest.
- `test/backup-limits.test.js`.

### Removed

- The fixed default of 5 backups (`KEEP_BACKUPS=5` in `.env.example`).

---

## 1.14.0 (2026-12-09)

A rental tag at the top of the round page.

### Upgrade notes

- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`.
- Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Changed

- **Once a movie is picked, the round page's "Current round" heading becomes a rental tag:** a red "RENTAL" block, a perforated line, then who picked the movie and the date to watch it by. On the last day it adds "· last day", and when the round's time is up it says so in red. On a phone the details sit under each other, so nothing is cut off. Hovering over it explains how long a round lasts, as the old badge did.
- Who picked the movie is on the tag, so it's no longer repeated under the movie's title.
- While the club is voting or picking, the heading is still "Current round". The menu, and the word "round" elsewhere, are unchanged.

---

## 1.13.0 (2026-12-08)

History becomes **Reviews**: rate and review any movie the club has picked, see everyone else's, and the club's average.

### Upgrade notes

- **Delete two files from your GitHub folder** (copying over the top won't): `public/js/history.js` and `screenshots/history.jpg`.
- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`.
- Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Added

- **The Reviews tab** (it replaces History in the menu): this round's movie and every movie the club has picked before, newest first, each with its average score, the number of reviews and your own rating.
  - **Rate and review any of them** right there, even an old movie whose file is long gone (say, one you watched somewhere else, or from before you joined). Several forms can be open at once; saving one leaves what's typed in the others alone.
  - **Everyone's reviews** of a movie, under it, once you've rated it.
  - **The club's average** at the top: each finished movie's average score, counted once whatever its number of reviews. This round's movie isn't counted until the round is over.
  - A review saved here shows straight away on the round page and under the video, and the other way round.
  - Old links and bookmarks to History open the Reviews tab.
- `test/reviews-tab.test.js`.

### Changed

- **No spoilers on any movie:** everyone else's reviews now stay hidden until you've rated the movie yourself, on every movie, not only this round's (the round page, under the video, and the Reviews tab). Finished movies' average scores still show; this round's stays hidden until you've rated it, as before.
- Small link-buttons ("Watch", "Add to calendar") are now the same size as the small buttons next to them.
- The Library and the watch page point to Reviews instead of History. `docs/using-the-club.md` describes the Reviews tab.

### Removed

- `public/js/history.js` (replaced by `public/js/reviews.js`) and `screenshots/history.jpg` (it showed the old History page).

---

## 1.12.0 (2026-12-08)

Rate and review the movie right under the video.

### Upgrade notes

- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`.
- Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Added

- **"Your rating" and "What everyone thought" under the video** on the watch page, the same as on the round page, as a reminder to review. It's there for last round's movie too, while it can still be watched.
  - **The video isn't touched.** When anything in the club changes, the watch page only updates the review section's button and list, never the player, so playback carries on. Half-written reviews aren't interrupted either: text, cursor and selection stay put.
  - **Both pages stay in step.** A review saved under the video shows on the round page and the other way round, and a half-written one follows you between them. Only one of the two pages shows at a time, so they share the same form.
  - **New and edited reviews by others** appear under the video at the next update. The list only reloads when a review is added or changed, not on every update during playback.
  - Full screen still shows only the video and chat.
- The page data includes your own review and the review count for last round's movie, and when each movie's reviews last changed.
- `test/watch-reviews.test.js`.

---

## 1.11.1 (2026-12-07)

Fixes to GitHub's checks, and clearer sign-in notes in the compose file. The app works the same as 1.11.0.

### Upgrade notes

- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`.
- Nothing to change on your server. `docker-compose.yml` changed in its comments only, so updating it is optional. `.env`, the Dockerfile and the database are unchanged.

### Fixed

- **GitHub's checks failed on 1.11.0.** The test for a backups folder the app can't write to only worked when the tests ran as root; GitHub runs them as an ordinary user. It now works either way. The app itself wasn't affected.
- **The Node.js 20 warning in GitHub's checks:** the CI now uses `actions/checkout@v5` and `actions/setup-node@v5`, which run on Node.js 24.

### Changed

- **`docker-compose.yml` explains the two ways to set who is an admin and who may join:** `OIDC_ADMIN_GROUP` for providers you run yourself (Authentik, Authelia, Pocket ID), or `ADMIN_EMAILS` and `ALLOWED_EMAILS` for Google and other providers anyone can sign up to.

---

## 1.11.0 (2026-12-07)

Backups saved on the server, from a button in Settings or on a schedule. Nothing is downloaded through the web.

### Upgrade notes

- **`docker-compose.yml` changed:** use the new one. It adds the backups folder, and no longer insists on `OIDC_ADMIN_GROUP` (see Fixed).
- **Backups go in a `backups` folder inside your data folder** (for example `/mnt/user/appdata/vhs-time/data/backups`). To keep them elsewhere, set `BACKUP_PATH` in `.env`. Optionally set `KEEP_BACKUPS` (default 5).
- **Starting over by deleting the data folder now deletes the backups too:** move the `backups` folder out first.
- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`.
- The Dockerfile and the database are unchanged.

### Added

- **Settings > Backups > Save a backup now.** It saves a copy of what a fresh install needs in the backups folder on the server: the database (copied while the club keeps running, never caught mid-change), the key for passwords saved in Settings (left out when `SETTINGS_KEY` is in `.env`), the push notification keys, and `RESTORE.txt` with the steps to put it back. Each backup is a folder named by date and time, and Settings lists them.
- **A schedule,** typed as a cron line on the same card (for example `0 4 * * *`, every day at 4:00), in the club's time zone. It's checked when saved, and refused with the reason if it's invalid or would run more than once an hour. The card shows the next three runs and how the last scheduled backup went (or why it failed); the container log has a line for each. A scheduled backup runs once in its minute, even across a restart, and a missed run isn't made up later.
- **Only the newest `KEEP_BACKUPS` (5) are kept.** Older ones are deleted when a new one is saved. Anything else in the backups folder is never touched.
- **Never downloaded through the web.** The copy stays on the server, so a stolen admin session can't take the club's data with it. Copy the backups folder off the server yourself (another disk, or the Appdata Backup plugin).
- **Left out:** movie files, converted copies, the poster cache, and `.env` (the app can't see it: keep your own copy).
- **Safe against interruptions.** A backup is built in a folder marked unfinished and only named once complete. One cut off by a restart is removed at the next start, and one that fails leaves nothing behind.
- **Clear results.** The card shows the backup's name and size when it worked, and what went wrong and what to do when it didn't: no permission to write in the folder (with the user the app runs as), a full disk, a read-only folder, or a file where the folder should be. Settings checks the folder when it opens, so a problem shows before anyone presses the button. Each backup and each failure gets a line in the container log.
- **Refuses a bad location.** The backups folder can't be the data folder itself, or inside the media or converted folder where the app deletes files. Settings shows why, and saving is refused.
- Backup files can be read by the app's user and group (nobody:users on Unraid), and nobody else. The backups folder gets the right owner at start, like the data folder.
- `src/cron.js`, the schedule reader (the app has no cron package). `test/backups.test.js` and `test/backup-schedule.test.js`, including daylight saving.

### Fixed

- **Google sign-in setups were refused by Docker Compose.** `docker-compose.yml` still required `OIDC_ADMIN_GROUP`, which Google setups (1.9.0) leave out. The app itself checks the sign-in settings when it starts.

---

## 1.10.0 (2026-12-07)

The in-app backup is removed. Back up the data folder on the server instead.

### Upgrade notes

- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`.
- Compose Down / Compose Up as usual. `.env`, `docker-compose.yml` and the Dockerfile are unchanged.
- **Database:** on start, the app deletes its note of the last backup download (the `backup.last` setting). Nothing else changes.
- **Backups you downloaded earlier still work.** They're a copy of the data folder's files, restored the same way (see `docs/admin.md`, "Restoring"). They hold the key to the passwords saved in Settings, so delete old ones you don't need.
- **If you're on Unraid,** add the app's data folder to the Appdata Backup plugin if you want automatic backups.

### Removed

- **Settings > Backup** and its download (`/api/admin/backup`). A copy of the club's data, with the key that unlocks saved passwords, could be made from the web by any admin. Backups are now made on the server, away from the web. The app has no backup feature of any kind: nothing runs on a schedule, and there's no command to start one.
- `src/backup.js`, its test, and the start-up step that cleared a cut-off backup's temporary copy (there are no temporary copies any more).

### Changed

- `docs/admin.md` explains backing up the data folder: the Appdata Backup plugin on Unraid, `tar` elsewhere. `docs/windows.md` has the commands for a Docker volume. The update steps in the README and the Unraid, Linux and Windows guides say to back up the data folder instead of downloading a backup.

---

## 1.9.1 (2026-12-07)

Nothing piles up: leftover files and logs all have limits.

### Upgrade notes

- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`.
- Compose Down / Compose Up as usual. `.env`, `docker-compose.yml` and the database are unchanged. The Dockerfile changed in one line (see below), so the image is rebuilt.
- **Check your live compose file keeps the `logging:` lines** (max-size 10m, max-file 3). They're what limits the container log.

### Fixed

- **Leftover converted files are removed even with `AUTO_CLEANUP=false`.** Files from a failed, cancelled, replaced or interrupted conversion were only swept as part of the automatic cleanup of old movies, so with it switched off they stayed forever. They're now removed once a day old either way.
- **The sweep never touches the conversion that's running**, even if its files look old (a long conversion's quality levels can).
- **A conversion cancelled while its subtitles were being pulled out** (for example when the pick is changed at that moment) no longer reports back as finished. It now deletes what it made at once.
- **A backup cut off by a restart** left a copy of the database in the container's temp folder. Those copies are removed at start-up.
- Each movie's automatic-subtitles note in the settings is removed once the movie's files are gone.

### Changed

- **The database's journal file (`club.db-wal`) shrinks back to 16 MB at most** after a big write, instead of staying at its largest size.
- **The Docker image only gets the app's own files.** It copied every `.js` file in the main folder, which included the code-style settings (`eslint.config.js`); now it copies `server.js` and `entry.js`.
- `docs/admin.md` explains leftovers and log limits.

### Added

- `test/leftover-files.test.js`.

---

## 1.9.0 (2026-12-06)

Sign-in with Google and other providers that don't have groups, without opening the club to everyone.

### Upgrade notes

- **Nothing to do if you use Authentik, Authelia or Pocket ID with `OIDC_ADMIN_GROUP`.** The new settings are optional for you, and sign-in works exactly as before.
- No changes to `docker-compose.yml`, the Dockerfile or the database. `.env.example` has two new commented-out settings.

### Added

- **`ADMIN_EMAILS` and `ALLOWED_EMAILS`** in `.env`: who is an admin and who may join, by email address. This makes Google sign-in possible, and Microsoft or Apple should work the same way. Admins are always allowed in. Only addresses the provider has verified count. Anyone else sees a page that only says "This club is invite-only" (no way to ask for an invite), and no member record is made for them. The container log notes the refused address, each at most once a day and only the last 20 addresses, so retries can't fill it.
- **The app won't start without both lists** when anyone can make an account with the sign-in provider (Google, Microsoft, Apple) or when `OIDC_ADMIN_GROUP` isn't set. The container log says what's missing. A club can't be opened to everyone with a Gmail address by mistake. A typo in a list (an entry that isn't an email address) also stops the start.
- With Authentik and the others, `ALLOWED_EMAILS` can be used as an extra lock.
- Google setup steps in `docs/authentication.md`, under "Who may join".
- `test/who-may-join.test.js`.

### Changed

- `OIDC_ADMIN_GROUP` is no longer required when `ADMIN_EMAILS` and `ALLOWED_EMAILS` are set.

---

## 1.8.2 (2026-12-06)

Documentation only: a shorter README. Nothing about the app changed.

### Upgrade notes

- Nothing to do on your server. Updating is optional.
- `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged, apart from comments that pointed at old README sections.

### Changed

- **The README is about 120 lines instead of 750.** It covers what VHS Time is, what you need, a quick start, links to the guides, the security points in short, and how I run it. Screenshots of a round (vote, pick, watch together) are near the top.
- **The rest moved into `docs/`, unchanged:**
  - `docs/using-the-club.md`: rounds, getting and converting the movie, and watching
  - `docs/notifications.md`: email, phone and Discord
  - `docs/admin.md`: members, admin tools, updating, storage and backups, and the full security notes
  - `docs/configuration.md`: every `.env` setting, and movie search
  - `docs/development.md`: how the code is organized, and running the tests
  - `docs/authentication.md`: also gained the sign-in summary, an example setup and the Authentik notes
- Links between the guides, and comments in `.env.example`, the Dockerfile, `docker-compose.yml` and `src/config.js`, point to the new places.

---

## 1.8.1 (2026-12-06)

A security update for the email sender.

### Upgrade notes

- **Make a new `package-lock.json` before you push** (the package list changed): `npm install --package-lock-only --no-audit --no-fund` in your GitHub folder, then commit it with the release.
- Wait for GitHub's ✅, then Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Security

- **nodemailer 6 → 10** (`^10.1.4`), the package that sends the club's emails. Versions before 10.1.4 misread some specially written email addresses: text meant as a display name or comment could be treated as a recipient (GHSA-m943-m63m-w62w and related advisories). Nodemailer only fixes its newest major version, so the fix needed this jump; Dependabot can't make major jumps itself (it only updates the lock file).
  - Checked against every breaking change since version 6: none affects the app. It sends through plain SMTP (not Amazon SES), doesn't check the renamed `NoAuth` error code, and builds its calendar invites itself rather than fetching attachments from web addresses. Nodemailer 10 needs Node.js 20 or newer, and the app runs on 22.
  - The risk to the club was low: emails go only to addresses members typed into My settings (checked when saved) or that came from your sign-in provider.

### Added

- `test/real-email.test.js`: one of the app's real emails (with the settings link, the "Unsubscribe" header and a calendar invite) built by the real nodemailer, without sending it. It runs on GitHub, where the packages are installed, and checks any future nodemailer update.

---

## 1.8.0 (2026-12-06)

The app now runs on Express 5, the current version of the web framework it's built on. Express 4 is in its final, maintenance-only phase. Nothing members see changes.

### Upgrade notes

- **Make a new `package-lock.json` before you push** (the package list changed): in your GitHub folder, `npm install --package-lock-only --no-audit --no-fund`, then commit it with the release. Without it, GitHub's tests stop with an error saying `package.json` and `package-lock.json` are out of sync.
- **Wait for GitHub's ✅ before updating the live app.** The real-server test (`test/real-stack.test.js`) is the one that runs real Express 5; the other tests use a stand-in for it.
- Then Compose Down / Compose Up as usual: the Docker build installs Express 5 from the new lock file. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Changed

- **Express 4 → 5** (`package.json`: `^5.1.0`). Every Express 5 change was checked against the code:
  - nothing used the removed functions or old argument orders
  - no route uses the changed path syntax (`*`, `?`, brackets)
  - every place that reads a request body already handled it being missing
  - query strings are only read as plain values
  - cookies are cleared the Express 5 way
- **Sending files from a hidden folder.** Express 5 refuses to send a file whose path goes through a folder starting with a dot (like `~/.local/...`). The app's own files (the video player script and posters) are now allowed, as videos and subtitles already were. That matters for installs outside Docker, whose data folder may be in a hidden folder.
- **Error replies always use a valid status.** Express 5 throws if a reply's status isn't a whole number from 100 to 999. Error replies now fall back to 500 if one ever were, instead of turning into a second error.
- The "address answered, but it isn't Radarr" error from 1.7.1 now uses status 502 ("the server behind this one gave a bad reply") instead of passing on Radarr's 200.
- The test stand-in for Express now leaves a missing request body undefined, as Express 5 does, so all the tests run with that behaviour.

- **Cloudflare Tunnel removed from the setup guides.** Cloudflare's terms prohibit streaming video through it, so it isn't practical for the app. The reverse-proxy guide now says so at the top, and that your sign-in provider can still sit behind a tunnel. The tunnel section, its rows in the visitor-address table, and its mentions in the README, `docs/authentication.md`, `docs/windows.md` and `.env.example` are gone. Cloudflare Access and the note about video over Cloudflare moved under "NPM behind Cloudflare's orange cloud".
- **README: a new introduction** with how the club works step by step, what the app was designed for (a public site behind a real sign-in provider), notes on Tailscale and Cloudflare Tunnel, the setup I run, and that a GPU or Intel Quick Sync makes conversions much faster.

### Added

- `test/express5.test.js`: error replies with an invalid status become 500; a change sent with no body is handled.
- The real-server test checks what Express 5 changed, against real Express 5 on GitHub:
  - a change sent with no body at all
  - an error thrown in an async route
  - routes with a dot plus a query string
  - the video player script being served
  - HEAD requests
  - signing out clearing the cookie

---

## 1.7.1 (2026-12-06)

A tidy-up of the server's database code. Nothing members see has changed.

### Upgrade notes

- **Nothing to change.** Replace the app files and Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Changed

- **Database questions asked in more than one place now have one shared, named function each**, instead of the same SQL typed out in several files. Each runs exactly the SQL it replaced.
  - `rounds.js`: `getWeek`, `reviewStats` (a movie's average score), `voteCounts` (votes per genre), `skippersOf` (who skipped this round), `unlockPicker` and `unlockIfPicker` (stop holding the turn for a hand-picked picker).
  - `videos.js`: `movieBrief` (title, year, poster and running time, for messages) and `prepFailed` (a conversion failed).
  - `server.js`: `emailList('members' | 'admins')` (who gets an email).
  - Places that typed out the existing `getMovie` and `getUser` lookups use them instead.
- **Admin emails go to admins who aren't on a break first, everywhere.** The Radarr emails used to go out in no particular order; now they follow the same order as the "a movie was picked" email. Every admin with an email address still gets them, and a break still doesn't stop admin emails.
- 186 database calls down to 165.
- Two code comments that describe what a function takes were out of date and now match the code: the email sender's (`createNotifier` also takes the saved settings, a test mail sender, a log and the environment) and the Streams history's (what `currentWeek` returns).

### Fixed

- **Radarr could show as connected when it wasn't.** The connection was marked good before Radarr's reply was read, so an address that answers with a web page (for example one that goes through Authentik and lands on the sign-in page) showed as working, with the error "Unexpected token <". Now the reply is checked first, and the status and message say: "_address_ answered, but not the way Radarr does (it sent us to another page, perhaps a sign-in page). Use Radarr's own address on your network…". New test: `test/radarr-reply.test.js`.

### Added

- **A test that runs the real server** (`test/real-stack.test.js`). The other tests use stand-ins for Express, Socket.IO and the database driver; this one starts `server.js` for real with the real packages on a spare port, and checks:
  - the page, its security headers and its content-tagged files
  - how long browsers keep the static files (fonts, service worker, scripts)
  - signed-out, unknown and cross-site requests refused
  - broken and oversized request bodies refused
  - a signed-in member's page state from the real database
  - live connections allowed from the club's own site only
  - a clean stop on a real stop signal, as on Compose Down

  It runs on GitHub with every push. Without the packages installed it skips itself, except on GitHub, where that counts as a failure.
- **A test of the graphics card commands** (`test/gpu-commands.test.js`). It checks the ffmpeg command the app writes for each card and level without needing a card: nothing runs, the test only asks what would run. That covers:
  - NVIDIA "full", "tuned" and "plain"
  - HDR tone mapping on the NVIDIA card and on the CPU
  - Intel Quick Sync, AMD (VAAPI) and the CPU fallback
  - in every converted video: stereo 320k sound, a keyframe every 2 seconds, starting before it finishes downloading
  - bitrate limits, and wide films keeping their shape

  The CI computers have no graphics card, so until now nothing checked these commands. A slip there wouldn't show as an error, just conversions quietly falling back to a slower level or the CPU. `createTranscoder` now also hands out `buildArgs` for this test; nothing about how conversion runs has changed.
- **Dependabot** (`.github/dependabot.yml`): GitHub opens a pull request when a package has a newer minor or patch version (every three months, grouped into one), when there's a security fix (straight away), or when a GitHub Actions step used by CI has a new version (also every three months). Package updates change only `package-lock.json`, so a merged update isn't undone by the next release zip; major versions are left for deliberate releases. How to handle them: `docs/releasing.md`, "Dependabot updates".
- **GitHub's tests install exactly the versions in `package-lock.json`** (`npm ci`), the same ones the Docker build uses; before, they could pick up newer versions than the container runs. If the lock file is missing or out of step with `package.json`, the tests now stop with a clear error instead of quietly using other versions.
- **CI builds the database driver** (`npm rebuild better-sqlite3`), which the real-server test needs; the packages are still installed with `--ignore-scripts`.

---

## 1.7.0 (2026-12-06)

A tidy-up of the server's code. **Nothing members or admins see has changed**: the same features, settings, pages and messages, working the same way.

### Upgrade notes

- **Nothing to change.** Replace the app files and Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Changed

- **`server.js` is split into three new files**, so each part of the app has one obvious home. `server.js` went from about 1,880 lines to about 900 and now holds start-up, settings, sign-in checks, the clocks and the wiring.
  - `src/rounds.js`: the club's rules, meaning voting, whose turn it is, the turn timer, watch nights, opening the watch room, ending a round, and the emails, phone notifications and Discord posts each of those sends.
  - `src/videos.js`: a movie's file, meaning attaching it, getting it ready to play, subtitles, and deleting older picks' files.
  - `src/page-state.js`: what each member's page shows.
- The code was moved, not rewritten: every moved function is the same as before. The only new code is the hand-off between the two halves: when a conversion finishes, `videos.js` tells `rounds.js`, which opens the watch room if the club is waiting on that movie, as before.
- README code map and the section list at the top of `server.js` updated to match.

### Added

- **Three test files for things the tests didn't check before**, to guard the split:
  - `test/round-messages.test.js`: the pick reminder and "your turn was skipped" emails, the next picker's email, and the Discord post and calendar file when a second watch night is added.
  - `test/video-files.test.js`: refusing a file outside the media folder or one already in use, a file that can't be converted (only admins see why), and a Radarr file converted, swapped in for the original, with the watch room opening and old leftover files swept.
  - `test/route-context.test.js`: every name a route file takes from the context `server.js` hands it really is there (a missing one would otherwise only fail when that code runs), and nothing in the context goes unused.

---

## 1.6.2 (2026-12-05)

Visual tidy-up: the app's font is now bundled, and a few colors that should have matched now do.

### Upgrade notes

- **Nothing to change.** Replace the app files and Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged.
- Installed phones may keep the old styles until the app is reopened once.

### Changed

- **The Inter font is bundled with the app** (`public/fonts`, Latin letters, about 35 KB per weight, only the weights a page uses are downloaded). Before, the styles asked for Inter but never supplied it, so most phones and PCs showed their own system font. Now the app looks the same everywhere. It's served by your server like everything else, never from Google Fonts, and browsers keep it for 30 days. The VHS tape logo keeps its own blocky label lettering.
- **Matching colors.** The warning amber is one named color (`--warn`), the Settings status dot uses the app's green, the Radarr problems box uses the app's red, green badges use the app's green, and the empty rating stars use one named color. A few faint tints that were slightly off from their main colors now match them.
- **The phone's status-bar color** now matches the app background exactly, and the offline page uses the app's text color.
- **README screenshots** of Members and Settings are up to date.

---

## 1.6.1 (2026-12-05)

A small privacy tweak to casting.

### Upgrade notes

- **Nothing to change.** Replace the app files and Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Security

- **Google's Cast script is fetched with `referrerpolicy="no-referrer"`,** so Google isn't told your club's address when Chrome or Edge loads the Cast button. The app's `Referrer-Policy: same-origin` header already kept it out; this keeps it out even if a reverse proxy rewrites or drops that header.

---

## 1.6.0 (2026-12-05)

Members can leave the club themselves, and every email links to the settings that turn it off.

### Upgrade notes

- **Nothing to change.** Replace the app files and Compose Down / Compose Up as usual. `docker-compose.yml`, the Dockerfile and the database are unchanged.
- **Optional:** to also delete a leaving member's Authentik account, set up an unenrollment flow and add `LEAVE_URL` to `.env` (README "Letting members leave"). Without it, leaving just removes them from the club.

### Added

- **Leave the club,** in My settings (not for admins). Confirmed by typing "leave", it does the same as an admin's **Remove**: their reviews, votes, saved spots, devices and viewing history are deleted, their chat stays without a name, and the turn moves on if it was theirs. They're signed out and told they can sign in again to rejoin.
- **`LEAVE_URL`:** where to send a member after they leave, to delete their sign-in account too (e.g. an Authentik unenrollment flow), so signing up again later works from scratch. The app never holds an Authentik admin token; Authentik deletes the account itself.
- **"Turn off these emails" at the end of every email,** linking to My settings (or, for admin emails, to the admin email choices in Settings), plus a `List-Unsubscribe` header so mail apps can show their own Unsubscribe link to the same page. `#/me` now opens My settings directly.
- **An Authentik section in the README:** who can get in, admins, new members, removing someone, and setting up the leave flow step by step.

### Changed

- **Removing a member** also deletes their Streams page history for the current round.

---

## 1.5.0 (2026-12-05)

More privacy: members' browsers only talk to your server, and old chat and viewing spots are deleted.

### Upgrade notes

- **Nothing to change.** Replace the app files and Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database layout are unchanged.
- A `posters` folder appears in the data folder (copies of movie posters; safe to delete, they're fetched again).
- On the first start, chat from before last round and saved spots in movies whose files are gone are deleted.
- If a reverse proxy or Cloudflare caches pages, nothing changes for it: posters now come from `/img/poster` on your own address.

### Security

- **Posters come through the app.** Every poster (rounds, history, library and search results) used to load straight from TMDB's or Amazon's image servers, showing them each member's address and when they browsed. The server now fetches each poster once (only from TMDB, OMDb and Radarr's known image hosts, so it can't be used to reach anywhere else) and keeps a copy; copies unused for 30 days are deleted, with a 300 MB cap.
- **The pages may no longer load images from anywhere else** (the Content Security Policy now allows only the club's own address).
- **A Permissions-Policy header** tells browsers the club never uses the camera, microphone, location, motion sensors, USB, Bluetooth, payments, screen capture or ad-interest tracking, so a page can't even ask.

### Changed

- **Chat is deleted after last round.** Only the current and last round's rooms show chat, so older chat is now deleted (hourly, and when a round ends) instead of being kept forever.
- **Saved spots are deleted with the movie's files.** Where each member stopped in a movie is deleted once its files are cleaned up, instead of building up a viewing log.

---

## 1.4.1 (2026-12-05)

### Upgrade notes

- **Nothing to change.** Replace the app files and Compose Down / Compose Up as usual. `.env`, `docker-compose.yml` and the Dockerfile are unchanged.
- On the first start, the addresses older versions saved for TV links are wiped from the database.

### Security

- **IP addresses are no longer saved or shown anywhere.**
  - **TV links** used to save the addresses that played them (to switch a link off after 2 places). Places are now counted in memory with a tag that can't be turned back into an address, and the saved addresses are wiped. After a restart the count starts again.
  - **The Streams page** no longer receives viewers' addresses (they were in the data sent to the page, though not shown). The live view tells devices apart with the same kind of tag.
  - **Settings > Status > Visitor addresses** says what kind of address the app sees (public, private network, or Cloudflare) instead of showing the address.
- **Checked: nothing is kept as members type.** The only keyboard handlers close a menu (Escape) and resize the player (arrow keys). Text is sent when a member presses Send or Save, except movie search (0.4 seconds after typing stops), which isn't saved or logged. A new test (`test/privacy.test.js`) scans the whole database and the admin pages for addresses, and the page code for anything that keeps what's typed.

---

## 1.4.0 (2026-12-05)

The Streams page keeps a history: data sent per day for the last 30 days, and who has streamed this round's movie. Both survive restarts.

### Upgrade notes

- **Nothing to change.** Replace the app files and Compose Down / Compose Up as usual. `.env`, `docker-compose.yml` and the Dockerfile are unchanged.
- **The database gains two small tables** (`stream_days` and `stream_sessions`) and one column (`weeks.ready_at`), added automatically on start. The history starts filling from the first stream after the update; earlier viewing wasn't recorded, so the 30-day chart begins empty. The current round's "ready since" date falls back to when the movie was picked until the next round.

### Added

- **Data sent per day, last 30 days:** a bar a day with date and weekday labels, month markers, the amount on the busiest days, and a tap or hover readout of any day (total and busiest minute). The tiles show the 30-day total and the busiest minute in place of "since the app started".
- **This round:** for the current movie, one line per member (and per TV link) with their device, time spent streaming, data sent and when they were last seen, a "Live" badge for anyone watching now, a list of who hasn't streamed it yet (with breaks noted), and a line for anything else streamed this round (like last round's movie).
- **Saved once a minute and on shut-down,** so a restart loses at most a minute, and a viewer streaming through a restart stays one session. Viewers' addresses are never saved (only a hash to tell sessions apart).
- **Cleared by the hourly clean-up:** days older than 30, and sessions from earlier rounds (with a cap of 2,000 sessions as a safeguard).

### Changed

- The per-stream table with 10-minute sparklines is replaced by the round's table. The 30-minute live chart stays.
- The "busiest" figure is a minute's average, so a reverse proxy reading ahead in a short burst no longer counts as the busiest moment.

---

## 1.3.2 (2026-12-05)

A review release: a full read of the code, members simulated doing odd and hostile things, and the README checked against the app.

### Upgrade notes

- **Nothing to change.** Replace the app files and Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged.

### Fixed

- **Movies wrongly shown as "Already watched" in search.** Any movie in the database counted, including ones the club never picked (such as movies added to the Library by hand in older versions), and their Pick button was hidden. Only movies the club actually picked count now.
- **A movie could stay on "Checking the file..." forever** if its file disappeared while the app was stopped. After a restart it's now marked as failed, with a note to attach the file again.
- **Impossible return dates for a break** (like month 13, or 31 February) were accepted and quietly became a different date. They're refused now.
- **Email addresses over 254 characters** (longer than any real address) were accepted.
- The "voting is open" email read oddly when voting has no time limit.

### Changed

- **README brought up to date:** sign-in wording covers any provider (not just Authentik), breaks also pause notifications, the status card and Settings lists match the app, and the update steps say to remove old app files first.
- **More tests:** members doing odd or hostile things (wrong turns, bad input, double clicks, guessed links, removed members, breaks), and everything that runs on the clock (rounds ending, breaks ending, the vote closing, reminders and turns timing out), run on demand.
- **A club simulation** (`test/simulation.test.js`): a club lives through many rounds with members and admins doing random things (skipping, timing out, breaks, joining, being removed mid-turn, changing picks mid-conversion), checking after every step that the round rules, file cleanup and who gets emailed all hold. `SIM_CYCLES=60 SIM_SEED=7 npm test` runs a longer one. It passed 1,800 rounds across 30 seeds, and catches deliberately planted bugs.
- **Live connection tests** (`test/realtime.test.js`): thirty viewers joining, switching between group and solo, playing, seeking, chatting and leaving at random, checking that solo viewers never move the group, an empty group pauses, and chat stays in its room.

---

## 1.3.1 (2026-12-04)

### Upgrade notes

- **Nothing to change.** Replace the app files and Compose Down / Compose Up as usual. `.env`, `docker-compose.yml`, the Dockerfile and the database are unchanged. Open tabs need a reload.

### Changed

- **Notify members: every name says "notifications on" or "notifications off".** Members with more than one device show how many ("notifications on, 2 devices"). A member with one device used to show nothing at all.
- **A break turns notifications off until it ends:** "notifications off until Sun, Dec 20" (or "notifications off, on a break" when it has no end date). Members on a break can't be picked one by one any more either; before, only "Everyone" skipped them.

---

## 1.3.0 (2026-12-04)

Sign-in with **Authelia** or **Pocket ID**, with step-by-step guides.

### Upgrade notes

- **Nothing to change.** With Authentik, sign-in works exactly as before (the app asks for the same scopes). Replace the app files and Compose Down / Compose Up as usual. `.env`, the Dockerfile and the database are unchanged; `docker-compose.yml` only has reworded messages.

### Added

- **Guides for Authelia and Pocket ID** in `docs/authentication.md`, and a table of providers in the README's sign-in section: the client settings, admin groups, how to limit who can join, and the five `.env` lines for each.
- **The `groups` scope is asked for automatically** when the provider offers it (Authelia and Pocket ID only send groups, and so admins, with it). Authentik doesn't list it and isn't affected.
- **`OIDC_SCOPES`** is now documented, for providers that need other scopes.

### Changed

- **Clearer sign-in errors:** when Authelia refuses the client secret because of how it's sent, the error says which setting to change; the "no groups" warning in the log now covers Authelia and Pocket ID too.

---

## 1.2.3 (2026-12-04)

### Upgrade notes

- **Nothing to change in `.env`.** Replace `docker-compose.yml`, then Compose Down / Compose Up. The app ends up with exactly the same settings as before.
- **If you added settings straight into the old compose file's `environment:` list,** move them into `.env` instead: that list is gone, and `.env` is now the one place for settings.

### Changed

- **`docker-compose.yml` reads `.env` directly** (`env_file`) instead of listing every setting, so it went from 80 lines to about 40. New settings in future versions only need a line in `.env`. A few values stay fixed inside the container whatever `.env` says (the internal port and folders), and Compose still refuses to start, with a clear message, until the required sign-in settings are filled in.

### Fixed

- **Settings left empty in `.env` use their defaults.** Compose used to fill these in; now the app does it itself. An empty `PUID=` or `PGID=` used to mean root (user 0) when running the app outside this compose file; it now means 99:100. An empty `WATCH_NIGHT_HOUR=` meant midnight and an empty `FFMPEG_MAX_HEIGHT=` meant no limit; they now mean 9 PM and 1080p.

---

## 1.2.2 (2026-12-04)

### Upgrade notes

- **Nothing to change in `.env`.** Replace `docker-compose.yml` and the `Dockerfile` with the new ones, then Compose Down / Compose Up as usual. The database is unchanged.
- If you edited `docker-compose.yml` yourself, add the `security_opt` and `logging` lines from the new one.

### Changed

- **Container logs are capped** at three files of 10 MB each. Docker keeps logs forever by default, which can slowly fill the disk on a server that's never restarted.
- **`no-new-privileges`** is on: nothing inside the container can gain extra rights later. The start-up switch to `PUID:PGID` (giving rights up) and GPU access work as before.
- **One health check, in the `Dockerfile`.** The copy in `docker-compose.yml` is gone (they had drifted apart). `docker ps` still shows "healthy" once the site answers; the check also works without the `PORT` setting now.
- **`.gitattributes`** keeps line endings as LF on Windows checkouts too.

---

## 1.2.1 (2026-12-04)

### Upgrade notes

- **Nothing to change.** `.env`, `docker-compose.yml`, the Dockerfile and the database are the same as in 1.2.0.

### Security

- **ffmpeg and ffprobe run without the app's secrets.** They used to inherit the app's whole environment, including the sign-in secret, the SMTP password and API keys. They now get everything except passwords, keys, tokens and webhooks (GPU settings are untouched).

---

## 1.2.0 (2026-12-04)

A cleanup release: the code is split into modules, formatted and linted, with its tests in the repository. The app works the same.

### Upgrade notes

- **Replace all the app files, and delete `public/app.js`** if it's still there: the page now loads `public/js/main.js` and its modules. (Extracting over the old folder leaves `app.js` behind; it's no longer used but harmless.) The modules that used to sit next to `server.js` now live in `src/`, so delete the old copies at the top level too (`db.js`, `tmdb.js`, `transcode.js` and the rest), keeping `entry.js` and `server.js`.
- **If you made a `package-lock.json`, make it again** (same command as before, see README "Pinned package versions"): `package.json` gained developer tools. The image build falls back to `npm install` until you do, so nothing breaks in the meantime.
- **Nobody is signed out.** The sign-in cookie is now called `vhs_session`; the old `mc_session` cookie keeps working until it expires.
- Each member's saved choices on their device (group or solo, the size of the watch area, where they stopped) carry over to the new names automatically.

### Changed

- **Server code split into modules:** `src/config.js` (every `.env` setting), `src/web.js` (request helpers), `src/realtime.js` (chat and sync), `src/stream-meter.js`, and one file per area in `src/routes/`. `server.js` keeps the club's rules, timers and page state, and is about a third smaller (the rest moved into those modules).
- **Page code split into 22 ES modules** in `public/js/` (home, watch, cast, quality levels, settings, ...), with their shared state in one place. Still no build step.
- **Tests are in the repository** (`npm test`), with **ESLint** (`npm run lint`) and **Prettier** (`npm run format`) settings, an `.editorconfig`, and a **GitHub Actions** workflow that runs all three on every push.
- **The stylesheet is one layer** instead of a redesign written on top of the original, and the page templates use a small set of utility classes instead of 130 inline styles. Spacing follows one scale, so a few gaps moved by a pixel or two.
- **Renamed:** the movie search route is `/api/movies/search` (was `/api/tmdb/search`), and the status field `movieSearch` (was `tmdb`).
- **Plain punctuation** in code and messages (straight quotes, "...", no em dashes), comments trimmed to the reasons behind the code, and every empty `catch` says why it's safe to ignore.
- **Licensed under MIT** (`LICENSE`).

### Fixed

- The online dot next to members' names had grown and gained a gap since 1.1.0 (the new Movie info status dot reused its class name).
- Duplicate helpers removed (two SHA-256 helpers, a second iPhone check, the reaction list kept in two places), along with unused variables and the old `searchEnabled` field.

---

## 1.1.1 (2026-12-04)

Tidier code, no change in how the app works.

### Upgrade notes

Nothing to change: replace the files and restart as usual.

### Changed

- **`server.js` is organized into 33 labeled sections** in a logical order (configuration and services, the club's rules, then the routes by feature, start-up last), listed at the top of the file. Code was only moved, never edited, and requests are still checked and routed in exactly the same order.
- **`public/app.js` lists its 21 parts at the top**, with sub-headings for the home screen and each card of the Settings page.
- **`style.css`** explains its three parts and groups the newest styles; a duplicate rule is merged.
- **README:** a new "How the code is organized" section lists each file and what it does.

---

## 1.1.0 (2026-12-04)

Easier to run on setups other than Unraid with NVIDIA and Authentik, and new tools for admins.

### Upgrade notes

Your database and members carry over as usual. Check these in `.env`:

- **NVIDIA users: add `DOCKER_RUNTIME=nvidia`** (and keep `FFMPEG_HWACCEL=nvenc`). The compose file no longer turns on the NVIDIA runtime by itself, so without this line conversions quietly move to the CPU.
- **Behind Cloudflare: set `REAL_IP_HEADER`.** Version 1.0 trusted Cloudflare's `CF-Connecting-IP` header automatically, which could be faked by anyone reaching your proxy directly. Now it's only read when you ask for it: `REAL_IP_HEADER=x-real-ip` behind Nginx Proxy Manager, or `cf-connecting-ip` for a Cloudflare Tunnel straight to the app. Then check **Settings > Status > Visitor addresses** from a phone on mobile data. See [docs/reverse-proxy.md](docs/reverse-proxy.md).
- **Changed the defaults of the port, time zone or container name** in your own copy of `docker-compose.yml`? Put them in `.env` instead (`PORT`, `CLUB_TIMEZONE`, `CONTAINER_NAME`), so the compose file never needs editing.
- New database column (`imdb_id`), added automatically on start.

### Added

- **Movie search without a TMDB key.** Three sources: **TMDB** (recommended), **OMDb** (free key, title search only) and **Radarr's own movie search** (no key). Keys can be added in the new **Settings > Movie info** instead of `.env`.
- **Choose the movie source** in Settings > Movie info, or leave it on Automatic (TMDB, then OMDb, then Radarr). A live status shows whether the source in use is **working**, and what each source can't do compared to TMDB.
- **Automatic fallback:** if the movie source in use stops working, the next one that's set up answers searches, and admins see a "Fallback in effect" note (Settings, the status card, and above their search results) until it works again.
- **"In library · ready sooner" badge** on search results for movies Radarr already has a file for.
- **Intel Quick Sync and AMD (VAAPI) video conversion**, next to NVIDIA. Falls back to the CPU on its own if the GPU can't handle a file. See [docs/gpu.md](docs/gpu.md).
- **Settings > Backup:** download the database and keys as one `.zip`, with restore steps inside, while the app keeps running.
- **Health check** in `docker-compose.yml`: `docker ps` shows the container as healthy once the site answers and its database works.
- **`REAL_IP_HEADER`** setting for the visitor's address behind a proxy, and a clearer **Visitor addresses** tile that spots Cloudflare's addresses.
- **New setup guides** in `docs/`: Unraid, Linux and NAS boxes, Windows, reverse proxies (Caddy, Nginx Proxy Manager, Traefik, Cloudflare Tunnel, with forward auth and proxy buffering), sign-in providers, and graphics cards.
- **`CONTAINER_NAME`, `DOCKER_RUNTIME`, `VAAPI_DEVICE`** and **`OMDB_API_KEY`** settings, and `docker-compose.override.example.yml` for Intel/AMD graphics.

### Changed

- **The app starts without a TMDB key**, and admins are told that movie search needs setting up.
- **The movie library (`LIBRARY_PATH`) is optional.** Without it, an empty folder in the data folder is used.
- **The GPU is optional:** conversion uses the CPU unless `.env` says otherwise (see the upgrade notes).
- The pick screen's footer credits whichever movie source is in use.
- Subtitles and Radarr can look up movies by their IMDb id (for movies picked through OMDb).
- Movie search is rate-limited per member.
- The documentation is split into a quick start and setup guides. `PUID`/`PGID` are documented as Unraid's defaults, with `1000:1000` for other Linux systems.

### Security

- **Changes must come from the club's own pages.** Requests that change something (and live connections) are refused when the browser says they came from another website, including a subdomain of yours. So a link or page elsewhere can't make a signed-in member (or admin) vote, change settings or remove someone.
- **Members no longer see server details** when something fails: why a video couldn't be prepared (file paths, ffmpeg messages) and why movie search failed (for example the Radarr address) are shown to admins only. Members get a plain message.
- **Live connections end with the sign-in:** signing out, an expired session or being removed now also closes that browser's live connection (chat, group watch) within a minute.
- A `CF-Connecting-IP` header sent by a visitor could set the address the app saw (see the upgrade notes).
- Posters of movies that were never picked are admin-only, like their videos.
- The average score of the current movie is hidden until you've rated it, everywhere (it already was on the round page).

---

## 1.0.0

The first public release on GitHub: genre voting, the pick rotation with skips, Radarr fetching and library copies, video preparation with quality levels (HLS), solo and synced group watching with chat, casting to Chromecast and AirPlay, ratings and reviews, email, push notifications and Discord, OpenSubtitles, and the admin tools.
