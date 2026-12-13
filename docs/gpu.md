# Graphics cards for video conversion

Out of the box, VHS Time converts video on the CPU. That works everywhere, but a 2-hour movie can take as long as the movie itself (or longer for 4K). A graphics card makes it several times faster. Set it up once in `.env` (plus one small file for Intel and AMD):

| GPU | `.env` | Also needed |
|---|---|---|
| None | `FFMPEG_HWACCEL=none` (default) | nothing |
| **NVIDIA** | `DOCKER_RUNTIME=nvidia` and `FFMPEG_HWACCEL=nvenc` | NVIDIA driver + NVIDIA Container Toolkit on the host |
| **Intel** (Quick Sync) | `FFMPEG_HWACCEL=qsv` | `/dev/dri` passed into the container ([below](#intel-and-amd-pass-in-devdri)) |
| **AMD** | `FFMPEG_HWACCEL=vaapi` | `/dev/dri` passed into the container ([below](#intel-and-amd-pass-in-devdri)) |

Then recreate the container (`docker compose up -d`) and open **Settings > Status**. The Conversions tile says **GPU ok** with the kind of GPU, or why it isn't working. **If the GPU ever fails on a file, that file is converted on the CPU instead**, so a wrong setting slows things down but never stops the club. The same goes for a conversion that freezes (say, a GPU driver hang): once it has neither moved forward nor written anything for 15 minutes, it's stopped and the next method is tried, so one stuck file can't hold up every movie after it. Slow conversions are never stopped.

---

## NVIDIA

- **Unraid:** install the **Nvidia Driver** plugin (Community Apps) and reboot.
- **Linux:** install the NVIDIA driver and the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/install-guide.html), then `sudo nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker`.
- **Windows (Docker Desktop):** see [windows.md](windows.md): Docker Desktop doesn't use `runtime: nvidia`.

`.env`:

```
DOCKER_RUNTIME=nvidia
FFMPEG_HWACCEL=nvenc
```

**HDR and Dolby Vision** are tone-mapped to normal video with libplacebo on the card. That needs Vulkan, which the compose file already asks for (`graphics` in `NVIDIA_DRIVER_CAPABILITIES`). **Dolby Vision profile 5** files can only be converted this way; if it fails, they stop with a message rather than producing a purple-and-green copy.

**Check it:** `docker exec vhs-time nvidia-smi` should list the card (use your `CONTAINER_NAME`), and `nvidia-smi` on the host shows ffmpeg working during a conversion.

---

## Intel and AMD: pass in `/dev/dri`

Intel and AMD GPUs are reached through `/dev/dri`. Pass it into the container with a small extra file, so updates to the app never undo it:

1. Copy `docker-compose.override.example.yml` to **`docker-compose.override.yml`** in the same folder. It contains:

   ```yaml
   services:
     vhs-time:
       devices:
         - /dev/dri:/dev/dri
   ```

   Docker Compose reads `docker-compose.override.yml` automatically. It isn't part of the app files, so updates never overwrite it.

2. Set `FFMPEG_HWACCEL=qsv` (Intel) or `FFMPEG_HWACCEL=vaapi` (AMD) in `.env`.
3. `docker compose up -d`.

The app joins the group that owns the GPU device by itself, so there's no `group_add` or permission change to make.

**Unraid:** install **Intel GPU TOP** (Intel) or **Radeon TOP** (AMD) from Community Apps, so `/dev/dri` exists on the host. If your stack runs from Compose Manager and the override file isn't picked up, add the two `devices` lines under the service in the compose editor instead (and again after an update).

**More than one GPU?** Each has its own `/dev/dri/renderD…` device. Set `VAAPI_DEVICE=/dev/dri/renderD129` (for example) to pick another one.

### Intel Quick Sync (`qsv`)

Tried in this order, the first that works is used:

1. **Quick Sync for everything** (unpacking, scaling, encoding: frames never leave the GPU)
2. **VAAPI for everything** (the same, through Intel's VAAPI driver)
3. **CPU unpacking, GPU encoding**
4. CPU only

Works on most Intel CPUs from the last ten years with integrated graphics (and Arc cards). Very new formats like AV1 need a recent chip to *unpack* on the GPU; older chips still encode on the GPU after the CPU unpacks.

### AMD (`vaapi`)

The same order, without the Quick Sync step. Works with most Radeon cards and Ryzen APUs through the Mesa driver included in the image.

### HDR on Intel and AMD

HDR and Dolby Vision files are tone-mapped with libplacebo and encoded on the CPU, so they take longer than on NVIDIA. Normal (SDR) movies, which are most of them, use the GPU.

### Check it

- **Settings > Status** shows "Intel Quick Sync encoding works", "GPU encoding (VAAPI) works", or the error.
- `docker exec vhs-time ls -l /dev/dri` should list `card0` and `renderD128`.
- `docker exec vhs-time vainfo` lists what the GPU can do (look for `VAEntrypointEncSlice` next to `H264`).
- During a conversion, `intel_gpu_top` (Intel) or `radeontop` (AMD) on the host shows the GPU working.
