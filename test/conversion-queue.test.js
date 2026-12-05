const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path'),
  os = require('os'),
  { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const { createTranscoder } = require(path.join(ROOT, 'src', 'transcode.js'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q-'));
const good = path.join(dir, 'good.mp4');
execFileSync('ffmpeg', [
  '-y',
  '-loglevel',
  'error',
  '-f',
  'lavfi',
  '-i',
  'testsrc2=d=2:s=320x180:r=24',
  '-f',
  'lavfi',
  '-i',
  'sine=d=2',
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-shortest',
  good,
]);
const bad = path.join(dir, 'bad.mkv');
fs.writeFileSync(bad, 'not a video');
const logs = [];
const log = { info() {}, warn() {}, error: (m) => logs.push(m) };
const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(String(e)));
const t = createTranscoder({ outDir: path.join(dir, 'out'), log, hwaccel: 'none', settings: { get: (k, d) => d } });
const ev = [];
const wait = (fn) =>
  new Promise((res, rej) => {
    const st = Date.now();
    const iv = setInterval(() => {
      if (fn()) {
        clearInterval(iv);
        res();
      } else if (Date.now() - st > 90000) {
        clearInterval(iv);
        rej(new Error('timed out: ' + JSON.stringify(ev)));
      }
    }, 100);
  });
(async () => {
  // 1: finishes, but the "finished" step throws
  t.submit(1, good, '.mp4', {
    onDone: () => {
      ev.push('done1');
      throw new Error('database is locked');
    },
    onFail: () => ev.push('fail1'),
  });
  // 2: a broken file, and the "failed" step throws too
  t.submit(2, bad, '.mkv', {
    onDone: () => ev.push('done2'),
    onFail: () => {
      ev.push('fail2');
      throw new Error('database is locked');
    },
  });
  // 3: an ordinary job after both
  t.submit(3, good, '.mp4', { onDone: () => ev.push('done3'), onFail: () => ev.push('fail3') });
  await wait(() => ev.includes('done3') || ev.includes('fail3'));
  assert.deepEqual(ev, ['done1', 'fail2', 'done3'], 'job 3 still ran; job 1 was not turned into a failure');
  assert.ok(logs.some((m) => /prepared, but saving the result failed: database is locked/.test(m)));
  assert.ok(logs.some((m) => /could not record the failure: database is locked/.test(m)));
  assert.deepEqual(unhandled, [], 'nothing left unhandled');
  console.log('conversion queue tests passed');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
