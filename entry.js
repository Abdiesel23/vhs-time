'use strict';
// Starts the app the way Unraid apps usually do: the container starts as root only long enough to make sure the folders
// it writes to (data, media, converted copies, backups) belong to PUID:PGID (99:100, nobody:users, by default) and are writable
// by that user and group. Then it drops to that user for good and starts the app. So folders that Docker created as
// root, or files copied in by another user, never stop the app again, and no chmod 777 is needed.
const fs = require('fs');
const path = require('path');

// An empty or invalid value (PUID= in .env) means the default, never 0 (root).
const idFrom = (v, fallback) => (/^\d+$/.test(String(v ?? '').trim()) ? Number(v) : fallback);
const PUID = idFrom(process.env.PUID, 99);
const PGID = idFrom(process.env.PGID, 100);

if (process.getuid && process.getuid() === 0 && PUID !== 0) {
  const dirs = [
    process.env.DATA_DIR || '/data',
    process.env.MEDIA_DIR || '/media',
    process.env.CONVERT_DIR,
    process.env.BACKUP_DIR,
  ].filter(Boolean);
  let fixed = 0;
  const walk = (p, depth) => {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    let changed = false;
    if (st.uid !== PUID || st.gid !== PGID) {
      try {
        fs.lchownSync(p, PUID, PGID);
        changed = true;
      } catch {
        /* e.g. a read-only or network mount */
      }
    }
    const want = (st.mode | (st.isDirectory() ? 0o770 : 0o660)) & 0o7777; // owner and group can read and write; others unchanged
    if ((st.mode & 0o7777) !== want) {
      try {
        fs.chmodSync(p, want);
        changed = true;
      } catch {
        /* as above */
      }
    }
    if (changed) fixed++;
    if (st.isDirectory() && depth < 8) {
      let names = [];
      try {
        names = fs.readdirSync(p);
      } catch {
        /* unreadable */
      }
      for (const n of names) walk(path.join(p, n), depth + 1);
    }
  };
  for (const d of dirs) {
    try {
      fs.mkdirSync(d, { recursive: true });
    } catch {
      /* reported by the app if it matters */
    }
    walk(d, 0);
  }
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
