'use strict';
// Used by entry.js, as root, before it drops to PUID:PGID for good: makes the app's folders belong to PUID:PGID and be
// readable and writable by that user and group, so folders Docker made as root, or files copied in by another user,
// never stop the app.
//   - The app's own folders (data, converted copies) are always fixed, however many files they hold.
//   - Folders mapped from elsewhere (media, backups) are only fixed when they look like VHS Time's alone: one holding
//     more than SHARED_LIMIT files and folders is left as it is, with a warning, so a shared folder (a whole movie
//     library, a general backups share) never has every file's owner changed, and isn't read through at every start
//     (on Unraid, that would wake every disk it's on).
//   - The secret key files are kept readable by the app only (600), never by the group: on Unraid, every network (SMB)
//     user is in the "users" group.
//   - Links (symlinks) are never followed, and only owner and group permissions are ever added, never removed.
const fs = require('fs');
const path = require('path');

const SHARED_LIMIT = 2000;
const MAX_DEPTH = 8;

/** Files and folders inside dir, counting no further than just past limit (so a huge folder costs little to check). */
function countUpTo(dir, limit) {
  let n = 0;
  const stack = [[dir, 0]];
  while (stack.length) {
    const [d, depth] = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++n > limit) return n;
      if (e.isDirectory() && depth + 1 < MAX_DEPTH) stack.push([path.join(d, e.name), depth + 1]);
    }
  }
  return n;
}

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * own: the app's folders; shared: folders mapped from elsewhere; secrets: files kept at 600.
 * Returns { fixed, skipped } (skipped: the shared folders left as they are).
 */
function fixFolders({
  own = [],
  shared = [],
  secrets = [], // files kept at 600, by path
  secretNames = [], // ...and by name, wherever they are (the key files inside backups too)
  uid,
  gid,
  limit = SHARED_LIMIT,
  log = console,
}) {
  const secret = new Set(secrets.map((s) => path.resolve(s)));
  const secretName = new Set(secretNames);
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
    if (st.uid !== uid || st.gid !== gid) {
      try {
        fs.lchownSync(p, uid, gid);
        changed = true;
      } catch {
        /* e.g. a read-only or network mount */
      }
    }
    const want =
      (secret.has(path.resolve(p)) || secretName.has(path.basename(p))) && !st.isDirectory()
        ? 0o600 // the app only
        : (st.mode | (st.isDirectory() ? 0o770 : 0o660)) & 0o7777; // owner and group read and write; others unchanged
    if ((st.mode & 0o7777) !== want) {
      try {
        fs.chmodSync(p, want);
        changed = true;
      } catch {
        /* as above */
      }
    }
    if (changed) fixed++;
    if (st.isDirectory() && depth < MAX_DEPTH) {
      let names = [];
      try {
        names = fs.readdirSync(p);
      } catch {
        /* unreadable */
      }
      for (const n of names) walk(path.join(p, n), depth + 1);
    }
  };
  const ownDirs = own.filter(Boolean).map((d) => path.resolve(d));
  // a mapped folder inside one of the app's own folders (backups in the data folder, the default) is the app's own
  const sharedDirs = shared
    .filter(Boolean)
    .map((d) => path.resolve(d))
    .filter((d) => !ownDirs.some((o) => inside(d, o)));
  const skipped = [];
  for (const d of [...ownDirs, ...sharedDirs]) {
    try {
      fs.mkdirSync(d, { recursive: true });
    } catch {
      /* reported by the app if it matters */
    }
  }
  for (const d of ownDirs) walk(d, 0);
  for (const d of sharedDirs) {
    if (countUpTo(d, limit) > limit) {
      skipped.push(d);
      log.warn(
        `Left the owner and permissions in ${d} as they are: it holds more than ${limit} files and folders, so it looks like a folder shared with other things. It should only be for VHS Time (see docs/unraid.md). If the app can't write to it, fix its permissions yourself.`,
      );
      continue;
    }
    walk(d, 0);
  }
  return { fixed, skipped };
}

module.exports = { fixFolders, countUpTo, SHARED_LIMIT };
