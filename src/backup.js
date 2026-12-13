'use strict';
// Settings > Backups: an admin saves a copy of what a fresh install needs into the backups folder on the server
// (BACKUP_PATH in .env). Nothing is downloaded through the web. Each backup is one folder:
//   club.db        the database (members, rounds, votes, reviews, chat, settings), copied while the app runs with
//                  SQLite's "VACUUM INTO", so it's never caught halfway through a change
//   .settings.key  the key for passwords saved in Settings (not there when SETTINGS_KEY is in .env)
//   .vapid.json    the push notification keys, so phones keep getting notifications after a restore
//   RESTORE.txt    how to put it back
// Not included: movie files, converted copies and the poster cache (fetched or made again), and .env (or the Unraid
// template's settings), which the app can't see: keep your own copy. The key files are readable by the app's user only.
// A database that fails SQLite's health check isn't backed up, and then no older backup is removed. With BACKUP_MAX_COUNT or BACKUP_MAX_TOTAL_MB set, the oldest backups are deleted
// to stay within them; without, every backup is kept.
const fs = require('fs');
const path = require('path');
const cron = require('./cron');
const { partsIn } = require('./schedule');

const NAME = /^vhs-time-\d{4}-\d\d-\d\d-\d{6}(-\d+)?$/; // only folders named like this are ever listed or removed
const UNFINISHED = '.unfinished-';
// newest first: by date and time, then by the number added when two land in the same second
const order = (name) => {
  const m = /^vhs-time-(\d{4}-\d\d-\d\d)-(\d{6})(?:-(\d+))?$/.exec(name);
  return { key: `${m[1]}-${m[2]}`, n: Number(m[3] || 1) };
};
const newestFirst = (a, b) => {
  const x = order(a.name),
    y = order(b.name);
  return x.key === y.key ? y.n - x.n : x.key < y.key ? 1 : -1;
};

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// What went wrong, in words an admin can act on (shown in Settings and the log)
const who = () => (process.getuid ? `user ${process.getuid()}:${process.getgid()}` : 'the app');
const DAMAGED =
  "The club's database is damaged, so it wasn't backed up, and no older backup was removed. Restore club.db from the newest backup that was saved before the trouble started (its RESTORE.txt says how), or ask for help with the container log.";
function explain(e) {
  const code = String((e && e.code) || '');
  const text = `${code} ${(e && e.message) || ''}`;
  if (e && e.damaged) return DAMAGED;
  if (/SQLITE_(CORRUPT|NOTADB)|malformed|not a database/i.test(text)) return DAMAGED;
  if (['EACCES', 'EPERM'].includes(code) || /SQLITE_CANTOPEN|unable to open/i.test(text))
    return `The app (${who()}) isn't allowed to write in the backups folder. Give it write access to BACKUP_PATH (restarting the container fixes the owner of folders it can reach), then try again.`;
  if (['ENOSPC', 'EDQUOT'].includes(code) || /SQLITE_FULL|disk is full/i.test(text))
    return "There isn't enough free space on the disk that holds the backups folder.";
  if (code === 'EROFS' || /read-only|readonly/i.test(text))
    return "The backups folder is read-only. Check that BACKUP_PATH isn't mounted with :ro.";
  if (['ENOTDIR', 'EEXIST'].includes(code)) return 'BACKUP_PATH points at a file, not a folder.';
  return `The backup couldn't be saved: ${(e && e.message) || 'unknown error'}`;
}

const restoreText = ({ name, version, keyIncluded }) => `VHS Time backup ${name}
App version: ${version}

To restore on a fresh install (or after starting over):

1. Stop the app.
     Unraid template: Docker tab, click the vhs-time icon, Stop.
     Docker Compose:  docker compose down
2. Open the app's data folder (the Data path on the Unraid template, or DATA_PATH in .env).
   Delete club.db, club.db-wal and club.db-shm if they are there.
3. Copy club.db${keyIncluded ? ', .settings.key' : ''} and .vapid.json from this folder into the data folder.
   Files starting with a dot are hidden: show hidden files to see them. The key files can only be read by the
   app's user, so copy them as root: from Unraid's terminal (cp), or its file manager.
4. Put your settings back: on Unraid, the template's fields as they were; with Compose, your own copy of .env
   next to docker-compose.yml.
5. Start the app.
     Unraid template: Docker tab, Start.
     Docker Compose:  docker compose up -d
   It fixes the files' owner and permissions itself, and brings the database up to date.
${
  keyIncluded
    ? ''
    : `
There's no .settings.key here because SETTINGS_KEY is set (in .env or the template). Keep the same SETTINGS_KEY,
or the passwords and API keys saved in Settings can't be read (Settings > Status lists them; you'd type them in
again).
`
}
Members, rounds, votes, reviews, chat, settings and notification sign-ups come back. Movie files and converted
copies are not in the backup: put movie files back in the media folder, or fetch them again.

Keep backups private: this folder can unlock the passwords and API keys saved in Settings.
`;

