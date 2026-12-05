'use strict';
// Admin Settings > Backup: one .zip with everything needed to bring the club back on a fresh install:
//   club.db        a consistent copy of the database (members, rounds, votes, reviews, chat, settings), made while the
//                  app keeps running (SQLite "VACUUM INTO", so it's never a half-written copy)
//   .settings.key  the key that unlocks the passwords and API keys saved in Settings (not there if SETTINGS_KEY is in .env)
//   .vapid.json    the push notification keys, so phones keep getting notifications after a restore
//   RESTORE.txt    how to put it back
// Not included: movie files and converted copies (they're big, and can be fetched or prepared again).
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

/** A minimal .zip writer (deflate, no zip64: fine below 4 GB). Returns a Buffer. */
function makeZip(entries, when = new Date()) {
  const dosTime = ((when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate()) & 0xffff;
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = zlib.deflateRawSync(data, { level: 6 });
    const crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE((0o100600 << 16) >>> 0, 38); // a private file (rw-------) when unpacked on Linux
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, packed);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const restoreText = ({ version, at, keyIncluded }) => `VHS Time backup
Made: ${at}
App version: ${version}

To restore on a fresh install (or after starting over):

1. Stop the app:            docker compose down
2. Open the app's data folder (DATA_PATH in .env; ./data by default).
   Delete club.db, club.db-wal and club.db-shm if they are there.
3. Copy club.db${keyIncluded ? ', .settings.key' : ''} and .vapid.json from this backup into the data folder.
   (Files starting with a dot are hidden: show hidden files to see them.)
4. Start the app:           docker compose up -d
   It fixes the files' owner and permissions itself, and adds anything newer versions need to the database.
${
  keyIncluded
    ? ''
    : `
This backup has no .settings.key because SETTINGS_KEY is set in .env. Keep the same SETTINGS_KEY on the new
install, or the passwords and API keys saved in Settings can't be read (you'd just type them in again).
`
}
Members, rounds, votes, reviews, chat, settings and notification sign-ups all come back. Movie files and converted
copies are not in the backup: put movie files back in the media folder, or fetch them again.

Keep this backup private: it holds the key to the passwords and API keys saved in Settings.
`;

/** Builds the backup .zip for this data folder. */
function createBackup({ db, dataDir, version = '' }) {
  const tmp = path.join(os.tmpdir(), `vhs-backup-${process.pid}-${Date.now()}.db`);
  try {
    db.prepare('VACUUM INTO ?').run(tmp); // a consistent, compact copy, made without stopping the app
    const entries = [{ name: 'club.db', data: fs.readFileSync(tmp) }];
    const keyFile = path.join(dataDir, '.settings.key');
    const keyIncluded = fs.existsSync(keyFile) && !process.env.SETTINGS_KEY;
    if (keyIncluded) entries.push({ name: '.settings.key', data: fs.readFileSync(keyFile) });
    const vapid = path.join(dataDir, '.vapid.json');
    if (fs.existsSync(vapid)) entries.push({ name: '.vapid.json', data: fs.readFileSync(vapid) });
    const at = new Date();
    entries.push({
      name: 'RESTORE.txt',
      data: Buffer.from(restoreText({ version, at: at.toISOString(), keyIncluded })),
    });
    return { zip: makeZip(entries, at), files: entries.map((e) => e.name), at };
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* already gone */
    }
  }
}

module.exports = { createBackup, makeZip };
