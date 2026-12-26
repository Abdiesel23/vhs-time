# Using the club

How a round runs from the genre vote to the reviews, how the picked movie gets onto the server and is prepared, and everything about watching.

## How a round works

A round is one movie. Every step runs on its own clock, so the club keeps moving even if nobody touches the admin pages.

1. **Genre vote.** Everyone votes for a genre from a fixed list (Comedy, Horror, Science Fiction…).
   - **When it closes:** voting closes as soon as everyone *in the pick rotation* has voted, or after **48 hours**, whichever comes first.
   - **Who can vote:** members out of the rotation can vote too, but the club doesn't wait for them.
   - **The result:** most votes wins. A tie is settled at random, and if nobody voted the genre is random.
   - **Admin options:** an admin can close the vote early or run it again, which restarts the clock.

<p align="center"><img src="../screenshots/vote.jpg" alt="Step 1: the genre vote, with the time left and who still has to vote"></p>
<p align="center"><sub>Step 1: the genre vote, with the time left and who still has to vote</sub></p>

2. **Pick.** The first member in line (in the rotation, not on a break, and not skipped this round) searches for a movie in the genre (TMDB, OMDb or Radarr) and picks one.
   - **Time limit:** they have **48 hours**. They're told at once and reminded 24 hours before the deadline.
   - **Skipping:** **Skip my turn**, or running out of time, passes the pick to the next person. The skipper *keeps their place* for next round.
   - **No repeats:** movies the club has already watched can't be picked again.
   - **Who goes next:** the line is the order on the Manage members page. Picking moves you to the back.

<p align="center"><img src="../screenshots/pick.jpg" alt="Step 2: it's your turn to pick, with the line, the deadline and popular movies in the genre" width="900"></p>
<p align="center"><sub>Step 2: it's your turn to pick, with the line, the deadline and popular movies in the genre</sub></p>

3. **Getting the file.** The round waits while the movie is fetched by Radarr or added by an admin, then converted ([next sections](#getting-the-movie-radarr-or-by-hand)). After picking, the picker is told it's usually ready within an hour, and that everyone gets an email when it is.
4. **Watching (2 weeks).** When the movie is ready, everyone is told, with the suggested watch nights.
   - **Watching:** people watch alone or together, whenever they like.
   - **Reviews:** each person gives 1–5 stars and an optional review, on the round page, under the video, or in the **Reviews** tab. Other people's reviews stay hidden until you've rated, so there are no spoilers.
   - **Watch nights:** the **first watch night** is set automatically, alternating Thursday and Friday at 9 PM in the club's time zone, at least 12 hours after the movie is ready. Once the movie is ready, the picker or an admin can add an optional **second night** in the round's second week. Both nights come with calendar (.ics) invites.
5. **Next round.** **14 days after the movie is ready to watch** (`CLUB_INTERVAL_DAYS`), so a slow download never eats into the watching time, the round ends with a recap and the next genre vote opens. **Once everyone in the pick rotation has rated the movie, the round ends early: 24 hours after the last rating.** That only ever brings the end forward; someone who joins the rotation meanwhile (a new member, or back from a break) puts the usual end back until they rate too; it doesn't apply while a second watch night is still ahead (after that night, a rating saved or changed starts the 24 hours); and it never ends while a group is watching together. Admins can switch it off in **Settings > Time limits**. An admin can also finish a round early by hand. A pick still waiting for its file is never ended automatically.

**The Reviews tab** lists this round's movie and every movie the club has picked before, newest first, each with its average score and your own rating. You can rate and review any of them there, even an old one you watched somewhere else, and see everyone else's reviews of it once you've rated it yourself (this round's score stays hidden until then too). The club's average (each finished movie's average score, counted once, whatever its number of reviews) is on the **Members** tab. Old links to History open the Reviews tab.

**Last round's movie stays watchable** until the current round ends, from Library, Reviews, or a "From last round" card on the Round page that shows how many days are left. The card fits each member: **Watch** if they haven't started it, **Rate it** if they've watched without rating, and **Watch again** (with their rating) once they've rated it. It has its own room and chat, so a group watching it never crosses over with a group watching the current movie.

**Who's in the club.** Everyone can see the other members on the **Members** tab: every name, who's online, the genres they've voted for (**Voted for**, from votes that are over) and their average rating, plus the club's average and its toughest critic and most generous member. Tapping a name opens a small card with how many reviews they've written and a link to them. Nothing private is shown (no emails), and there are no spoilers: this round's movie stays out of averages until you've rated it, and someone's reviews show only for movies you've rated yourself.

**Taking a break.** In My settings, anyone can switch on "I'm taking a break", either open-ended or until a date. While on a break they're skipped for picks (keeping their place), get no emails or notifications, and nobody waits on their vote. They can still watch and review.

