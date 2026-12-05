# Changelog

What changed in each version of VHS Time. Versions follow [semantic versioning](https://semver.org): a new **minor** version (1.**1**.0) adds features and keeps working with your existing `.env` and database; a new **major** version (**2**.0.0) would need changes on your side, explained here.

Before updating, read the **Upgrade notes** of every version since yours.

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
