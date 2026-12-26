# Getting movies automatically with Radarr

When Radarr is switched on (admin **Settings > Radarr**), a pick is handled like this:

1. **Already in your library:** the file is **copied** from your library (mounted read-only) into the VHS Time media folder, whatever its quality, together with any subtitle files next to it. Your library is never changed.
2. **On your Radarr list without a file:** for the club's download, the movie is switched to the **VHS Time** profile (and monitored), so a profile like *Any* can't bring in a disc image or a 50 GB remux. Radarr downloads it into your library as usual, it's copied over as in step 1, and then the movie goes back on its own profile (and monitoring). The same happens if the club's download fails or is stopped. The round page says which profile it goes back to.
3. **Not in Radarr:** the app adds it to Radarr with the **VHS Time** quality profile and the **VHS Time folder** as its root folder. Radarr downloads it from Usenet and moves it straight into the VHS Time folder.

Then the file is converted (1080p, 6 Mbps, stereo) and the round opens by itself.

- **Delete the original:** with this setting on, the converted file replaces the download or copy, so each movie takes up space only once. Files you attach by hand are never deleted.
- **Remove from Radarr:** with this setting on, the movie is then removed from Radarr's list. The file stays. Because Radarr forgets it, it won't download the movie again after the app's cleanup deletes it.
- **While the download is waiting:**
  - Any release bigger than the size limit (16 GB), and any disc image (Radarr's BR-DISK quality, or a name with ISO, BDMV, COMPLETE.BLURAY and the like), is cancelled and blocked, and Radarr picks another. This covers every club download, including movies from your own list.
  - The search is repeated every few hours.
  - After a while, the optional second profile is tried.
  - The admins get an email if nothing has been found.
- **Taking over by hand:** attaching a file yourself, or pressing **Stop**, cancels the download and removes it from Radarr. For a movie from your own list, only its profile is put back: Radarr carries on as it would for your library.
- **Turning it off:** with Radarr switched off, everything works by hand as before.

## 1. The quality profile (in Radarr)

One profile is enough. Radarr ranks releases by the **order of qualities in the profile first**, so putting 1080p above 4K means it takes a 1080p release whenever one exists, and only falls back to 4K when there isn't one.

**Radarr > Settings > Profiles > Quality Profiles > +**

| Setting | Value |
|---|---|
| Name | `VHS Time` |
| Upgrades Allowed | **off**, so it never replaces a file it already grabbed |
| Language | **English** |
| Minimum Custom Format Score | `0` |

**Qualities:** tick only these, and drag them into this order (top = most wanted):

1. **Bluray-1080p**
2. **WEB 1080p** (the WEBDL-1080p / WEBRip-1080p group)
3. **Bluray-2160p**
4. **WEB 2160p**

**Leave unticked:** Remux-1080p, Remux-2160p, BR-DISK and Raw-HD (these are the 25–90 GB full-disc rips), plus HDTV, 720p, DVD and everything lower.

### Custom formats (Settings > Custom Formats > +)

Create these, then give them the scores shown in the **VHS Time** profile (the Custom Formats list at the bottom of the profile):

| Custom format | Condition | Score in VHS Time |
|---|---|---|
| **Too big for VHS Time** | Size: minimum `16`, maximum `1000` (GB) | `-10000` |
| **3D** | Release Title, regex `\b3D\b` | `-10000` |

The size format stops Radarr from even trying anything over 16 GB, and it only affects this profile. The app's **Largest download allowed** setting is a second safety net in case the profile is ever changed. It doesn't change anything in Radarr: the app checks each club download as it starts, and cancels and blocks one that's too big.

Optionally, also import TRaSH Guides' **BR-DISK** custom format and score it `-10000` here. It catches disc images whose names make them look like normal 1080p releases. The app turns those away too, but only once they start downloading.

About **Language = English:** releases Radarr can't confirm are English are skipped. For a foreign-language film this can mean nothing is found. If that happens, attach the file by hand, or use the optional second profile below.

### Optional second profile: "VHS Time (anything)"

The app can switch a movie to a second profile after a number of hours with nothing found. Make a copy of **VHS Time** called `VHS Time (anything)` and change it like this:

- Language: **Any**
- Also tick **Bluray-720p**, **WEB 720p**, **HDTV-1080p** and **DVD**, below the four above
- Keep the remuxes and BR-DISK unticked, and keep the same custom format scores

In the app, choose it as the **Second profile**. Leave it as **None** if you don't want this.

## 2. The folders

Radarr needs to write into VHS Time's media folder, and VHS Time needs to read your library.

**In Radarr's Docker template (Unraid > Docker > Radarr > Edit):**
- Add a path. Container Path: `/vhs-time`. Host Path: the same folder as `MEDIA_PATH` in VHS Time's `.env`.
- Set the variable **UMASK** to `002`, so files Radarr saves can be cleaned up by VHS Time.

**In Radarr:**
- Settings > Media Management > Root Folders > add `/vhs-time`.

**In VHS Time's `.env`:**
```
LIBRARY_PATH=/mnt/user/media/movies     # the host folder Radarr calls /movies (your main library)
RADARR_URL=http://192.168.1.50:7878          # optional: or type it into the app
RADARR_API_KEY=...                           # optional: Radarr > Settings > General > Security
```

**In VHS Time's `docker-compose.yml`:** nothing to change. The line that mounts your library (read-only, at `/library`) is already there and uses `LIBRARY_PATH`:
```yaml
      - ${LIBRARY_PATH:-${DATA_PATH:-./data}/library}:/library:ro
```
Make sure `LIBRARY_PATH` is your **real** library folder, and that it's set only once in `.env`. If the folder doesn't exist, Docker quietly creates an empty one and mounts that, and Settings then says your library isn't mounted. To check it, `docker exec <container> ls /library | head` should list your movies. (No library at all? Just leave `LIBRARY_PATH` out: an empty folder in the data folder is used, and Radarr downloads everything.)

**Permissions:** VHS Time runs as `PUID:PGID` (`99:100`, nobody:users, by default: Unraid's, the same as Radarr there) and fixes its folders' ownership itself each time it starts. Give VHS Time and Radarr the **same** user and group, with UMASK 002, so both can manage the club's files. On other Linux systems that's usually `1000:1000` for both.

Then recreate the VHS Time stack.

## 3. In VHS Time

1. Open **Settings > Radarr**.
2. Enter the address and API key, then press **Test connection**. This loads your profiles and root folders.
3. Choose these settings:
   - **Quality profile:** VHS Time
   - **Second profile:** None, or VHS Time (anything)
   - **VHS Time folder:** `/vhs-time`
   - **Your movie library:** `/movies`
4. Tick **Get picked movies with Radarr** and press **Save**.

Other settings in that card:

| Setting | Default | What it does |
|---|---|---|
| Start as soon as a movie is picked | on | Off: an admin presses **Get it with Radarr** on the round page |
| Use movies already in my library | on | Copy instead of download when you already have it |
| Largest download allowed | 16 GB | Bigger releases (and disc images) are cancelled and blocked as they start, for every club download |
| Switch to the second profile after | 6 h | Only if a second profile is chosen |
| Search again every | 6 h | Radarr only sees new posts on its own, so older ones need a fresh search |
| Email the admins if nothing is found after | 12 h | One email per movie |
| After converting, delete the original | on | Only for files the app got itself |
| Remove the movie from Radarr once it's handed over | on | Keeps your Radarr list clean, and prevents re-downloads after cleanup |

The status card at the top of Settings shows whether Radarr is reachable and whether the library mount is found.
