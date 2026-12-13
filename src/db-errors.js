'use strict';
// Why the database couldn't be opened at start, in plain words: which file, what went wrong, and what to do. Used by
// db.js, which then stops the app (it never repairs, deletes or replaces club.db, so nothing of the club's is lost).
const fs = require('fs');

/** The kind of failure, from a better-sqlite3 error (code), Node's own SQLite (errcode), or a file-system error. */
function kindOf(e) {
  const code = String((e && e.code) || '');
  const n = Number(e && e.errcode);
  const primary = Number.isFinite(n) ? n & 0xff : null; // SQLite's main result code
  const text = String((e && (e.errstr || e.message)) || '').toLowerCase();
  if (
    ['EACCES', 'EPERM', 'EROFS'].includes(code) ||
    /^SQLITE_(PERM|READONLY)/.test(code) ||
    primary === 3 ||
    primary === 8 ||
    /readonly|read-only|permission denied/.test(text)
  )
    return 'permission';
  if (code === 'ENOSPC' || /^SQLITE_FULL/.test(code) || primary === 13 || /disk is full|no space/.test(text))
    return 'full';
  if (
    /^SQLITE_(NOTADB|CORRUPT)/.test(code) ||
    primary === 26 ||
    primary === 11 ||
    /not a database|malformed/.test(text)
  )
    return 'damaged';
  if (
    ['ENOENT', 'ENOTDIR'].includes(code) ||
    /^SQLITE_CANTOPEN/.test(code) ||
    primary === 14 ||
    /unable to open database/.test(text)
  )
    return 'cantopen';
  return 'other';
}

function openErrorMessage(e, { file, dir }) {
  let kind = kindOf(e);
  if (kind === 'cantopen') {
    // "can't open" is either a missing folder or one the app may not write to
    let isDir = false;
    try {
      isDir = fs.statSync(dir).isDirectory();
    } catch {
      /* missing */
    }
    if (!isDir) kind = 'missing';
    else {
      try {
        fs.accessSync(dir, fs.constants.W_OK);
      } catch {
        kind = 'permission';
      }
    }
  }
  const reason = String((e && (e.errstr || e.message)) || e).split('\n')[0];
  const head = `Can't open the club's database, ${file}`;
  const tail = 'Nothing was changed. Start the app again once it is fixed.';
  switch (kind) {
    case 'permission':
      return `${head}: the app isn't allowed to write there (${reason}). Check that the app's user (PUID, 99 by default) owns the data folder and its files, and that the folder isn't mounted read-only. ${tail}`;
    case 'full':
      return `${head}: the disk is full (${reason}). Free up space where the data folder is, then start the app again. ${tail}`;
    case 'damaged':
      return `${head}: the file is damaged, or isn't a database (${reason}). Restore club.db from a backup (Settings > Backups saves them in the backups folder; the backup's README says how), then start the app again. ${tail}`;
    case 'missing':
      return `${head}: the data folder, ${dir}, isn't there and couldn't be made (${reason}). Check the Data path on the Unraid template, or DATA_PATH in .env, and that the share or disk it's on is available. ${tail}`;
    default:
      return `${head}: ${reason}. ${tail}`;
  }
}

module.exports = { openErrorMessage, kindOf };
