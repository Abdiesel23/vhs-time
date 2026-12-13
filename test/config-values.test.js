// Settings in .env that are there but can't be understood stop the app with a message naming each one, instead of
// quietly becoming a default (or worse: a typo in AUTO_CLEANUP left cleanup on, a WATCH_NIGHT_HOUR like "9pm" broke
// the watch night). Yes/no settings take the usual spellings in any case. The shipped examples still start.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');

const REQUIRED = {
  PUBLIC_URL: 'https://movies.example.com',
  OIDC_ISSUER: 'https://auth.example.com/application/o/vhs-time/',
  OIDC_CLIENT_ID: 'x',
  OIDC_CLIENT_SECRET: 'y',
  OIDC_ADMIN_GROUP: 'admins',
};
function load(env) {
  const script = `const c = require(${JSON.stringify(path.join(ROOT, 'src', 'config.js'))});
    console.log(JSON.stringify({ TRUST_PROXY: c.TRUST_PROXY, AUTO_CLEANUP: c.AUTO_CLEANUP, COOKIE_SECURE: c.COOKIE_SECURE,
      WATCH_HOUR: c.WATCH_HOUR, CLUB_TZ: c.CLUB_TZ, ENV_MAX_HEIGHT: c.ENV_MAX_HEIGHT, KEEP_ROUNDS: c.KEEP_ROUNDS,
      SESSION_HOURS: c.SESSION_HOURS, INTERVAL_DAYS: c.INTERVAL_DAYS, PORT: c.PORT, PUBLIC_URL: c.PUBLIC_URL }));`;
  const r = spawnSync(process.execPath, ['-e', script], {
    env: { PATH: process.env.PATH, ...REQUIRED, ...env },
    encoding: 'utf8',
  });
  return r.status === 0
    ? { started: true, c: JSON.parse(r.stdout.trim().split('\n').pop()), log: r.stderr }
    : { started: false, log: r.stderr };
}

