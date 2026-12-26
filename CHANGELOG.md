# Changelog

What changed in each version of VHS Time. Versions follow [semantic versioning](https://semver.org): a new **minor** version (1.**1**.0) adds features and keeps working with your existing `.env` and database; a new **major** version (**2**.0.0) would need changes on your side, explained here.

Before updating, read the **Upgrade notes** of every version since yours.

---

## 1.20.0 (2026-12-16)

Video storage on Cloudflare R2: movies can play from a private bucket instead of your home connection. Radarr can no longer bring in disc images or oversized files through a movie that's already on your own list. Members can see who else is in the club.

### Upgrade notes

- **Nothing to change** unless you want video storage. It's off until you set it up.
- **Database:** a new table, `stored_videos`, and a new column on `fetches` (`restore`) are added on start. Nothing else changes.
- **Radarr:** movies already on your Radarr list without a file are now searched with the club's profile, then put back on their own. See Changed.
- **Optional:** `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in `.env` (or the new Unraid template fields) set it up instead of Settings.

### Added

- **Video storage** (Settings > Video storage, or the `R2_` settings in `.env`). The app copies this round's and last round's movie to a private Cloudflare R2 bucket, and members' players download from there. Your home connection uploads each movie once instead of once per viewer, and the video stays off Cloudflare's proxy. R2 doesn't charge for downloads; storage is free up to 10 GB a month, then about 2 cents per GB.
  - **Uploads by itself:** once a movie is picked and prepared, its video goes up (the quality levels too), in parts that are each tried three times. Settings shows how far each one has got and the space used. A failed upload is tried again every 10 minutes, or straight away with **Try uploading again**.
  - **Private links:** the Watch page gets a link to the movie in the bucket, good for 6 hours, made only for signed-in members. The bucket itself stays private, and the playlists for the quality levels stay behind the sign-in.
  - **TVs too:** cast links still come to your server, which checks them as before and then sends the TV on to the bucket.
  - **Falls back:** until a movie is uploaded, or if the bucket doesn't answer, the player uses the direct video address, then the club's own address, carrying on from the same moment.
  - **Kept in step:** the movie from two rounds back is deleted from the bucket when a round ends, a movie prepared again is uploaded again (and its old copy deleted), and switching storage off empties the app's folder in the bucket.
  - **A check in Settings:** puts a small file in the bucket and reads it back, then reads it from your browser, which checks the bucket's CORS policy.
  - **Streams page:** viewers playing from storage show as "from storage, estimated", worked out from where they are in the movie, since their video doesn't pass through your server. They aren't counted in Live bandwidth or Sent.
  - The secret is stored encrypted, like the app's other passwords. The app talks to R2 itself, with no extra packages.
  - Setup, step by step (bucket, CORS policy, API token): docs/video-storage.md.

- **Who's in the club, for everyone: a new Members tab.** It lists every member, who's online, the genres they've voted for (**Voted for**, most voted first; a vote still open isn't shown) and their average rating, plus the club's average and its toughest critic and most generous member. Tapping a name opens a small card with how many reviews they've written and a link to their reviews. No emails or anything else from sign-in are shown. No spoilers: this round's movie stays out of averages until you've rated it, and someone's reviews show only for movies you've rated yourself.

### Changed

- **Radarr: a movie already on your own Radarr list without a file is searched with the club's quality profile.** Before, it was searched with its own profile (say *Any*), which could bring in a disc image or a 50 GB remux. Now it's switched to the VHS Time profile (and monitored) for the club's download, then put back on its own profile and monitoring once the file is copied over, or if the download fails or is stopped. The round page says which profile it goes back to, and a restart midway doesn't lose it. If you stop it, Radarr carries on as it would for your library.
- **Radarr: the size limit and a new disc-image check cover every club download.** A release over **Largest download allowed**, or a disc image (Radarr's BR-DISK quality, or a name with ISO, BDMV, COMPLETE.BLURAY and the like), is cancelled and blocked as it starts, and Radarr searches for another. Before, the size limit only covered downloads into the VHS Time folder. The setting doesn't change anything in Radarr: the app watches Radarr's queue.
- **Settings > Radarr:** the quality profile and folder lists load by themselves, so they show names ("VHS Time") instead of "Profile #5" without pressing Test connection first.

- **"Missed last round's movie?" became "From last round"**, because it read as though you had missed it. It now fits each member: **Watch** if you haven't started it, **Rate it** if you've watched without rating, and **Watch again** with your rating once you've rated it.

- **Tabs:** "Current round" is now **Round** everywhere. The admins' Members page is now **Manage members** (**Manage** in the top bar), since the new **Members** tab is for everyone.

- **Reviews tab:** the club's average moved from the top of the page to the new Members tab.

### Fixed

- **A clear reason when a file can't be attached**, instead of "Choose a video file from the media folder" for everything: a disc image (`.iso`, `.img`), a file type the app can't use, a shortcut that leads outside the media and library folders, or a file that isn't there. When Radarr's file is a disc image, the round page says what to do in Radarr.
- **Try again on a Radarr download** said "Radarr is on it" even when it failed straight away. It now shows why it failed.
- **"Radarr needs attention" emails after a short restart.** A nightly backup or container update that restarts Radarr for a few minutes sent an email every morning. Now a problem has to last 3 health checks in a row (about 15 minutes) before admins are emailed or notified. Settings > Radarr still shows it straight away. Can't reach Radarr counts as one problem whatever the reason given, so a refused connection that becomes a timeout doesn't start the count over.

---

## 1.19.0 (2026-12-16)

A direct video address: the video can come straight from your server, around Cloudflare, while the pages stay on Cloudflare.

### Upgrade notes

- **Nothing to change** unless you want the new address. It's off until you set one.
- **Database:** a new table, `video_passes`, is added on start. Nothing else changes.
- **Optional:** `VIDEO_URL` in `.env` (or the new Unraid template field) sets the address instead of Settings.

### Added

- **Direct video address** (Settings > Direct video address, or `VIDEO_URL`). Cloudflare's terms don't allow video through its proxy on plans below Enterprise. With a second address that points straight at your server (its DNS record "DNS only"), the video goes there, and the pages, sign-in and chat stay on Cloudflare.
  - **Private links:** the Watch page gets a link for the movie that works for that member only, for 12 hours at most, and only while they're signed in: signing out, or being removed from the club, ends it at once. It's stored only as a hash. A link used from more than four places has been passed on, and switches itself off.
  - **Nothing else there:** the address answers video and TV links only. Every other page there is "not found", so the club is never reachable around its own front door.
  - **TVs too:** cast links point at the address as well.
  - **Falls back:** if the address can't be reached, or a link runs out mid-movie, the player gets a fresh link, then falls back to the club's own address, carrying on from the same moment.
  - **A check in Settings:** the card checks the address from your browser and says whether it works, still goes through Cloudflare, or has a sign-in page in the way.
  - **Streams page:** unchanged. The video still passes through the app, so it's counted per member as before.
  - Setup, step by step (DNS, Nginx Proxy Manager, the app): docs/reverse-proxy.md, "Direct video address".

---

## 1.18.3 (2026-12-14)

Two small Library fixes, and new screenshots.

### Upgrade notes

- Nothing to change.

### Fixed

- **Library: Watch's label sat to the left** while the other buttons beside it (Prepare again, Subtitles, Change file) were centered. Link-style buttons now center their text like the others, everywhere in the app.
- **Library on phones: long file names broke mid-word** ("Casablanca.1942.1080 / p.mkv"). They now wrap after a dot, dash or underscore ("Casablanca.1942. / 1080p.mkv").

### Changed

- **Screenshots in the README and guides** are retaken from this version (they still showed the old History tab, the long explanations and the old Settings layout).

## 1.18.2 (2026-12-14)

Rounds that end once everyone has rated, a tidier app on phones, and fixes for iPhones and iPads.

### Upgrade notes

- Nothing to change. The database gets one new column (when everyone had rated the round's movie), added by itself at start.
- Rounds now end early once everyone has rated the movie. It's on by default; to keep the fixed length, untick it in **Settings > Time limits**.

### Added

- **The round ends early once everyone has rated the movie.** When every member in the pick rotation has rated this round's movie, the round ends 24 hours after the last rating (then the recap and the next genre vote, as usual), instead of waiting out the rest of the two weeks. The round page says so ("Everyone has rated it, so the round wraps up early, on ..."). The rules:
  - It only ever brings the end forward: if the round would end within those 24 hours anyway, nothing changes.
  - Someone who joins the rotation meanwhile (a new member, or back from a break) puts the usual end back, until they rate too; their rating then starts the 24 hours.
  - While a second watch night is still ahead, the round keeps its usual end. After that night, a rating saved (or changed) after it began starts the 24 hours.
  - It never ends in the middle of a group watching together; it waits until they stop.
  - A star rating counts; the written review stays optional. A rating changed within the 24 hours starts them again (still never later than the usual end).
  - Admins can switch it off in **Settings > Time limits**.

### Changed

- **The picker's search box says what can be picked:** "Search for any Horror movie you want, or pick a suggestion below" (with the round's genre), so the popular movies under it read as suggestions, not the only choices. Without browsing (OMDb or Radarr search), it says "Search for any Horror movie you want".
- **Phones: admins' Streams, Members and Settings share one Admin tab** in the bottom bar, which opens a small menu with the three pages. Seven tabs didn't fit across a phone (see Fixed). "Current round" is shortened to **Round** on phones. Members' phones and every computer keep the tabs as before.

- **Shorter, calmer screens, above all on phones.** Long explanations now sit behind a "How ... works" link, so each screen leads with what to do:
  - **Genre vote:** one line on what to do, then "How voting works". A status line shows your vote, how many have voted and when voting closes. Vote counts only show above zero, and on phones the genres sit three to a row, so the whole list fits without much scrolling.
  - **Picking:** the search box's example matches the round's genre ("e.g. The Thing, Get Out" for Horror). Skip my turn and Re-run the genre vote are quiet text buttons on one line. On phones the results are compact rows: a small poster beside the title, year, two lines of the plot and the Pick button.
  - **The round page on phones:** a small poster beside the title, Watch with group and Watch solo side by side, and the second-night offer in one line ("Second night? Thu, Dec 24, 4 PM · Other…"). For admins, **Finish the round now** moved into an **Admin** menu at the top of the movie's card, on every screen, so it can't be tapped by mistake.
  - **Watch page:** the rating is one line under the video ("Rate Alien ★★★★★ · 2 reviews"), which opens the full form and everyone's reviews; it stays open once opened. "Connecting..." only shows if joining the room takes more than two seconds. On phones an empty chat starts small.
  - **Library:** "No file" and **Add file** (were "needs a file" and "Attach file"); the cleanup explanation is behind "How this works". On phones each movie is a row like the Reviews page (poster, title and year, the file under it, buttons on the right), without column headers.
  - **Streams:** while nobody is watching, one line ("Nobody is watching right now") stands in for the three live tiles that all said 0; they come back as soon as someone streams. The notes on buffering and bitrate are behind "How this works", and the chart labels are bigger.
  - **Members:** one line on the rotation, with the rest (sign-in, admins, Remove) behind "How this works". The switch reads **Picks** (was "In rotation"), and on phones the order arrows are bigger to tap and sit side by side.
  - **Phones: the name at the top opens a menu** with My settings, Install app and Sign out, instead of three links squeezed beside the logo. Computers are unchanged.
  - **Settings:** shortcuts at the top jump to each section. Each card folds to its title and a status line ("Using TMDB · tap to change"); a tap or click opens it. Cards with a problem, and Movie info until it's set up, start open, and a field the browser rejects on Save opens its card. On a computer, folded cards sit two to a row; on phones the status tiles sit two to a row with shorter titles. The note on email reminders moved into the Email card.
  - **My settings on phones** opens as a full-screen page instead of a small box.
  - **My settings:** the email checkbox now says what it sends ("Email me when voting opens, it's my turn, or the movie is ready") in place of the paragraph above it.
  - **Phones: Add to calendar** is a full-size button to tap (44 pixels tall).
  - **No text smaller than 12 pixels.** The ticket's "Picked by" and "Watch by" labels (were about 10 pixels), the NOW SHOWING tag, status chips, the phone tab labels, vote counts and the Streams charts' labels are now at least 12 pixels. The charts are drawn at the width they're shown at, so their labels no longer shrink on a phone.

### Fixed

- **On phones, an admin's bottom bar ran off the screen:** the last tab (Settings) stuck out past the bar's edge, on every iPhone size. With the Admin tab, the bar has five tabs and fits on every phone down to the smallest (320 pixels wide).
- **On iPhones and iPads, the app's full-screen and quality buttons covered Safari's sound button** in the video's top-right corner (Safari draws its own buttons in the video's top corners). On iPhones and iPads they now sit a little in from the right, clear of Safari's buttons, and show the way Safari's own controls do: while the movie is paused, and for a few seconds after a tap on the video, then they fade while it plays (before, they stayed over the picture the whole time on phones). On iPhones the app's full-screen button is left out: there only the video itself can go full screen, which Safari's own button already does. Computers are unchanged.

- **On iPhones, subtitles could stay hidden while the player said they were on**, until they were turned off and on again. The app left subtitles entirely to the browser, and on iPhones the video's source is set after the page draws (and again when the quality changes), when Safari decides afresh what to show, sometimes leaving its menu out of step with the screen. The app now remembers each member's choice from the CC button on that device and applies it every time the video loads, so on means on, from the start, after a quality change and in full screen. A device where it was never chosen starts with subtitles off, as before (unless the device's accessibility settings ask for captions). Nothing is sent to the server.

## 1.18.1 (2026-12-13)

A fix for a blank page after updating. - tagged scripts with versions so it forces things like cloudflare cache to use the new scripts when updating between builds

### Upgrade notes

- Nothing to change. After this update, members' browsers load the page's scripts fresh once.

### Fixed

- **After an update the page could stay blank, showing only the TMDB line at the bottom.** Only the page's first script (`main.js`) got a new address with each version; the others it loads (`home.js`, `watch.js` and the rest) kept theirs, and relied on every cache asking the server whether they had changed. A cache that didn't ask, such as Cloudflare in front of the club, kept handing out the old ones, so a new `main.js` met an old `home.js` and the page stopped (the browser's console said a module "doesn't provide an export named ..."). The scripts now load from a folder named after their contents (`/js/<tag>/main.js`), so after an update every one of them has a new address and no cache can mix versions. Each version's files never change, so browsers and Cloudflare now keep them instead of asking on every visit, and the page loads a little faster. A page left open across an update keeps working until it's reloaded. If you already hit this, purging Cloudflare's cache (or reloading with Ctrl+Shift+R) clears it.

## 1.18.0 (2026-12-13)

Ready to be listed in Unraid's Community Apps, the image can be published to Docker Hub too, sign-in hardening, and fixes found by reviewing the code file by file.

### Upgrade notes

- **Make a new `package-lock.json` before you push** (the version changed): `npm install --package-lock-only --no-audit --no-fund`. The "install scripts blocked" warning newer npm shows for better-sqlite3 is expected and harmless.
- **To publish to Docker Hub,** add a Docker Hub token as the `DOCKERHUB_TOKEN` secret and your username as the `DOCKERHUB_USERNAME` variable, before publishing the release. The steps are in `docs/releasing.md`, under "Docker Hub". Without them, releases publish to GitHub only, as in 1.17.0.
- **Optional: add `OIDC_SIGNOUT_URL`** to your `.env` (or the template's new "Sign-out URL" field) so Sign out signs members out of Authentik too. For Authentik: `https://<your authentik address>/flows/-/default/invalidation/`. Then test it once: sign out, open the club again, and you should be asked for your Authentik password.
- **The Unraid template moved** from `unraid/vhs-time.xml` to `templates/vhs-time.xml`, where Community Apps expects it; its contents are the same apart from its own address. A container installed from the old copy keeps working.
- **If your `OIDC_ISSUER` is `http://`,** every page now shows a red warning that sign-in isn't encrypted, until it's the provider's `https://` address. `https://` setups, like the guides', see nothing new.
- **Old accounts are no longer handed over by name** (see Security). Members who have signed in through your provider since it was added (everyone, on a club that started with it) are unaffected. If any account from before never did, the log lists it at start; that person would join as a new member, and you can remove the old account on the Members page.
- **Sign-in cookie renamed over HTTPS** to `__Host-vhs_session` (see Security). Nobody is signed out: the old name keeps working until that session ends, and each member gets the new one at their next sign-in.
- **If you set `REAL_IP_HEADER=x-forwarded-for`,** it's now ignored, with a note in the log: leave it empty and set `TRUST_PROXY` to the number of proxies in front of the app (2 for Cloudflare's orange cloud plus Nginx Proxy Manager). `x-real-ip` and `cf-connecting-ip` (as in the guides) are unchanged.
- **Unraid template: restart after a crash.** The template now adds `--restart=unless-stopped`, as the Compose file always had. A container you already made from the template keeps its own settings, so add `--restart=unless-stopped` to its **Extra Parameters** yourself (Advanced View).
- **Radarr alerts are no longer posted to the club's Discord channel**; admins still get them by email and phone notification.
- **Settings are checked at start.** If one in your `.env` (or the Unraid template) can't be understood, the app now refuses to start, and the container log lists each one with what it should look like. Fix the line and start it again. Blank settings still use their defaults, and yes/no settings now take `yes`/`no`, `true`/`false`, `on`/`off` or `1`/`0` in any case.
- **Rounds now count from when the movie is ready to watch, not from the pick.** Nothing to change, but members will see it: the round under way when you update ends 14 days (`CLUB_INTERVAL_DAYS`) after its movie became ready, which for a normal download is a few hours later than before. See Changed.
- **Backup limits are now on out of the box** in `.env.example` and the Unraid template: the newest 20 backups, in 500 MB at most. Your own `.env`, and a container already made from the template, keep what they have: to turn the limits on, add `BACKUP_MAX_COUNT=20` and `BACKUP_MAX_TOTAL_MB=500` to `.env` (or the template's **Most backups to keep** and **Most space for backups (MB)** fields). To keep every backup, comment a line out or leave the field empty, as before.
- `.env`, the Compose file, the Dockerfile and the database are unchanged.

### Added

- **Sign out can sign out of your sign-in provider too** (optional `OIDC_SIGNOUT_URL`). Signing out of the club never signed anyone out of Authentik, so on a shared computer the next person got straight back in as them. If `OIDC_SIGNOUT_URL` is set to the provider's own sign-out page (Authentik: `https://<authentik>/flows/-/default/invalidation/`, Authelia: `https://<authelia>/logout`), Sign out signs out of the club and then sends the browser straight there. Without it, Sign out works as before. The app only sends the browser there and never contacts it itself. It's checked at start like other settings, and it's in the Unraid template and `.env.example`. See `docs/authentication.md`, "Signing out".
- **Docker Hub publishing** in the Publish image workflow: once set up, each release also goes to `abdiesel23/vhs-time` on Docker Hub, with the same tags (version, minor line, `latest`). The token is a GitHub secret, never in the code, and the workflow only runs on releases you publish and on **Run workflow**, never on pull requests. If only one of the two settings is there, the run stops with an error saying which is missing, rather than quietly skipping Docker Hub.
- **Community Apps profile** (`ca_profile.xml`): the description, icon and support link Unraid's Community Apps shows for this repository, which it requires before a listing. Support points at GitHub issues. `docs/releasing.md` has the submission steps.
- The template test also checks what Community Apps needs: the profile, the licence, the template's own address, and that there's only one template (a second copy would be listed as a second app).

### Changed

- **A round now lasts 14 days (`CLUB_INTERVAL_DAYS`) from when its movie is ready to watch, not from the pick.** A slow download used to eat into the watching time: a movie ready on day 12 left two days to watch it, and one that took longer than the round was over within a minute of the "ready to watch" email. Now every round gets the full time to watch. While the movie is on its way, the round heading says "Watch by: 14 days once it's ready" and nothing ends by itself. The optional second watch night is in the second week after the movie is ready, so it can be set once the movie is ready. The welcome screen for new members says so too. Rounds already under way switch to this rule when you update: one whose movie is ready ends 14 days after it became ready, which for a normal download is a few hours later than before.
- **A "Movie poster unavailable" picture** now shows wherever a poster is missing, instead of a broken image (when the movie database couldn't be reached, say), an empty space in the Library list, or the title's initials. A poster that couldn't be fetched is tried again within the hour. New file: `public/icons/no-poster.svg`.
- **Oversized posters and subtitle files aren't downloaded.** A poster or subtitle file the server says is over 5 MB is now turned down before any of it is downloaded, and if the server doesn't say (or says wrong), the download stops as soon as it passes 5 MB, instead of the whole file being downloaded into memory and then thrown away. Real subtitle files are 30 to 500 KB; 5 MB matches the limit for uploading one. Both use one shared helper, `src/read-limit.js`.
- **Page refreshes no longer each look at the disk.** After any change every open page refreshes at once, and each used to check the disk for the current and last movie (video there? subtitles? quality levels?), so the work grew with every member online. Those answers are now looked up once and shared. They're looked up afresh whenever the movie's details change or pages are told something changed, and after 10 seconds in any case, so files changed on the server by hand still show up.
- **Backup limits on by default:** `.env.example` and the Unraid template now come with `BACKUP_MAX_COUNT=20` and `BACKUP_MAX_TOTAL_MB=500` set, instead of commented out. Commenting a line out (or emptying the template field) still means no limit.

- **"Your rating" shows your saved review instead of an open form.** On the round page and under the video, once you've saved a review it shows as you wrote it (your stars and text) with an **Edit** button. Edit opens the form with your review in it, with **Save changes** and **Cancel**. Saving or cancelling goes back to the saved view. A review you save elsewhere (the Reviews tab, another device) shows there too, but never while you're editing or typing. As before, the video keeps playing throughout, and live updates don't interrupt editing.

- The Unraid template is now `templates/vhs-time.xml` (was `unraid/vhs-time.xml`), the layout of Unraid's Community Apps starter repository.
- **The SVG logo** (`public/icons/icon.svg`) has its "VHS" lettering as fixed shapes instead of text, so it looks the same everywhere, even on devices without a heavy font. It looks exactly as before.


### Security

- **A tapped notification only ever opens the club's own site in the background worker too** (as on the page, above): an address on another site opens the club's home page instead. The server only ever sends the club's own pages, so this wasn't reachable.
- **Tapping a notification only ever opens a page of your own site.** The page checked the address it was told to open only "started with" the club's address, so a look-alike such as `https://movies.example.com@evil.net` or `https://movies.example.com.evil.net` would have passed. Those messages only come from the app's own background worker, which only sends the club's own pages, so this was never reachable; the check now compares the exact site, and ignores anything that isn't an address.
- **The Radarr API key could follow a redirect to another server.** Requests to Radarr followed redirects, and the key travels in a header that isn't dropped when a redirect leads elsewhere, so a Radarr address that redirects (a proxy's sign-in page, or `http://` bumped to `https://` on another name) passed the key on. Redirects are no longer followed: such an address is refused with "…sends requests on to https://…, so it isn't Radarr's own address (the API key was not sent there)". A plain Radarr address on your network doesn't redirect, so nothing changes there.
- **Sign-in over plain `http://` is flagged on every page.** The app trusts the identity the sign-in provider hands back without checking its digital signature, which the OpenID Connect standard allows only because the connection is encrypted, and members type their password on the provider's page. With an `http://` issuer, both can be read or changed on the way. That still works, for testing, but every page (signed in or not, for everyone) now shows "Warning: Authentication is not encrypted. Change `OIDC_ISSUER` to `https://`", which can't be dismissed, and the log says so at every start. So it isn't practical for a real club.
- **The provider's settings document must name the same issuer** as `OIDC_ISSUER` (only a trailing slash may differ), as the standard requires. This also catches an issuer for the wrong application when someone clicks sign in, with a message naming the right one, instead of a confusing error after they've signed in at the provider.
- **Sign-in error pages show plain words; the details go to the container log.** Signed-out visitors no longer see the provider's error text or network codes. The "Sign-in was not completed" page no longer shows text from the link, which anyone could write (for example a fake "email your password to…" on your own domain); it shows a fixed message, and the provider's words go to the log on one line.

- **An old account could be claimed by name.** On someone's first sign-in, the app handed them any account from before sign-in went through the provider that had the same username (ignoring capitals), to carry old members' votes and reviews over. Anyone who made a provider account with that name would have inherited it: reviews, rotation place and settings (not admin, which still comes from the provider). Members are now only ever found by the provider's permanent id for them; a newcomer with an old account's name joins as "name 2". Any such old accounts are listed in the log at start, to remove.
- **Names can't hide invisible characters.** Zero-width spaces, text-direction overrides and similar characters are taken out of names (as are odd and repeated spaces, and full-width letters become ordinary ones), so nobody can appear identical to another member, such as "Bo" with a hidden character. Accents and emoji stay.
- **Refused addresses are logged on one line**, so an address with odd characters can't fake extra lines in the log.

- **A visitor could fake their address with `REAL_IP_HEADER=x-forwarded-for`.** The app read the first address in the header, which is whatever the visitor sends (the proxy adds the real one at the end), so they could get around rate limits and the limit on how many places a TV link works from. That setting is now ignored, and `TRUST_PROXY` reads the header from the end, as before. The headers the guides suggest weren't affected.
- **Another site on your domain could plant a sign-in cookie.** With two cookies of the same name, the app used the last, so a site on a subdomain could set one for the whole domain and sign a member into a different club account without them noticing. Over HTTPS the cookie is now `__Host-vhs_session`, which browsers only accept from your exact site, and it wins over any other.
- **The cookie name from before 1.2** (`mc_session`) is no longer accepted. Those sessions ended long ago.

- **Radarr alerts went to the club's Discord channel, which members read.** Alongside the admins' email and phone notification, problems like "Can't reach Radarr" were posted there, and they can hold your server's internal addresses, folder paths and the names of download tools, plus admin-only instructions. They now go to admins only.
- **The page's content rules allowed live connections to any website.** Live connections are now limited to your own site, and so are where forms can send and the page's base address; no other site may frame the club. This only matters as a backstop, if a bug ever let someone put script into a page.
- **The subtitle upload (up to 8 MB) was read before checking who sent it.** It's now only read for a signed-in admin; anyone else is turned away first.

- **The secret key files were made readable by the "users" group at every start.** The app writes its secret key (`.settings.key`, which decrypts the club's saved passwords) and its phone-notification key (`.vapid.json`) readable by itself only, but the start-up folder fix then gave the group read and write too. On Unraid every network (SMB) user is in that group. Both now stay readable by the app only, and are tightened back at the next start.
- **A shared media or backups folder had every file's owner and permissions changed at every start.** If Media or Backups pointed at a folder used for other things (a whole movie library, a general backups share), each start changed the owner of everything in it, up to 8 folders deep, and read through all of it, which on Unraid wakes every disk it's on. A mapped folder holding more than 2,000 files and folders is now left as it is, with a warning in the log; counting stops as soon as it's past that. The app's own data folder and converted copies are fixed as before.
- **`PUID=0` ran the whole app as root without a word.** It still does, but the log now warns at every start.

### Fixed

- **On IPv6, one viewer could show up twice on the Streams page.** Streams were told apart partly by the viewer's whole address, and devices switch to a fresh private IPv6 address every few hours, so a viewer could split into two streams mid-movie. They're now told apart by home network, as TV links already are. Still only a tag is kept in memory, never an address. (The unused per-address tag was removed.)
- **A moved second watch night could stay at its old time in members' calendars.** The calendar invite kept the same event ID but nothing marked it as newer, so Google Calendar, Outlook and Apple Calendar could keep the old date. Invites now carry a version number that goes up each time one is made, so opening the updated invite moves the event.
- **"Vote again" threw out everyone's genre votes without telling them.** Members who had already voted thought they were done, so the re-run vote closed with few or no votes (and a random genre), or, with no time limit, waited until an admin closed it. Members now get a "Genre reset, vote again" message through the same channels as "voting is open" (Discord, phone notifications, email, whichever are on for voting), and the admin's confirmation says so.

- **A damaged or unreadable notification key silently cut off every phone and browser.** If `.vapid.json` in the data folder couldn't be read (damaged, or wrong permissions), the app quietly wrote a new key over it. Every device had signed up with the old one, so all notifications were refused, and turning them off and on in My settings didn't help, because the device kept its old sign-up. Now a new key is only made on first start. A damaged one is set aside (as `.vapid.json.damaged-…`) and replaced, with a warning in the log. One that can't be read is never overwritten: notifications stay off, the log explains the fix, and Settings > Notifications says so. And pages now notice when their device signed up with a key the server no longer has, and sign it up again on their own (no prompt), removing the old sign-up from the server, so after any key change devices recover the next time members open the club.
- **Reaction emojis are escaped on the watch page.** They come from your own `REACTIONS` setting, so this wasn't a security risk, but one containing a quote mark or `<` would have broken the reaction buttons.
- **The offline page's Try again button did nothing, and it blamed the member's connection.** The button used inline code, which the app's own security rules block, so pressing it did nothing. It's now a plain link to the club. The page also said "You're offline" when the phone was online but the app couldn't be reached (restarting after an update, say); it now says "Can't reach VHS Time right now. Check your connection, or the club may be restarting." The background worker's stored copy is renewed so devices pick this up.
- **Switching languages quickly in the Subtitles window could show the wrong language's results.** An older search wasn't cancelled, so if the English answer arrived after the French one, the list showed English subtitles under "French", and choosing one saved an English file labelled French. Answers to older searches are now ignored.
- **Uploading a subtitle file always saved it as English.** "Upload a file instead" ignored the language picker, so German subtitles were saved as `Movie.en.srt`. The file is now saved as the language chosen.
- **Subtitles were always labelled English, in the player and on the TV.** The browser's subtitle track and the track sent to a Chromecast were fixed to English, so German or Spanish subtitles showed as English in the player's menu, on the TV and to screen readers. The language is now taken from the file's name (`Movie.de.srt`, from downloads and uploads alike) and the track is labelled in that language: "Deutsch", "Español", "Português (Brasil)". Files with no language in their name, and subtitles pulled out of the video, stay "Subtitles" (English), as before.
- **Settings could save old values over newer ones.** The page loaded the settings the first time it was opened and reused that copy for the rest of the visit, so with two admins (or one admin on two devices, or after restoring a backup) it showed out-of-date values, and saving anything put them back over the newer ones. Settings is now loaded fresh each time it's opened.
- **The Settings page wiped what an admin was typing whenever anything happened in the club.** Every change (a vote, a review, a download moving along) refreshed open pages, and Settings was redrawn from the last saved settings, so typed but unsaved values vanished mid-sentence and the cursor jumped out of the field. Settings is now only drawn when it's opened and by its own buttons, as Reviews, Library and Streams already were.
- **After the connection came back, pages could show out-of-date information.** When the app restarts (after an update, say), it catches up on what was due while it was off (a round that ended, a turn that timed out) and tells every page, but no page has reconnected yet to hear it. Reconnecting pages rejoined the watch room but didn't refresh, so members kept seeing the old round until the next change or a reload. Pages now refresh once whenever the connection comes back after a drop (not on the first connection).
- **When the quality levels gave up mid-movie, playback jumped back to the start.** After repeated serious errors (very flaky Wi-Fi, say) the player switches to the single prepared file, but it loaded it from scratch: the movie went back to 0:00 and stopped. It now carries on from the same moment, playing or paused as it was, without telling the group it paused or jumped, as switching quality on an iPhone already did.
- **A chat message sent while the connection dropped was silently lost.** The box cleared as if it had sent, but the message only went out once the connection was back, before the page had rejoined the watch room, so the server dropped it and nobody saw it. Now, until the page is connected and back in the room, the message stays in the box and the page says "Reconnecting... your message wasn't sent yet. Press Enter again in a moment."
- **The Library's wording about removed files.** Members were always told "Older movies are removed to free up space", even with `AUTO_CLEANUP=false`; that's now only said when cleanup is on. In the admin's Library, an older movie whose file cleanup let go is labelled "older movie, file no longer used" instead of "file removed to save space", which wasn't true when the media folder looks like a main library (the file is only unlinked there).
- **Pressing Send twice could send twice.** The pop-up forms (Email members, Notify members, changing a file, and the rest) didn't block their button while working, so clicking **Send** again during a slow send emailed or notified every member twice. While a form is working, its button is now greyed out and further presses are ignored; after an error it comes back for another try.
- **Dangerous questions started with the red button selected.** "Remove Bo?", "Finish the round?" and the like opened with the confirming button focused, so a stray Enter or space press confirmed straight away. They now start on **Cancel**; ordinary questions still start on OK.
- **A server hiccup sent members to sign in, or blamed their settings.** When the page loads it asks the server who you are, and any failure counted as "not signed in". During a restart after an update, members were bounced to the sign-in address (also down) and landed on the proxy's error page. Right after signing in, a hiccup showed "couldn't keep you signed in, check PUBLIC_URL and cookies", which sent admins looking for a settings problem that didn't exist. Now only a clear "not signed in" goes to sign-in: the app saying so, or a front-door proxy (Authentik forward auth) redirecting to its sign-in page. If the app can't be reached, the page says "Can't reach the club right now. It may be restarting", with **Try again**, and keeps trying by itself every few seconds, so after an update it comes back on its own. The server checks the sign-in on every request either way.
- **The sign-in screen always said "A movie every two weeks"**, whatever `CLUB_INTERVAL_DAYS` was. It now says "every week", "every two weeks" or "every 10 days" to match, using the same wording as the welcome screen.
- **Changing a movie's file in the Library had no safeguards.** Saving it without changing anything prepared the movie again from scratch, stopping playback for everyone until it was done (an hour, for a converted movie), and there was no warning when the club was watching it. Saving the same file now does nothing, unless its preparation had failed, in which case it's tried again. When it's the movie being watched right now, the window says that changing its file stops playback for everyone, as **Prepare again** does.
- **Cleanup could delete movies from your main library.** If the media folder was set to your main Plex or Jellyfin library and movies were attached straight from it, cleanup deleted each one two rounds later. The `.env` example and the template warned about it, but the loss couldn't be undone. Now, when the media folder looks like a main library (more than 20 videos in it that no club movie is using; a club-only folder holds this round's and last round's movies, plus a few waiting to be attached), cleanup never deletes a movie attached by hand: only the app's own converted copies and what it downloaded or copied in itself through Radarr. The movie's link to the file is still cleared. The log and the status card's Cleanup tile say why. A club-only media folder is cleaned up as before.
- **Subtitle files saved in UTF-16 showed as junk, or were refused.** Some Windows tools save `.srt` files in UTF-16. One placed next to a video showed garbled text, and uploading one was refused as "not a subtitle file". Both now work, in either byte order.
- **Attaching a file by hand during a Radarr download could get that file deleted.** Cancelling the download told Radarr to remove the movie and delete its files, which means its whole folder inside the VHS Time folder (the media folder). A file put there by hand, say after Radarr got stuck on "manual import required", vanished seconds after being attached. When a file is attached by hand, the download is still cancelled, but Radarr now keeps its files. **Stop** and **Change the pick** still clean up the download's files.
- **Copying a movie from the library could fill the disk.** A 4K file can be 50 GB or more, and the copy ran until the disk was full before failing, which on Unraid is often the cache drive other apps write to. The copy now only starts if the media folder's disk has room for the movie plus 2 GB, and otherwise the Library says how much space it needs and how much is free.
- **Some club names made every Discord post fail.** Posts are sent under the club's name, and Discord turns down webhook names containing "clyde" or "discord" (any case) or longer than 80 characters, so a club called, say, "Discord Movie Night" had every post refused, including the Test button, with only "Discord answered with an error (400)" to go on. Such a name is now left off, so Discord shows the name the webhook was given in Discord, and long names are shortened to 80 characters.
- **A frozen video conversion blocked every movie after it.** ffmpeg had no time limit, so if it hung (a GPU driver freezing during HDR tone mapping, say), that movie sat at "Converting file for stream" forever, every later movie waited behind it, and the app resumed the same job after a restart. A watchdog now stops a conversion once, for 15 minutes, its position in the movie hasn't moved forward and its output hasn't been written to; the next method is then tried, ending with the CPU, as for any other failure. Watching the output too means ffmpeg's long final rewrite of a big file (position at the end, file still being written) is left alone, and a slow conversion is never stopped. Pulling subtitles out of a video, which reports no progress, gets 30 minutes in all.
- **A mail password set in `.env` lost all its spaces.** The Settings page already kept spaces in any password except Google's grouped app passwords, but `SMTP_PASSWORD` (and `SMTP_PASSWORD_FILE`) had every space removed, so a password with a space in it could never log in. Both now use the same rule. A password file only loses its final line break.
- **Mistakes in the SMTP settings in `.env` went unnoticed.** A `SMTP_PORT` like `58 7` quietly became 587, a `SMTP_SECURE` like `ture` quietly became "no", and an unreadable `SMTP_PASSWORD_FILE` was reported as a missing password. The app still starts, but email now stays off until they're fixed (rather than guessing), the log says which setting is wrong and why, and Settings shows **Not working** on the Email card and status tile with the same details.
- **"Test" on the Movie info card saved typed keys even when they were refused.** A wrong TMDB or OMDb key replaced the working one, so search fell back to another source, or stopped working if that was the only one. A typed key that passes is still kept; one that's refused is thrown away and the previous key stays, each key on its own. The card now says "the key you typed was refused, so it wasn't saved". The source choice is saved as before.
- **"Test" for OpenSubtitles could break a working setup.** The same problem as Radarr's: it saved the typed API key, username and password before testing them, and kept them when the test failed, so a typo quietly broke automatic subtitles. Values that work are still kept; if OpenSubtitles turns them down, the key, login and the automatic-subtitles switch you had before are put back.
- **"Test connection" for Radarr could break a working setup.** It saved the typed address and key before testing them (so the quality profiles and folders can load before you press Save), and kept them even when the test failed. A mistyped address, or a wrong key that still looked like one, replaced the working values at once, and a movie being downloaded started failing. Values that work are still kept, as before; if Radarr can't be reached with them, the address and key you had before are put back.

- **Reordering the pick line could take the turn away from whoever was picking.** During the picking stage, moving someone above the current picker on the Members page made them the picker on the spot: they got an "it's your turn" message, and the person already browsing movies wasn't told and couldn't pick. Now the person picking keeps their turn and the new order starts with the next round. Their turn still ends as usual when they pick, skip, run out of time, go on a break, are taken out of the rotation or are removed.

- **Some emails to the whole club could be refused by the mail server.** Every email to members ("Email members", "genre voting is open", "the movie is ready") opened its own connection to the mail server, all at the same moment. Gmail and most providers only allow a few at once, so with a larger club some were refused with "too many connections", and for the automatic emails a member could silently miss one (the failure only went to the container log). Emails now share at most 2 connections and go out one after another, a moment apart. When you change the mail settings, the old connection finishes what it's sending and is closed.

- **A shortcut in the media folder could lead out of it.** The check that a file is inside the media folder looked at its path, not where it really leads, so a shortcut (symlink) named like a movie but pointing elsewhere in the container (the app's key file, say) could have been attached and streamed to members, and one named like subtitles next to a movie would have been read and sent as subtitles. Shortcuts are now followed: one leading into the media folder or the movie library (`LIBRARY_PATH`) works as before, so linking movies from your library still does; one leading anywhere else is treated as if the file weren't there (not listed, not attached, not streamed, not read as subtitles).

- **A TV link could switch itself off partway through a movie on a home with IPv6.** A link works from at most 2 places, and every exact address counted as a place. But homes often have an IPv4 address and an IPv6 network, a TV may use either from one moment to the next, and IPv6 addresses change every few hours for privacy, so one Chromecast could count as three places. A place is now a home's network: its IPv4 address, or its IPv6 /64. A TV at home stays within 2 places; a link passed to another home is still switched off. Still counted in memory only, without keeping addresses.
- **A TV link opened more than a TV needs.** TVs are only ever given the prepared MP4, but a link also served the adaptive-streaming playlist and every quality level. It now opens the MP4 and the subtitles only.
- **The security notes now say that TV links appear in your proxy's access logs** (and Cloudflare's), since a TV can't sign in and the link's secret is in its address: keep those logs private, and use Revoke all if they leak.

- **Settings could end up half-saved.** Save sends every card at once, and they were saved one after another: a value refused in a later card (say, a reminder after the pick deadline) showed an error, but the cards before it (Discord, notifications, subtitles, movie info, Radarr, email and its password) had already been saved, and the ones after hadn't. Saving is now all-or-nothing: if anything is refused, nothing changes, and the error names that one field. The Radarr check that follows a change now only runs once the save has gone through.
- **Email passwords with spaces were saved without them.** Every space was removed, for Google's app passwords (shown as `abcd efgh ijkl mnop`), so a real password containing spaces was saved wrong and email couldn't sign in. Only a password in Google's four-groups-of-four shape loses its spaces now; anything else is saved exactly as typed.

- **ffmpeg was handed members' email addresses, and secrets under unusual names would have slipped through.** ffmpeg (which reads downloaded movie files) was already started without the app's passwords and keys, recognised by name. It now also gets no email addresses (`ADMIN_EMAILS`, `ALLOWED_EMAILS`, `SMTP_USER`), usernames or service addresses (`RADARR_URL`), and the name check catches more kinds of secret (`…_PASS`, `…PRIVATE…`, `…CREDENTIALS`, `…AUTH…`, `…COOKIE…`, `…PASSPHRASE`). Graphics-card settings still get through. The code comment and the security notes no longer overstate this: it keeps them out of ffmpeg's errors and crash reports, but an ffmpeg tricked into misbehaving runs as the app's user and could still read them; the container and `no-new-privileges` are what limit that.

- **A damaged database was backed up as if it were fine.** Nothing checked the copy, so scheduled backups of a corrupted `club.db` reported "Saved", and with `BACKUP_MAX_COUNT` they would gradually push out the last good backups; when the damage made the copy fail, the message was SQLite's own "database disk image is malformed". Each backup now runs SQLite's health check first: a damaged database isn't backed up, no older backup is removed, and Settings, the log and the backup email say the database is damaged and to restore from the newest good backup.
- **The key files inside backups could be read by the "users" group.** Backups saved `.settings.key` and `.vapid.json` readable by the app's group, and the start-up folder fix then made them group-writable too; on Unraid every network (SMB) user is in that group. They're now readable by the app's user only, in new backups and, at the next start, in existing ones. Copy them as root (Unraid's terminal or file manager).
- **A backup's RESTORE.txt only fitted Compose installs** ("docker compose down", ".env next to docker-compose.yml"). It now gives the steps for the Unraid template (the Docker tab, the template's fields) and for Compose.
- **Backups were named by the container's clock (usually UTC),** so one made at midnight in New York was named `…-050000` while the schedule is set in the club's time zone. They're now named by the club's clock (`CLUB_TIMEZONE`).