function createBackups({
  db,
  dataDir,
  backupDir,
  maxCount = null, // how many backups to keep (null: no limit)
  maxBytes = null, // how much space they may take up in all (null: no limit)
  version = '',
  avoid = [],
  clock = () => new Date(),
  settings = null, // for the schedule (backups.schedule) and the last scheduled result (backups.lastAuto)
  tz = 'UTC',
  log = console,
  onResult = null, // told about every attempt: { ok, by, backup, removed, tooBig } or { ok: false, by, error }
}) {
  // the backups must not sit where the app deletes files on its own (the converted folder, the media folder)
  const clash = avoid.find((d) => d && inside(path.resolve(backupDir), path.resolve(d)));
  const problem =
    path.resolve(backupDir) === path.resolve(dataDir)
      ? 'The backups folder is the data folder. Set BACKUP_PATH in .env to a folder of its own.'
      : clash
        ? 'The backups folder is inside a folder the app cleans up. Set BACKUP_PATH in .env to a folder of its own.'
        : '';

  function list() {
    let names = [];
    try {
      names = fs.readdirSync(backupDir).filter((n) => NAME.test(n));
    } catch {
      return [];
    }
    return names
      .map((name) => {
        const dir = path.join(backupDir, name);
        let bytes = 0,
          at = null;
        try {
          for (const f of fs.readdirSync(dir)) bytes += fs.statSync(path.join(dir, f)).size;
          at = fs.statSync(dir).mtime.toISOString();
        } catch {
          return null;
        }
        return { name, at, bytes };
      })
      .filter(Boolean)
      .sort(newestFirst);
  }

  /** Removes the folders of backups that were cut off (by a restart) before they finished. */
  function sweepUnfinished() {
    let n = 0;
    try {
      for (const f of fs.readdirSync(backupDir)) {
        if (!f.startsWith(UNFINISHED)) continue;
        fs.rmSync(path.join(backupDir, f), { recursive: true, force: true });
        n++;
      }
    } catch {
      /* no backups folder yet */
    }
    return n;
  }

  /** Whether a backup could be saved right now: '' if so, otherwise why not (shown in Settings before anyone tries). */
  function check() {
    if (problem) return problem;
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      fs.accessSync(backupDir, fs.constants.W_OK);
      return '';
    } catch (e) {
      return explain(e);
    }
  }

  /** Saves a backup. `by` is who started it (an admin's name, or "the backup schedule"). */
  function make(by = 'an admin') {
    let out;
    try {
      if (problem) throw Object.assign(new Error(problem), { status: 409, expose: true });
      out = save();
    } catch (e) {
      const err = e.expose ? e : Object.assign(new Error(explain(e)), { status: 500, expose: true, cause: e });
      report({ ok: false, by, error: err.message });
      throw err;
    }
    report({ ok: true, by, ...out });
    return out;
  }
  const report = (r) => {
    try {
      if (onResult) onResult(r);
    } catch (e) {
      log.error(`Telling about the backup failed: ${e.message}`);
    }
  };

  function save() {
    sweepUnfinished();
    fs.mkdirSync(backupDir, { recursive: true });
    const d = clock();
    const p2 = (n) => String(n).padStart(2, '0');
    const t = partsIn(d, tz); // named by the club's clock, like the schedule (CLUB_TIMEZONE)
    const base = `vhs-time-${t.y}-${p2(t.m)}-${p2(t.d)}-${p2(t.h)}${p2(t.mi)}${p2(d.getUTCSeconds())}`;
    // two in the same second: number them after the highest already there, so a new one never sorts as older
    let top = 0;
    for (const n of fs.readdirSync(backupDir)) {
      const m =
        n === base
          ? 1
          : n.startsWith(`${base}-`) && /^\d+$/.test(n.slice(base.length + 1))
            ? Number(n.slice(base.length + 1))
            : 0;
      top = Math.max(top, m);
    }
    const name = top ? `${base}-${top + 1}` : base;

    // built in a folder marked unfinished, and only given its real name once everything is in it
    // a damaged database is never backed up (it would push good backups out over time): SQLite's quick health check
    // first, which reads the whole file and takes a moment even for a large club
    const health = db.prepare('PRAGMA quick_check').all();
    const healthy = health.length === 1 && Object.values(health[0])[0] === 'ok';
    if (!healthy) {
      const first = health
        .map((r) => Object.values(r)[0])
        .slice(0, 3)
        .join('; ');
      log.error(`The database health check failed, so no backup was made: ${String(first).slice(0, 300)}`);
      throw Object.assign(new Error('database is damaged'), { damaged: true });
    }

    const tmp = path.join(backupDir, UNFINISHED + name);
    fs.mkdirSync(tmp, { mode: 0o750 });
    try {
      db.prepare('VACUUM INTO ?').run(path.join(tmp, 'club.db'));
      const keyFile = path.join(dataDir, '.settings.key');
      const keyIncluded = fs.existsSync(keyFile) && !process.env.SETTINGS_KEY;
      // the keys: the app's user only (on Unraid every network (SMB) user is in the app's group); copy them as root
      const secret = (from, to) => {
        fs.copyFileSync(from, to);
        fs.chmodSync(to, 0o600);
      };
      if (keyIncluded) secret(keyFile, path.join(tmp, '.settings.key'));
      const vapid = path.join(dataDir, '.vapid.json');
      if (fs.existsSync(vapid)) secret(vapid, path.join(tmp, '.vapid.json'));
      fs.writeFileSync(path.join(tmp, 'RESTORE.txt'), restoreText({ name, version, keyIncluded }));
      fs.chmodSync(path.join(tmp, 'club.db'), 0o640);
      fs.chmodSync(path.join(tmp, 'RESTORE.txt'), 0o640);
      if (!(fs.statSync(path.join(tmp, 'club.db')).size > 0)) throw new Error('the database copy came out empty');
      fs.renameSync(tmp, path.join(backupDir, name));
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }

    // stay within the limits, deleting the oldest first; the backup just made is never deleted
    const removed = [];
    const drop = (old) => {
      fs.rmSync(path.join(backupDir, old.name), { recursive: true, force: true });
      removed.push(old.name);
    };
    if (maxCount) list().slice(maxCount).forEach(drop);
    let tooBig = false;
    if (maxBytes) {
      const left = list();
      let total = left.reduce((sum, b) => sum + b.bytes, 0);
      while (total > maxBytes && left.length > 1) {
        const old = left.pop();
        drop(old);
        total -= old.bytes;
      }
      tooBig = total > maxBytes; // only the new backup is left, and it's bigger than the limit on its own
    }
    return { backup: list().find((b) => b.name === name), removed, tooBig };
  }

  // ── the schedule (Settings > Backups): a cron line in the club's time zone, checked by the server every 20 seconds ──
  const schedule = () => (settings ? settings.get('backups.schedule', '') : '');

  /** Saves the schedule an admin typed ('' turns it off). Throws with the reason when it's not valid. */
  function setSchedule(expr) {
    const line = String(expr || '').trim();
    if (line) cron.checkSchedule(line, tz, clock().getTime());
    settings.set('backups.schedule', line);
    return view();
  }

  /** Runs the scheduled backup if this is a scheduled minute and it hasn't run in it yet (also across a restart). */
  function runScheduled(now = clock().getTime()) {
    const line = schedule();
    if (!line) return null;
    let c;
    try {
      c = cron.parse(line);
    } catch {
      return null; // only valid schedules are saved
    }
    const p = partsIn(new Date(now), tz);
    if (!cron.matches(c, p)) return null;
    const minute = `${p.y}-${p.m}-${p.d} ${p.h}:${p.mi}`;
    const last = settings.get('backups.lastAuto', null);
    if (last && last.minute === minute) return null;
    const at = new Date(now).toISOString();
    let result;
    try {
      const { backup, removed, tooBig } = make('the backup schedule');
      const size =
        backup.bytes >= 1048576
          ? `${(backup.bytes / 1048576).toFixed(1)} MB`
          : `${Math.max(1, Math.round(backup.bytes / 1024))} KB`;
      result = {
        at,
        minute,
        ok: true,
        text: `Saved ${backup.name} (${size})${removed.length ? `, removed ${removed.length} older` : ''}.${tooBig ? ` This backup is bigger than BACKUP_MAX_TOTAL_MB on its own, so it's the only one kept. Raise the limit to keep older ones.` : ''}`,
      };
      log.log(`Scheduled backup: ${result.text}`);
    } catch (e) {
      result = { at, minute, ok: false, text: e.message };
      log.error(`Scheduled backup failed: ${e.message}`);
    }
    settings.set('backups.lastAuto', result);
    return result;
  }

  /** What Settings shows. */
  function view() {
    const line = schedule();
    let next = [];
    if (line)
      try {
        next = cron.nextRuns(cron.parse(line), clock().getTime(), tz, 3).map((t) => new Date(t).toISOString());
      } catch {
        /* shown as no upcoming runs */
      }
    const last = settings ? settings.get('backups.lastAuto', null) : null;
    const all = list();
    return {
      limits: { count: maxCount, totalMB: maxBytes ? Math.round(maxBytes / 1048576) : null },
      used: all.reduce((sum, b) => sum + b.bytes, 0),
      list: all,
      problem: check(),
      schedule: line,
      tz,
      next,
      lastAuto: last && { at: last.at, ok: last.ok, text: last.text },
    };
  }

  return { list, make, check, sweepUnfinished, problem, maxCount, maxBytes, setSchedule, runScheduled, view };
}

module.exports = { createBackups, explain };
