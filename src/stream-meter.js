'use strict';
// Counts every byte of video the server sends, per stream, for the admin Streams page. In memory only.
const { networkTag } = require('./web');

// Counts every byte of video the server sends, per stream (member + movie + device, or a TV link), in one-second buckets,
// so the admin can see live and recent bandwidth. In memory only: it starts fresh when the app restarts.
const meter = { streams: new Map(), total: [], startedAt: Date.now(), sentTotal: 0, peak: { bps: 0, at: null } };
const SAMPLE_MS = 5000,
  TOTAL_POINTS = 360,
  STREAM_POINTS = 120; // 30 min of totals, 10 min per stream
function deviceOf(ua) {
  ua = String(ua || '');
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Macintosh/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /CrOS/.test(ua)
              ? 'Chromebook'
              : /Linux/.test(ua)
                ? 'Linux'
                : 'Device';
  const br = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\/|FxiOS/.test(ua)
      ? 'Firefox'
      : /Chrome\/|CriOS/.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : '';
  return br ? `${br} on ${os}` : os;
}
/** Starts counting what this response sends. info: { userId, username, movieId, title, kind: 'browser' | 'tv', device, quality } */
function meterResponse(req, res, info) {
  // One stream per viewer, movie, device and place. The place is a tag of the home network, never the address itself,
  // and the network rather than the whole address: on IPv6, devices switch to a fresh private address every few hours,
  // which would split one viewer into two streams mid-movie.
  const key =
    info.kind === 'tv' ? `tv:${info.pass}` : `${info.userId}:${info.movieId}:${networkTag(req)}:${info.device}`;
  let s = meter.streams.get(key);
  if (!s) {
    s = {
      key,
      ...info,
      since: Date.now(),
      last: Date.now(),
      bytes: 0,
      buckets: new Map(),
      series: [],
      quality: info.quality || null,
    };
    delete s.pass;
    meter.streams.set(key, s);
  }
  if (info.quality) s.quality = info.quality;
  const add = (chunk) => {
    if (!chunk) return;
    const n = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length || 0;
    const sec = Math.floor(Date.now() / 1000);
    s.bytes += n;
    meter.sentTotal += n;
    s.last = Date.now();
    s.buckets.set(sec, (s.buckets.get(sec) || 0) + n);
  };
  const write = res.write,
    end = res.end;
  res.write = function (chunk, ...rest) {
    add(chunk);
    return write.call(this, chunk, ...rest);
  };
  res.end = function (chunk, ...rest) {
    if (chunk && typeof chunk !== 'function') add(chunk);
    return end.call(this, chunk, ...rest);
  };
}
/**
 * A viewer playing from video storage (R2): the video never passes through the server, so there's nothing to count.
 * Their player's position reports (every 15 seconds) stand in: the time watched since the last report, at the
 * quality's average rate, is spread over those seconds. It's an estimate, and it isn't part of what this server sent.
 * info: as meterResponse, plus bytesPerSec; secs: seconds watched since the last report (the caller caps it).
 */
function meterEstimate(req, info, secs) {
  const key = `${info.userId}:${info.movieId}:${networkTag(req)}:${info.device}:storage`;
  let s = meter.streams.get(key);
  if (!s) {
    s = {
      key,
      ...info,
      since: Date.now(),
      last: Date.now(),
      bytes: 0,
      buckets: new Map(),
      series: [],
      estimated: true,
    };
    delete s.bytesPerSec;
    meter.streams.set(key, s);
  }
  s.quality = info.quality || s.quality;
  const n = Math.max(0, Math.min(60, Math.round(secs)));
  if (!n || !(info.bytesPerSec > 0)) return s;
  const nowSec = Math.floor(Date.now() / 1000);
  for (let t = nowSec - n; t < nowSec; t++) s.buckets.set(t, (s.buckets.get(t) || 0) + info.bytesPerSec);
  s.bytes += Math.round(info.bytesPerSec * n);
  s.last = Date.now();
  return s;
}
/** Average bits per second over the last `secs` seconds. */
function rateOf(s, secs = 10) {
  const now = Math.floor(Date.now() / 1000);
  let sum = 0;
  for (let t = now - secs; t < now; t++) sum += s.buckets.get(t) || 0;
  return (sum * 8) / secs;
}
setInterval(() => {
  const t = Date.now(),
    nowSec = Math.floor(t / 1000);
  let total = 0;
  for (const [k, s] of meter.streams) {
    for (const sec of s.buckets.keys()) if (sec < nowSec - 120) s.buckets.delete(sec);
    if (t - s.last > 15 * 60e3) {
      meter.streams.delete(k);
      continue;
    } // gone for 15 minutes: forget it
    const bps = rateOf(s);
    if (!s.estimated) total += bps; // the total is what this server sent; storage viewers download from R2
    s.series.push([t, Math.round(bps)]);
    if (s.series.length > STREAM_POINTS) s.series.shift();
  }
  meter.total.push([t, Math.round(total)]);
  if (meter.total.length > TOTAL_POINTS) meter.total.shift();
  if (total > meter.peak.bps) meter.peak = { bps: Math.round(total), at: new Date(t).toISOString() };
}, SAMPLE_MS).unref();

module.exports = { meter, SAMPLE_MS, deviceOf, meterEstimate, meterResponse, rateOf };
