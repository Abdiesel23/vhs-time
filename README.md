# VHS Time

> **V**ote on genres  
> **H**andpick movies  
> **S**tream

A self-hosted movie club, themed like a video-rental store. Every two weeks the club votes on a genre, one member picks a movie in it, the server gets the file and prepares it for streaming, and everyone watches in the browser, alone or together in sync, then rates and reviews it. The next round starts by itself.

## The structure of the club

1. Users vote on genres for a movie
2. A user is selected to pick a movie from that genre (they take turns)
3. The movie is loaded onto the server (either manually by admin or via Radarr integration)
4. The movie is then converted to suitable format and quality for streaming to all users (quality can be adjusted by admin)
5. The movie is then available to watch in a synced watch group and chat OR solo; afterwards they rate and review.
6. The cycle starts again 2 weeks after the movie is picked; the previous cycle movie is available to still watch but is eventually cleaned up after the next cycle ends.

This app was designed to be a public internet facing app with a https domain you own so that sign up is easily accessible. Made to be secure and easy to use. As such I've built this around the requirement of using a proper auth provider outside of the app (e.g Authentik) as I didn't want to be responsible for any vulnerabilities with auth.
Future updates may have options to run without auth or with simple setups like Tailscale etc. (although Tailscale currently breaks TV casting unless the TV runs in the Tailscale network too). Cloudflare Tunnel will not work for the app itself because they restrict bandwidth and prohibit video streaming; your sign-in provider (e.g. Authentik) can run behind a Cloudflare Tunnel, just not VHS Time.

For my setup I use Authentik + Nginx Proxy Manager but I have notes in this readme about using other setups.
This app also performs best with a GPU or an Intel Quick Sync CPU for transcoding.

<p align="center"><img src="screenshots/ready.jpg" alt="A round with its movie ready: watch nights, calendar invites, and watch with the group or solo"></p>
<p align="center"><sub>A round with its movie ready: watch nights, calendar invites, and watch with the group or solo</sub></p>

It runs as one Docker container (Node.js, SQLite, ffmpeg) on Unraid, Linux, a NAS or Windows. Sign-in goes through Authentik, Authelia, Pocket ID or another OpenID Connect provider. Should technically run with Node.js without Docker as well but I haven't tested that yet.

*Screenshots use demo data.*

**Contents**

