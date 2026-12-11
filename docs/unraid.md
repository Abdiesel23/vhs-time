# Running VHS Time on Unraid

There are two ways. Unraid's defaults (user `nobody`, group `users`: **99:100**) are the app's defaults either way, so permissions work without changes.

- **The template (easiest):** Unraid's normal **Add Container** page, with the published image. No files to download; updates come from the Docker tab.
- **A Compose stack:** builds the image from the app's files. Use it if you change the code, or prefer Compose.

## The template

1. **Add the template.** On the **Docker** tab, scroll to **Template Repositories** at the bottom, add `https://github.com/Abdiesel23/vhs-time`, and save. (Or put [`unraid/vhs-time.xml`](../unraid/vhs-time.xml) in `/boot/config/plugins/dockerMan/templates-user/` on the flash drive.)
2. **Add Container**, and choose **vhs-time** under Template.
3. **Fill in the fields at the top:**
   - **Web port**, **Data** and **Media** folders. Media is a folder only for the club: old movies in it are deleted automatically.
   - **Public URL**, **Sign-in issuer**, **client ID** and **client secret** (see [authentication.md](authentication.md)).
   - **Admin group** (Authentik, Authelia, Pocket ID), or **Admin emails** and **Allowed emails** (Google and others).
   - **Club time zone**.

   Everything else is under **Show more settings**, with the same defaults as `.env.example`: email, backup limits, Radarr, a separate backups folder, your movie library (read-only), and so on.
4. **NVIDIA graphics card:** install the **Nvidia Driver** plugin, add `--runtime=nvidia` to **Extra Parameters** (switch to Advanced View at the top), and set **Video conversion** to `nvenc`. Intel and AMD: set the **GPU device** to `/dev/dri` and **Video conversion** to `qsv` or `vaapi` (see [gpu.md](gpu.md)).
5. **Apply.** The image downloads and the container starts. Then set up your reverse proxy ([step 6](#6-reverse-proxy) below).

**Updating:** when a new release is out, the Docker tab shows **update ready**; click it (save a backup first, in **Settings > Backups**). To stay on one version instead, change the image's tag from `latest` to a version, e.g. `ghcr.io/abdiesel23/vhs-time:1.16.0`.

**Moving from the Compose stack to the template:** Compose Down, then fill in the template with the same **Data** and **Media** folders and the values from your `.env`. Your club carries on as before: everything it knows is in the Data folder.

## The Compose stack

### 1. Install Compose Manager

From **Apps** (Community Applications), install **Docker Compose Manager**.

### 2. Put the app files in place

1. Download the latest release from GitHub (Code > Download ZIP, or the release's source zip).
2. Unzip it into a folder on the array or cache, for example `/mnt/user/appdata/vhs-time/`, so that `docker-compose.yml` is at `/mnt/user/appdata/vhs-time/docker-compose.yml`.

### 3. Create `.env`

Copy `.env.example` to `.env` in the same folder and fill in at least the lines below. It must sit next to `docker-compose.yml`, which reads it directly; if Compose Up says the `.env` file wasn't found, that's why.

```
PUBLIC_URL=https://movies.example.com
OIDC_ISSUER=https://auth.example.com/application/o/vhs-time/
OIDC_CLIENT_ID=…
OIDC_CLIENT_SECRET=…
OIDC_ADMIN_GROUP=vhstime-admins
CLUB_TIMEZONE=America/New_York
DATA_PATH=/mnt/user/appdata/vhs-time/data
MEDIA_PATH=/mnt/user/data/media/vhs-time      # a folder only for the club: old movies in it are deleted
TRUST_PROXY=true
```

Optional lines: `LIBRARY_PATH` (your movie library, read-only, for Radarr copies), `PORT`, `CONTAINER_NAME`, a TMDB key (or add it later in Settings). The sign-in setup is in [authentication.md](authentication.md).

### 4. Add the stack

In **Docker > Compose**, **Add New Stack**, give it a name, and under the gear's **advanced** options point its folder at `/mnt/user/appdata/vhs-time` (or paste the compose file and `.env` into the editor). Then **Compose Up**. The first start builds the image, which takes a few minutes.

### 5. Graphics card (optional)

- **NVIDIA:** install the **Nvidia Driver** plugin, then in `.env` set `DOCKER_RUNTIME=nvidia` and `FFMPEG_HWACCEL=nvenc`.
- **Intel:** install **Intel GPU TOP**; **AMD:** install **Radeon TOP**. Then pass `/dev/dri` in and set `FFMPEG_HWACCEL=qsv` (Intel) or `vaapi` (AMD). See [gpu.md](gpu.md).

### 6. Reverse proxy

Point Nginx Proxy Manager (or your proxy) at `http://<unraid-ip>:<PORT>`. Settings, Cloudflare and forward auth are in [reverse-proxy.md](reverse-proxy.md).

### Updating the stack

1. **Compose Down** (with the current files still in place).
2. Replace the app files with the new release. Keep `.env`, `data`, `media` and any `docker-compose.override.yml`.
3. **Compose Up**. The image is rebuilt and the database is updated by itself.

Save a backup first for peace of mind (**Settings > Backups**, see [Backups](admin.md#backups)).

## Permissions

The app runs as **99:100** (`PUID`/`PGID`), the same as Radarr and most Unraid apps. On every start it gives its data and media folders to that user, and new files are group-writable (`UMASK=002`), so Radarr can manage them too. Don't add a `user:` line to the compose file.

