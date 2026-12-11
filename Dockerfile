# ---- build stage: install production dependencies (compilers are only a fallback
# for better-sqlite3 when no prebuilt binary matches) ----
FROM node:22-trixie-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# With a package-lock.json (see docs/configuration.md, "Pinned package versions") every build installs exactly the same versions;
# without one it installs the newest versions package.json allows.
COPY package.json package-lock.json* ./
# The lock file pins exact versions; if it's missing or out of date (e.g. after package.json changed), fall back to npm install.
RUN if [ -f package-lock.json ] && npm ci --omit=dev --no-audit --no-fund; then :; \
    else npm install --omit=dev --no-audit --no-fund; fi

# ---- runtime stage ----
FROM node:22-trixie-slim
# Folders inside the container. The same with Compose or a plain docker run / Unraid template: map your folders onto them.
# Backups go to /data/backups unless BACKUP_DIR says otherwise.
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    MEDIA_DIR=/media \
    LIBRARY_DIR=/library \
    NVIDIA_DRIVER_CAPABILITIES=compute,video,utility,graphics
# ffmpeg 7 (Debian 13) has libplacebo for HDR / Dolby Vision tone mapping. libvulkan1 lets it use the NVIDIA card;
# mesa-vulkan-drivers is a CPU stand-in so tone mapping still works (slowly) without a GPU. The glvnd/X11 libraries are what
# NVIDIA's Vulkan driver (mounted in by the NVIDIA runtime with the "graphics" capability) needs in order to load.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libvulkan1 mesa-vulkan-drivers libglvnd0 libglx0 libegl1 libx11-6 libxext6 \
 && rm -rf /var/lib/apt/lists/*
# Intel and AMD GPUs (FFMPEG_HWACCEL=qsv or vaapi): VAAPI video drivers and Intel's Quick Sync runtime. Each one is
# optional: one that isn't available is skipped, so it can never break the build. (Intel's full driver is in Debian's
# "non-free" section; the free one is the fallback.) Not needed for NVIDIA or CPU-only, but harmless there.
RUN if [ -f /etc/apt/sources.list.d/debian.sources ]; then sed -i 's/^Components: main$/Components: main non-free/' /etc/apt/sources.list.d/debian.sources; fi \
 && apt-get update \
 && (apt-get install -y --no-install-recommends intel-media-va-driver-non-free || apt-get install -y --no-install-recommends intel-media-va-driver || echo "Skipped: Intel VAAPI driver") \
 && for p in mesa-va-drivers libvpl2 libmfx-gen1.2 vainfo; do apt-get install -y --no-install-recommends "$p" || echo "Skipped optional package: $p"; done \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
# every server file (*.js), so a new one can never be left out of the image
COPY package.json server.js entry.js ./
COPY src ./src
COPY public ./public
RUN mkdir -p /data /media /library
# No USER line: entry.js starts as root only to give the data and media folders to PUID:PGID (99:100 by default),
# then switches to that user before the app starts.
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "entry.js"]
