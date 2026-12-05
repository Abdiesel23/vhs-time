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
