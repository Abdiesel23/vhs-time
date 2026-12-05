// Settings left empty in .env (e.g. "WATCH_NIGHT_HOUR=") mean the default, as they did when compose filled them in.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path'),
  fs = require('fs'),
  { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');

const configWith = (extra) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        '-e',
        `const c = require(${JSON.stringify(path.join(ROOT, 'src', 'config.js'))}); console.log(JSON.stringify(c))`,
      ],
      {
        env: {
          PATH: process.env.PATH,
          PUBLIC_URL: 'https://movies.example.com',
          OIDC_ISSUER: 'https://auth.example.com/',
          OIDC_CLIENT_ID: 'x',
          OIDC_CLIENT_SECRET: 'y',
          OIDC_ADMIN_GROUP: 'admins',
          ...extra,
        },
      },
    ),
  );

test('empty values use the defaults', () => {
  const empty = configWith({
    WATCH_NIGHT_HOUR: '',
    FFMPEG_MAX_HEIGHT: '',
    SESSION_HOURS: '',
    CLUB_INTERVAL_DAYS: '',
    KEEP_ROUNDS: '',
    CLUB_TIMEZONE: '',
    PORT: '',
  });
  const unset = configWith({});
  for (const k of ['WATCH_HOUR', 'ENV_MAX_HEIGHT', 'SESSION_HOURS', 'INTERVAL_DAYS', 'KEEP_ROUNDS', 'CLUB_TZ', 'PORT'])
    assert.deepEqual(empty[k], unset[k], k);
  assert.equal(empty.WATCH_HOUR, 21);
  assert.equal(empty.ENV_MAX_HEIGHT, 1080);
});

test('real values still win', () => {
  const c = configWith({ WATCH_NIGHT_HOUR: '0', FFMPEG_MAX_HEIGHT: '720' });
  assert.equal(c.WATCH_HOUR, 0, 'midnight is allowed when asked for');
  assert.equal(c.ENV_MAX_HEIGHT, 720);
});

test('an empty PUID or PGID never means root', () => {
  const src = fs.readFileSync(path.join(ROOT, 'entry.js'), 'utf8');
  const line = src.match(/^const idFrom = .*$/m)[0];
  const idFrom = new Function(`${line}; return idFrom;`)();
  assert.equal(idFrom('', 99), 99);
  assert.equal(idFrom('  ', 99), 99);
  assert.equal(idFrom(undefined, 99), 99);
  assert.equal(idFrom('abc', 100), 100);
  assert.equal(idFrom('1000', 99), 1000);
  assert.equal(idFrom('0', 99), 0, 'root only when asked for explicitly');
});