All the time limits can be changed in **Settings > Time limits**. Setting one to 0 means no limit.

## Getting the movie: Radarr or by hand

Any movie can be picked, so the file has to come from somewhere. There are two ways.

### Automatically with Radarr (optional)

Switch it on in **Settings > Radarr**. When a movie is picked:

1. **Already in your library?** If the movie is in your main library (`LIBRARY_PATH`, mounted read-only), it's **copied** into the club's media folder in any quality, then converted. Your library copy is never touched. If it's on your Radarr list without a file, it's searched with the club's profile, then put back on its own. When picking, movies Radarr already has a file for get a small **In library · ready sooner** tag in the search results.
2. **Not there?** The app **adds the movie to Radarr** with the club's own root folder (the VHS Time media folder) and a quality profile made for the club. That profile wants 1080p first, takes 4K if that's all there is, and allows nothing over **16 GB**, so huge Blu-ray rips never download. If the first profile finds nothing, an optional fallback profile is tried.
3. **Downloading.** Radarr and your downloader do the work. The round page shows the progress bar, updated every 15 seconds.
4. **Imported.** When Radarr imports the file into the club folder, the app picks it up and converts it. It can then delete the original once the converted copy is made, and remove the movie from Radarr, so Radarr doesn't keep or re-download it.

<p align="center"><img src="../screenshots/radarr-downloading.jpg" alt="Admin view: Radarr found a release and is downloading it"></p>
<p align="center"><sub>Admin view: Radarr found a release and is downloading it</sub></p>

**If something goes wrong**, admins get an email and a Discord alert, and the round page explains what's stuck. Examples:

- Radarr is unreachable.
- The root folder is missing.
- No release was found after a while.
- A release is too big.

A health check runs every 5 minutes. Settings > Radarr shows a problem straight away, but admins are only emailed (or sent a phone notification) if it's still there 3 checks in a row, about 15 minutes, so a nightly backup or update that restarts Radarr doesn't send an email. The same problem isn't emailed again for 12 hours. Attaching a file by hand always works, and it stops Radarr for that movie. Radarr can be switched off at any time.

The address and API key can go in `.env` (`RADARR_URL`, `RADARR_API_KEY`) or in the app. Full setup, including how to build the Radarr quality profiles, is in [RADARR.md](../RADARR.md).

### By hand

Copy the file into the media folder. Then in the app, choose it from the list on the round page (or in **Library**) and press **Attach & start watching**. A subtitle file with the same name beside it (`Heat.srt` or `Heat.vtt`) is picked up too. If there's no copy to be had, **Change the pick** hands the turn back to the same person. It also stops the old pick's conversion and removes what the app fetched for it, while a file you put in the media folder by hand is left alone.

## Preparing the video (conversion)

When a file is attached, the app checks it with ffmpeg and does only as much work as it needs. **Your original file is never changed.** Converted copies live in the data folder (`/data/converted`).

| The file is… | What happens |
|---|---|
| MP4 with H.264 + AAC stereo, WebM | Used as is |
| Right codecs, wrong container (usually MKV) | Repackaged into MP4 in seconds |
| Fine picture, but surround or AC3/DTS/TrueHD/FLAC sound | Only the sound is converted, to stereo AAC (320 kbps). Dialogue stays up front, and loudness is evened out for phones and laptops. An English track is chosen if there is one. |
| HEVC, AV1, 10-bit, HDR, too big or too sharp | Re-encoded to H.264 |

<p align="center"><img src="../screenshots/converting.jpg" alt="The file is in and being converted; the watch buttons appear by themselves when it's done"></p>
<p align="center"><sub>The file is in and being converted; the watch buttons appear by themselves when it's done</sub></p>

**Default limits** (in Settings > Video quality):

- **Size:** at most **1080p**. Wide films are fit into a 1920×1080 frame.
- **Bitrate:** at most **6 Mbps**. 6 Mbps looks good at 1080p, 8–10 is excellent, and below about 4 dark scenes get blocky.

These limits keep streams small enough for many viewers at once. Each viewer uses up to the limit, so 10 viewers need about 60 Mbps of upload.

**Quality levels (on by default).** Next to the main 1080p version, each movie is also made in **720p (about 3 Mbps)** and **480p (about 1.4 Mbps)**. All three are cut into matching chunks of about 6 seconds (HLS), so the player can switch between them mid-movie without a hiccup. This makes preparing take roughly 30–60% longer and uses more disk space. Nothing extra runs while people watch. You can turn it off in Settings.

**GPU.** Out of the box, videos are converted on the CPU. An **NVIDIA**, **Intel (Quick Sync)** or **AMD** graphics card makes it several times faster: see [docs/gpu.md](gpu.md). If the GPU fails on a file, that file is converted on the CPU instead. HDR and Dolby Vision are tone-mapped to normal video (on the card with NVIDIA, on the CPU otherwise).

