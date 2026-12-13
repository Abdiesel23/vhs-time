// Settings > Backups > Schedule: a cron line in the club's time zone. Checked when saved (with the reason when it's
// refused), run once per scheduled minute (also across a restart), and the last result shown, good or bad.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const { call, addUser, db, tmp, ROOT, tick } = require('./helpers/harness');
const cron = require(path.join(ROOT, 'src', 'cron.js'));
const { createBackups } = require(path.join(ROOT, 'src', 'backup.js'));
const NY = 'America/New_York';
const at = (iso) => Date.parse(iso);

test('reading cron lines', () => {
  const c = cron.parse('*/15 9-17 * * mon-fri');
  assert.deepEqual([...c.minute], [0, 15, 30, 45]);
  assert.deepEqual([...c.hour], [9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual([...c.dow], [1, 2, 3, 4, 5]);
  assert.deepEqual([...cron.parse('5/20 * * * *').minute], [5, 25, 45]);
  assert.deepEqual([...cron.parse('0 0 1,15 jan,jul *').month], [1, 7]);
  assert.deepEqual([...cron.parse('0 0 * * 7').dow], [0], '7 is Sunday too');
  assert.deepEqual([...cron.parse('@daily').hour], [0]);
  for (const [bad, why] of [
    ['0 4 * *', /has 5 parts.*this one has 4/],
    ['61 * * * *', /minute must be from 0 to 59 \(got 61\)/],
    ['0 24 * * *', /hour must be from 0 to 23/],
    ['x * * * *', /"x" isn't a valid minute/],
    ['5-1 * * * *', /runs backwards/],
    ['*/0 * * * *', /invalid step/],
    ['0 0 * * funday', /isn't a valid day of the week/],
    ['', /has 5 parts/],
  ])
    assert.throws(() => cron.parse(bad), why, bad);
});

test('day of the month or day of the week, as in cron', () => {
  const c = cron.parse('0 0 13 * 5'); // the 13th, or any Friday
  assert.ok(cron.matches(c, { mi: 0, h: 0, d: 13, m: 3, wd: 2 }));
  assert.ok(cron.matches(c, { mi: 0, h: 0, d: 6, m: 3, wd: 5 }));
  assert.ok(!cron.matches(c, { mi: 0, h: 0, d: 6, m: 3, wd: 4 }));
  const both = cron.parse('0 0 * * 5'); // only Fridays
  assert.ok(!cron.matches(both, { mi: 0, h: 0, d: 13, m: 3, wd: 2 }));
});

test("next runs are in the club's time zone, through daylight saving", () => {
  const c = cron.parse('0 4 * * *');
  // 4:00 in New York is 09:00 UTC in winter and 08:00 UTC in summer
  assert.deepEqual(
    cron.nextRuns(c, at('2026-12-07T12:00:00Z'), NY, 2).map((t) => new Date(t).toISOString()),
    ['2026-12-08T09:00:00.000Z', '2026-12-09T09:00:00.000Z'],
  );
  assert.deepEqual(
    cron.nextRuns(c, at('2026-03-07T12:00:00Z'), NY, 2).map((t) => new Date(t).toISOString()),
    ['2026-03-08T08:00:00.000Z', '2026-03-09T08:00:00.000Z'],
    'the clocks went forward on March 8',
  );
  // midnight right after the clocks go forward (Sunday March 8) and back (Sunday November 1)
  assert.deepEqual(
    cron.nextRuns(cron.parse('0 0 * * mon'), at('2026-03-08T05:30:00Z'), NY, 1).map((t) => new Date(t).toISOString()),
    ['2026-03-09T04:00:00.000Z'],
  );
  assert.deepEqual(
    cron.nextRuns(cron.parse('0 0 * * mon'), at('2026-11-01T04:30:00Z'), NY, 1).map((t) => new Date(t).toISOString()),
    ['2026-11-02T05:00:00.000Z'],
  );
  // 2:30 doesn't exist on the night the clocks go forward: that night is skipped
  const runs = cron.nextRuns(cron.parse('30 2 * * *'), at('2026-03-07T12:00:00Z'), NY, 2);
  assert.deepEqual(
    runs.map((t) => new Date(t).toISOString()),
    ['2026-03-09T06:30:00.000Z', '2026-03-10T06:30:00.000Z'],
  );
});

test('schedules that are refused, and why', () => {
  assert.throws(() => cron.checkSchedule('*/30 * * * *', 'UTC'), /at most once an hour/);
  assert.throws(() => cron.checkSchedule('0 0 30 2 *', 'UTC'), /never runs/);
  assert.ok(cron.checkSchedule('0 * * * *', 'UTC'), 'hourly is fine');
  assert.ok(cron.checkSchedule('0 4 * * *', NY));
});

// a backups service with a clock and settings the test controls
function service({ backupDir, now }) {
  const store = new Map();
  const settings = { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v) };
  const lines = [];
  const make = () =>
    createBackups({
      db,
      dataDir: path.join(tmp, 'data'),
      backupDir,
      settings,
      tz: NY,
      clock: () => new Date(now.t),
      log: { log: (l) => lines.push(l), error: (l) => lines.push(l) },
    });
  return { b: make(), restart: make, store, lines };
}

test('a scheduled backup runs once in its minute, also across a restart, and says how it went', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-'));
  const now = { t: at('2026-12-08T08:59:30Z') };
  const { b, restart, lines } = service({ backupDir: dir, now });
  b.setSchedule('0 4 * * *');
  assert.equal(b.runScheduled(now.t), null, '3:59 in New York: not yet');

  now.t = at('2026-12-08T09:00:05Z'); // 4:00
  const r = b.runScheduled(now.t);
  assert.equal(r.ok, true);
  assert.match(r.text, /^Saved vhs-time-\d{4}-\d\d-\d\d-\d{6} \(\d+(\.\d)? (KB|MB)\)\.$/);
  assert.match(lines.at(-1), /^Scheduled backup: Saved /);
  assert.equal(b.runScheduled(at('2026-12-08T09:00:45Z')), null, 'not twice in the same minute');
  assert.equal(restart().runScheduled(at('2026-12-08T09:00:50Z')), null, 'nor after a restart in that minute');
  assert.equal(b.list().length, 1);

  const v = b.view();
  assert.equal(v.schedule, '0 4 * * *');
  assert.equal(v.tz, NY);
  assert.equal(v.next[0], '2026-12-09T09:00:00.000Z');
  assert.equal(v.lastAuto.ok, true);
  assert.ok(!('minute' in v.lastAuto));
});

test('a scheduled backup that fails says why, in Settings and the log', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sched-')), 'not-a-folder');
  fs.writeFileSync(file, 'x');
  const now = { t: at('2026-12-08T09:00:05Z') };
  const { b, lines } = service({ backupDir: file, now });
  b.setSchedule('0 4 * * *');
  const r = b.runScheduled(now.t);
  assert.equal(r.ok, false);
  assert.match(r.text, /points at a file, not a folder/);
  assert.match(lines.at(-1), /^Scheduled backup failed: BACKUP_PATH points at a file/);
  assert.equal(b.view().lastAuto.ok, false);
});

test('turned off, nothing runs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-'));
  const now = { t: at('2026-12-08T09:00:05Z') };
  const { b } = service({ backupDir: dir, now });
  b.setSchedule('0 4 * * *');
  b.setSchedule('');
  assert.equal(b.runScheduled(now.t), null);
  assert.equal(b.view().schedule, '');
  assert.deepEqual(b.view().next, []);
});

