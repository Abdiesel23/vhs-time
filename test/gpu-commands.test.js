// The ffmpeg commands the app builds for each graphics card and level, checked without a graphics card: nothing runs,
// the test only asks transcode.js what it would run. (The CI computers have no GPU, so the conversion test only ever
// takes the CPU path.) A slip here wouldn't break anything you'd see: conversions would quietly fall back to a slower
// level or the CPU. Whether the card itself works is checked on the server, by Settings > Status > Video preparation.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const { createTranscoder } = require('../src/transcode');

const make = (hwaccel, extra = {}) =>
  createTranscoder({ hwaccel, outDir: os.tmpdir(), cpuThreads: 6, log: { log() {}, warn() {}, error() {} }, ...extra });
const nv = make('nvenc'),
  intel = make('qsv'),
  amd = make('vaapi'),
  cpu = make('none');

// A 4K movie with 5.1 sound, made 1080p: the case the GPU speeds up most.
const movie4k = {
  action: 'video',
  shrink: true,
  audioIndex: 1,
  copyAudio: false,
  audioChannels: 6,
  srcW: 3840,
  srcH: 2160,
};
const to1080 = { maxHeight: 1080, maxKbps: 0, codec: 'hevc' };
const build = (t, hw, p = movie4k, opts = {}) => t.buildArgs('in.mkv', 'out.mp4', p, { hw, ...to1080, ...opts });

/** true if these values appear one after another in the command */
const has = (args, ...seq) => args.some((_, i) => seq.every((v, j) => args[i + j] === v));
const vf = (args) => args[args.indexOf('-vf') + 1];
const beforeInput = (args) => args.slice(0, args.indexOf('-i'));

test('NVIDIA "full": unpacked, resized and encoded on the card', () => {
  const a = build(nv, 'full');
  assert.ok(has(a, '-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'), 'frames stay on the card');
  assert.equal(vf(a), 'scale_cuda=w=1920:h=1080:format=yuv420p', 'resized on the card');
  assert.ok(has(a, '-c:v', 'h264_nvenc'));
  assert.ok(has(a, '-preset', 'p5') && has(a, '-multipass', 'qres') && has(a, '-tune', 'hq'), 'the tuned settings');
  assert.ok(!beforeInput(a).includes('-threads'), 'no CPU unpacking threads: the card unpacks');
});

test('NVIDIA "tuned": unpacked on the card, resized on the CPU', () => {
  const a = build(nv, 'tuned');
  assert.ok(has(a, '-hwaccel', 'cuda'));
  assert.ok(!a.includes('-hwaccel_output_format'), 'frames come back to the CPU for resizing');
  assert.equal(vf(a), 'scale=1920:1080,format=yuv420p');
  assert.ok(has(a, '-c:v', 'h264_nvenc') && has(a, '-preset', 'p5') && has(a, '-multipass', 'qres'));
});

test('NVIDIA "plain": only the encoding on the card, standard settings for older cards', () => {
  const a = build(nv, 'plain');
  assert.ok(!a.includes('-hwaccel'), 'unpacked on the CPU');
  assert.ok(has(a, '-c:v', 'h264_nvenc') && has(a, '-preset', 'p4'));
  assert.ok(!a.includes('-tune') && !a.includes('-multipass'), 'none of the newer-card settings');
});

test('the CPU fallback: x264, with a limit on how many threads it takes', () => {
  const a = build(cpu, null);
  assert.ok(!a.includes('-hwaccel') && !a.includes('h264_nvenc'));
  assert.ok(has(a, '-c:v', 'libx264'));
  assert.ok(has(a, '-crf', '20', '-threads', '6'), 'never takes the whole server');
  assert.equal(vf(a), 'scale=1920:1080,format=yuv420p');
});

test('HDR on NVIDIA: tone-mapped with libplacebo on the card (Dolby Vision applied), encoded on the card', () => {
  const p = { ...movie4k, hdr: 'dovi' };
  const a = build(nv, 'placebo-up', p);
  assert.ok(has(a, '-init_hw_device', 'vulkan=vk', '-filter_hw_device', 'vk'));
  assert.match(vf(a), /^hwupload,libplacebo=w=1920:h=1080:.*apply_dolbyvision=1/);
  assert.match(vf(a), /tonemapping=bt\.2390/);
  assert.ok(
    has(a, '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'),
    'tagged as normal video',
  );
  assert.ok(has(a, '-c:v', 'h264_nvenc'));
  const b = build(nv, 'placebo-cpu', p);
  assert.ok(has(b, '-c:v', 'libx264'), 'placebo-cpu encodes on the CPU');
});

