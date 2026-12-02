# VHS Time

> **V**ote on genres  
> **H**andpick movies  
> **S**tream

A self-hosted movie club, themed like a neighborhood video-rental store. Every two weeks the club votes on a genre, one member picks a movie in it, the server gets the file and prepares it for streaming, and everyone watches in the browser, alone or together in sync, then rates and reviews it. The next round starts by itself.

<p align="center"><img src="screenshots/ready.jpg" alt="A round with its movie ready: watch nights, calendar invites, and watch with the group or solo"></p>
<p align="center"><sub>A round with its movie ready: watch nights, calendar invites, and watch with the group or solo</sub></p>

It runs as one Docker container (Node.js, SQLite, ffmpeg). Sign-in is done by Authentik.

*Screenshots use demo data.*

**Contents**

1. [How the pieces fit together](#how-the-pieces-fit-together)
2. [Run it](#run-it)
3. [Sign-in and members (Authentik)](#sign-in-and-members-authentik)
4. [How a round works](#how-a-round-works)
5. [Getting the movie: Radarr or by hand](#getting-the-movie-radarr-or-by-hand)
6. [Preparing the video (conversion)](#preparing-the-video-conversion)
7. [Watching](#watching)
8. [Notifications: email, phone and Discord](#notifications-email-phone-and-discord)
9. [Admin tools](#admin-tools)
10. [Storage, cleanup, backups and permissions](#storage-cleanup-backups-and-permissions)
11. [Configuration reference](#configuration-reference)
12. [Security notes](#security-notes)

---

## How the pieces fit together

```
 Member's browser ──► Reverse proxy (HTTPS) ──► Authentik (who may get in)
                                │
                                ▼
                         VHS Time container
       ┌───────────────┬───────┴────────┬────────────────┬───────────────┐
     TMDB            Radarr          ffmpeg           SQLite          SMTP / Discord
  (movie search,  (fetches the   (converts files   (members, votes,  (emails and
   posters)        picked movie)  for browsers)     reviews, chat)    channel posts)
```

- **Authentik** decides who can open the club and tells the app who each person is.
- **TMDB** provides movie search, posters, genres and runtimes (a free API key).
- **Radarr** (optional) fetches the picked movie: copied from your library if you have it, otherwise downloaded.
- **ffmpeg** turns whatever file arrives into something every browser can play, in several qualities, using an NVIDIA GPU if there is one.
- **SQLite** keeps everything the club knows in one file in the data folder.
- **Email, phone notifications and Discord** tell people when to vote, when it's their turn, and when the movie is ready.

---

## Run it

```bash
cp .env.example .env        # fill in the Authentik settings and TMDB_API_KEY (see below)
chmod 600 .env              # it holds passwords
docker compose up -d --build
```

Open your `PUBLIC_URL` and sign in. You need:

- **Authentik** set up for the app (next section)
- **A TMDB key**, which is free. Make an account at [themoviedb.org](https://www.themoviedb.org), go to Settings > API, and request a key for personal use. Either the "API Key" or the "API Read Access Token" works. The key stays on your server and is never sent to browsers.
- **A media folder** for the club's movie files (`MEDIA_PATH`). Use a folder meant only for the club, because old movies' files in it are deleted automatically.

**Updating:** `docker compose down`, replace the app files, then `docker compose up -d --build`. The database lives in the data folder, outside the app files, so members and history carry over. New database columns are added automatically on start.

---

## Sign-in and members (Authentik)

### Setting up Authentik

1. In Authentik, go to **Applications > Providers > Create** and choose **OAuth2/OpenID Provider**. Set the client type to **Confidential**. Under **Redirect URIs/Origins**, add exactly `https://your-site/auth/callback` (your `PUBLIC_URL` plus `/auth/callback`, strict matching).
2. Keep the `openid`, `profile` and `email` scopes. `profile` is what carries the user's groups. Any signing key works.
3. Create an **Application** that uses this provider. Control who can open the club with Authentik's usual policy and group bindings on that application.
4. Create a group for admins (for example `movieclub-admins`) and put yourself in it.
5. Put these in `.env`: `PUBLIC_URL`, `OIDC_ISSUER` (the provider page's "OpenID Configuration Issuer", like `https://auth.example.com/application/o/vhs-time/`), `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `OIDC_ADMIN_GROUP`.

**The app container must be able to reach the `OIDC_ISSUER` address.** It swaps the login code with Authentik directly, server to server. If both run on one host and the container can't reach your public hostname, put them on the same Docker network, or use your proxy's hairpin or internal-DNS options.

### How I run it

I run Authentik both in front of the club and inside it:

- **Authentik at the front door, facing the internet.** The club sits behind my reverse proxy (Nginx Proxy Manager) with Authentik's forward auth, so nobody reaches the app at all until Authentik lets them in. Authentik handles everything about accounts:
  - onboarding new members (invitations and enrollment)
  - passwords
  - logging in and out
  - who is allowed in
- **OIDC inside the app.** Past the front door, the app signs people in with the same Authentik over OIDC (the steps above). It takes one click ("Click to continue"), since they're already logged in to Authentik, and it's how the app learns who each person is. The first time someone comes through, the app creates their member record (username, email, admin or not) in its own database. Their votes, picks, reviews and settings are tied to that record.

So Authentik decides *who gets in*, and OIDC lets the app *know who they are* and keep a member list. If you use forward auth too, leave `/cast/` outside it (see [Casting](#cast-to-tv-solo-only)) so TVs can play cast links.

<p align="center"><img src="screenshots/install-first.jpg" alt="On a phone: install to the home screen first" width="300">&nbsp;&nbsp;<img src="screenshots/welcome.jpg" alt="Then: how the club works" width="520"></p>
<p align="center"><sub>A new member's first visit: install to the home screen (phones), then how the club works, then their settings</sub></p>

### Members

- **A member is created at their first sign-in to the app**, at the back of the pick line. Someone who has an Authentik account but has never opened the club isn't a member yet.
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
- **Usernames** come from Authentik's `preferred_username`, so changing it there changes it here.
- **Sessions.** The app keeps its own sign-in for `SESSION_HOURS` (default 12), then quietly re-checks with Authentik. Someone whose Authentik access you remove is out within that window.
- **Removing someone completely:** use **Remove** on the Members page. This deletes their votes, reviews and saved spots. Their chat messages stay, without a name. Also take away their access in Authentik, or they'll come back as a new member the next time they sign in.
- **Signing out** of the club doesn't sign you out of Authentik. Use Authentik for that.

---

<p align="center"><img src="screenshots/members.jpg" alt="Members (admin): the pick order, rotation, reorder, remove and email"></p>
<p align="center"><sub>Members (admin): the pick order, rotation, reorder, remove and email</sub></p>

## How a round works

A round is one movie. Every step runs on its own clock, so the club keeps moving even if nobody touches the admin pages.

1. **Genre vote.** Everyone votes for a genre from the TMDB list (Comedy, Horror, Science Fiction…).
   - **When it closes:** voting closes as soon as everyone *in the pick rotation* has voted, or after **48 hours**, whichever comes first.
   - **Who can vote:** members out of the rotation can vote too, but the club doesn't wait for them.
   - **The result:** most votes wins. A tie is settled at random, and if nobody voted the genre is random.
   - **Admin options:** an admin can close the vote early or run it again, which restarts the clock.

<p align="center"><img src="screenshots/vote.jpg" alt="Step 1: the genre vote, with the time left and who still has to vote"></p>
<p align="center"><sub>Step 1: the genre vote, with the time left and who still has to vote</sub></p>

2. **Pick.** The first member in line (in the rotation, not on a break, and not skipped this round) searches TMDB and picks a movie in the genre.
   - **Time limit:** they have **48 hours**. They're told at once and reminded 24 hours before the deadline.
   - **Skipping:** **Skip my turn**, or running out of time, passes the pick to the next person. The skipper *keeps their place* for next round.
   - **No repeats:** movies the club has already watched can't be picked again.
   - **Who goes next:** the line is the order on the Members page. Picking moves you to the back.

<p align="center"><img src="screenshots/pick.jpg" alt="Step 2: it's your turn to pick, with the line, the deadline and popular movies in the genre" width="900"></p>
<p align="center"><sub>Step 2: it's your turn to pick, with the line, the deadline and popular movies in the genre</sub></p>

3. **Getting the file.** The round waits while the movie is fetched by Radarr or added by an admin, then converted ([next sections](#getting-the-movie-radarr-or-by-hand)). After picking, the picker is told it's usually ready within an hour, and that everyone gets an email when it is.
4. **Watching (2 weeks).** When the movie is ready, everyone is told, with the suggested watch nights.
   - **Watching:** people watch alone or together, whenever they like.
   - **Reviews:** each person gives 1–5 stars and an optional review. Other people's reviews stay hidden until you've rated, so there are no spoilers.
   - **Watch nights:** the **first watch night** is set automatically, alternating Thursday and Friday at 9 PM in the club's time zone, at least 12 hours after the movie is ready. The picker or an admin can add an optional **second night** in the second week. Both nights come with calendar (.ics) invites.
5. **Next round.** **14 days after the pick** (`CLUB_INTERVAL_DAYS`), the round ends with a recap and the next genre vote opens. An admin can finish a round early. A pick still waiting for its file is never ended automatically.

<p align="center"><img src="screenshots/history.jpg" alt="History: past movies with scores and reviews; last round's movie can still be watched"></p>
<p align="center"><sub>History: past movies with scores and reviews; last round's movie can still be watched</sub></p>

**Last round's movie stays watchable** until the current round ends, from Library, History, or a "Missed last round's movie?" card that shows how many days are left. It has its own room and chat, so a group watching it never crosses over with a group watching the current movie.

**Taking a break.** In My settings, anyone can switch on "I'm taking a break", either open-ended or until a date. While on a break they're skipped for picks (keeping their place), get no emails, and nobody waits on their vote. They can still watch and review.

All the time limits can be changed in **Settings > Time limits**. Setting one to 0 means no limit.

---

## Getting the movie: Radarr or by hand

Any movie on TMDB can be picked, so the file has to come from somewhere. There are two ways.

### Automatically with Radarr (optional)

Switch it on in **Settings > Radarr**. When a movie is picked:

1. **Already in your library?** If the movie is in your main library (`LIBRARY_PATH`, mounted read-only), it's **copied** into the club's media folder in any quality, then converted. Your library copy is never touched.
2. **Not there?** The app **adds the movie to Radarr** with the club's own root folder (the VHS Time media folder) and a quality profile made for the club. That profile wants 1080p first, takes 4K if that's all there is, and allows nothing over **16 GB**, so huge Blu-ray rips never download. If the first profile finds nothing, an optional fallback profile is tried.
3. **Downloading.** Radarr and your downloader do the work. The round page shows the progress bar, updated every 15 seconds.
4. **Imported.** When Radarr imports the file into the club folder, the app picks it up and converts it. It can then delete the original once the converted copy is made, and remove the movie from Radarr, so Radarr doesn't keep or re-download it.

<p align="center"><img src="screenshots/radarr-downloading.jpg" alt="Admin view: Radarr found a release and is downloading it"></p>
<p align="center"><sub>Admin view: Radarr found a release and is downloading it</sub></p>

**If something goes wrong**, admins get an email and a Discord alert, and the round page explains what's stuck. Examples:

- Radarr is unreachable.
- The root folder is missing.
- No release was found after a while.
- A release is too big.

A health check runs every 5 minutes. Attaching a file by hand always works, and it stops Radarr for that movie. Radarr can be switched off at any time.

The address and API key can go in `.env` (`RADARR_URL`, `RADARR_API_KEY`) or in the app. Full setup, including how to build the Radarr quality profiles, is in [RADARR.md](RADARR.md).

### By hand

Copy the file into the media folder. Then in the app, choose it from the list on the round page (or in **Library**) and press **Attach & start watching**. A subtitle file with the same name beside it (`Heat.srt` or `Heat.vtt`) is picked up too. If there's no copy to be had, **Change the pick** hands the turn back to the same person. It also stops the old pick's conversion and removes what the app fetched for it, while a file you put in the media folder by hand is left alone.

---

## Preparing the video (conversion)

When a file is attached, the app checks it with ffmpeg and does only as much work as it needs. **Your original file is never changed.** Converted copies live in the data folder (`/data/converted`).

| The file is… | What happens |
|---|---|
| MP4 with H.264 + AAC stereo, WebM | Used as is |
| Right codecs, wrong container (usually MKV) | Repackaged into MP4 in seconds |
| Fine picture, but surround or AC3/DTS/TrueHD/FLAC sound | Only the sound is converted, to stereo AAC (320 kbps). Dialogue stays up front, and loudness is evened out for phones and laptops. An English track is chosen if there is one. |
| HEVC, AV1, 10-bit, HDR, too big or too sharp | Re-encoded to H.264 |

<p align="center"><img src="screenshots/converting.jpg" alt="The file is in and being converted; the watch buttons appear by themselves when it's done"></p>
<p align="center"><sub>The file is in and being converted; the watch buttons appear by themselves when it's done</sub></p>

**Default limits** (in Settings > Video quality):

- **Size:** at most **1080p**. Wide films are fit into a 1920×1080 frame.
- **Bitrate:** at most **6 Mbps**. 6 Mbps looks good at 1080p, 8–10 is excellent, and below about 4 dark scenes get blocky.

These limits keep streams small enough for many viewers at once. Each viewer uses up to the limit, so 10 viewers need about 60 Mbps of upload.

**Quality levels (on by default).** Next to the main 1080p version, each movie is also made in **720p (about 3 Mbps)** and **480p (about 1.4 Mbps)**. All three are cut into matching chunks of about 6 seconds (HLS), so the player can switch between them mid-movie without a hiccup. This makes preparing take roughly 30–60% longer and uses more disk space. Nothing extra runs while people watch. You can turn it off in Settings.

**GPU.** With an NVIDIA card (`FFMPEG_HWACCEL=nvenc`, `runtime: nvidia` in the compose file, the "Nvidia Driver" plugin on Unraid), encoding runs on the GPU.

- **HDR and Dolby Vision** are tone-mapped to normal (SDR) video with libplacebo on the GPU. That needs `graphics` in `NVIDIA_DRIVER_CAPABILITIES`.
- **If the GPU fails,** the app falls back to the CPU (`FFMPEG_CPU_THREADS`).
- **Dolby Vision profile 5** files can only be converted on the GPU. If that fails, they stop with a message rather than producing a purple-and-green copy.
- **To check the GPU:** run `docker exec movieclub ffmpeg -hide_banner -encoders | grep nvenc`, and watch `nvidia-smi` during a conversion.

Embedded text subtitles are extracted automatically. Picture-based Blu-ray subtitles aren't supported. One file is prepared at a time, with a progress bar on the round page. **Library > Prepare again** redoes a file, for example after changing the limits.

---

## Watching

Everyone chooses how to watch on the Watch page, and can switch at any time.

### Solo

Solo gives you your own player that nobody else sees or is affected by. Your spot is saved on the server every 15 seconds, and whenever you pause or close the tab, so you can start on a laptop and finish on a phone.

### Group watch (synced)

- **The shared room.** Everyone who chooses **Watch with the group** joins one room for that movie.
- **Controls.** The server keeps the room's state (playing or paused, and the position). Anyone in the room can play, pause or seek, and the server passes it to everyone else at once. A small note says who did it ("Alex paused", "Sam skipped to 1:02:13").
- **Staying in sync.** Every 5 seconds the server sends the room's position again, and any player that has drifted is nudged back.

- **Joining late** puts you where the group is, without disturbing anyone. Switching to solo leaves the group as it was.
- **Live chat and emoji reactions** are shown beside the player, including in full screen. Chat is kept with the round.

<p align="center"><img src="screenshots/group-watch.jpg" alt="Watching with the group: synced player, cast button, chat and reactions"></p>
<p align="center"><sub>Watching with the group: synced player, cast button, chat and reactions</sub></p>

The sync is about which second of the movie everyone is on. It doesn't depend on quality, so each person can be on a different quality level.

### Quality: Auto, 1080p, 720p, 480p

The gear button in the player chooses the quality.

- **Auto (the default).** Every device starts at 1080p every time. The first chunks act as a speed test: if they arrive too slowly, Auto steps down within seconds. After that it only drops on a hiccup, and only steps back up once the connection has stayed good for a while.

- **Picking a quality yourself** holds until the page is reloaded.
- **On iPhone and iPad**, Safari's own player is used, and the gear menu switches between the levels.

<p align="center"><img src="screenshots/quality-menu.jpg" alt="The quality menu: Auto (starts at 1080p), 1080p, 720p, 480p" width="640"></p>
<p align="center"><sub>The quality menu: Auto (starts at 1080p), 1080p, 720p, 480p</sub></p>

### Cast to TV (solo only)

The **Cast** button sends the movie to a TV:

- **Chromecast / Google TV**, from Chrome or Edge on a computer or Android phone
- **AirPlay** (Apple TV and AirPlay TVs), from Safari on Apple devices

Casting is always solo, and the phone or computer becomes the remote. TVs always get the single 1080p file. iPhones can't cast to Google TV from a website; that's an Apple limitation. The fix is to install the free **AirScreen** app on the Google TV or Fire TV once: it then shows up as an AirPlay TV, and casting is the usual tap. The cast box on iPhone says so, and says it plainly when no AirPlay TV is on the Wi-Fi.

**How it works behind the scenes.** A TV can't sign in through Authentik, so the app can't check who it is. Instead:

1. **You press Cast.** The app makes a **private link** for that one movie, `https://your-site/cast/<long random code>/…`, and hands it to the TV.
2. **The TV plays the link.** The reverse proxy lets `/cast/` through **without Authentik**, and the app checks the code itself.
3. **The link only works for a while.** It plays only that movie and expires after the movie's length plus 3 hours (8 hours at most). Only a scrambled version (a hash) is stored, so the database never contains a working link.
4. **Abuse limits:**
   - A link switches itself off if it's used from more than 2 internet addresses.
   - Each member can have at most 3 live links, and a new one ends the oldest.
   - Admins can revoke every link at once in Settings.
   - A wrong, expired or revoked link just gets "Not found".

**Why this is "insecure-ish":** a cast link works like a ticket, not a login. Anyone who gets hold of a live link can stream that one movie until the link expires or is revoked, with no Authentik check, for example if it's copied from a TV's history or forwarded. They can't reach anything else in the club: no other movies, no member data, no chat. The short expiry, the address limit and the revoke button keep the risk small. It is still a deliberate hole in the front door, so if you don't need casting, don't add the proxy rule and casting simply won't work.

**The Nginx Proxy Manager rule.** Only `/cast/` skips Authentik. In the proxy host's **Advanced** tab, add this next to the Authentik lines, outside the `location /` block:

```nginx
location ^~ /cast/ {
    proxy_pass $forward_scheme://$server:$port;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_buffering off;
}
```

To check it, `curl -I https://your-site/cast/test/master.m3u8` should get a **404** from the app (not a redirect to Authentik), and `curl -I https://your-site/` should still redirect to Authentik. Set `TRUST_PROXY=true` so the app sees the TV's real address. Admins can also use **Test TV links** in Settings.

### Subtitles

Each movie can have one set of subtitles.

**Automatically:** when a movie finishes preparing and has no subtitles, the app looks up English subtitles on OpenSubtitles and adds the closest match, but only a safe one:
- OpenSubtitles recognizes your exact video file (from a fingerprint of the original, taken before it's deleted), or
- the subtitles were made for the same kind of release as your file: Blu-ray, WEB, DVD or TV. Subtitles for the same kind of release nearly always line up; across kinds the timing can drift.

Machine-translated and "foreign parts only" subtitles are never picked. If nothing is close enough, it's skipped, and the Library says so. It uses one OpenSubtitles download per movie and can be switched off in **Settings > Subtitles**.

**By hand, from Library > Subtitles:**
- **Add subtitles** searches OpenSubtitles in the language you choose (English by default), with the closest match first and already selected. Exact file matches come first, then the same release, then popular ones and trusted uploaders. **Upload a file instead** takes an `.srt` or `.vtt` file from your device. Adding replaces the current subtitles.
- **Delete subtitles** removes them, including any that came inside the video file.

Subtitles are saved next to the video as `<video name>.<language>.srt`. You can also put a file there yourself the same way. Subtitles inside the video file are pulled out automatically, but a file next to it wins. Subtitles show as white text with a black outline, with no background box, in the browser player and on Chromecast. iPhone's full-screen player and AirPlay use the device's own caption style.

**Setting up OpenSubtitles (free):**

1. Make an account at opensubtitles.com.
2. Go to **Profile > API consumers > New consumer** and copy the API key.
3. Enter it in **Settings > Subtitles**, with your username and password. The login is optional but recommended, because downloads then count against your account (about 20 a day on a free account). Instead of the Settings page, you can put them in `.env` as `OPENSUBTITLES_API_KEY`, `OPENSUBTITLES_USERNAME` and `OPENSUBTITLES_PASSWORD`.

### On your phone

The site can be added to the home screen and opens full screen like an app.

- **Android / Chrome:** use the **Install app** button.
- **iPhone:** in Safari, tap Share, then Add to Home Screen.

It needs HTTPS.

---

## Notifications: email, phone and Discord

### Email (SMTP)

The app sends email through any SMTP server (Gmail, Fastmail, your own…). There are two places to put the login:

- **In `.env` (recommended):** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_NAME`. The Settings page then shows them read-only, so nobody can see or change them from the app.
- **In Settings > Email:** leave `SMTP_HOST` empty in `.env`. The password is then stored encrypted in the data folder, with a key in `data/.settings.key` (or your own `SETTINGS_KEY`).

For Gmail, turn on 2-Step Verification and create an **app password** (Google Account > Security > App passwords). Use your full address as the username. **Save and send test** checks it.

**What gets emailed.** Members get these only if they turned on email reminders, and never while on a break:

| Who | When |
|---|---|
| Members | Genre voting opens |
| The picker | It's their turn, and again 24 hours before their pick time runs out |
| Members | The movie is ready, with the watch night(s) and calendar invites attached |
| Admins | A movie was picked (load it, or Radarr is getting it) |
| Admins | Radarr needs attention |

There's no email for the second watch night or the last hours of voting. Those only show in the app and on Discord.

**Choosing which events email or notify.** In **Settings > Notifications**, each event above has its own **Email** and **Push** switch, so you can, say, keep "voting opens" as a notification only, or stop admin emails about picks. Changes apply from the next event. Members' own choices still count on top, and **Email members**, **Notify members** and test messages always send.

**Emailing members yourself.** On the Members page, **✉ Email members** sends your own message to any of these:

- members with reminders on
- everyone with an address
- members you choose

Everyone gets their own copy, replies come to you, and it's limited to 10 sends an hour.

### Phone and browser notifications (push)

Members can get notifications on their phone or computer, like any app's, even with the browser closed. There's nothing to set up on the server: no account, no `.env` setting.

**For members, it's on by default:**

- **Android, and Chrome, Edge or Firefox on a computer:** "Notify me on this device" is ticked on the welcome card. When they save, the browser asks **Allow?**, and that's it.
- **iPhone and iPad (iOS 16.4 or newer):** Apple only allows notifications for sites added to the Home Screen. In a Safari tab, the welcome card shows the steps (Share → **Add to Home Screen**). The first time they open VHS Time from the new icon, it offers once to turn them on.
- **Members who joined before notifications existed** are offered them once on each device.
- **Turning them off, or sending a test,** is in **My settings** under *Notifications on this device*. Each device is separate, so someone can have them on their phone but not their laptop.

**What they're told** (nobody on a break gets any):

| Who | When |
|---|---|
| Members | Genre voting opens |
| The picker | It's their turn, 24 hours before their pick time runs out, and if their turn was skipped |
| Members | The movie is ready, with the watch night |
| Admins | A movie was picked, and when Radarr needs attention |

Tapping a notification opens the club. Notifications are separate from email, so each member can have either, both or neither.

**Sending your own.** On the Members page, **🔔 Notify members** works like Email members. You can send to everyone with notifications on, or to members you choose. Give it a title (up to 80 characters) and a short message (up to 300); your name is added at the end. It's limited to 10 sends an hour.

**How it works (standard Web Push):**

1. **Keys.** On first start, the app makes its own key pair and keeps it in the data folder (`.vapid.json`, readable only by the app).
2. **Signing up.** When a member allows notifications, their browser gives the app an address at its own push service (Google, Apple, Mozilla or Microsoft).
3. **Sending.** To notify them, the app encrypts the message so only that device can read it, signs it with its key, and hands it to that service, which delivers it. The services can't read the messages.
4. **Cleanup.** Devices that were uninstalled or turned off are forgotten automatically. The app only ever sends to those four services.

Notifications go out from your server, and nothing new comes in, so your proxy and Authentik setup don't change.

### Discord (optional)

The app can post club updates to a channel through a webhook. Voting and picking still happen in the app; Discord is where people hear about it.

1. In Discord, go to **Server Settings > Integrations > Webhooks > New Webhook**, choose a channel, and **Copy Webhook URL**.
2. Put it in `.env` as `DISCORD_WEBHOOK_URL`, or paste it in **Settings > Discord**. Posting is on as soon as a webhook is set.
3. Optional: set an invite link (`DISCORD_INVITE`, set to never expire). Members then see **Join the club on Discord** in the welcome card and My settings.

Posts can cover any of these, and you choose which:

- voting opens
- whose turn it is
- the pick (with its poster)
- the movie being ready
- the second watch night
- a recap with the average score when the round ends

Nobody is pinged by default, but you can turn on `@here` for "voting is open" and "the movie is ready". The webhook is stored encrypted and never shown again. If Discord is down, the club carries on.

---

## Admin tools

- **Members:**
  - shows the pick order, with ↑/↓ to reorder it
  - in or out of the rotation
  - who's on a break
  - **Remove** (with a confirmation)
  - **🔔 Notify members** and **✉ Email members**

  The first person in the rotation who isn't on a break picks next. The order itself never changes when someone joins or leaves the rotation, so to let someone else go first, move them up.

- **Library:** every movie the club has picked. Members can watch what's still on disk. Admins can also attach or swap files and **Prepare again**.
- **Streams:** who's watching right now and how much bandwidth it takes, refreshed every few seconds:
  - the live total and number of streams (including TVs)
  - a 30-minute chart
  - each stream's member, device, movie, quality and rate

  It counts the bytes the server actually sends, so it matches your upload. It starts fresh when the app restarts.

<p align="center"><img src="screenshots/streams.jpg" alt="Streams (admin): live bandwidth, a 30-minute chart and every stream"></p>
<p align="center"><sub>Streams (admin): live bandwidth, a 30-minute chart and every stream</sub></p>

- **Settings:**
  - a status card: disk space, conversions and the GPU, email, the last cleanup, the TMDB key, and Radarr's health
  - time limits
  - which events send emails and notifications
  - video quality
  - email
  - Discord
  - Radarr
  - cast links

- **Round controls** on the current round page: close voting early, run the vote again, change whose turn it is, and finish the round early.

<p align="center"><img src="screenshots/settings.jpg" alt="Settings (admin): the status card at the top"></p>
<p align="center"><sub>Settings (admin): the status card at the top</sub></p>

---

## Storage, cleanup, backups and permissions

**Folders:**

| In the container | On the host | What's in it |
|---|---|---|
| `/data` | `DATA_PATH` | the database (`club.db` plus `-wal`/`-shm`), the settings key, converted copies (`converted/`) |
| `/media` | `MEDIA_PATH` | the club's movie files (writable) |
| `/library` | `LIBRARY_PATH` | your main movie library, **read-only**, only for Radarr copies |

**Automatic cleanup.** To save space, the app deletes older movies' files:

- the original in the media folder
- subtitle files beside it
- the converted copies

It keeps the current round's movie and the previous round's (`KEEP_ROUNDS=2`). The movie stays in History with its reviews. Cleanup runs when a round ends, when a new movie is ready, every six hours, and at start. It only ever deletes files that were attached to a club movie, and only inside the media and data folders. Set `AUTO_CLEANUP=false` to turn it off.

**Backups.** Everything the club knows is in the data folder. Stop the stack and copy it:

```bash
docker compose down && tar czf club-data.tgz -C /mnt/user/appdata/vhs1 data && docker compose up -d
```

**Starting over.** Stop the stack, delete everything in the data folder (including the hidden `.settings.key` and `.vapid.json`), and start it again. Members then turn notifications on again from My settings. With a folder on the host, `docker compose down -v` does *not* wipe it.

**Permissions.** The app runs as **99:100** (Unraid's nobody:users, `PUID`/`PGID`), the same as Radarr and most Unraid apps.

- **On every start,** it briefly runs as root to give its data, media and converted folders to that user, then switches to that user. No `chmod` is ever needed.
- **New files are group-writable** (`UMASK=002`), so Radarr can manage them too.
- **Don't add a `user:` line** to the compose file.

---

## Configuration reference

Set these in `.env` (see `.env.example`). Many of the app's settings can also be changed in the Settings page.

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | *(required)* | The address people open, e.g. `https://movies.example.com` |
| `OIDC_ISSUER` | *(required)* | Authentik "OpenID Configuration Issuer" for this application |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | *(required)* | From the Authentik provider |
| `OIDC_ADMIN_GROUP` | *(required)* | Authentik group whose members are admins |
| `OIDC_PROVIDER_NAME` | `Authentik` | Name shown on the sign-in button |
| `SESSION_HOURS` | `12` | Hours before the app re-checks with Authentik |
| `TMDB_API_KEY` | *(required)* | TMDB API key or read-access token |
| `CLUB_NAME` | `VHS Time` | Name shown in the app, emails and posts |
| `CLUB_INTERVAL_DAYS` | `14` | Days a round lasts after the pick |
| `CLUB_TIMEZONE` | `America/New_York` | Time zone for watch nights |
| `WATCH_NIGHT_HOUR` | `21` | Hour of the suggested watch night (9 PM) |
| `PORT` | `4545` | Host port |
| `DATA_PATH` | `./data` | Host folder for the database, settings and converted copies |
| `MEDIA_PATH` | `./media` | Host folder for the club's movie files |
| `LIBRARY_PATH` | *(required by the compose file)* | Your main movie library, read-only (or comment out the `/library` line) |
| `PUID`, `PGID`, `UMASK` | `99`, `100`, `002` | User, group and file mode the app runs with |
| `TRUST_PROXY` | `false` | `true` behind a reverse proxy (trusts one hop), or the number of proxy hops. Behind Cloudflare, the visitor's real address comes from Cloudflare's header. Settings > Status > **Visitor addresses** shows whether it's working |
| `COOKIE_SECURE` | *(auto)* | On automatically when `PUBLIC_URL` is https |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_FROM_NAME`, `SMTP_SECURE` | *(empty)* | Email login; if set, the app's email settings are read-only |
| `SETTINGS_KEY` | *(random file)* | Your own key for encrypting saved passwords |
| `DISCORD_WEBHOOK_URL`, `DISCORD_INVITE` | *(empty)* | Discord channel webhook and invite link |
| `RADARR_URL`, `RADARR_API_KEY` | *(empty)* | Radarr address and API key (or set them in the app) |
| `OPENSUBTITLES_API_KEY`, `OPENSUBTITLES_USERNAME`, `OPENSUBTITLES_PASSWORD` | *(empty)* | OpenSubtitles login for finding subtitles (or set it in the app, Settings > Subtitles) |
| `FFMPEG_HWACCEL` | `nvenc` | `nvenc` for an NVIDIA GPU, `none` for CPU only |
| `FFMPEG_MAX_HEIGHT` | `1080` | Starting size limit for converted video |
| `FFMPEG_CPU_THREADS` | `6` | CPU threads a conversion may use |
| `AUTO_CLEANUP`, `KEEP_ROUNDS` | `true`, `2` | Delete older movies' files, keeping this many rounds |

**Pinned package versions (recommended).** `package.json` allows newer versions of the outside packages (Express, Socket.IO, SQLite…), so without a lock file each rebuild installs the newest ones allowed that day. A `package-lock.json` pins the exact version of every package, so every build is identical. To create it, run this once in the app folder (it uses a throwaway Node container and installs nothing on the server), then rebuild:

```bash
docker run --rm -v "$PWD":/app -w /app node:22 npm install --package-lock-only --no-audit --no-fund
```

The Dockerfile uses the lock file automatically when it's there. Every few months, refresh it to pick up fixes (the same command with `npm update --package-lock-only`), rebuild, and check the app.

**Without Docker:** run `npm install`, then `node server.js` with the variables set (Node 20+, plus ffmpeg on the PATH).

---

## Security notes

- **Use HTTPS.** Run it behind a reverse proxy or a tunnel, never exposed directly over plain HTTP. Forward WebSocket traffic too, which group watch and chat need. Caddy and Traefik do this automatically; for nginx, add the `Upgrade`/`Connection` headers. Then set `TRUST_PROXY=true`.
- **Only let in people you trust.** Members can stream any movie the club has on disk.
- **Cast links are the one way in without Authentik.** See [Cast to TV](#cast-to-tv-solo-only) for how they're limited. Skip the proxy rule if you don't need casting.
- **Keep secrets in `.env` with `chmod 600 .env`.** Passwords saved in the app are stored encrypted.
- **Notifications** are end-to-end encrypted to each device, and the app only sends them to the browser makers' push services.
- **Bandwidth.** Each viewer streams one quality level at a time (about 1.4–6 Mbps), so plan for roughly one stream's bitrate of upload per viewer.

Movie data and images come from [TMDB](https://www.themoviedb.org). This product uses the TMDB API but is not endorsed or certified by TMDB.
