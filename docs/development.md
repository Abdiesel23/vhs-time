# Development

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


A Node.js server and a single-page web app, written as plain JavaScript (CommonJS on the server, ES modules in the browser). There's no build step: the files in the repository are the files that run.

```
entry.js            container start-up: fixes folder ownership as root (src/folders.js), then runs the app as PUID:PGID
server.js           start-up: settings, services, sign-in checks, the clocks, and wiring everything together
src/
  rounds.js         the club's rules: voting, whose turn it is, the turn timer, watch nights, ending a round,
                    and the emails, phone notifications and Discord posts they send
  videos.js         a movie's file: attaching it, getting it ready to play, subtitles, deleting old picks' files
  page-state.js     what each member's page shows (GET /api/state)
  config.js         every setting read from .env
  web.js            request helpers: errors, rate limits, cookies, the visitor's address
  db.js             the SQLite database: tables, and new columns on update (db-errors.js: why it couldn't open)
  settings.js       settings saved from the admin page (passwords and keys encrypted)
  tool-env.js       the environment ffmpeg runs with: the app's, minus passwords and keys
  oidc.js, members.js                sign-in with the OIDC provider, and turning a sign-in into a member
  movieinfo.js, tmdb.js, omdb.js     movie search: TMDB, OMDb or Radarr, with the automatic fallback
  radarr.js, fetcher.js              talking to Radarr, and getting a picked movie's file through it
  transcode.js      video preparation with ffmpeg: CPU, NVIDIA, Intel and AMD
  subtitles.js      OpenSubtitles search, download and automatic picks
  notify.js, push.js, discord.js     email, phone notifications (Web Push) and Discord
  schedule.js       watch night times and calendar files
  stream-meter.js   bandwidth per stream, for the Streams page
  stream-history.js the Streams page's 30 days and this round, saved in the database
  posters.js        movie posters, fetched and kept by the server so browsers never load them from elsewhere
  read-limit.js     downloads with a size limit (posters, subtitle files): checked before, and stopped past it
  backup.js         Settings > Backups: copies of the database and keys, saved in the backups folder on the server
  cron.js           the backup schedule: reads a cron line and works out its next runs in the club's time zone
  realtime.js       live connections: chat, group-watch sync, reactions, who's online
  routes/           the HTTP routes, one file per area (rounds, search, library, admin, cast, ...)
public/
  index.html, style.css, sw.js       the page, its styles, and the service worker
  fonts/            the Inter font (Latin letters, under its own OFL licence in fonts/LICENSE.txt)
  js/main.js        starts the page; js/*.js are its parts (home, watch, cast, settings, ...). The page loads them
                    from /js/<tag>/, a tag made from their contents, so import them by relative name (./home.js)
test/               tests (npm test); test/helpers/harness.js runs the real server with stand-ins
docs/               setup guides
templates/vhs-time.xml   the Unraid template (Unraid's Add Container page, and Community Apps)
ca_profile.xml      the profile Community Apps shows for this repository
.github/workflows/  checks on every push (tests), and publishing the image for each release
```

## Working on it

```bash
npm install          # also installs ESLint and Prettier
npm test             # the test suite (needs ffmpeg on the PATH)
npm run lint         # ESLint
npm run format       # Prettier (npm run format:check only checks)
```

The same three checks run on GitHub for every push and pull request (`.github/workflows/ci.yml`). The tests need no database or other services: the harness loads the real server with stand-ins for Express, Socket.IO, SQLite and email. One test, `test/real-stack.test.js`, instead starts the real server with the real packages, makes real requests and stops it, to catch what the stand-ins can't (start-up, shutdown, static files, request limits, package updates). It needs `npm install` (GitHub's CI does that) and skips itself when the packages aren't there. `test/real-email.test.js` does the same for email: it builds one of the app's real emails with the real nodemailer, without sending it.
