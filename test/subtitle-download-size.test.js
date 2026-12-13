// Subtitle downloads from OpenSubtitles: one announced as over 5 MB isn't downloaded at all, one that turns out bigger
// stops at 5 MB, and a normal one comes through. (The same limit as uploading a subtitle file.)
const test = require('node:test');
const assert = require('node:assert/strict');
const { ReadableStream } = require('node:stream/web');
const { createSubtitles } = require('../src/subtitles');

const MB = 1024 * 1024;
const SRT = Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nHello\n');
function fileReply({ size, announce }) {
  const stats = { read: 0, cancelled: false };
  let sent = 0;
  const body = new ReadableStream(
    {
      pull(c) {
        if (sent >= size) return c.close();
        const n = Math.min(MB, size - sent);
        sent += n;
        stats.read += n;
        c.enqueue(new Uint8Array(n));
      },
      cancel() {
        stats.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const headers = announce ? { 'content-length': String(announce) } : {};
  return { stats, res: { ok: true, status: 200, headers: { get: (k) => headers[k] ?? null }, body } };
}
function subsWith(file) {
  return createSubtitles({
    settings: { get: (_k, d) => d, set() {}, getSecret: (k) => (k === 'subs.key' ? 'key' : ''), setSecret() {} },
    log: { warn() {}, log() {} },
    fetchFn: async (url) => {
      if (String(url).endsWith('/download'))
        return {
          ok: true,
          status: 200,
          json: async () => ({ link: 'https://www.opensubtitles.com/download/abc/file.srt', remaining: 19 }),
        };
      return file;
    },
  });
}

test('announced as over 5 MB: refused before any of it is downloaded', async () => {
  const f = fileReply({ size: 40 * MB, announce: 40 * MB });
  await assert.rejects(subsWith(f.res).download(11), /over 5 MB, so it isn't a normal subtitle file/);
  assert.equal(f.stats.read, 0);
  assert.equal(f.stats.cancelled, true);
});

test('bigger than it says (or says nothing): stops just past 5 MB', async () => {
  const f = fileReply({ size: 40 * MB });
  await assert.rejects(subsWith(f.res).download(11), /over 5 MB/);
  assert.ok(f.stats.read <= 7 * MB, `read ${f.stats.read / MB} MB`);
});

test('a normal subtitle file comes through', async () => {
  const res = { ok: true, status: 200, headers: { get: () => String(SRT.length) }, arrayBuffer: async () => SRT };
  const d = await subsWith(res).download(11);
  assert.equal(d.buf.toString(), SRT.toString());
  assert.equal(d.remaining, 19);
});
