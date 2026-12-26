# Configuration

Every setting in `.env`, and choosing the movie search source.

The app checks the settings when it starts. If one can't be understood (a word where a number goes, a misspelled time zone, an address without `https://`), it doesn't start: the container log lists each one, what it says and what it should look like. Yes/no settings take `yes`, `true`, `on` or `1`, and `no`, `false`, `off` or `0`, in any case. A setting left blank uses its default.

## Movie search: TMDB, OMDb or Radarr

Set up in **Settings > Movie info** (keys can also go in `.env`). Keys stay on your server and are never sent to browsers. On **Automatic**, the first one that's set up is used, in this order:

- **TMDB (recommended):** make an account at [themoviedb.org](https://www.themoviedb.org), go to Settings > API, and request a key for personal use. Either the "API Key" or the "API Read Access Token" works (`TMDB_API_KEY`). Members can search by title and browse popular movies in the round's genre.
- **OMDb:** get a free key at [omdbapi.com](https://www.omdbapi.com/apikey.aspx) and click the link in their email to switch it on (`OMDB_API_KEY`). Search is by title only, and a free key allows 1,000 lookups a day.
- **Radarr:** no key. If Radarr is switched on, its own movie search can be used. It's TMDB's data, but search is by title only (no browsing the genre), results come as one list, and search stops whenever Radarr is down.

You can also pick one yourself under **Use**. The card shows which source is in use and whether it's **working** (checked when you open Settings and on **Save and test**). If the source in use stops working (can't be reached, key refused, busy), the next one that's set up answers searches instead. Admins see a **Fallback in effect** note in Settings, on the status card and above their search results, and it clears by itself once the first source works again. Movies picked through any source keep working if you switch later.

## Configuration reference

Set these in `.env` (see `.env.example`). Many of the app's settings can also be changed in the Settings page.

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | *(required)* | The address people open, e.g. `https://movies.example.com` |
| `OIDC_ISSUER` | *(required)* | The sign-in provider's issuer address (in Authentik, the "OpenID Configuration Issuer") |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | *(required)* | From the provider's client for VHS Time |
| `OIDC_ADMIN_GROUP` | *(required, unless `ADMIN_EMAILS` is used)* | The provider group whose members are admins |
| `ADMIN_EMAILS` | *(empty)* | Email addresses that are admins. Required without `OIDC_ADMIN_GROUP`, and with Google, Microsoft or Apple. See [Who may join](authentication.md#who-may-join) |
| `ALLOWED_EMAILS` | *(empty)* | Email addresses that may join (admins always may). Required in the same cases. When set, nobody else can join, whatever the provider allows |
| `LEAVE_URL` | *(empty)* | Where a member who leaves is sent to delete their sign-in account too, e.g. an Authentik unenrollment flow. See [Letting members leave](authentication.md#letting-members-leave) |
| `OIDC_SIGNOUT_URL` | *(empty)* | Your sign-in provider's own sign-out page. Sign out then signs members out of the club and sends them there, so they're signed out of both. Checked at start: must start with `https://` (or `http://`). See [Signing out](authentication.md#signing-out) |
| `OIDC_PROVIDER_NAME` | `Authentik` | Name shown on the sign-in button (e.g. `Authelia`, `Pocket ID`) |
| `OIDC_SCOPES` | *(automatic)* | Scopes asked for at sign-in. By default `openid profile email`, plus `groups` when the provider offers it |
| `SESSION_HOURS` | `12` | Hours before the app re-checks with the sign-in provider |
| `TMDB_API_KEY` | *(empty)* | TMDB API key or read-access token (or add it in Settings > Movie info) |
| `OMDB_API_KEY` | *(empty)* | OMDb key, used when there's no TMDB key (or add it in Settings > Movie info) |
| `CLUB_NAME` | `VHS Time` | Name shown in the app, emails and posts |
| `CLUB_INTERVAL_DAYS` | `14` | Days a round lasts, counted from when the movie is ready to watch (so a long download doesn't eat into the watching time) |
| `CLUB_TIMEZONE` | `UTC` | Time zone for watch nights, e.g. `America/Chicago` |
| `WATCH_NIGHT_HOUR` | `21` | Hour of the suggested watch night (9 PM) |
| `PORT` | `3000` | Host port |
| `CONTAINER_NAME` | `vhs-time` | Name of the container |
| `DATA_PATH` | `./data` | Host folder for the database, settings and converted copies |
| `BACKUP_PATH` | `backups` in the data folder | Host folder where Settings > Backups saves copies. Not inside the media folder or the converted copies |
| `BACKUP_MAX_COUNT` | 20 in `.env.example` and the template; *no limit* when blank or left out | How many backups to keep. When a new one goes over, the oldest is deleted. (`KEEP_BACKUPS`, the old name, still works) |
| `BACKUP_EMAIL_ADMINS` | `yes` | Email every admin each time a backup is attempted (from Settings or the schedule), saying whether it was saved or failed and why. `no` turns it off |
| `BACKUP_MAX_TOTAL_MB` | 500 in `.env.example` and the template; *no limit* when blank or left out | How much space all backups may take up, in MB. When a new one goes over, the oldest are deleted until they fit; the new one is always kept |
| `MEDIA_PATH` | `./media` | Host folder for the club's movie files |
| `LIBRARY_PATH` | *(empty library folder in the data folder)* | Your main movie library, read-only, for Radarr copies |
| `PUID`, `PGID`, `UMASK` | `99`, `100`, `002` | User, group and file mode the app runs with. `99:100` is Unraid's; use your own (usually `1000:1000`) on other Linux |
| `TRUST_PROXY` | `false` | `true` behind a reverse proxy (trusts one hop), or the number of proxy hops. Settings > Status > **Visitor addresses** shows whether it's working |
| `REAL_IP_HEADER` | *(empty)* | A header your proxy fills with the visitor's address: `x-real-ip` for Nginx Proxy Manager. See [docs/reverse-proxy.md](reverse-proxy.md) |
| `VIDEO_URL` | *(empty)* | A second address that sends only the video, straight from this server, around Cloudflare. Usually set in **Settings > Direct video address**; set here, it can't be changed in the app. See [docs/reverse-proxy.md](reverse-proxy.md#direct-video-address-video-around-cloudflare) |
| `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | *(empty)* | Video storage on Cloudflare R2: movies are copied to a private bucket and played from there. Usually set in **Settings > Video storage**; set here (`R2_ACCOUNT_ID` switches it on), those fields can't be changed in the app. See [docs/video-storage.md](video-storage.md) |
| `COOKIE_SECURE` | *(auto)* | On automatically when `PUBLIC_URL` is https |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_FROM_NAME`, `SMTP_SECURE` | *(empty)* | Email login; if set, the app's email settings are read-only. The password is used exactly as given (a Google app password in groups of four loses its spaces). `SMTP_PASSWORD_FILE` can name a file holding it instead. A `SMTP_PORT` that isn't 1 to 65535, a `SMTP_SECURE` that isn't yes or no, or a password file that can't be read doesn't stop the app: email stays off, and the log and Settings > Email say what to fix |
| `SETTINGS_KEY` | *(random file)* | Your own key for encrypting saved passwords |
| `DISCORD_WEBHOOK_URL`, `DISCORD_INVITE` | *(empty)* | Discord channel webhook and invite link |
| `RADARR_URL`, `RADARR_API_KEY` | *(empty)* | Radarr address and API key (or set them in the app) |
| `OPENSUBTITLES_API_KEY`, `OPENSUBTITLES_USERNAME`, `OPENSUBTITLES_PASSWORD` | *(empty)* | OpenSubtitles login for finding subtitles (or set it in the app, Settings > Subtitles) |
| `DOCKER_RUNTIME` | *(empty)* | `nvidia` to give the container an NVIDIA GPU |
| `FFMPEG_HWACCEL` | `none` | `none` (CPU), `nvenc` (NVIDIA, with `DOCKER_RUNTIME=nvidia`), `qsv` (Intel Quick Sync) or `vaapi` (AMD). See [docs/gpu.md](gpu.md) |
| `VAAPI_DEVICE` | `/dev/dri/renderD128` | Which Intel/AMD GPU to use, if there's more than one |
| `FFMPEG_MAX_HEIGHT` | `1080` | Starting size limit for converted video |
| `FFMPEG_CPU_THREADS` | `6` | CPU threads a conversion may use |
| `AUTO_CLEANUP`, `KEEP_ROUNDS` | `true`, `2` | Delete older movies' files, keeping this many rounds |

**Pinned package versions (recommended).** `package.json` allows newer versions of the outside packages (Express, Socket.IO, SQLite…), so without a lock file each rebuild installs the newest ones allowed that day. A `package-lock.json` pins the exact version of every package, so every build is identical. To create it, run this once in the app folder (it uses a throwaway Node container and installs nothing on the server), then rebuild:

```bash
docker run --rm -v "$PWD":/app -w /app node:22 npm install --package-lock-only --no-audit --no-fund
```

The Dockerfile uses the lock file automatically when it's there. Every few months, refresh it to pick up fixes (the same command with `npm update --package-lock-only`), rebuild, and check the app.

**Without Docker:** see the end of [docs/windows.md](windows.md) (the same steps work on Linux and macOS).
