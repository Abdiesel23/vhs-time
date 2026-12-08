# Running VHS Time on Windows

## With Docker Desktop (recommended)

1. **Install [Docker Desktop](https://www.docker.com/products/docker-desktop/)** with the WSL 2 engine (the default).
2. **Get the app:** download the release zip and unzip it, for example to `C:\vhs-time`.
3. **Create `.env`:** copy `.env.example` to `.env` and fill it in. Write Windows paths **with forward slashes**:

   ```
   PUBLIC_URL=https://movies.example.com
   MEDIA_PATH=C:/vhs-time/media
   LIBRARY_PATH=D:/Movies           # optional
   CLUB_TIMEZONE=America/New_York
   ```

4. **Keep the database off the Windows drive.** The database relies on file locking that Docker Desktop's sharing of Windows folders doesn't handle well (it can lead to "database is locked" errors, or worse). Use a Docker volume for the data folder: create `docker-compose.override.yml` next to `docker-compose.yml`:

   ```yaml
   services:
     vhs-time:
       volumes:
         - vhs-data:/data
   volumes:
     vhs-data:
   ```

   and leave `DATA_PATH` out of `.env`. (Movie files on Windows drives are fine.) To copy what's in the volume, see [Backing up](#backing-up).

5. **Start it** in PowerShell, in the app folder:

   ```
   docker compose up -d --build
   ```

6. Open `http://localhost:3000` to check it, then add HTTPS with a reverse proxy ([reverse-proxy.md](reverse-proxy.md)).

The user and group settings (`PUID`/`PGID`) don't matter on Windows.

### NVIDIA graphics card on Windows

Docker Desktop doesn't use `DOCKER_RUNTIME`. Instead, leave `DOCKER_RUNTIME` empty and add this to `docker-compose.override.yml`:

```yaml
services:
  vhs-time:
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
```

Then set `FFMPEG_HWACCEL=nvenc`. Normal movies are converted on the GPU. HDR and Dolby Vision tone mapping needs Vulkan, which is often missing under WSL; those files then use the CPU (Dolby Vision profile 5 files can't be converted). Intel and AMD GPUs aren't available to Docker Desktop.

## Without Docker

It's possible, but you set up what Docker otherwise does for you:

1. Install **Node.js 22** and **ffmpeg** (put it on the PATH, or set `FFMPEG_PATH` and `FFPROBE_PATH` to the `.exe` files).
2. In the app folder: `npm install`.
3. Make a settings file. **The folder names differ from Docker's `.env`:** use `DATA_DIR`, `MEDIA_DIR` and `LIBRARY_DIR` (not `…_PATH`), and `PORT` for the port.
4. Start it: `node --env-file=.env server.js`.

It won't restart after a reboot by itself (use NSSM or Task Scheduler for that), and you'll update it by replacing the files and running `npm install` again.

## Backing up

**Settings > Backups** saves copies of the database and keys. They go inside the data folder unless `BACKUP_PATH` says otherwise, and with the data in a Docker volume that's hard to reach, so set `BACKUP_PATH` in `.env` to a normal Windows folder (for example `C:/vhs-time-backups`). The backups then appear there as ordinary files you can copy anywhere.

To copy the whole volume by hand instead, from PowerShell in the app folder while the app is stopped:

```
docker compose down
docker volume ls                      # find the volume: the app folder's name, then _vhs-data
docker run --rm -v vhs-time_vhs-data:/data -v "${PWD}:/backup" alpine tar czf /backup/vhs-time-backup.tgz -C /data .
docker compose up -d
```

Keep backups private: they hold the key to the passwords saved in Settings.