for (const [name, value, why] of [
  [
    'WATCH_NIGHT_HOUR',
    '9pm',
    /WATCH_NIGHT_HOUR must be a whole number from 0 to 23 \(it's "9pm"\), for example 21 for 9 PM/,
  ],
  ['WATCH_NIGHT_HOUR', '24', /WATCH_NIGHT_HOUR must be a whole number from 0 to 23/],
  ['AUTO_CLEANUP', 'nope', /AUTO_CLEANUP must be yes or no \(it's "nope"\)/],
  [
    'CLUB_TIMEZONE',
    'America/New York',
    /CLUB_TIMEZONE must be a time zone name like America\/New_York.*\(it's "America\/New York"\)/,
  ],
  ['CLUB_TIMEZONE', 'Eastern', /CLUB_TIMEZONE must be a time zone name/],
  ['FFMPEG_MAX_HEIGHT', '1080p', /FFMPEG_MAX_HEIGHT must be a whole number from 0 to 4320 \(it's "1080p"\)/],
  ['PUBLIC_URL', 'movies.example.com', /PUBLIC_URL must be the club's web address, starting with https:\/\//],
  ['PUBLIC_URL', 'https://example.com/vhs', /PUBLIC_URL must be just the address, with nothing after it/],
  ['SESSION_HOURS', 'twelve', /SESSION_HOURS must be a whole number from 1 to 8760/],
  ['KEEP_ROUNDS', '0', /KEEP_ROUNDS must be a whole number from 1 to 100/],
  ['CLUB_INTERVAL_DAYS', '2 weeks', /CLUB_INTERVAL_DAYS must be a whole number from 1 to 365/],
  ['PORT', 'abc', /PORT must be a whole number from 0 to 65535/],
  ['TRUST_PROXY', 'maybe', /TRUST_PROXY must be yes or no \(it's "maybe"\)/],
  ['COOKIE_SECURE', 'sure', /COOKIE_SECURE must be yes or no/],
  ['LEAVE_URL', 'auth.example.com/leave', /LEAVE_URL must be a web address starting with https:\/\//],
  ['OIDC_SIGNOUT_URL', 'auth.example.com/logout', /OIDC_SIGNOUT_URL must be a web address starting with https:\/\//],
  ['BACKUP_MAX_COUNT', 'twenty', /BACKUP_MAX_COUNT must be a whole number of 1 or more \(it's "twenty"\)/],
]) {
  test(`${name}="${value}" stops the app, saying what's wrong`, () => {
    const r = load({ [name]: value });
    assert.equal(r.started, false);
    assert.match(r.log, why);
    assert.match(r.log, /then start the app again/);
  });
}

test('several problems are listed together, so they can all be fixed at once', () => {
  const r = load({ WATCH_NIGHT_HOUR: '9pm', AUTO_CLEANUP: 'nope', CLUB_TIMEZONE: 'Eastern' });
  assert.equal(r.started, false);
  assert.match(r.log, /^3 settings need fixing before the app can start:/m);
  for (const n of ['WATCH_NIGHT_HOUR', 'AUTO_CLEANUP', 'CLUB_TIMEZONE']) assert.match(r.log, new RegExp(`- ${n} must`));
});

test('yes/no settings take the usual spellings, in any case', () => {
  for (const [v, on] of [
    ['yes', true],
    ['True', true],
    ['ON', true],
    ['1', true],
    ['no', false],
    ['False', false],
    ['off', false],
    ['0', false],
  ]) {
    const r = load({ AUTO_CLEANUP: v, COOKIE_SECURE: v });
    assert.ok(r.started, r.log);
    assert.equal(r.c.AUTO_CLEANUP, on, `AUTO_CLEANUP=${v}`);
    assert.equal(r.c.COOKIE_SECURE, on, `COOKIE_SECURE=${v}`);
  }
  for (const [v, n] of [
    ['Yes', 1],
    ['true', 1],
    ['TRUE', 1],
    ['2', 2],
    ['no', 0],
    ['off', 0],
    ['', 0],
  ]) {
    const r = load({ TRUST_PROXY: v });
    assert.ok(r.started, r.log);
    assert.equal(r.c.TRUST_PROXY, n, `TRUST_PROXY=${v}`);
  }
});

test('blank settings use the defaults, and good values are used as written', () => {
  const blank = load({
    WATCH_NIGHT_HOUR: '',
    AUTO_CLEANUP: '',
    CLUB_TIMEZONE: '',
    FFMPEG_MAX_HEIGHT: ' ',
    KEEP_ROUNDS: '',
  });
  assert.ok(blank.started, blank.log);
  assert.deepEqual(
    [blank.c.WATCH_HOUR, blank.c.AUTO_CLEANUP, blank.c.CLUB_TZ, blank.c.ENV_MAX_HEIGHT, blank.c.KEEP_ROUNDS],
    [21, true, 'UTC', 1080, 2],
  );
  const set = load({
    WATCH_NIGHT_HOUR: '20',
    CLUB_TIMEZONE: 'America/New_York',
    FFMPEG_MAX_HEIGHT: '0',
    PUBLIC_URL: 'https://movies.example.com/',
  });
  assert.ok(set.started, set.log);
  assert.deepEqual(
    [set.c.WATCH_HOUR, set.c.CLUB_TZ, set.c.ENV_MAX_HEIGHT, set.c.PUBLIC_URL],
    [20, 'America/New_York', 0, 'https://movies.example.com'],
  );
});

test('.env.example, with every setting it shows filled in as shown, starts', () => {
  const env = {};
  for (const line of fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').split('\n')) {
    const m = line.match(/^#?\s*([A-Z][A-Z0-9_]+)=(.*)$/); // set and commented-out examples alike
    if (m && m[2].trim() && !/your|example|\.\.\./i.test(m[2])) env[m[1]] = m[2].trim();
  }
  delete env.KEEP_BACKUPS; // the old name; BACKUP_MAX_COUNT is shown too
  const r = load(env);
  assert.ok(r.started, `${r.log}\n${JSON.stringify(env)}`);
});

test('.env.example turns the backup limits on (20 backups, 500 MB); commenting a line out turns that limit off', () => {
  const text = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  assert.match(text, /^BACKUP_MAX_COUNT=20$/m);
  assert.match(text, /^BACKUP_MAX_TOTAL_MB=500$/m);
  const script = (env) =>
    spawnSync(
      process.execPath,
      [
        '-e',
        `const c = require(${JSON.stringify(path.join(ROOT, 'src', 'config.js'))}); console.log(JSON.stringify([c.BACKUP_MAX_COUNT, c.BACKUP_MAX_TOTAL_MB]))`,
      ],
      { env: { PATH: process.env.PATH, ...REQUIRED, ...env }, encoding: 'utf8' },
    ).stdout.trim();
  assert.equal(script({ BACKUP_MAX_COUNT: '20', BACKUP_MAX_TOTAL_MB: '500' }), '[20,500]');
  assert.equal(script({}), '[null,null]', 'left out: no limit');
  assert.equal(script({ BACKUP_MAX_COUNT: '', BACKUP_MAX_TOTAL_MB: '' }), '[null,null]', 'blank: no limit');
});
