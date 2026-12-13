'use strict';
// Starts the app the way Unraid apps usually do: the container starts as root only long enough to make sure the folders
// it writes to (data, media, converted copies, backups) belong to PUID:PGID (99:100, nobody:users, by default) and are writable
// by that user and group (see src/folders.js for what is and isn't changed). Then it drops to that user for good and
// starts the app. So folders that Docker created as root, or files copied in by another user, never stop the app again,
// and no chmod 777 is needed.
const fs = require('fs');
const path = require('path');

// An empty or invalid value (PUID= in .env) means the default, never 0 (root).
const idFrom = (v, fallback) => (/^\d+$/.test(String(v ?? '').trim()) ? Number(v) : fallback);
const PUID = idFrom(process.env.PUID, 99);
const PGID = idFrom(process.env.PGID, 100);

const dataDir = process.env.DATA_DIR || '/data';
if (process.getuid && process.getuid() === 0 && PUID === 0)
  console.warn(
    'Warning: PUID=0, so the whole app runs as root. Anything that went wrong in it could then change any file the container can reach. Remove PUID (it then runs as 99, nobody) unless you really need root.',
  );
if (process.getuid && process.getuid() === 0 && PUID !== 0) {
  const { fixFolders } = require('./src/folders');
  const { fixed } = fixFolders({
    own: [dataDir, process.env.CONVERT_DIR],
    shared: [process.env.MEDIA_DIR || '/media', process.env.BACKUP_DIR],
    secrets: [path.join(dataDir, '.settings.key'), path.join(dataDir, '.vapid.json')],
    secretNames: ['.settings.key', '.vapid.json'], // the copies inside backups too
    uid: PUID,
    gid: PGID,
  });
  if (fixed)
    console.log(`Fixed the owner or permissions of ${fixed} file(s) in the app's folders (now ${PUID}:${PGID}).`);
  // Intel / AMD GPU: the render device (/dev/dri/renderD128) belongs to a group such as "render" or "video", whose number
  // differs between systems. Joining whatever group owns the devices that were passed in lets the app use the GPU.
  const groups = new Set([PGID]);
  try {
    for (const n of fs.readdirSync('/dev/dri')) {
      try {
        const g = fs.statSync(path.join('/dev/dri', n)).gid;
        if (g !== 0) groups.add(g);
      } catch {
        /* skip */
      }
    }
  } catch {
    /* no GPU passed in */
  }
  process.setgroups([...groups]);
  process.setgid(PGID);
  process.setuid(PUID);
}

require('./server.js');
