# VHS Time

> **V**ote on genres  
> **H**andpick movies  
> **S**tream

A self-hosted movie club, themed like a video-rental store. Every two weeks the club votes on a genre, one member picks a movie in it, the server gets the file and prepares it for streaming, and everyone watches in the browser, alone or together in sync, then rates and reviews it. The next round starts by itself.

<p align="center"><img src="screenshots/ready.jpg" alt="A round with its movie ready: watch nights, calendar invites, and watch with the group or solo"></p>

*Screenshots use demo data.*

## The structure of the club

1. Users vote on genres for a movie
2. A user is selected to pick a movie from that genre (they take turns)
3. The movie is loaded onto the server (either manually by admin or via Radarr integration)
4. The movie is then converted to suitable format and quality for streaming to all users (quality can be adjusted by admin)
5. The movie is then available to watch in a synced watch group and chat OR solo; afterwards they rate and review.
6. The cycle starts again 2 weeks after the movie is picked; the previous cycle movie is available to still watch but is eventually cleaned up after the next cycle ends.

Members can also cast to their TV, get email, phone or Discord reminders, and take a break from picking when life gets busy.

<p align="center"><img src="screenshots/vote.jpg" alt="Voting on the round's genre" height="260">&nbsp;<img src="screenshots/pick.jpg" alt="The picker chooses a movie in that genre" height="260">&nbsp;<img src="screenshots/group-watch.jpg" alt="Watching together in sync, with chat" height="260"></p>
<p align="center"><sub>Vote on a genre → the picker chooses a movie → watch together</sub></p>

## What you need

- Docker with Compose (Unraid, Linux, a NAS or Windows)
- A domain with HTTPS in front of the app (a reverse proxy)
- A sign-in provider: Authentik, Authelia, Pocket ID or another OpenID Connect provider
- A free TMDB key for movie search
- Optional: a GPU or Intel Quick Sync for faster conversions, Radarr, an email account for notifications

This app was designed to be a public internet facing app with a https domain you own so that sign up is easily accessible. I've built this around the requirement of using a proper auth provider outside of the app (e.g Authentik) as I didn't want to be responsible for any vulnerabilities with auth. Tailscale works but breaks TV casting unless the TV runs in the Tailscale network too. Cloudflare Tunnel will not work for the app itself because they restrict bandwidth and prohibit video streaming; your sign-in provider can run behind a Cloudflare Tunnel, just not VHS Time.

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

## Quick start

```bash
git clone https://github.com/<you>/vhs-time.git && cd vhs-time   # or unzip a release
cp .env.example .env && chmod 600 .env                           # it will hold passwords
```

Fill in the required lines in `.env`:

```
PUBLIC_URL=https://movies.example.com        # the address members open
OIDC_ISSUER=https://auth.example.com/application/o/vhs-time/
OIDC_CLIENT_ID=…
OIDC_CLIENT_SECRET=…
OIDC_ADMIN_GROUP=vhstime-admins               # members of this group are admins
```

Also set `CLUB_TIMEZONE`, `MEDIA_PATH` (a folder only for the club: old movies in it are deleted automatically) and, on ordinary Linux, `PUID`/`PGID` (`id -u`, `id -g`). Then:

```bash
docker compose up -d --build
```

Open your `PUBLIC_URL`, sign in, go to **Settings** and add a free [TMDB key](https://www.themoviedb.org) under **Movie info**. Everything else is optional.

To update: save a backup (**Settings > Backups**), `docker compose down`, replace the app files, `docker compose up -d --build`. Read the [CHANGELOG](CHANGELOG.md) first. Full steps: [Updating](docs/admin.md#updating).

## Guides

| | |
|---|---|
| [Unraid](docs/unraid.md) · [Linux and NAS](docs/linux.md) · [Windows](docs/windows.md) | Installing on your system |
| [Reverse proxy](docs/reverse-proxy.md) | HTTPS with Caddy, Nginx Proxy Manager or Traefik |
| [Video storage](docs/video-storage.md) | Play movies from Cloudflare R2 instead of your home connection (optional) |
| [Sign-in](docs/authentication.md) | Authentik, Authelia, Pocket ID and others; members and admins |
| [Using the club](docs/using-the-club.md) | Rounds, getting and converting the movie, watching together, quality, casting, subtitles |
| [Notifications](docs/notifications.md) | Email, phone and Discord |
| [Radarr](RADARR.md) · [GPU](docs/gpu.md) | Fetching movies automatically, and faster conversions |
| [Admin](docs/admin.md) | Members, admin tools, updating, storage, backups and security |
| [Configuration](docs/configuration.md) | Every `.env` setting, and choosing the movie search source |
| [Development](docs/development.md) | How the code is organized, running the tests |

## Security, in short

- No passwords in the app: sign-in is your provider's job, and admin actions are checked on the server.
- No IP addresses are kept or shown, and nothing is saved as members type.
- Members' browsers only talk to your server (posters and the font are served locally); the one exception is Google's Cast script.
- The data folder holds the key to saved passwords: keep copies of it private.

More in [Admin](docs/admin.md#security-notes).

## How I run it

I run Authentik both in front of the club and inside it:

- **Authentik at the front door, facing the internet.** The club sits behind my reverse proxy (Nginx Proxy Manager) with Authentik's forward auth, so nobody reaches the app at all until Authentik lets them in. Authentik handles everything about accounts:
  - onboarding new members (invitations and enrollment)
  - passwords (I use MFA only for logging in so I don't store passwords or make users have to remember one)
  - logging in and out
  - who is allowed in
- **OIDC inside the app.** Past the front door, the app signs people in with the same Authentik over OIDC. It takes one click, since they're already logged in to Authentik, and it's how the app learns who each person is.

It runs on Unraid with an NVIDIA card doing the conversions. The NPM side is the [NPM with Authentik](docs/reverse-proxy.md#npm-with-authentik-in-front-forward-auth) example.

## Built with

Node.js, Express, SQLite, Socket.IO, ffmpeg and hls.js. I designed it and run it for my own club, and built it with help from Claude.

Movie data and images come from [TMDB](https://www.themoviedb.org). This product uses the TMDB API but is not endorsed or certified by TMDB. Clubs using an OMDb key get movie data from [OMDb](https://www.omdbapi.com).

VHS Time is free and open source under the [MIT License](LICENSE). It includes the [Inter](https://github.com/rsms/inter) font by Rasmus Andersson, under the SIL Open Font License (`public/fonts/LICENSE.txt`).