1. [How the pieces fit together](#how-the-pieces-fit-together)
2. [Quick start](#quick-start) and [setup guides](#setup-guides)
3. [Sign-in and members](#sign-in-and-members)
4. [How a round works](#how-a-round-works)
5. [Getting the movie: Radarr or by hand](#getting-the-movie-radarr-or-by-hand)
6. [Preparing the video (conversion)](#preparing-the-video-conversion)
7. [Watching](#watching)
8. [Notifications: email, phone and Discord](#notifications-email-phone-and-discord)
9. [Admin tools](#admin-tools)
10. [Storage, cleanup, backups and permissions](#storage-cleanup-backups-and-permissions)
11. [Configuration reference](#configuration-reference)
12. [Security notes](#security-notes)
13. [How the code is organized](#how-the-code-is-organized)

What changed in each version: [CHANGELOG.md](CHANGELOG.md).

---

## How the pieces fit together

```
 Member's browser ──► Reverse proxy (HTTPS) ──► Authentik (who may get in)
                                │
                                ▼
                         VHS Time container
       ┌───────────────┬───────┴────────┬────────────────┬───────────────┐
  TMDB / OMDb        Radarr          ffmpeg           SQLite          SMTP / Discord
  (movie search,  (fetches the   (converts files   (members, votes,  (emails and
   posters)        picked movie)  for browsers)     reviews, chat)    channel posts)
```

- **Authentik** (or another OIDC provider, such as Authelia or Pocket ID) decides who can open the club and tells the app who each person is.
- **TMDB** (or **OMDb**) provides movie search, posters, genres and runtimes (a free API key).
- **Radarr** (optional) fetches the picked movie: copied from your library if you have it, otherwise downloaded.
- **ffmpeg** turns whatever file arrives into something every browser can play, in several qualities, using an NVIDIA, Intel or AMD GPU if there is one.
- **SQLite** keeps everything the club knows in one file in the data folder.
- **Email, phone notifications and Discord** tell people when to vote, when it's their turn, and when the movie is ready.

---

## Quick start

You need Docker (with Compose), a domain with HTTPS in front of the app, and an OIDC provider such as Authentik, Authelia or Pocket ID for sign-in.

```bash
git clone https://github.com/<you>/vhs-time.git && cd vhs-time   # or unzip a release
cp .env.example .env && chmod 600 .env                           # it will hold passwords
```

Fill in `.env`. Only these are required:

```
PUBLIC_URL=https://movies.example.com        # the address members open
OIDC_ISSUER=https://auth.example.com/application/o/vhs-time/
OIDC_CLIENT_ID=…
OIDC_CLIENT_SECRET=…
OIDC_ADMIN_GROUP=vhstime-admins               # members of this group are admins
```

Also set `PUID`/`PGID` to your own user on ordinary Linux (`id -u`, `id -g`, usually `1000`; the defaults `99`/`100` are Unraid's), `CLUB_TIMEZONE`, and `MEDIA_PATH` (a folder only for the club: old movies in it are deleted automatically). Then:

```bash
docker compose up -d --build
```

Open your `PUBLIC_URL`, sign in, and go to **Settings**:

1. **Movie info:** add a free TMDB key (recommended), or an OMDb key, or switch on Radarr. Members can't search for movies until one is set up. Details in [Movie search](#movie-search-tmdb-omdb-or-radarr).
2. **Email** and **Radarr**, if you want them.

Everything else is optional and has a sensible default: a graphics card, your existing movie library (`LIBRARY_PATH`), Radarr, email, Discord, subtitles.

### Setup guides

| | |
|---|---|
| [docs/unraid.md](docs/unraid.md) | Unraid with Compose Manager |
| [docs/linux.md](docs/linux.md) | Linux, a VPS, Raspberry Pi, Synology and other NAS boxes |
| [docs/windows.md](docs/windows.md) | Windows with Docker Desktop (or without Docker) |
| [docs/reverse-proxy.md](docs/reverse-proxy.md) | HTTPS with Caddy, Nginx Proxy Manager or Traefik; visitor addresses; turning proxy buffering off |
| [docs/authentication.md](docs/authentication.md) | Authentik, Authelia, Pocket ID and other OIDC providers; forward auth with NPM, Traefik or Cloudflare Access |
| [docs/gpu.md](docs/gpu.md) | NVIDIA, Intel Quick Sync and AMD graphics for faster conversions |
| [RADARR.md](RADARR.md) | Fetching picked movies automatically with Radarr |

### Movie search: TMDB, OMDb or Radarr

Set up in **Settings > Movie info** (keys can also go in `.env`). Keys stay on your server and are never sent to browsers. On **Automatic**, the first one that's set up is used, in this order:

- **TMDB (recommended):** make an account at [themoviedb.org](https://www.themoviedb.org), go to Settings > API, and request a key for personal use. Either the "API Key" or the "API Read Access Token" works (`TMDB_API_KEY`). Members can search by title and browse popular movies in the round's genre.
- **OMDb:** get a free key at [omdbapi.com](https://www.omdbapi.com/apikey.aspx) and click the link in their email to switch it on (`OMDB_API_KEY`). Search is by title only, and a free key allows 1,000 lookups a day.
- **Radarr:** no key. If Radarr is switched on, its own movie search can be used. It's TMDB's data, but search is by title only (no browsing the genre), results come as one list, and search stops whenever Radarr is down.

You can also pick one yourself under **Use**. The card shows which source is in use and whether it's **working** (checked when you open Settings and on **Save and test**). If the source in use stops working (can't be reached, key refused, busy), the next one that's set up answers searches instead. Admins see a **Fallback in effect** note in Settings, on the status card and above their search results, and it clears by itself once the first source works again. Movies picked through any source keep working if you switch later.

### Updating

1. **Download a backup** (Settings > Backup), just in case.
2. `docker compose down`
3. Replace the app files with the new release (or `git pull`). Keep `.env`, `data`, `media` and `docker-compose.override.yml`. When copying files by hand, delete the old app files first, so files a release moved or removed don't stay behind.
4. `docker compose up -d --build`

Everything about your own setup belongs in `.env` (and `docker-compose.override.yml`), so you never edit `docker-compose.yml`. New database columns are added automatically on start. Read [CHANGELOG.md](CHANGELOG.md) for anything a new version asks you to change.

---

## Sign-in and members

### Setting up sign-in

Members sign in through an OIDC provider; the app has no passwords of its own and keeps its member list from what the provider sends. In every case, `.env` needs `PUBLIC_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `OIDC_ADMIN_GROUP`, the provider's redirect (callback) URL is `https://your-site/auth/callback`, and admins are the members of the `OIDC_ADMIN_GROUP` group.

| Provider | Good for | Step-by-step guide |
|---|---|---|
| **Authentik** | Full-featured: enrollment, invitations, forward auth | [Authentik](docs/authentication.md#oidc-sign-in-with-authentik) |
| **Authelia** | Lightweight, configured in a YAML file; often already in front of other apps | [Authelia](docs/authentication.md#oidc-sign-in-with-authelia) |
| **Pocket ID** | The simplest: one small container, passkeys only, set up in its web page | [Pocket ID](docs/authentication.md#oidc-sign-in-with-pocket-id) |
| Others (Keycloak, Zitadel, ...) | Anything that sends a `groups` claim | [Other providers](docs/authentication.md#other-oidc-providers) |

In short, per provider:

- **Authentik:** an OAuth2/OpenID **Confidential** provider with the `openid`, `profile` and `email` scopes, and an application for it. `OIDC_ISSUER` is the provider's "OpenID Configuration Issuer".
- **Authelia:** a client with the `groups` scope and **`token_endpoint_auth_method: 'client_secret_post'`** (Authelia's default is refused). `OIDC_ISSUER` is Authelia's address.
- **Pocket ID:** an OIDC client (not public) with the callback URL, and groups under **User Groups**. **Allowed User Groups** on the client limits who can join. `OIDC_ISSUER` is Pocket ID's `APP_URL`.

The app asks for the `groups` scope by itself when the provider offers it. Putting a sign-in "front door" (forward auth) in front of the app with NPM, Traefik or Cloudflare is in the same guide.

### How I run it

I run Authentik both in front of the club and inside it:

- **Authentik at the front door, facing the internet.** The club sits behind my reverse proxy (Nginx Proxy Manager) with Authentik's forward auth, so nobody reaches the app at all until Authentik lets them in. Authentik handles everything about accounts:
  - onboarding new members (invitations and enrollment)
  - passwords (I use MFA only for logging in so I don't store passwords or make users have to remember one)
  - logging in and out
  - who is allowed in
- **OIDC inside the app.** Past the front door, the app signs people in with the same Authentik over OIDC (the steps above). It takes one click ("Click to continue"), since they're already logged in to Authentik, and it's how the app learns who each person is. The first time someone comes through, the app creates their member record (username, email, admin or not) in its own database. Their votes, picks, reviews and settings are tied to that record.

So Authentik decides *who gets in*, and OIDC lets the app *know who they are* and keep a member list. If you use forward auth too, leave `/cast/` outside it (see [Casting](#cast-to-tv-solo-only)) so TVs can play cast links.

The env settings I adjust:

```
CONTAINER_NAME=…           # my own container name
PORT=…                     # the port Nginx Proxy Manager forwards to
CLUB_TIMEZONE=America/New_York
DOCKER_RUNTIME=nvidia      # NVIDIA card (Unraid "Nvidia Driver" plugin)
FFMPEG_HWACCEL=nvenc
DATA_PATH=…  MEDIA_PATH=…  LIBRARY_PATH=…
OIDC_ADMIN_GROUP=…         # my Authentik admin group
TRUST_PROXY=true           # behind NPM…
REAL_IP_HEADER=x-real-ip   # …and Cloudflare's orange cloud (NPM checks Cloudflare's header and fills this in)
```

The NPM side (forward auth, the `/cast/` exception, `proxy_buffering off`) is the [NPM with Authentik](docs/reverse-proxy.md#npm-with-authentik-in-front-forward-auth) example.

<p align="center"><img src="screenshots/install-first.jpg" alt="On a phone: install to the home screen first" width="300">&nbsp;&nbsp;<img src="screenshots/welcome.jpg" alt="Then: how the club works" width="520"></p>
<p align="center"><sub>A new member's first visit: install to the home screen (phones), then how the club works, then their settings</sub></p>

### Members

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
- **Removing someone completely:** use **Remove** on the Members page. This deletes their votes, reviews, saved spots, devices and viewing history. Their chat messages stay, without a name. Also take away their access in your sign-in provider, or they'll come back as a new member the next time they sign in.
- **Leaving.** Members can leave by themselves: **My settings > Leave the club**, confirmed by typing "leave". It does the same as Remove. With `LEAVE_URL` set, they're then taken to your sign-in provider to delete their account there too (see [Letting members leave](#letting-members-leave)). Admins don't get the button; they leave by being taken out of the admin group.
- **Signing out** of the club doesn't sign you out of the sign-in provider. Use the provider for that.

<p align="center"><img src="screenshots/members.jpg" alt="Members (admin): the pick order, rotation, reorder, remove and email"></p>
<p align="center"><sub>Members (admin): the pick order, rotation, reorder, remove and email</sub></p>

---

## Authentik

Everything Authentik-specific in one place. The step-by-step OIDC setup is in [docs/authentication.md](docs/authentication.md#oidc-sign-in-with-authentik), and the front door (forward auth with NPM, Traefik or Cloudflare) in [docs/reverse-proxy.md](docs/reverse-proxy.md).

### Who can get in

- **Who can open the club** is decided in Authentik, not in the app: bind a group (for example `vhstime`) to the VHS Time **Application** (**Applications > Applications > VHS Time > Policy / Group / User Bindings**). Anyone not in it is stopped by Authentik before the app sees them.
- **Admins** are the members of `OIDC_ADMIN_GROUP` (for example `vhstime-admins`), checked at every sign-in. Put admins in both groups.
- **New members** join however your Authentik enrolls people: an invitation link, an enrollment flow, or accounts you create. Whatever the flow, end it by adding them to the club group. They become a club member the first time they open the club.
- **Usernames** in the club are Authentik usernames, so ask for real names at enrollment if you want them on the pick line.

### Removing someone

Use **Remove** on the Members page, then in Authentik either delete the user or take them out of the club group. If you only do the first, they'll come back as a new member the next time they sign in.

### Letting members leave

Members can leave from **My settings > Leave the club**. The app removes them straight away (the same as **Remove**). With `LEAVE_URL` set, it then sends them to an Authentik flow that deletes their Authentik account, so if they want to come back later, your normal sign-up (for example your invitation link) works again instead of saying the account already exists.

Authentik does the deleting itself: the app never holds an Authentik admin token. Setting it up takes a few minutes:

1. **Create the flow:** **Flows and Stages > Flows > Create**.
   - **Name / Title:** `Leave VHS Time`. **Slug:** `vhs-time-leave`.
   - **Designation:** *Unenrollment*.
   - **Authentication:** *Require authentication*, so only someone signed in can use it, and only on their own account.
2. **Bind its stages,** in this order (on the flow's **Stage Bindings** tab):
   1. **A confirmation:** a **Prompt** stage with one required **Checkbox** field, like "Yes, delete my account". Authentik's delete stage doesn't ask first, so this step matters.
   2. **Prove it's them:** the same verification your login uses (for example your **Email** code stage or **Authenticator Validation** stage), so someone on a borrowed, still signed-in phone can't do it.
   3. **A User Delete stage** (create one; it has no settings). It deletes their account and signs them out of Authentik.
3. **In `.env`:** `LEAVE_URL=https://auth.example.com/if/flow/vhs-time-leave/` (your Authentik address with the flow's slug), then Compose Down / Compose Up.
4. **Optional:** set it as the brand's **Unenrollment flow** (**System > Brands**), so members can also delete their account from Authentik's own user settings.

What members see: in My settings, the Leave section says their Authentik account will be deleted too. They type "leave", the club removes them, and Authentik asks them to confirm and verify. If they close Authentik's page instead, they've still left the club, and their Authentik account stays. They can sign in again to rejoin, or you can delete the account yourself.

**Only use this if Authentik accounts are just for the club.** Deleting an Authentik account removes it everywhere, including any other apps behind the same Authentik. If your members use Authentik for other things, leave `LEAVE_URL` empty: leaving then only removes them from the club, and you take them out of the club group in Authentik.

These steps follow Authentik's documentation for unenrollment flows and the User Delete stage. Check the flow once with a test account before telling members about it.

### Other Authentik notes

- **Signing out of the club** doesn't sign anyone out of Authentik, and sessions re-check with Authentik every `SESSION_HOURS` (default 12). Removing someone in Authentik locks them out within that time.
- **Admin changes** (adding or removing someone from `OIDC_ADMIN_GROUP`) take effect at their next sign-in.
- **Two-factor sign-in, email codes, invitations and brute-force protection** are all set up in Authentik; the app doesn't need to know.

---

## How a round works

A round is one movie. Every step runs on its own clock, so the club keeps moving even if nobody touches the admin pages.

1. **Genre vote.** Everyone votes for a genre from a fixed list (Comedy, Horror, Science Fiction…).
   - **When it closes:** voting closes as soon as everyone *in the pick rotation* has voted, or after **48 hours**, whichever comes first.
   - **Who can vote:** members out of the rotation can vote too, but the club doesn't wait for them.
   - **The result:** most votes wins. A tie is settled at random, and if nobody voted the genre is random.
   - **Admin options:** an admin can close the vote early or run it again, which restarts the clock.

<p align="center"><img src="screenshots/vote.jpg" alt="Step 1: the genre vote, with the time left and who still has to vote"></p>
<p align="center"><sub>Step 1: the genre vote, with the time left and who still has to vote</sub></p>

2. **Pick.** The first member in line (in the rotation, not on a break, and not skipped this round) searches for a movie in the genre (TMDB, OMDb or Radarr) and picks one.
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

**Taking a break.** In My settings, anyone can switch on "I'm taking a break", either open-ended or until a date. While on a break they're skipped for picks (keeping their place), get no emails or notifications, and nobody waits on their vote. They can still watch and review.

All the time limits can be changed in **Settings > Time limits**. Setting one to 0 means no limit.

---

## Getting the movie: Radarr or by hand

Any movie can be picked, so the file has to come from somewhere. There are two ways.

### Automatically with Radarr (optional)

Switch it on in **Settings > Radarr**. When a movie is picked:

1. **Already in your library?** If the movie is in your main library (`LIBRARY_PATH`, mounted read-only), it's **copied** into the club's media folder in any quality, then converted. Your library copy is never touched. When picking, movies Radarr already has a file for get a small **In library · ready sooner** tag in the search results.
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

**GPU.** Out of the box, videos are converted on the CPU. An **NVIDIA**, **Intel (Quick Sync)** or **AMD** graphics card makes it several times faster: see [docs/gpu.md](docs/gpu.md). If the GPU fails on a file, that file is converted on the CPU instead. HDR and Dolby Vision are tone-mapped to normal video (on the card with NVIDIA, on the CPU otherwise).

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
- **Live chat and emoji reactions** are shown beside the player, including in full screen. Chat stays with the round: the current round's and last round's rooms keep theirs, and older chat is deleted.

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

**How it works behind the scenes.** A TV can't sign in, so the app can't check who it is. Instead:

1. **You press Cast.** The app makes a **private link** for that one movie, `https://your-site/cast/<long random code>/…`, and hands it to the TV.
2. **The TV plays the link.** The reverse proxy lets `/cast/` through **without the sign-in check**, and the app checks the code itself.
3. **The link only works for a while.** It plays only that movie and expires after the movie's length plus 3 hours (8 hours at most). Only a scrambled version (a hash) is stored, so the database never contains a working link.
4. **Abuse limits:**
   - A link switches itself off if it's used from more than 2 internet addresses (counted in memory, without keeping the addresses).
   - Each member can have at most 3 live links, and a new one ends the oldest.
   - Admins can revoke every link at once in Settings.
   - A wrong, expired or revoked link just gets "Not found".

**Why this is "insecure-ish":** a cast link works like a ticket, not a login. Anyone who gets hold of a live link can stream that one movie until the link expires or is revoked, with no Authentik check, for example if it's copied from a TV's history or forwarded. They can't reach anything else in the club: no other movies, no member data, no chat. The short expiry, the address limit and the revoke button keep the risk small. It is still a deliberate hole in the front door, so if you don't need casting, don't add the proxy rule and casting simply won't work.

**The proxy rule.** With a sign-in front door (forward auth), only `/cast/` may skip it. Ready-made rules for Nginx Proxy Manager, Traefik and Cloudflare Access are in [docs/reverse-proxy.md](docs/reverse-proxy.md#cast-links-and-forward-auth). To check it, `curl -I https://your-site/cast/test/master.m3u8` should get a **404** from the app (not a redirect to the sign-in page), or use **Test TV links** in Settings. Without a front door, nothing extra is needed.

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

**Sending your own.** On the Members page, **🔔 Notify members** works like Email members. You can send to everyone with notifications on, or to members you choose (members on a break are left out). Give it a title (up to 80 characters) and a short message (up to 300); your name is added at the end. It's limited to 10 sends an hour.

**How it works (standard Web Push):**

1. **Keys.** On first start, the app makes its own key pair and keeps it in the data folder (`.vapid.json`, readable only by the app).
2. **Signing up.** When a member allows notifications, their browser gives the app an address at its own push service (Google, Apple, Mozilla or Microsoft).
3. **Sending.** To notify them, the app encrypts the message so only that device can read it, signs it with its key, and hands it to that service, which delivers it. The services can't read the messages.
4. **Cleanup.** Devices that were uninstalled or turned off are forgotten automatically. The app only ever sends to those four services.

Notifications go out from your server, and nothing new comes in, so your proxy and sign-in setup don't change.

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
- **Streams:** how much the club streams, refreshed every few seconds:
  - live bandwidth, streams (including TVs) and who has the Watch page open
  - **data sent per day for the last 30 days**, with the total and the busiest minute (tap or hover a day for its details)
  - **this round:** who has streamed the current movie, on which device, for how long and how much, who's watching right now, and who hasn't streamed it yet
  - the last 30 minutes as a live chart

  It counts the bytes the server actually sends, so it matches your upload. The 30 days and this round are saved once a minute, so they survive restarts; days older than 30 and earlier rounds are cleared out by the hourly clean-up. Viewers' addresses are never saved. Like everything in the database, this history is in backups.

<p align="center"><img src="screenshots/streams.jpg" alt="Streams (admin): live bandwidth, data per day for 30 days, and who has streamed this round's movie"></p>
<p align="center"><sub>Streams (admin): live bandwidth, data per day for 30 days, and who has streamed this round's movie</sub></p>

- **Settings:**
  - a status card: disk space, conversions and the GPU, email, the last cleanup, movie search (TMDB, OMDb or Radarr), visitor addresses, and Radarr's health
  - movie info (the TMDB or OMDb key, or Radarr)
  - time limits
  - which events send emails and notifications
  - video quality
  - email
  - Discord
  - Radarr
  - subtitles (OpenSubtitles)
  - cast links
  - backup

- **Round controls** on the current round page: close voting early, run the vote again, change whose turn it is, and finish the round early.

<p align="center"><img src="screenshots/settings.jpg" alt="Settings (admin): the status card at the top"></p>
<p align="center"><sub>Settings (admin): the status card at the top</sub></p>

---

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

It keeps the current round's movie and the previous round's (`KEEP_ROUNDS=2`). Each member's saved spot in a movie is deleted along with its files, and chat from before last round is deleted too. The movie stays in History with its reviews. Cleanup runs when a round ends, when a new movie is ready, every six hours, and at start. It only ever deletes files that were attached to a club movie, and only inside the media and data folders. Set `AUTO_CLEANUP=false` to turn it off.

**Backups.** Everything the club knows is in the data folder.

- **From the app:** **Settings > Backup > Download backup** gives one `.zip` with the database (members, rounds, votes, reviews, chat, settings), the key that unlocks the passwords saved in Settings, and the push notification keys. It's made while the app keeps running, and `RESTORE.txt` inside explains how to put it back. Keep it private: it can unlock the saved passwords.
- **By hand:** stop the app and copy the whole data folder, hidden files included:

  ```bash
  docker compose down
  tar czf vhs-time-backup.tgz -C /mnt/user/appdata/vhs-time data    # the folder that holds your data folder, then its name
  docker compose up -d
  ```

  The converted copies (`converted/`) can be left out: they're made again from the movie files.

**Restoring** (on a fresh install, or after starting over): stop the app, delete `club.db`, `club.db-wal` and `club.db-shm` from the data folder, copy in `club.db`, `.settings.key` and `.vapid.json` from the backup, and start it. The app fixes file owners and updates the database by itself. If you use `SETTINGS_KEY` in `.env`, keep the same value.

**Starting over.** Stop the stack, delete everything in the data folder (including the hidden `.settings.key` and `.vapid.json`), and start it again. Members then turn notifications on again from My settings. With a folder on the host, `docker compose down -v` does *not* wipe it.

**Permissions.** The app runs as `PUID`:`PGID`, by default **99:100**, which is Unraid's nobody:users (the same as Radarr and most Unraid apps). **On other Linux systems, set these to your own user** (`id -u` and `id -g`, usually **1000:1000**; on Synology often 1026:100), so you can manage the files the app creates. On Windows they don't matter.

- **On every start,** it briefly runs as root to give its data, media and converted folders to that user, then switches to that user. No `chmod` is ever needed.
- **New files are group-writable** (`UMASK=002`), so Radarr can manage them too.
- **Don't add a `user:` line** to the compose file.

---

## Configuration reference

Set these in `.env` (see `.env.example`). Many of the app's settings can also be changed in the Settings page.

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | *(required)* | The address people open, e.g. `https://movies.example.com` |
| `OIDC_ISSUER` | *(required)* | The sign-in provider's issuer address (in Authentik, the "OpenID Configuration Issuer") |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | *(required)* | From the provider's client for VHS Time |
| `OIDC_ADMIN_GROUP` | *(required)* | The provider group whose members are admins |
| `LEAVE_URL` | *(empty)* | Where a member who leaves is sent to delete their sign-in account too, e.g. an Authentik unenrollment flow. See [Letting members leave](#letting-members-leave) |
| `OIDC_PROVIDER_NAME` | `Authentik` | Name shown on the sign-in button (e.g. `Authelia`, `Pocket ID`) |
| `OIDC_SCOPES` | *(automatic)* | Scopes asked for at sign-in. By default `openid profile email`, plus `groups` when the provider offers it |
| `SESSION_HOURS` | `12` | Hours before the app re-checks with the sign-in provider |
| `TMDB_API_KEY` | *(empty)* | TMDB API key or read-access token (or add it in Settings > Movie info) |
| `OMDB_API_KEY` | *(empty)* | OMDb key, used when there's no TMDB key (or add it in Settings > Movie info) |
| `CLUB_NAME` | `VHS Time` | Name shown in the app, emails and posts |
| `CLUB_INTERVAL_DAYS` | `14` | Days a round lasts after the pick |
| `CLUB_TIMEZONE` | `UTC` | Time zone for watch nights, e.g. `America/Chicago` |
| `WATCH_NIGHT_HOUR` | `21` | Hour of the suggested watch night (9 PM) |
| `PORT` | `3000` | Host port |
| `CONTAINER_NAME` | `vhs-time` | Name of the container |
| `DATA_PATH` | `./data` | Host folder for the database, settings and converted copies |
| `MEDIA_PATH` | `./media` | Host folder for the club's movie files |
| `LIBRARY_PATH` | *(empty library folder in the data folder)* | Your main movie library, read-only, for Radarr copies |
| `PUID`, `PGID`, `UMASK` | `99`, `100`, `002` | User, group and file mode the app runs with. `99:100` is Unraid's; use your own (usually `1000:1000`) on other Linux |
| `TRUST_PROXY` | `false` | `true` behind a reverse proxy (trusts one hop), or the number of proxy hops. Settings > Status > **Visitor addresses** shows whether it's working |
| `REAL_IP_HEADER` | *(empty)* | A header your proxy fills with the visitor's address: `x-real-ip` for Nginx Proxy Manager. See [docs/reverse-proxy.md](docs/reverse-proxy.md) |
| `COOKIE_SECURE` | *(auto)* | On automatically when `PUBLIC_URL` is https |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_FROM_NAME`, `SMTP_SECURE` | *(empty)* | Email login; if set, the app's email settings are read-only |
| `SETTINGS_KEY` | *(random file)* | Your own key for encrypting saved passwords |
| `DISCORD_WEBHOOK_URL`, `DISCORD_INVITE` | *(empty)* | Discord channel webhook and invite link |
| `RADARR_URL`, `RADARR_API_KEY` | *(empty)* | Radarr address and API key (or set them in the app) |
| `OPENSUBTITLES_API_KEY`, `OPENSUBTITLES_USERNAME`, `OPENSUBTITLES_PASSWORD` | *(empty)* | OpenSubtitles login for finding subtitles (or set it in the app, Settings > Subtitles) |
| `DOCKER_RUNTIME` | *(empty)* | `nvidia` to give the container an NVIDIA GPU |
| `FFMPEG_HWACCEL` | `none` | `none` (CPU), `nvenc` (NVIDIA, with `DOCKER_RUNTIME=nvidia`), `qsv` (Intel Quick Sync) or `vaapi` (AMD). See [docs/gpu.md](docs/gpu.md) |
| `VAAPI_DEVICE` | `/dev/dri/renderD128` | Which Intel/AMD GPU to use, if there's more than one |
| `FFMPEG_MAX_HEIGHT` | `1080` | Starting size limit for converted video |
| `FFMPEG_CPU_THREADS` | `6` | CPU threads a conversion may use |
| `AUTO_CLEANUP`, `KEEP_ROUNDS` | `true`, `2` | Delete older movies' files, keeping this many rounds |

**Pinned package versions (recommended).** `package.json` allows newer versions of the outside packages (Express, Socket.IO, SQLite…), so without a lock file each rebuild installs the newest ones allowed that day. A `package-lock.json` pins the exact version of every package, so every build is identical. To create it, run this once in the app folder (it uses a throwaway Node container and installs nothing on the server), then rebuild:

```bash
docker run --rm -v "$PWD":/app -w /app node:22 npm install --package-lock-only --no-audit --no-fund
```

The Dockerfile uses the lock file automatically when it's there. Every few months, refresh it to pick up fixes (the same command with `npm update --package-lock-only`), rebuild, and check the app.

**Without Docker:** see the end of [docs/windows.md](docs/windows.md) (the same steps work on Linux and macOS).

---

## Security notes

- **Use HTTPS.** Run it behind a reverse proxy, never exposed directly over plain HTTP. Forward WebSocket traffic too, which group watch and chat need. Then set `TRUST_PROXY=true` (and `REAL_IP_HEADER` where it applies). See [docs/reverse-proxy.md](docs/reverse-proxy.md).
- **Backups hold secrets.** A backup from Settings includes the key that unlocks the passwords saved in the app. Store it like a password.
- **Only let in people you trust.** Members can stream any movie the club has picked that's still on disk.
- **Admin pages are checked on the server.** Every admin action and setting is refused for members (the admin screens are only hidden in the browser for tidiness), passwords and API keys saved in Settings are never sent back to the browser, even to admins, and members don't see other members' email addresses.
- **Other websites can't act for your members.** Changes are only accepted from the club's own pages (the browser's Origin header), so set `PUBLIC_URL` to the exact address people use.
- **Cast links are the one way past a sign-in front door.** See [Cast to TV](#cast-to-tv-solo-only) for how they're limited. Skip the proxy exception if you don't need casting.
- **Keep secrets in `.env` with `chmod 600 .env`.** Passwords saved in the app are stored encrypted.
- **ffmpeg never sees the secrets.** Video preparation runs ffmpeg without the app's passwords and keys in its environment.
- **No IP addresses are kept or shown.** The app uses visitors' addresses only in the moment (rate limits, and counting a TV link's places with a tag that can't be turned back into an address). It never saves them, logs them or shows them, the Streams page included. Your reverse proxy and Cloudflare keep their own logs.
- **Members' browsers only talk to your server.** Movie posters are fetched by the server (from TMDB or OMDb's image servers only) and kept in the data folder, so the movie databases never see who's browsing. The Inter font is bundled with the app too. The pages are not allowed to load anything from elsewhere; the one exception is Google's Cast script in Chrome and Edge, for the Cast button, and it isn't told your club's address.
- **Less is kept.** Chat from before last round, and saved spots in movies whose files are gone, are deleted. Poster copies nobody has looked at for 30 days are deleted.
- **Nothing is kept as members type.** Text is only sent when they press Send or Save, except movie search, which searches 0.4 seconds after they stop typing; those searches aren't saved or logged.
- **Notifications** are end-to-end encrypted to each device, and the app only sends them to the browser makers' push services.
- **Bandwidth.** Each viewer streams one quality level at a time (about 1.4–6 Mbps), so plan for roughly one stream's bitrate of upload per viewer.

---

## How the code is organized

A Node.js server and a single-page web app, written as plain JavaScript (CommonJS on the server, ES modules in the browser). There's no build step: the files in the repository are the files that run.

```
entry.js            container start-up: fixes folder ownership as root, then runs the app as PUID:PGID
server.js           start-up: settings, services, sign-in checks, the clocks, and wiring everything together
src/
  rounds.js         the club's rules: voting, whose turn it is, the turn timer, watch nights, ending a round,
                    and the emails, phone notifications and Discord posts they send
  videos.js         a movie's file: attaching it, getting it ready to play, subtitles, deleting old picks' files
  page-state.js     what each member's page shows (GET /api/state)
  config.js         every setting read from .env
  web.js            request helpers: errors, rate limits, cookies, the visitor's address
  db.js             the SQLite database: tables, and new columns on update
  settings.js       settings saved from the admin page (passwords and keys encrypted)
  tool-env.js       the environment ffmpeg runs with: the app's, minus passwords and keys
  oidc.js, members.js                sign-in with the OIDC provider, and turning a sign-in into a member
  movieinfo.js, tmdb.js, omdb.js     movie search: TMDB, OMDb or Radarr, with the automatic fallback
  radarr.js, fetcher.js              talking to Radarr, and getting a picked movie's file through it
  transcode.js      video preparation with ffmpeg: CPU, NVIDIA, Intel and AMD
  subtitles.js      OpenSubtitles search, download and automatic picks
  notify.js, push.js, discord.js     email, phone notifications (Web Push) and Discord
  schedule.js       watch night times and calendar files
  backup.js         the backup .zip from Settings
  stream-meter.js   bandwidth per stream, for the Streams page
  stream-history.js the Streams page's 30 days and this round, saved in the database
  posters.js        movie posters, fetched and kept by the server so browsers never load them from elsewhere
  realtime.js       live connections: chat, group-watch sync, reactions, who's online
  routes/           the HTTP routes, one file per area (rounds, search, library, admin, cast, ...)
public/
  index.html, style.css, sw.js       the page, its styles, and the service worker
  fonts/            the Inter font (Latin letters, under its own OFL licence in fonts/LICENSE.txt)
  js/main.js        starts the page; js/*.js are its parts (home, watch, cast, settings, ...)
test/               tests (npm test); test/helpers/harness.js runs the real server with stand-ins
docs/               setup guides
```

### Working on it

```bash
npm install          # also installs ESLint and Prettier
npm test             # the test suite (needs ffmpeg on the PATH)
npm run lint         # ESLint
npm run format       # Prettier (npm run format:check only checks)
```

The same three checks run on GitHub for every push and pull request (`.github/workflows/ci.yml`). The tests need no database or other services: the harness loads the real server with stand-ins for Express, Socket.IO, SQLite and email. One test, `test/real-stack.test.js`, instead starts the real server with the real packages, makes real requests and stops it, to catch what the stand-ins can't (start-up, shutdown, static files, request limits, package updates). It needs `npm install` (GitHub's CI does that) and skips itself when the packages aren't there.

---

Movie data and images come from [TMDB](https://www.themoviedb.org). This product uses the TMDB API but is not endorsed or certified by TMDB. Clubs using an OMDb key get movie data from [OMDb](https://www.omdbapi.com).

VHS Time is free and open source under the [MIT License](LICENSE). It includes the [Inter](https://github.com/rsms/inter) font by Rasmus Andersson, under the SIL Open Font License (`public/fonts/LICENSE.txt`).