test('in the app: admins set the schedule, refusals say why, and the server runs it', async () => {
  const ann = addUser('Ann', { admin: true });
  const bo = addUser('Bo');
  assert.equal((await call(bo, 'POST', '/api/admin/backups/schedule', { schedule: '0 4 * * *' })).status, 403);
  const bad = await call(ann, 'POST', '/api/admin/backups/schedule', { schedule: '0 25 * * *' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /hour must be from 0 to 23/);

  // a schedule for the current minute (the test club's time zone is UTC), then the server's 20-second check
  const backupsDir = path.join(tmp, 'data', 'backups');
  const count = () =>
    fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir).filter((n) => n.startsWith('vhs-time-')).length : 0;
  const before = count();
  let ran = false;
  for (let i = 0; i < 3 && !ran; i++) {
    const d = new Date();
    const r = await call(ann, 'POST', '/api/admin/backups/schedule', {
      schedule: `${d.getUTCMinutes()} ${d.getUTCHours()} * * *`,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await tick(20_000);
    ran = count() > before;
  }
  assert.ok(ran, 'the scheduled backup ran');
  const s = (await call(ann, 'GET', '/api/admin/settings')).body.backups;
  assert.equal(s.lastAuto.ok, true);
  assert.equal(s.next.length, 3);
});

test('working out the next runs is quick, even for a schedule that never or rarely runs', () => {
  // Normally well under 200 ms. The limit only catches a calculation gone badly slow (seconds), and the best of three
  // tries is used, so a busy machine (other tests running at the same time) can't fail it.
  for (const line of ['0 0 30 2 *', '0 0 1 1 *', '0 4 29 2 *', '0 4 * * *']) {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t = Date.now();
      try {
        cron.checkSchedule(line, NY, at('2026-12-07T12:00:00Z'));
      } catch {
        /* "never runs" is fine here */
      }
      best = Math.min(best, Date.now() - t);
    }
    assert.ok(best < 1000, `${line} took ${best} ms at best`);
  }
  // and still right: the next 29 February is in 2028, more than a year away, so none within the year looked at
  assert.deepEqual(cron.nextRuns(cron.parse('0 4 1 1 *'), at('2026-12-07T12:00:00Z'), NY, 1), [
    at('2027-01-01T09:00:00Z'),
  ]);
});