Embedded text subtitles are extracted automatically. Picture-based Blu-ray subtitles aren't supported. One file is prepared at a time, with a progress bar on the round page. **Library > Prepare again** redoes a file, for example after changing the limits.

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

<p align="center"><img src="../screenshots/group-watch.jpg" alt="Watching with the group: synced player, cast button, chat and reactions"></p>
<p align="center"><sub>Watching with the group: synced player, cast button, chat and reactions</sub></p>

The sync is about which second of the movie everyone is on. It doesn't depend on quality, so each person can be on a different quality level.

### Quality: Auto, 1080p, 720p, 480p

The gear button in the player chooses the quality.

- **Auto (the default).** Every device starts at 1080p every time. The first chunks act as a speed test: if they arrive too slowly, Auto steps down within seconds. After that it only drops on a hiccup, and only steps back up once the connection has stayed good for a while.

- **Picking a quality yourself** holds until the page is reloaded.
- **On iPhone and iPad**, Safari's own player is used, and the gear menu switches between the levels.

<p align="center"><img src="../screenshots/quality-menu.jpg" alt="The quality menu: Auto (starts at 1080p), 1080p, 720p, 480p" width="640"></p>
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
   - A link switches itself off if it's used from more than 2 places. A place is a home's network: its IPv4 address, or its IPv6 network, so a TV using both, or whose IPv6 address changes during the movie, is still one home. They're counted in memory, without keeping the addresses.
   - A link only opens the movie file prepared for TVs and its subtitles.
   - Each member can have at most 3 live links, and a new one ends the oldest.
   - Admins can revoke every link at once in Settings.
   - A wrong, expired or revoked link just gets "Not found".

**Why this is "insecure-ish":** a cast link works like a ticket, not a login. Anyone who gets hold of a live link can stream that one movie until the link expires or is revoked, with no Authentik check, for example if it's copied from a TV's history or forwarded. They can't reach anything else in the club: no other movies, no member data, no chat. The short expiry, the address limit and the revoke button keep the risk small. It is still a deliberate hole in the front door, so if you don't need casting, don't add the proxy rule and casting simply won't work.

**The proxy rule.** With a sign-in front door (forward auth), only `/cast/` may skip it. Ready-made rules for Nginx Proxy Manager, Traefik and Cloudflare Access are in [docs/reverse-proxy.md](reverse-proxy.md#cast-links-and-forward-auth). To check it, `curl -I https://your-site/cast/test/master.m3u8` should get a **404** from the app (not a redirect to the sign-in page), or use **Test TV links** in Settings. Without a front door, nothing extra is needed.

### Subtitles

Each movie can have one set of subtitles.

**Automatically:** when a movie finishes preparing and has no subtitles, the app looks up English subtitles on OpenSubtitles and adds the closest match, but only a safe one:
- OpenSubtitles recognizes your exact video file (from a fingerprint of the original, taken before it's deleted), or
- the subtitles were made for the same kind of release as your file: Blu-ray, WEB, DVD or TV. Subtitles for the same kind of release nearly always line up; across kinds the timing can drift.

Machine-translated and "foreign parts only" subtitles are never picked. If nothing is close enough, it's skipped, and the Library says so. It uses one OpenSubtitles download per movie and can be switched off in **Settings > Subtitles**.

**By hand, from Library > Subtitles:**
- **Add subtitles** searches OpenSubtitles in the language you choose (English by default), with the closest match first and already selected. Exact file matches come first, then the same release, then popular ones and trusted uploaders. **Upload a file instead** takes an `.srt` or `.vtt` file from your device. Adding replaces the current subtitles.
- **Delete subtitles** removes them, including any that came inside the video file.

Subtitles are saved next to the video as `<video name>.<language>.srt`. You can also put a file there yourself the same way. Subtitles inside the video file are pulled out automatically, but a file next to it wins. Subtitles show as white text with a black outline, with no background box, in the browser player and on Chromecast. iPhone's full-screen player and AirPlay use the device's own caption style. Members turn them on and off with the player's CC button; each device remembers that choice for the next movie (off until it's first turned on).

**Setting up OpenSubtitles (free):**

1. Make an account at opensubtitles.com.
2. Go to **Profile > API consumers > New consumer** and copy the API key.
3. Enter it in **Settings > Subtitles**, with your username and password. The login is optional but recommended, because downloads then count against your account (about 20 a day on a free account). Instead of the Settings page, you can put them in `.env` as `OPENSUBTITLES_API_KEY`, `OPENSUBTITLES_USERNAME` and `OPENSUBTITLES_PASSWORD`.

### On your phone

The site can be added to the home screen and opens full screen like an app.

- **Android / Chrome:** use the **Install app** button.
- **iPhone:** in Safari, tap Share, then Add to Home Screen.

It needs HTTPS.