test('HDR without libplacebo: the plain CPU tone-mapper', () => {
  const a = build(cpu, 'zscale-cpu', { ...movie4k, hdr: 'hdr10' });
  assert.match(vf(a), /zscale=t=linear.*tonemap=hable.*scale=1920:1080,format=yuv420p$/);
  assert.ok(has(a, '-c:v', 'libx264'));
});

test('Intel Quick Sync: unpacked, resized and encoded on the chip', () => {
  const a = build(intel, 'qsv-full');
  assert.ok(has(a, '-init_hw_device', 'vaapi=va:/dev/dri/renderD128'));
  assert.ok(has(a, '-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv'));
  assert.ok(has(a, '-c:v', 'hevc_qsv'), 'the matching Quick Sync decoder for an HEVC source');
  assert.equal(vf(a), 'scale_qsv=w=1920:h=1080:format=nv12');
  assert.ok(has(a, '-c:v', 'h264_qsv'));
  assert.throws(() => build(intel, 'qsv-full', movie4k, { codec: 'mpeg4' }), /Quick Sync can't unpack/);
});

test('AMD (and Intel without Quick Sync): VAAPI, all on the card or encode-only', () => {
  const a = build(amd, 'va-full');
  assert.ok(has(a, '-hwaccel', 'vaapi', '-hwaccel_device', 'va', '-hwaccel_output_format', 'vaapi'));
  assert.equal(vf(a), 'scale_vaapi=w=1920:h=1080:format=nv12');
  assert.ok(has(a, '-c:v', 'h264_vaapi'));
  const b = build(amd, 'va-upload');
  assert.ok(!b.includes('-hwaccel'), 'unpacked on the CPU');
  assert.equal(vf(b), 'scale=1920:1080,format=nv12,hwupload');
  assert.ok(has(b, '-c:v', 'h264_vaapi'));
});

test('every converted video: stereo 320k sound, even streaming chunks, starts playing before it finishes', () => {
  const cases = [
    [nv, 'full'],
    [nv, 'tuned'],
    [nv, 'plain'],
    [cpu, null],
    [intel, 'qsv-full'],
    [amd, 'va-full'],
    [amd, 'va-upload'],
  ];
  for (const [t, hw] of cases) {
    const a = build(t, hw);
    const name = `${t.hwaccel}/${hw}`;
    assert.ok(has(a, '-c:a', 'aac', '-b:a', '320k'), `${name}: 320k sound`);
    assert.ok(has(a, '-ac', '2', '-ar', '48000'), `${name}: stereo, 48 kHz`);
    assert.match(a[a.indexOf('-af') + 1], /^pan=stereo\|c0<c2\+/, `${name}: 5.1 mixed down with the dialogue kept`);
    assert.ok(has(a, '-force_key_frames', 'expr:gte(t,n_forced*2)'), `${name}: a keyframe every 2 s`);
    assert.ok(has(a, '-movflags', '+faststart'), `${name}: plays while still downloading`);
    assert.ok(has(a, '-map', '0:v:0') && has(a, '-map', '0:1'), `${name}: the video and the chosen sound track`);
    assert.equal(a.at(-1), 'out.mp4', `${name}: the output last`);
  }
});

test('a bitrate limit caps every encoder', () => {
  const lim = { maxKbps: 6000 };
  for (const [t, hw] of [
    [nv, 'full'],
    [cpu, null],
    [intel, 'qsv-full'],
  ])
    assert.ok(has(build(t, hw, movie4k, lim), '-maxrate', '6000k', '-bufsize', '12000k'), `${t.hwaccel}/${hw}`);
  assert.ok(has(build(amd, 'va-full', movie4k, lim), '-rc_mode', 'VBR', '-b:v', '4800k'), 'VAAPI aims a little under');
});

test('a wide film keeps its shape when made 1080p', () => {
  const wide = { ...movie4k, srcW: 3840, srcH: 1608 };
  assert.equal(vf(build(nv, 'full', wide)), 'scale_cuda=w=1920:h=804:format=yuv420p');
  assert.equal(
    vf(build(cpu, null, { ...wide, shrink: false }, { maxHeight: 0 })),
    'format=yuv420p',
    'no limit: no resizing',
  );
});

test('repackaging only: nothing is re-encoded, whatever the card', () => {
  const remux = { action: 'remux', audioIndex: 1 };
  for (const t of [nv, cpu]) {
    const a = build(t, t === nv ? 'full' : null, remux);
    assert.ok(has(a, '-c:v', 'copy') && has(a, '-c:a', 'copy'));
    assert.ok(!a.includes('-hwaccel') && !a.includes('h264_nvenc') && !a.includes('libx264'));
  }
});
