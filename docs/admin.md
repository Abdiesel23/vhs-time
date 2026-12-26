# Running the club (admins)

Members, the admin tools, updating, storage and backups, and the security notes.

## Members

- **A member is created at their first sign-in to the app**, at the back of the pick line. Someone who has an account with your sign-in provider but has never opened the club isn't a member yet.
- **First visit.** A new member goes through two or three short cards:
  1. **Install to the home screen** (only on a phone, and only if they aren't already using the installed app). iPhone gets the Share → Add to Home Screen steps; Android gets a one-tap **Install** button, or the Chrome menu steps. On iPhone, this is the only way to get notifications. They can skip it.
  2. **How the club works.**
  3. **Their settings:**
     - whether to take turns picking
     - whether to get email reminders
     - an optional contact email
     - notifications on this device (on by default)
     - the Discord invite, if one is set

  The cards show "Step 1 of 3" and so on. Members stay out of the pick rotation until they finish the settings card, and can change everything later in **My settings**.
- **Admins** are whoever is in `OIDC_ADMIN_GROUP` *at their last sign-in*. A change in that group takes effect the next time the person signs in.
- **Usernames** come from the provider's `preferred_username`, so changing it there changes it here.
- **Sessions.** The app keeps its own sign-in for `SESSION_HOURS` (default 12), then quietly re-checks with the provider. Someone whose access you remove there is out within that window.
- **Removing someone completely:** use **Remove** on the Manage members page. This deletes their votes, reviews, saved spots, devices and viewing history. Their chat messages stay, without a name. Also take away their access in your sign-in provider, or they'll come back as a new member the next time they sign in.
- **Leaving.** Members can leave by themselves: **My settings > Leave the club**, confirmed by typing "leave". It does the same as Remove. With `LEAVE_URL` set, they're then taken to your sign-in provider to delete their account there too (see [Letting members leave](authentication.md#letting-members-leave)). Admins don't get the button; they leave by being taken out of the admin group.
- **Signing out** of the club doesn't sign you out of the sign-in provider. Use the provider for that.

<p align="center"><img src="../screenshots/members.jpg" alt="Members (admin): the pick order, rotation, reorder, remove and email"></p>
<p align="center"><sub>Members (admin): the pick order, rotation, reorder, remove and email</sub></p>

## Admin tools

Admins get three more pages: **Streams**, **Manage members** and **Settings**. On a computer they're tabs at the top (Manage members shows as **Manage**); on a phone they share one **Admin** tab in the bottom bar, which opens a small menu. The **Members** tab everyone has is the club's list of members; it links to Manage members for admins.

- **Members:**
  - shows the pick order, with ↑/↓ to reorder it
  - in or out of the rotation (the **Picks** switch)
  - who's on a break
  - **Remove** (with a confirmation)
  - **🔔 Notify members** and **✉ Email members**

  The first person in the rotation who isn't on a break picks next. The order itself never changes when someone joins or leaves the rotation, so to let someone else go first, move them up.

- **Library:** every movie the club has picked. Members can watch what's still on disk. Admins can also add or swap files (**Add file**, **Change file**) and **Prepare again**.
- **Streams:** how much the club streams, refreshed every few seconds:
  - live bandwidth, streams (including TVs) and who has the Watch page open (while nobody is watching, one line says so)
  - **data sent per day for the last 30 days**, with the total and the busiest minute (tap or hover a day for its details)
  - **this round:** who has streamed the current movie, on which device, for how long and how much, who's watching right now, and who hasn't streamed it yet
  - the last 30 minutes as a live chart

  It counts the bytes the server actually sends, so it matches your upload. The 30 days and this round are saved once a minute, so they survive restarts; days older than 30 and earlier rounds are cleared out by the hourly clean-up. Viewers' addresses are never saved. Like everything in the database, this history is in backups.

<p align="center"><img src="../screenshots/streams.jpg" alt="Streams (admin): live bandwidth, data per day for 30 days, and who has streamed this round's movie"></p>
<p align="center"><sub>Streams (admin): live bandwidth, data per day for 30 days, and who has streamed this round's movie</sub></p>

- **Settings:** shortcuts at the top jump to each section, and each card folds to its title and status (a click or tap opens it; cards with a problem stay open):
  - a status card: disk space, conversions and the GPU, email, the last cleanup, movie search (TMDB, OMDb or Radarr), visitor addresses, and Radarr's health
  - movie info (the TMDB or OMDb key, or Radarr)
  - time limits, and whether a round ends early once everyone has rated the movie
  - which events send emails and notifications
  - video quality
  - the direct video address: video straight from your server, around Cloudflare (see [reverse-proxy.md](reverse-proxy.md#direct-video-address-video-around-cloudflare))
  - video storage: movies copied to a private Cloudflare R2 bucket and played from there, so movie night doesn't use your home upload (see [video-storage.md](video-storage.md))
  - email
  - Discord
  - Radarr
  - subtitles (OpenSubtitles)
  - cast links
  - backups

- **Round controls** on the current round page: close voting early, run the vote again, change whose turn it is, and finish the round early (in the **Admin** menu at the top of the movie's card).

<p align="center"><img src="../screenshots/settings.jpg" alt="Settings (admin): the status card at the top"></p>
<p align="center"><sub>Settings (admin): the status card at the top</sub></p>

## Updating

1. **Save a backup** (Settings > Backups), just in case.
2. `docker compose down`
3. Replace the app files with the new release (or `git pull`). Keep `.env`, `data`, `media` and `docker-compose.override.yml`. When copying files by hand, delete the old app files first, so files a release moved or removed don't stay behind.
4. `docker compose up -d --build`

Everything about your own setup belongs in `.env` (and `docker-compose.override.yml`), so you never edit `docker-compose.yml`. New database columns are added automatically on start. Read [CHANGELOG.md](../CHANGELOG.md) for anything a new version asks you to change.

## Storage, cleanup, backups and permissions

**Folders:**

| In the container | On the host | What's in it |
|---|---|---|
| `/data` | `DATA_PATH` | the database (`club.db` plus `-wal`/`-shm`), the settings key, converted copies (`converted/`), and copies of movie posters (`posters/`, fetched again if deleted) |
| `/media` | `MEDIA_PATH` | the club's movie files (writable) |
| `/library` | `LIBRARY_PATH` | your main movie library, **read-only**, only for Radarr copies (without `LIBRARY_PATH`, an empty `library` folder inside the data folder) |

**Automatic cleanup.** To save space, the app deletes older movies' files:

- the original in the media folder
- subtitle files beside it
- the converted copies

It keeps the current round's movie and the previous round's (`KEEP_ROUNDS=2`). Each member's saved spot in a movie is deleted along with its files, and chat from before last round is deleted too. The movie stays in the Reviews tab with its reviews, and can still be rated. Cleanup runs when a round ends, when a new movie is ready, every six hours, and at start. It only ever deletes files that were attached to a club movie, and only inside the media and data folders. If the media folder looks like your main movie library (more than 20 videos the club isn't using), it never deletes a movie you attached by hand, only the app's own converted copies and what it downloaded or copied in itself through Radarr; the status card's Cleanup tile says so. Give the club its own media folder. Set `AUTO_CLEANUP=false` to turn it off.

**Leftovers are always removed**, even with `AUTO_CLEANUP=false`. A conversion that failed, was cancelled, was replaced by **Prepare again**, or was cut off by a restart can leave files in the converted folder that no movie uses. They're deleted once they're a day old, never while a conversion is still working on them. A backup cut off by a restart is removed at the next start.

**Logs.** The app writes no log files of its own: everything goes to the container log, which `docker-compose.yml` limits to three files of 10 MB. The database's journal file shrinks back to 16 MB at most after a big write. Refused sign-ins are logged at most once a day per address.

### Backups

**Settings > Backups > Save a backup now** saves a copy of what a fresh install needs in the backups folder on your server: a `backups` folder inside the data folder, or the folder `BACKUP_PATH` in `.env` points to.

- `club.db`: the database (members, rounds, votes, reviews, chat, settings). It's copied while the club keeps running, with SQLite's own snapshot, so it's never caught halfway through a change.
- `.settings.key`: the key that unlocks passwords saved in Settings (left out when `SETTINGS_KEY` is in `.env`). Restore it with `club.db`: if the key doesn't match, Settings > Status lists the saved passwords it can't unlock.
- `.vapid.json`: the push notification keys, so phones keep getting notifications after a restore.
- `RESTORE.txt`: how to put it back.

Each backup is a folder named by the date and time on the club's clock (`CLUB_TIMEZONE`, like the schedule). Before saving, the app runs SQLite's health check on the database: **a damaged database isn't backed up**, no older backup is removed, and the card, the log and the backup email say what to do. **Out of the box, the newest 20 backups are kept, in 500 MB at most:** `.env.example` and the Unraid template come with these two set. To keep every backup, comment a line out or delete it (on the template, empty the field): blank or left out means no limit. Change the numbers as you like:

- `BACKUP_MAX_COUNT`: how many to keep. When a new backup makes one too many, the oldest is deleted.
- `BACKUP_MAX_TOTAL_MB`: how much space all backups may take up. When a new backup goes over, the oldest are deleted until they fit. The new one is always kept, even if it's bigger than the limit on its own (the card says so).

The card shows the limits and how many backups there are and how much space they take. The app never touches anything else in the backups folder.

**Emails about backups.** Every admin with an email address gets an email each time a backup is attempted, from the button or the schedule: "backup saved" with its name and size (and anything removed to stay within the limits), or "backup FAILED" with the reason. Set `BACKUP_EMAIL_ADMINS=no` in `.env` to stop them. They need email to be set up (Settings > Email); without it, nothing is sent.

What's left out: movie files, converted copies and the poster cache (fetched or made again), and **your `.env` file**, which the app can't see. Keep your own copy of `.env`: it holds your settings and keys.

Nothing is downloaded through the web: the copy stays on the server, so a stolen admin session can't take the club's data with it. Copy the backups folder somewhere else yourself (another disk, or the **Appdata Backup** plugin on Unraid), so a failed disk doesn't take the backups with it.

**On a schedule:** type a cron line under **Schedule** on the same card: minute, hour, day of the month, month, day of the week, in the club's time zone (`CLUB_TIMEZONE`). For example:

| Schedule | Runs |
|---|---|
| `0 4 * * *` | every day at 4:00 |
| `30 3 * * 0` | Sundays at 3:30 |
| `0 4 * * mon,thu` | Mondays and Thursdays at 4:00 |
| `0 4 1 * *` | the 1st of every month at 4:00 |

Ranges (`1-5`), lists (`1,15`), steps (`*/6`), and `@hourly`, `@daily` (or `@midnight`), `@weekly`, `@monthly`, `@yearly` (or `@annually`) work too. As in standard cron, when you set both a day of the month and a day of the week, either may match, unless one starts with `*` (like `*/2`): then both must. Leave it empty to turn scheduled backups off. A schedule is checked when you save it: an invalid one is refused with the reason, and so is one that would run more than once an hour. The card shows the next three runs and how the last scheduled backup went. A missed run isn't made up later (if the app was stopped at that time), and a time that doesn't exist on the night the clocks go forward is skipped that night.

**You see the result on the card:** the backup's name and size when it worked, or what went wrong and what to do, for example that the app isn't allowed to write in the folder, the disk is full, or the folder is mounted read-only. Settings also checks the folder when it opens, so a problem shows before anyone presses the button. The container log has a line for each backup and each failure.

To keep backups somewhere else (another disk, say), set `BACKUP_PATH`. Not inside the media folder or the converted copies, where the app deletes files: Settings shows a warning, and saving is refused. The database copy can be read by the app's user and group (nobody:users on Unraid), and the two key files (`.settings.key`, `.vapid.json`) by the app's user only, because on Unraid every network (SMB) user is in that group. Copy the key files as root (Unraid's terminal or file manager). Keep backups private: anyone with one can read the passwords saved in Settings.

**By hand,** without the app: stop it (so the database isn't copied mid-change) and copy the data folder, hidden files included (the `backups` folder inside it comes along too):

```bash
docker compose down
tar czf vhs-time-backup.tgz -C /mnt/user/appdata/vhs-time data    # the folder that holds your data folder, then its name
docker compose up -d
```

**Restoring** (on a fresh install, or after starting over): stop the app (the Docker tab on Unraid, or `docker compose down`), delete `club.db`, `club.db-wal` and `club.db-shm` from the data folder, copy in `club.db`, `.settings.key` and `.vapid.json` from a backup folder (the key files as root), put your settings back (the template's fields, or your `.env`), and start it. Each backup's `RESTORE.txt` has the same steps. The app fixes file owners and updates the database by itself. If you use `SETTINGS_KEY` in `.env`, keep the same value.

**Starting over.** Stop the stack, delete everything in the data folder (including the hidden `.settings.key` and `.vapid.json`), and start it again. **Move the `backups` folder out first** if you want to keep your backups. Members then turn notifications on again from My settings. With a folder on the host, `docker compose down -v` does *not* wipe it.

**Permissions.** The app runs as `PUID`:`PGID`, by default **99:100**, which is Unraid's nobody:users (the same as Radarr and most Unraid apps). **On other Linux systems, set these to your own user** (`id -u` and `id -g`, usually **1000:1000**; on Synology often 1026:100), so you can manage the files the app creates. On Windows they don't matter.

- **On every start,** it briefly runs as root to give its data, media and converted folders to that user, then switches to that user. No `chmod` is ever needed.
- **New files are group-writable** (`UMASK=002`), so Radarr can manage them too.
- **Don't add a `user:` line** to the compose file.

## Security notes

- **Use HTTPS.** Run it behind a reverse proxy, never exposed directly over plain HTTP. Forward WebSocket traffic too, which group watch and chat need. Then set `TRUST_PROXY=true` (and `REAL_IP_HEADER` where it applies). See [docs/reverse-proxy.md](reverse-proxy.md).
- **Backups hold secrets.** A backup (or a copy of the data folder) includes the key that unlocks the passwords saved in the app. They're saved on the server only, never downloaded through the web. Store copies like a password.
- **Only let in people you trust.** Members can stream any movie the club has picked that's still on disk.
- **Admin pages are checked on the server.** Every admin action and setting is refused for members (the admin screens are only hidden in the browser for tidiness), passwords and API keys saved in Settings are never sent back to the browser, even to admins, and members don't see other members' email addresses.
- **Other websites can't act for your members.** Changes are only accepted from the club's own pages (the browser's Origin header), so set `PUBLIC_URL` to the exact address people use.
- **Cast links are the one way past a sign-in front door.** See [Cast to TV](using-the-club.md#cast-to-tv-solo-only) for how they're limited. Skip the proxy exception if you don't need casting. A TV can't sign in, so the link's secret is in its web address, and your reverse proxy's access logs (and Cloudflare's) record it: anyone who can read those logs could use a link while it's live (8 hours at most, from 2 places at most). Keep those logs private, and use **Revoke all** (Settings > Status) if they ever leak.
- **Keep secrets in `.env` with `chmod 600 .env`.** Passwords saved in the app are stored encrypted.
- **Shortcuts in the media folder stay inside.** A file in the media folder may be a shortcut (symlink), say to a movie in your library. The app follows it, and only accepts it if it leads into the media folder or the movie library (`LIBRARY_PATH`, mounted read-only); a shortcut to anywhere else is treated as if the file weren't there, so it can't be attached, streamed or read as subtitles.
- **ffmpeg isn't handed the secrets.** Video preparation runs ffmpeg without the app's passwords, keys, email addresses or service addresses in its settings, so it can't print them in an error or crash report. That's not a wall: ffmpeg runs as the app's user, so if a booby-trapped movie file ever tricked it into misbehaving, it could still read them from the app. What limits the damage then is the container itself (its own files and network) and `no-new-privileges` (in the Compose file and the Unraid template), so nothing in it can gain more rights. Keep the image updated: ffmpeg's security fixes come with it.
- **No IP addresses are kept or shown.** The app uses visitors' addresses only in the moment (rate limits, and counting a TV link's places with a tag that can't be turned back into an address). It never saves them, logs them or shows them, the Streams page included. Your reverse proxy and Cloudflare keep their own logs.
- **Members' browsers only talk to your server.** Movie posters are fetched by the server (from TMDB or OMDb's image servers only) and kept in the data folder, so the movie databases never see who's browsing. The Inter font is bundled with the app too. The pages are not allowed to load anything from elsewhere; the one exception is Google's Cast script in Chrome and Edge, for the Cast button, and it isn't told your club's address.
- **Less is kept.** Chat from before last round, and saved spots in movies whose files are gone, are deleted. Poster copies nobody has looked at for 30 days are deleted.
- **Nothing is kept as members type.** Text is only sent when they press Send or Save, except movie search, which searches 0.4 seconds after they stop typing; those searches aren't saved or logged.
- **Notifications** are end-to-end encrypted to each device, and the app only sends them to the browser makers' push services.
- **Bandwidth.** Each viewer streams one quality level at a time (about 1.4–6 Mbps), so plan for roughly one stream's bitrate of upload per viewer.
