// The ffmpeg watchdog: a conversion whose position in the movie stops moving AND whose output stops changing is
// stopped as stuck, so one frozen job can't block every later one. A slow conversion, and ffmpeg's long final rewrite
// of a big file (position at the end, file still being written), are left alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTranscoder } = require('../src/transcode');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-watchdog-'));
// a stand-in for ffmpeg: a small script whose behaviour the test picks
function fakeFfmpeg(name, body) {
  const f = path.join(dir, name);
  fs.writeFileSync(f, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  return f;
}
const quiet = { warn() {}, log() {}, error() {} };
const t = createTranscoder({ outDir: dir, log: quiet, stallMs: 400, checkMs: 50, quietLimitMs: 400 });
const onLine = () => {};

test('frozen: no progress and nothing written, so it is stopped', async () => {
  const bin = fakeFfmpeg('frozen', `console.log('out_time_us=1000000'); setInterval(() => {}, 1000);`);
  const job = { cancelled: false, child: null };
  const started = Date.now();
  await assert.rejects(
    t.run(bin, [], { onLine, job, watch: path.join(dir, 'frozen.mp4') }),
    /frozen stopped making progress for 0 minutes/,
  );
  assert.ok(Date.now() - started < 3000, 'stopped soon after the limit');
  assert.equal(job.child, null);
});

test('slow but moving forward: never stopped', async () => {
  const bin = fakeFfmpeg(
    'slow',
    `let n = 0; const t = setInterval(() => { console.log('out_time_us=' + ++n * 1000); if (n === 12) { clearInterval(t); } }, 100);`,
  );
  await t.run(bin, [], { onLine, watch: path.join(dir, 'slow.mp4') }); // 1.2 s, three times the limit
});

test("the final rewrite of a big file: position stuck at the end, but the file is being written, so it's left alone", async () => {
  const out = path.join(dir, 'big.mp4');
  const bin = fakeFfmpeg(
    'rewrite',
    `const fs = require('fs'); console.log('out_time_us=5000000'); let n = 0;
     const t = setInterval(() => { fs.appendFileSync(${JSON.stringify(out)}, 'x'); if (++n === 12) clearInterval(t); }, 100);`,
  );
  await t.run(bin, [], { onLine, watch: out });
});

test('a step without progress reports (subtitles) gets an overall limit', async () => {
  const bin = fakeFfmpeg('subs', `setInterval(() => {}, 1000);`);
  await assert.rejects(t.run(bin, []), /subs was still running after 0 minutes/);
});

test('a quick step without progress reports finishes normally', async () => {
  const bin = fakeFfmpeg('quick', `process.exit(0);`);
  await t.run(bin, []);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