- **A database that couldn't be opened crashed the app with a stack trace**, again at every restart. If `club.db` can't be opened at start (a data folder the app may not write to, a full disk, a damaged file, a share that isn't there), the app now stops with one message naming the file, the reason and what to do: check the folder's owner and that it isn't read-only, free up space, restore `club.db` from a backup, or check the Data path. It never repairs, deletes or replaces `club.db`, so nothing is lost; once the cause is fixed, the next restart starts normally.

- **Typos in `.env` were quietly turned into defaults, or into something worse.** A `WATCH_NIGHT_HOUR` like `9pm` became "not a number", and working out the watch night failed when a movie became ready. Only the exact word `false` turned `AUTO_CLEANUP` off, so `no` or `off` left cleanup on, deleting old movie files. A `CLUB_TIMEZONE` like `America/New York` quietly became UTC, moving every deadline, watch night and email time. A `FFMPEG_MAX_HEIGHT` like `1080p` turned the size limit off. A `PUBLIC_URL` without `https://` broke sign-in with a confusing error from the provider. Each of these, and the other number and yes/no settings, is now checked at start: the app refuses to start and says exactly what to fix, listing every problem at once.
- **`TRUST_PROXY` and `COOKIE_SECURE` only understood a lowercase `true`.** `True` or `yes` turned them off, so the app stopped seeing members' real addresses, or the sign-in cookie lost its HTTPS-only protection. Both now take the usual yes/no spellings in any case.
- **The log's advice for `REAL_IP_HEADER=x-forwarded-for`** suggested `TRUST_PROXY=2` for Nginx Proxy Manager behind Cloudflare. With Nginx Proxy Manager it's `REAL_IP_HEADER=x-real-ip`, as Settings > Status and the guide say; `TRUST_PROXY=2` is for Caddy, Traefik or nginx behind Cloudflare.

- **Saved passwords could stop working with no word why.** Everything saved in Settings (email password, Discord webhook, Radarr, TMDB and OMDb keys, subtitles login) is encrypted with one key. If that key changed (a database restored without its `.settings.key`, a new or different `SETTINGS_KEY`, a deleted key file), they all read as empty: email, Discord, Radarr and the rest just stopped, and Settings showed them as not set. Now the log at start and **Settings > Status** list the ones that can't be unlocked and say what to do.
- **A damaged or unreadable settings key was used anyway, or replaced.** An empty or cut-short `.settings.key` made saving a password fail with "Invalid key length" and made every saved one read as empty; one that couldn't be read made the app try to write a new key, which would have locked the saved passwords away for good. The key is now only made when there's none, never written over an existing file, and checked: otherwise the app stops at start with a message saying what's wrong and what to do.

- **Two reviews saved in the same millisecond were listed in no fixed order,** which made a test fail now and then (GitHub's checks could too). The newest is first as before, and for an exact tie, the one written later.
- **A test of how quickly the backup schedule is worked out could fail on a busy machine** (normally 70–135 ms, against a 150 ms limit), so GitHub's checks could fail now and then for no real reason. It now takes the best of three tries against a 1-second limit, which still catches a real slowdown. The app itself is unchanged.
- **Backup schedule: a second range or step was quietly dropped.** `1-5-7` was read as `1-5`, and `0-30/5/2` as every 5 minutes. Both are now refused, with the reason.
- **Backup schedule: "every other day" plus a weekday ran too often.** With a day of the month like `*/2` and a weekday, the schedule ran on either (every odd date, and every Monday); as in standard cron, a day field starting with `*` now means both must match (odd-dated Mondays). Two plain values (`13` and `fri`) still mean either, as in cron.
- **Backup schedule: `@yearly`, `@annually` and `@midnight` now work,** and an unknown shortcut says which ones do, instead of "a schedule has 5 parts; this one has 1".
- **Backup schedule: the night the clocks go back,** a time that happens twice (1:30) was listed twice in the next runs, though it only runs once. It's listed once.
- **Two first sign-ins with the same name at the same moment:** the second got "Something went wrong". It now joins with the next free name ("name 2").
- **Sign-in, an unreadable settings document:** when the issuer address returns something other than the provider's settings (a web page, a Cloudflare check), the log now says so and to check `OIDC_ISSUER`, instead of a vague "Something went wrong starting sign-in".
- **Unraid template: the app restarts after a crash.** It had no restart policy, so on Unraid (where autostart only applies when the server boots) a crash left the club down until someone started it.
- **Settings > Status > Visitor addresses** now says what a wrong proxy setting breaks and exactly what to change. When the app sees Cloudflare's addresses, a TV link (which only works from two places) can switch itself off partway through a movie, because Cloudflare reaches the app from many addresses. The card now says so, and gives the fix for each setup: `REAL_IP_HEADER=x-real-ip` with Nginx Proxy Manager, or `TRUST_PROXY=2` with another proxy behind Cloudflare, with the matching names on Unraid's template. It no longer presents an ignored `REAL_IP_HEADER=x-forwarded-for` as the header in use. The proxy guide, `.env.example` and the template describe `TRUST_PROXY=2` the same way.
- **Members page, help text:** it said admins come from the admin group in `.env` even when they come from `ADMIN_EMAILS` (Google and similar providers). It now says which rule your club uses: the group, the email list, or both. Only admins are told, and only which rule is in use, never the group's name or the addresses.
- **Members page, the rotation column** was headed "Picks"; it's now "Rotation", and the column headings are marked as such for screen readers.
- **Members page, online status** was only a coloured dot (with a tooltip screen readers usually skip). Screen readers now hear "online" or "offline" after each name. Nothing changes on screen.
- **Members page, moving someone:** a quick double tap on ↑ or ↓ moved them two places. It now moves them once.
- **Watch page, opening it again and again** added another full-screen listener and two more size watchers each time, never removed (6 visits: 12 watchers). The previous set is now removed first. Harmless in short visits; it mattered for someone who keeps the app open and switches tabs a lot.
- **Watch page in Firefox:** the invisible button over Firefox's own full-screen button (which opens the app's full screen, with the chat button) is now only used when the video is at least 480 pixels wide. On narrower videos, such as on a phone, Firefox rearranges or drops its controls, so the invisible button could sit over the wrong control or nothing. Narrow videos use Firefox's own full screen.
- **Watch page, the resize corner for keyboard and screen reader users:** it was announced as a slider but never said how big the video was, so pressing an arrow key changed the size without saying what happened. It now gives its range, its position, and that position in words ("smallest", "smaller than normal", "normal size", "larger than normal", "largest"), and explains its keys. The keys now work like any slider: Right or Up for bigger, Left or Down for smaller (Up used to make it smaller), and Home and End for smallest and largest. Dragging with the mouse and double-clicking to reset are unchanged.
- **The Unraid guide:** it said to add the template under **Template Repositories** on the Docker tab, which Unraid removed in 6.10. It now gives a one-line command that downloads the template, or the Apps tab once VHS Time is listed in Community Apps.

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
