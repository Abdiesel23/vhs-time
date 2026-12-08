# Running VHS Time on Linux (Docker)

Works on any Linux machine with Docker: Ubuntu, Debian, Fedora, a Raspberry Pi 4/5 (64-bit), a VPS, or a NAS that runs Docker (Synology Container Manager, TrueNAS, OpenMediaVault).

## 1. Install Docker

Docker Engine with the Compose plugin ([docs.docker.com/engine/install](https://docs.docker.com/engine/install/)). Check with `docker compose version`.

## 2. Get the app

```bash
git clone https://github.com/<you>/vhs-time.git
cd vhs-time
cp .env.example .env
chmod 600 .env          # it holds passwords
```

## 3. Set your user and group (important)

The defaults (`PUID=99`, `PGID=100`) are Unraid's. **On ordinary Linux, use your own user**, so you can open and manage the files the app creates:

```bash
id -u    # usually 1000
id -g    # usually 1000
```

In `.env`:

```
PUID=1000
PGID=1000
```

On Synology, use the user that owns your shared folder (`id <username>` over SSH; often `1026:100`).

## 4. Fill in `.env`

At least `PUBLIC_URL`, the `OIDC_…` settings ([authentication.md](authentication.md)), `CLUB_TIMEZONE`, and the folders:

```
DATA_PATH=./data                  # database and settings (default)
MEDIA_PATH=/srv/media/vhs-time    # only for the club: old movies in it are deleted automatically
LIBRARY_PATH=/srv/media/movies    # optional: your movie library, read-only, for Radarr copies
```

## 5. Start it

```bash
docker compose up -d --build
docker compose ps            # "healthy" after about 20 seconds
docker compose logs -f       # to watch it start
```

Then put a reverse proxy with HTTPS in front ([reverse-proxy.md](reverse-proxy.md)) and set `TRUST_PROXY=true`.

## Graphics card (optional)

NVIDIA, Intel and AMD are all supported: see [gpu.md](gpu.md).

## Updating

```bash
docker compose down
git pull                     # or replace the files with the new release
docker compose up -d --build
```

`.env`, `data`, `media` and `docker-compose.override.yml` are kept. Save a backup first (**Settings > Backups**, see [Backups](admin.md#backups)).

## Raspberry Pi and other ARM boards

The image builds on 64-bit ARM. There's no GPU encoding there, so conversion uses the CPU: keep the default 1080p limit, or lower it to 720p in Settings > Video quality, and consider turning off the extra quality levels.
