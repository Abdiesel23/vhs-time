# Running VHS Time on Unraid

VHS Time runs as a Docker Compose stack. Unraid's defaults (user `nobody`, group `users`: **99:100**) are the app's defaults, so permissions work without changes.

## 1. Install Compose Manager

From **Apps** (Community Applications), install **Docker Compose Manager**.

## 2. Put the app files in place

1. Download the latest release from GitHub (Code > Download ZIP, or the release's source zip).
2. Unzip it into a folder on the array or cache, for example `/mnt/user/appdata/vhs-time/`, so that `docker-compose.yml` is at `/mnt/user/appdata/vhs-time/docker-compose.yml`.

## 3. Create `.env`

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

## 4. Add the stack

In **Docker > Compose**, **Add New Stack**, give it a name, and under the gear's **advanced** options point its folder at `/mnt/user/appdata/vhs-time` (or paste the compose file and `.env` into the editor). Then **Compose Up**. The first start builds the image, which takes a few minutes.

## 5. Graphics card (optional)

- **NVIDIA:** install the **Nvidia Driver** plugin, then in `.env` set `DOCKER_RUNTIME=nvidia` and `FFMPEG_HWACCEL=nvenc`.
- **Intel:** install **Intel GPU TOP**; **AMD:** install **Radeon TOP**. Then pass `/dev/dri` in and set `FFMPEG_HWACCEL=qsv` (Intel) or `vaapi` (AMD). See [gpu.md](gpu.md).

## 6. Reverse proxy

Point Nginx Proxy Manager (or your proxy) at `http://<unraid-ip>:<PORT>`. Settings, Cloudflare and forward auth are in [reverse-proxy.md](reverse-proxy.md).

## Updating

1. **Compose Down** (with the current files still in place).
2. Replace the app files with the new release. Keep `.env`, `data`, `media` and any `docker-compose.override.yml`.
3. **Compose Up**. The image is rebuilt and the database is updated by itself.

Save a backup first for peace of mind (**Settings > Backups**, see [Backups](admin.md#backups)).

## Permissions

The app runs as **99:100** (`PUID`/`PGID`), the same as Radarr and most Unraid apps. On every start it gives its data and media folders to that user, and new files are group-writable (`UMASK=002`), so Radarr can manage them too. Don't add a `user:` line to the compose file.

