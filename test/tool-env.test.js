// ffmpeg and ffprobe are started without the app's secrets.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  os = require('os'),
  path = require('path'),
  { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const { toolEnv } = require(path.join(ROOT, 'src', 'tool-env.js'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-env-'));

test('secrets under other names, and personal details, are hidden too', () => {
  const hidden = {
    SMTP_PASS: 'p',
    SOME_PRIVATE_THING: 'p',
    CLOUD_CREDENTIALS: 'p',
    PROXY_AUTH: 'p',
    SESSION_COOKIE_VALUE: 'p',
    VAULT_PASSPHRASE: 'p',
    SMTP_PASSWORD_FILE: '/run/secrets/x',
    ADMIN_EMAILS: 'ann@example.com',
    ALLOWED_EMAILS: 'bo@example.com',
    SMTP_USER: 'club@example.com',
    OPENSUBTITLES_USERNAME: 'ann',
    RADARR_URL: 'http://192.168.1.10:7878',
  };
  const kept = {
    USER: 'nobody',
    HOME: '/home/node',
    TZ: 'America/New_York',
    NVIDIA_VISIBLE_DEVICES: 'all',
    __NV_PRIME_RENDER_OFFLOAD: '1',
    LIBVA_DRIVERS_PATH: '/usr/lib/dri',
    VK_ICD_FILENAMES: '/x.json',
    FFMPEG_HWACCEL: 'nvenc',
  };
  Object.assign(process.env, hidden, kept);
  try {
    const env = toolEnv();
    for (const k of Object.keys(hidden)) assert.equal(env[k], undefined, `${k} hidden`);
    for (const [k, v] of Object.entries(kept)) assert.equal(env[k], v, `${k} kept`);
  } finally {
    for (const k of [...Object.keys(hidden), ...Object.keys(kept)])
      if (k !== 'USER' && k !== 'HOME') delete process.env[k];
  }
});

test('every setting the app documents that holds a secret or personal detail is hidden', () => {
  const names = new Set();
  for (const m of fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').matchAll(/^#? ?([A-Z][A-Z0-9_]+)=/gm))
    names.add(m[1]);
  for (const m of fs
    .readFileSync(path.join(ROOT, 'templates', 'vhs-time.xml'), 'utf8')
    .matchAll(/Target="([A-Z][A-Z0-9_]+)"/g))
    names.add(m[1]);
  const sensitive = [...names].filter((n) =>
    /SECRET|PASSWORD|API_KEY|WEBHOOK|SETTINGS_KEY|EMAILS|_USER|USERNAME|RADARR_URL/.test(n),
  );
  assert.ok(sensitive.length >= 12, sensitive.join(' '));
  for (const n of sensitive) process.env[n] = 'x';
  const env = toolEnv();
  for (const n of sensitive) assert.equal(env[n], undefined, `${n} reaches ffmpeg`);
});

test('ffmpeg and ffprobe get no secrets, but keep everything else', async () => {
  Object.assign(process.env, {
    OIDC_CLIENT_SECRET: 'oidc-secret',
    SETTINGS_KEY: 'settings-key',
    SMTP_PASSWORD: 'smtp-pass',
    DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/token',
    SOME_OTHER_API_KEY: 'k',
    NVIDIA_DRIVER_CAPABILITIES: 'compute,video',
    LIBVA_DRIVER_NAME: 'iHD',
  });
  const env = toolEnv({ FFREPORT: 'x' });
  for (const k of ['OIDC_CLIENT_SECRET', 'SETTINGS_KEY', 'SMTP_PASSWORD', 'DISCORD_WEBHOOK_URL', 'SOME_OTHER_API_KEY'])
    assert.equal(env[k], undefined, k);
  assert.equal(env.PATH, process.env.PATH);
  assert.equal(env.NVIDIA_DRIVER_CAPABILITIES, 'compute,video');
  assert.equal(env.LIBVA_DRIVER_NAME, 'iHD');
  assert.equal(env.FFREPORT, 'x', 'extra settings for one run still get through');

  // The real transcoder, with ffmpeg and ffprobe wrapped so each run records the environment it was given.
  const seen = path.join(dir, 'seen');
  const wrap = (bin) => {
    const f = path.join(dir, `fake-${bin}`);
    fs.writeFileSync(
      f,
      `#!/bin/sh\nenv >> ${JSON.stringify(seen)}\necho "--- ${bin}" >> ${JSON.stringify(seen)}\nexec ${bin} "$@"\n`,
    );
    fs.chmodSync(f, 0o755);
    return f;
  };
  const src = path.join(dir, 'in.mkv');
  execFileSync('ffmpeg', [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=d=1:s=160x90:r=24',
    '-c:v',
    'mpeg4',
    src,
  ]);
  const { createTranscoder } = require(path.join(ROOT, 'src', 'transcode.js'));
  const t = createTranscoder({
    ffmpeg: wrap('ffmpeg'),
    ffprobe: wrap('ffprobe'),
    outDir: path.join(dir, 'out'),
    hwaccel: 'none',
    log: { info() {}, warn() {}, error() {} },
    settings: { get: (k, d) => d },
  });
  await new Promise((resolve, reject) => {
    t.submit(1, src, '.mkv', { onDone: resolve, onFail: (e) => reject(new Error(String(e))) });
    setTimeout(() => reject(new Error('timed out')), 90_000).unref();
  });
  const log = fs.readFileSync(seen, 'utf8');
  assert.match(log, /--- ffprobe/, 'ffprobe ran');
  assert.match(log, /--- ffmpeg/, 'ffmpeg ran');
  for (const s of ['oidc-secret', 'settings-key', 'smtp-pass', 'webhooks/1/token']) assert.ok(!log.includes(s), s);
  assert.match(log, /LIBVA_DRIVER_NAME=iHD/);
});
