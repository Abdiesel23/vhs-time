'use strict';
// Makes any video file playable in a browser, converting it once when it's attached instead of while streaming.
//   direct : already browser-ready, played as is
//   remux  : right codecs, wrong container (e.g. MKV with H.264 + AAC): copied into an MP4 in seconds
//   audio  : H.264 video is fine, the sound is not (AC3, DTS, TrueHD...): only the audio is converted
//   video  : the picture needs converting too (HEVC, AV1, 10-bit...): re-encoded, on the GPU when configured
const childProcess = require('node:child_process');
const { toolEnv } = require('./tool-env');

// ffmpeg and ffprobe run without the app's passwords and keys in their environment (see tool-env.js).
const spawn = (bin, args, opts = {}) => childProcess.spawn(bin, args, { ...opts, env: toolEnv(opts.env) });
const execFile = (bin, args, opts, cb) => childProcess.execFile(bin, args, { ...opts, env: toolEnv(opts.env) }, cb);
const fs = require('node:fs');
const path = require('node:path');

const MP4_EXT = new Set(['.mp4', '.m4v', '.mov']);
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);

const isEnglish = (s) => /^(en|eng)/i.test(s.lang || '');

/** Reduces ffprobe's JSON to what the decision needs. */
function summarize(json) {
  const streams = json.streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const audio = streams
    .filter((s) => s.codec_type === 'audio')
    .map((s) => ({
      index: s.index,
      codec: s.codec_name,
      channels: s.channels || 2,
      lang: (s.tags && s.tags.language) || '',
      kbps: 0,
    }));
  const subs = streams
    .filter((s) => s.codec_type === 'subtitle')
    .map((s) => ({
      index: s.index,
      codec: s.codec_name,
      lang: (s.tags && s.tags.language) || '',
    }));
  const f = json.format || {};
  const duration = Number(f.duration) || 0;
  // bits per second: the stream's own figure, else the BPS tag MKV files carry, else what's left of the file's total after the audio
  const bps = (s) => Number(s && (s.bit_rate || (s.tags && (s.tags.BPS || s.tags['BPS-eng'])))) || 0;
  const total = Number(f.bit_rate) || (duration && Number(f.size) ? (Number(f.size) * 8) / duration : 0);
  const audioBps = streams.filter((s) => s.codec_type === 'audio').reduce((n, s) => n + bps(s), 0);
  for (const a of audio) a.kbps = Math.round(bps(streams.find((s) => s.index === a.index)) / 1000);
  const videoBps = v ? bps(v) || Math.max(0, total - audioBps) : 0;
  // HDR / Dolby Vision. Dolby Vision profile 5 has no normal base picture: shown without its Dolby Vision
  // processing it comes out purple and green, so it can only be converted with libplacebo (see hdrPipelines).
  let hdr = null;
  if (v) {
    const dovi = (v.side_data_list || []).find((d) => /dovi|dolby/i.test(d.side_data_type || ''));
    const trc = v.color_transfer || '';
    if (dovi && Number(dovi.dv_profile) === 5) hdr = 'dv5';
    else if (dovi && !Number(dovi.dv_bl_signal_compatibility_id) && !/smpte2084|arib-std-b67/.test(trc))
      hdr = 'dv5'; // no usable base layer
    else if (trc === 'smpte2084') hdr = dovi ? 'dv-hdr10' : 'hdr10';
    else if (trc === 'arib-std-b67') hdr = 'hlg';
  }
  return {
    format: f.format_name || '',
    duration,
    video: v
      ? {
          codec: v.codec_name,
          pixFmt: v.pix_fmt || '',
          width: v.width || 0,
          height: v.height || 0,
          kbps: Math.round(videoBps / 1000),
          hdr,
        }
      : null,
    audio,
    subs,
  };
}

/**
 * Decides what has to happen to a file. Pure, so it is easy to test.
 * limits.maxKbps: video above this (plus 10%) is re-encoded smaller so many people can stream at once (0 = no limit).
 * limits.maxHeight: taller video (4K) is scaled down (0 = keep the size).
 */
function plan(info, ext, limits = {}) {
  ext = String(ext || '').toLowerCase();
  if (!info.video) return { action: 'fail', reason: 'There is no video in this file' };
  const webm = ext === '.webm';
  const mp4Family = MP4_EXT.has(ext) && /mp4|mov/.test(info.format);
  const eightBit = !/10|12/.test(info.video.pixFmt);
  const videoOk = webm
    ? ['vp8', 'vp9', 'av1'].includes(info.video.codec)
    : info.video.codec === 'h264' &&
      eightBit &&
      (!info.video.pixFmt || info.video.pixFmt === 'yuv420p' || info.video.pixFmt === 'yuvj420p');
  const okAudio = webm ? ['opus', 'vorbis'] : ['aac', 'mp3'];
  // Sound is only kept as is when it is already browser-friendly stereo: surround (5.1, 7.1) is always mixed down to stereo,
  // and very high-bitrate tracks are made smaller.
  const audioFine = (a) => okAudio.includes(a.codec) && (a.channels || 2) <= 2 && !(a.kbps > 320);
  const allAudioOk = info.audio.every(audioFine);
  // The track that ends up in the converted file: English if there is one, otherwise the first.
  const chosen = info.audio.find(isEnglish) || info.audio[0] || null;
  const chosenOk = !chosen || audioFine(chosen);
  const ch = chosen ? { audioChannels: chosen.channels } : {};

  const maxKbps = Number(limits.maxKbps) || 0,
    maxHeight = Number(limits.maxHeight) || 0;
  const tooBig = maxKbps > 0 && info.video.kbps > maxKbps * 1.1;
  // "1080p" means fitting in 1920x1080: a wide 4K film (3840x1608) becomes 1920x804, not 2580x1080
  const tooTall =
    maxHeight > 0 && (info.video.height > maxHeight || (info.video.width || 0) > Math.round((maxHeight * 16) / 9) + 8);
  // HDR must be tone-mapped to normal video, or browsers show it grey and washed out (or purple/green for Dolby Vision 5)
  if (info.video.hdr)
    return {
      action: 'video',
      shrink: tooBig || tooTall,
      hdr: info.video.hdr,
      audioIndex: chosen ? chosen.index : null,
      copyAudio: chosenOk && !webm,
      ...ch,
    };
  if (tooBig || tooTall)
    return {
      action: 'video',
      shrink: true,
      audioIndex: chosen ? chosen.index : null,
      copyAudio: chosenOk && !webm,
      ...ch,
    };

  if ((webm || mp4Family) && videoOk && allAudioOk) return { action: 'direct' };
  if (videoOk && chosenOk) return { action: 'remux', audioIndex: chosen ? chosen.index : null };
  if (videoOk) return { action: 'audio', audioIndex: chosen.index, ...ch };
  return { action: 'video', audioIndex: chosen ? chosen.index : null, copyAudio: chosenOk && !webm, ...ch };
}

/** FFMPEG_HWACCEL -> the GPU family in use: nvenc (NVIDIA), qsv (Intel Quick Sync), vaapi (AMD, or Intel without Quick Sync). */
function gpuKind(v) {
  const s = String(v || '')
    .trim()
    .toLowerCase();
  if (['nvenc', 'nvidia', 'cuda'].includes(s)) return 'nvenc';
  if (['qsv', 'quicksync', 'intel'].includes(s)) return 'qsv';
  if (['vaapi', 'amd', 'radeon'].includes(s)) return 'vaapi';
  return 'none';
}
// Quick Sync decoders by source codec (anything else is unpacked on the CPU, or by VAAPI)
const QSV_DECODER = {
  h264: 'h264_qsv',
  hevc: 'hevc_qsv',
  av1: 'av1_qsv',
  vp9: 'vp9_qsv',
  mpeg2video: 'mpeg2_qsv',
  vc1: 'vc1_qsv',
};

function createTranscoder({
  ffmpeg = 'ffmpeg',
  ffprobe = 'ffprobe',
  outDir,
  hwaccel: hwaccelIn = 'none',
  vaDevice = '/dev/dri/renderD128',
  maxHeight = 1080,
  maxKbps = 0,
  limits,
  cpuThreads = 6,
  log = console,
  stallMs = 15 * 60e3, // a conversion that neither moves forward nor writes anything for this long is stuck
  checkMs = 30e3,
  quietLimitMs = 30 * 60e3, // steps that don't report progress (pulling out subtitles) get this long in all
} = {}) {
  const hwaccel = gpuKind(hwaccelIn);
  const vaFamily = hwaccel === 'qsv' || hwaccel === 'vaapi'; // Intel and AMD both work through /dev/dri
  // the admin can change these on the Settings page, so they are read for every new job
  const currentLimits = () => ({ maxHeight, maxKbps, ...(limits ? limits() : {}) });
  const jobs = new Map(); // movie id -> { cancelled, child }
  let chain = Promise.resolve();
  let activeId = null;

  /** Size and last-changed time of a file, or of the newest file in a folder: changes while ffmpeg writes to it. */
  function writeStamp(p) {
    if (!p) return '';
    try {
      const st = fs.statSync(p);
      if (!st.isDirectory()) return `${st.size}:${st.mtimeMs}`;
      let out = '';
      for (const n of fs.readdirSync(p)) {
        const f = fs.statSync(path.join(p, n));
        out += `${n}:${f.size}:${f.mtimeMs};`;
      }
      return out;
    } catch {
      return ''; // not written yet
    }
  }

  /**
   * Runs ffmpeg (or ffprobe). The watchdog: a run that reports progress (onLine) is stopped as stuck once, for
   * stallMs, its position in the movie hasn't moved forward AND the file or folder it writes to (watch) hasn't changed.
   * The position alone isn't enough: at the very end ffmpeg rewrites the whole file to put its index first, which can
   * take many minutes for a big file on a slow array while the position stays put. A slow conversion is never
   * stopped. Runs that don't report progress get quietLimitMs in all.
   */
  function run(bin, args, { onLine, job, env, watch } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
      if (job) job.child = child;
      let settled = false;
      let timer = null;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        clearTimeout(timer);
        if (job && job.child === child) job.child = null;
        fn(value);
      };
      const stop = (why) => {
        log.warn(`${path.basename(bin)} ${why}, so it was stopped.`);
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
        finish(reject, new Error(`${path.basename(bin)} ${why}`)); // without waiting: a frozen GPU driver may never let it end
      };
      let lastPos = -1;
      let lastStamp = writeStamp(watch);
      let lastMove = Date.now();
      if (onLine) {
        timer = setInterval(() => {
          const stamp = writeStamp(watch);
          if (stamp !== lastStamp) {
            lastStamp = stamp;
            lastMove = Date.now();
          }
          if (Date.now() - lastMove >= stallMs)
            stop(`stopped making progress for ${Math.round(stallMs / 60e3)} minutes`);
        }, checkMs);
      } else
        timer = setTimeout(
          () => stop(`was still running after ${Math.round(quietLimitMs / 60e3)} minutes`),
          quietLimitMs,
        );
      if (timer.unref) timer.unref();
      let tail = '';
      let buf = '';
      child.stdout.on('data', (d) => {
        if (!onLine) return;
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          const pos = /^out_time_(?:us|ms)=(\d+)/.exec(line);
          if (pos && Number(pos[1]) > lastPos) {
            lastPos = Number(pos[1]);
            lastMove = Date.now();
          }
          onLine(line);
        }
      });
      let head = '';
      child.stderr.on('data', (d) => {
        if (head.length < 4000) head += d;
        tail = (tail + d).slice(-1500);
      });
      child.on('error', (e) => finish(reject, new Error(e.code === 'ENOENT' ? `${bin} is not installed` : e.message)));
      child.on('close', (code) => {
        if (code === 0) return finish(resolve);
        // the root cause is usually the first filter/device error, not the "Task finished" lines at the end
        const lines = (head + '\n' + tail)
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        const cause = lines.filter(
          (l) =>
            /libplacebo|vulkan|hwupload|hwdownload|placebo|No such filter|Error (initializing|reinitializing|while)|failed to|Failed/i.test(
              l,
            ) && !/Task finished|Terminating thread|Nothing was written/.test(l),
        );
        const msg = (cause.length ? cause.slice(0, 3) : lines.slice(-3)).join(' ');
        finish(reject, new Error(job && job.cancelled ? 'cancelled' : msg || `${bin} exited with code ${code}`));
      });
    });
  }

  function probe(src) {
    return new Promise((resolve, reject) => {
      execFile(
        ffprobe,
        ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', src],
        { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 },
        (err, out) => {
          if (err)
            return reject(
              new Error(
                err.code === 'ENOENT'
                  ? 'ffprobe is not installed'
                  : 'Could not read this file. It may be damaged, or not a video.',
              ),
            );
          try {
            resolve(summarize(JSON.parse(out)));
          } catch {
            reject(new Error('Could not read this file'));
          }
        },
      );
    });
  }

  /**
   * Surround to stereo that keeps dialogue clear: the centre channel (where voices live) leads, the others are mixed in
   * underneath ("<" rescales so nothing clips). Then the loudness is evened out, so quiet talking and loud action are
   * closer together for small speakers and quiet rooms.
   */
  function stereoFilter(channels = 2) {
    const n = Number(channels) || 2;
    const mix =
      n >= 6
        ? `pan=stereo|c0<c2+0.30*c0+0.30*c4${n >= 8 ? '+0.30*c6' : ''}|c1<c2+0.30*c1+0.30*c5${n >= 8 ? '+0.30*c7' : ''},`
        : '';
    return `${mix}loudnorm=I=-18:TP=-1.5:LRA=11,aresample=48000`;
  }

  // quality-based encoding, with a ceiling on the bitrate when one is set
  const cap = (kbps) => (kbps > 0 ? ['-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`] : []);
  // At modest bitrates the encoder settings matter: these spend effort where the eye notices (dark scenes, faces, grain).
  // "tuned" NVENC needs a recent NVIDIA card; older cards get the plain settings, and anything else falls back to the CPU.
  // Two-pass analysis at quarter resolution ("qres") keeps nearly all the quality of a full second look at a fraction of the time.
  const KEYS = ['-force_key_frames', 'expr:gte(t,n_forced*2)']; // a keyframe every 2 s, so the streaming chunks come out even
  const hwArgs = (kbps, tuned) => [
    ...KEYS,
    '-c:v',
    'h264_nvenc',
    '-preset',
    tuned ? 'p5' : 'p4',
    '-profile:v',
    'high',
    '-rc',
    'vbr',
    '-cq',
    '21',
    '-b:v',
    '0',
    ...(tuned
      ? [
          '-tune',
          'hq',
          '-multipass',
          'qres',
          '-spatial-aq',
          '1',
          '-temporal-aq',
          '1',
          '-rc-lookahead',
          '32',
          '-bf',
          '3',
        ]
      : []),
    ...cap(kbps),
  ];
  // CPU work (unpacking, scaling, encoding) is spread over cpuThreads threads, so a fallback isn't stuck on one core
  // but also never takes the whole server.
  const T = String(Math.max(1, Math.round(Number(cpuThreads) || 6)));
  const cpuArgs = (kbps) => [
    ...KEYS,
    '-c:v',
    'libx264',
    '-preset',
    'faster',
    '-profile:v',
    'high',
    '-crf',
    '20',
    '-threads',
    T,
    ...cap(kbps),
  ];
  // Intel / AMD. With a bitrate limit: variable bitrate aiming a little under it; without one: constant quality.
  const vaRate = (kbps, q) =>
    kbps > 0
      ? ['-rc_mode', 'VBR', '-b:v', `${Math.round(kbps * 0.8)}k`, ...cap(kbps)]
      : ['-rc_mode', 'CQP', '-qp', String(q)];
  const vaapiArgs = (kbps) => [...KEYS, '-c:v', 'h264_vaapi', '-profile:v', 'high', ...vaRate(kbps, 22)];
  const qsvArgs = (kbps) => [
    ...KEYS,
    '-c:v',
    'h264_qsv',
    '-preset',
    'medium',
    '-profile:v',
    'high',
    '-forced_idr',
    '1',
    ...(kbps > 0 ? ['-b:v', `${Math.round(kbps * 0.8)}k`, ...cap(kbps)] : ['-global_quality', '22']),
  ];
  const VA_DEV = ['-init_hw_device', `vaapi=va:${vaDevice}`];

  /**
   * The size a picture is scaled to so it fits inside the limit's 16:9 box (1080 -> 1920x1080), keeping its shape and
   * even dimensions. null = already fits (no scaling). Without the source size it falls back to limiting the height only.
   */
  function fitSize(w, h, maxHeight) {
    if (!maxHeight || !h) return null;
    const boxW = Math.round((maxHeight * 16) / 9);
    if (!w) return h > maxHeight ? { w: -2, h: maxHeight } : null;
    const k = Math.min(1, boxW / w, maxHeight / h);
    if (k >= 1) return null;
    const even = (n) => Math.max(2, 2 * Math.round(n / 2));
    return { w: even(w * k), h: even(h * k) };
  }

  /**
   * Intel / AMD paths (normal, non-HDR video), fastest first:
   *   qsv-full  : Quick Sync unpacks, scales and encodes; frames never leave the GPU (Intel)
   *   va-full   : the same through VAAPI (AMD, and Intel when Quick Sync isn't available)
   *   va-upload : unpacked and scaled on the CPU, encoded on the GPU (VAAPI)
   */
  function buildVaArgs(src, dst, p, { hw, maxHeight, maxKbps, codec }) {
    const sz = fitSize(p.srcW, p.srcH, maxHeight);
    const a = [
      '-y',
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-progress',
      'pipe:1',
      '-nostats',
      '-filter_threads',
      T,
    ];
    let vf;
    let enc;
    if (hw === 'qsv-full') {
      const dec = QSV_DECODER[codec];
      if (!dec) throw new Error(`Quick Sync can't unpack ${codec || 'this'} video`);
      a.push(
        ...VA_DEV,
        '-init_hw_device',
        'qsv=qs@va',
        '-filter_hw_device',
        'qs',
        '-hwaccel',
        'qsv',
        '-hwaccel_output_format',
        'qsv',
        '-extra_hw_frames',
        '8',
        '-c:v',
        dec,
      );
      vf = sz ? `scale_qsv=w=${sz.w}:h=${sz.h}:format=nv12` : 'scale_qsv=format=nv12';
      enc = qsvArgs(maxKbps);
    } else if (hw === 'va-full') {
      a.push(
        ...VA_DEV,
        '-filter_hw_device',
        'va',
        '-hwaccel',
        'vaapi',
        '-hwaccel_device',
        'va',
        '-hwaccel_output_format',
        'vaapi',
        '-extra_hw_frames',
        '8',
      );
      vf = sz ? `scale_vaapi=w=${sz.w}:h=${sz.h}:format=nv12` : 'scale_vaapi=format=nv12';
      enc = vaapiArgs(maxKbps);
    } else {
      // va-upload
      a.push(...VA_DEV, '-filter_hw_device', 'va', '-threads', T);
      vf = `${sz ? `scale=${sz.w}:${sz.h},` : ''}format=nv12,hwupload`;
      enc = vaapiArgs(maxKbps);
    }
    a.push('-i', src, '-map', '0:v:0');
    if (p.audioIndex != null) a.push('-map', `0:${p.audioIndex}`);
    a.push('-vf', vf, ...enc);
    if (p.audioIndex != null) {
      if (p.copyAudio) a.push('-c:a', 'copy');
      else
        a.push(
          '-af',
          stereoFilter(p.audioChannels),
          '-c:a',
          'aac',
          '-b:a',
          '320k',
          '-cutoff',
          '20000',
          '-ac',
          '2',
          '-ar',
          '48000',
        );
    }
    a.push('-sn', '-dn', '-map_metadata', '-1', '-movflags', '+faststart', dst);
    return a;
  }

  function buildArgs(src, dst, p, { hw, maxHeight, maxKbps, codec }) {
    if (p.action === 'video' && ['qsv-full', 'va-full', 'va-upload'].includes(hw))
      return buildVaArgs(src, dst, p, { hw, maxHeight, maxKbps, codec });
    // GPU paths, fastest first:
    //   full  : unpacked, scaled and 10-to-8-bit converted on the GPU; frames never leave it (4K -> 1080p is the big win)
    //   tuned : unpacked on the GPU, scaled on the CPU (for ffmpeg builds without scale_cuda)
    //   plain : unpacked and scaled on the CPU, encoded on the GPU (older cards)
    const video = p.action === 'video';
    // HDR modes: 'placebo' tone-maps with libplacebo (Vulkan: the NVIDIA card, or the CPU if there is none) and applies
    // Dolby Vision; 'zscale' is the plain CPU tone-mapper (fine for HDR10/HLG, can't do Dolby Vision 5).
    const placebo = hw === 'placebo' || hw === 'placebo-cpu' || hw === 'placebo-up';
    // placebo-up: an explicit Vulkan device with the frames uploaded to it, for ffmpeg builds where libplacebo won't take normal frames
    const upload = hw === 'placebo-up';
    const zs = hw === 'zscale' || hw === 'zscale-cpu';
    const gpuEnc = hw && !['placebo-cpu', 'zscale-cpu'].includes(hw) && !(upload && hwaccel !== 'nvenc');
    const full = hw === 'full' && video;
    const gpuDecode = (hw === 'tuned' || hw === 'full' || (hwaccel === 'nvenc' && (placebo || zs))) && video;
    const a = [
      '-y',
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-progress',
      'pipe:1',
      '-nostats',
      '-filter_threads',
      T,
      ...(full ? [] : ['-threads', T]), // decoder threads (the GPU unpacks in "full" mode)
      ...(upload ? ['-init_hw_device', 'vulkan=vk', '-filter_hw_device', 'vk'] : []),
      ...(full
        ? ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', '-extra_hw_frames', '8']
        : gpuDecode
          ? ['-hwaccel', 'cuda']
          : []),
      '-i',
      src,
      '-map',
      '0:v:0',
    ];
    if (p.audioIndex != null) a.push('-map', `0:${p.audioIndex}`);
    if (p.action === 'remux' || p.action === 'audio') a.push('-c:v', 'copy');
    else {
      const sz = fitSize(p.srcW, p.srcH, maxHeight); // exact output size, or null to keep the size
      const pl = `libplacebo=${sz ? `w=${sz.w}:h=${sz.h}` : 'w=iw:h=ih'}:format=yuv420p:colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv:tonemapping=bt.2390:apply_dolbyvision=1`;
      const vf = placebo
        ? upload
          ? `hwupload,${pl},hwdownload,format=yuv420p`
          : pl
        : zs
          ? `zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,${sz ? `scale=${sz.w}:${sz.h},` : ''}format=yuv420p`
          : full
            ? sz
              ? `scale_cuda=w=${sz.w}:h=${sz.h}:format=yuv420p`
              : 'scale_cuda=format=yuv420p'
            : `${sz ? `scale=${sz.w}:${sz.h},` : ''}format=yuv420p`;
      a.push(
        '-vf',
        vf,
        ...(placebo || zs ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'] : []),
        ...(gpuEnc ? hwArgs(maxKbps, hw !== 'plain') : cpuArgs(maxKbps)),
      );
    }
    if (p.audioIndex != null) {
      if (p.action === 'remux' || (p.action === 'video' && p.copyAudio)) a.push('-c:a', 'copy');
      else
        a.push(
          '-af',
          stereoFilter(p.audioChannels),
          '-c:a',
          'aac',
          '-b:a',
          '320k',
          '-cutoff',
          '20000',
          '-ac',
          '2',
          '-ar',
          '48000',
        ); // full-range highs, so the 320k is actually used
    }
    a.push('-sn', '-dn', '-map_metadata', '-1', '-movflags', '+faststart', dst);
    return a;
  }

  // ── Quality levels for adaptive streaming (HLS) ──
  // The prepared file becomes the top level as is (no re-encoding); smaller levels are encoded from it in one pass, with
  // keyframes at exactly the same moments so every level is cut into matching ~6 s chunks and the player can switch
  // between them at any chunk. Each level is one file plus a playlist that points into it (byte ranges).
  const LOWER = [
    { label: 720, w: 1280, kbps: 3000, cq: 23 },
    { label: 480, w: 854, kbps: 1400, cq: 24 },
  ];
  const PROFILE = { Baseline: 0x42, 'Constrained Baseline': 0x42, Main: 0x4d, High: 0x64 };
  const labelOf = (w, h) => {
    const p = Math.max(h, Math.round((w * 9) / 16));
    return [2160, 1440, 1080, 720, 480, 360].find((x) => p >= x * 0.9) || 240;
  };

  function probeRaw(src) {
    return new Promise((resolve, reject) => {
      execFile(
        ffprobe,
        ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', src],
        { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 },
        (err, out) => {
          if (err) return reject(new Error('Could not read the prepared file'));
          try {
            resolve(JSON.parse(out));
          } catch (e) {
            reject(e);
          }
        },
      );
    });
  }

  /** Segment durations and byte sizes from one of our playlists. */
  function readPlaylist(file) {
    const segs = [];
    let dur = null;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const d = /^#EXTINF:([\d.]+)/.exec(line);
      if (d) {
        dur = Number(d[1]);
        continue;
      }
      const b = /^#EXT-X-BYTERANGE:(\d+)/.exec(line);
      if (b && dur != null) {
        segs.push({ dur, bytes: Number(b[1]) });
        dur = null;
      }
    }
    return segs;
  }

  async function buildLadder(job, mainFile, dir, onProgress) {
    const raw = await probeRaw(mainFile);
    const v = (raw.streams || []).find((s) => s.codec_type === 'video');
    const a = (raw.streams || []).find((s) => s.codec_type === 'audio');
    const duration = Number((raw.format || {}).duration) || 0;
    if (!v || v.codec_name !== 'h264' || !duration) return null; // (WebM files keep playing as one file)
    const top = labelOf(v.width, v.height);
    const lower = LOWER.filter((l) => l.label < top);
    if (!lower.length) return null; // already small: nothing to step down to
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const audio = a
      ? ['-map', '0:a:0', ...(a.codec_name === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '320k', '-ac', '2'])]
      : [];
    const hls = (name) => [
      '-f',
      'hls',
      '-hls_time',
      '6',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_type',
      'fmp4',
      '-hls_flags',
      'single_file+independent_segments',
      '-hls_segment_filename',
      path.join(dir, `${name}.mp4`),
      path.join(dir, `${name}.m3u8`),
    ];
    const progress = (from, to) => (l) => {
      const m = /^out_time_(?:us|ms)=(\d+)/.exec(l);
      if (m) onProgress(from + (to - from) * Math.min(1, Number(m[1]) / 1e6 / duration));
    };
    // 1. the top level: the prepared file, cut into chunks (seconds)
    await run(
      ffmpeg,
      [
        '-y',
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-progress',
        'pipe:1',
        '-nostats',
        '-i',
        mainFile,
        '-map',
        '0:v:0',
        '-c:v',
        'copy',
        ...audio,
        '-sn',
        '-dn',
        '-map_metadata',
        '-1',
        ...hls(`v${top}`),
      ],
      { job, onLine: progress(0, 0.08), watch: dir },
    );
    // 2. the smaller levels, with keyframes exactly where the top level's chunks start
    let t = 0;
    const cuts = readPlaylist(path.join(dir, `v${top}.m3u8`))
      .slice(0, -1)
      .map((s) => (t += s.dur).toFixed(3));
    const keys = cuts.length && cuts.join(',').length < 100_000 ? cuts.join(',') : 'expr:gte(t,n_forced*6)';
    const wide = v.width / v.height >= 16 / 9 - 0.01;
    const size = (l) => (wide ? { w: l.w, h: -2 } : { w: -2, h: l.label });
    const encodeVa = (mode) => {
      // Intel / AMD: 'va-gpu' keeps frames on the GPU, 'va-mixed' scales on the CPU
      const onGpu = mode === 'va-gpu';
      const chain = lower
        .map((l, i) => {
          const { w, h } = size(l);
          return onGpu
            ? `[s${i}]scale_vaapi=w=${w}:h=${h}:format=nv12[o${i}]`
            : `[s${i}]scale=w=${w}:h=${h},format=nv12,hwupload[o${i}]`;
        })
        .join(';');
      const args = [
        '-y',
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-progress',
        'pipe:1',
        '-nostats',
        '-filter_threads',
        T,
        ...VA_DEV,
        '-filter_hw_device',
        'va',
        ...(onGpu
          ? ['-hwaccel', 'vaapi', '-hwaccel_device', 'va', '-hwaccel_output_format', 'vaapi', '-extra_hw_frames', '8']
          : ['-threads', T]),
        '-i',
        mainFile,
        '-filter_complex',
        `[0:v]split=${lower.length}${lower.map((_, i) => `[s${i}]`).join('')};${chain}`,
      ];
      lower.forEach((l, i) => {
        args.push(
          '-map',
          `[o${i}]`,
          '-c:v',
          'h264_vaapi',
          '-profile:v',
          'high',
          '-rc_mode',
          'VBR',
          '-b:v',
          `${Math.round(l.kbps * 0.8)}k`,
          '-g',
          '100000',
          '-force_key_frames',
          keys,
          ...cap(l.kbps),
          ...audio,
          '-sn',
          '-dn',
          '-map_metadata',
          '-1',
          ...hls(`v${l.label}`),
        );
      });
      return run(ffmpeg, args, { job, onLine: progress(0.08, 0.98), watch: dir });
    };
    const encode = (mode) => {
      if (mode === 'va-gpu' || mode === 'va-mixed') return encodeVa(mode);
      const gpuAll = mode === 'gpu',
        nv = mode !== 'cpu';
      const chain = lower
        .map((l, i) => {
          const { w, h } = size(l);
          return gpuAll
            ? `[s${i}]scale_cuda=w=${w}:h=${h}:format=yuv420p[o${i}]`
            : `[s${i}]scale=w=${w}:h=${h},format=yuv420p[o${i}]`;
        })
        .join(';');
      const args = [
        '-y',
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-progress',
        'pipe:1',
        '-nostats',
        '-filter_threads',
        T,
        ...(gpuAll ? ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', '-extra_hw_frames', '8'] : ['-threads', T]),
        '-i',
        mainFile,
        '-filter_complex',
        `[0:v]split=${lower.length}${lower.map((_, i) => `[s${i}]`).join('')};${chain}`,
      ];
      lower.forEach((l, i) => {
        const enc = nv
          ? [
              '-c:v',
              'h264_nvenc',
              '-preset',
              'p5',
              '-profile:v',
              'high',
              '-rc',
              'vbr',
              '-cq',
              String(l.cq),
              '-b:v',
              '0',
              '-spatial-aq',
              '1',
              '-forced-idr',
              '1',
              '-no-scenecut',
              '1',
              '-g',
              '100000',
            ]
          : [
              '-c:v',
              'libx264',
              '-preset',
              'faster',
              '-profile:v',
              'high',
              '-crf',
              String(l.cq),
              '-threads',
              T,
              '-sc_threshold',
              '0',
              '-g',
              '100000',
            ];
        args.push(
          '-map',
          `[o${i}]`,
          ...enc,
          '-force_key_frames',
          keys,
          ...cap(l.kbps),
          ...audio,
          '-sn',
          '-dn',
          '-map_metadata',
          '-1',
          ...hls(`v${l.label}`),
        );
      });
      return run(ffmpeg, args, { job, onLine: progress(0.08, 0.98), watch: dir });
    };
    const modes = hwaccel === 'nvenc' ? ['gpu', 'mixed', 'cpu'] : vaFamily ? ['va-gpu', 'va-mixed', 'cpu'] : ['cpu'];
    let lastErr = null;
    for (const mode of modes) {
      if (job.cancelled) throw new Error('cancelled');
      try {
        await encode(mode);
        lastErr = null;
        break;
      } catch (e) {
        if (job.cancelled) throw e;
        lastErr = e;
        log.warn(`Making the smaller quality levels (${mode}) failed: ${e.message}`);
      }
    }
    if (lastErr) throw lastErr;
    // 3. the master playlist: one line per level, with what the player needs to choose between them
    const levels = [];
    for (const label of [top, ...lower.map((l) => l.label)]) {
      const name = `v${label}`;
      const segs = readPlaylist(path.join(dir, `${name}.m3u8`));
      const st = (await probeRaw(path.join(dir, `${name}.mp4`))).streams.find((s) => s.codec_type === 'video');
      const total = segs.reduce((n, s) => n + s.bytes, 0),
        secs = segs.reduce((n, s) => n + s.dur, 0) || duration;
      const peak = Math.max(...segs.map((s) => (s.dur > 0.5 ? (s.bytes * 8) / s.dur : 0)), (total * 8) / secs);
      const codec = `avc1.${(PROFILE[st.profile] || 0x64).toString(16).padStart(2, '0')}00${Number(st.level || 40)
        .toString(16)
        .padStart(2, '0')}`;
      levels.push({
        label,
        name,
        width: st.width,
        height: st.height,
        avg: Math.round((total * 8) / secs),
        peak: Math.round(peak),
        codecs: a ? `${codec},mp4a.40.2` : codec,
      });
    }
    const master = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-INDEPENDENT-SEGMENTS',
      ...levels.flatMap((l) => [
        `#EXT-X-STREAM-INF:BANDWIDTH=${l.peak},AVERAGE-BANDWIDTH=${l.avg},RESOLUTION=${l.width}x${l.height},CODECS="${l.codecs}"`,
        `${l.name}.m3u8`,
      ]),
    ];
    fs.writeFileSync(path.join(dir, 'master.m3u8'), master.join('\n') + '\n');
    onProgress(1);
    return levels.map((l) => ({ label: l.label, width: l.width, height: l.height, kbps: Math.round(l.avg / 1000) }));
  }

  /** Writes the first text subtitle track as WebVTT. Best effort: picture subtitles are skipped. */
  async function extractSubs(src, info, dst) {
    const t = info.subs.filter((s) => TEXT_SUBS.has(s.codec));
    const pick = t.find(isEnglish) || t[0];
    if (!pick) return false;
    try {
      await run(ffmpeg, [
        '-y',
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        src,
        '-map',
        `0:${pick.index}`,
        '-f',
        'webvtt',
        dst,
      ]);
      return fs.existsSync(dst) && fs.statSync(dst).size > 10;
    } catch {
      try {
        fs.unlinkSync(dst);
      } catch {
        /* no partial file */
      }
      return false;
    }
  }

  /** The NVIDIA Vulkan driver file, if the container can see it (needs "graphics" in NVIDIA_DRIVER_CAPABILITIES). */
  function nvidiaIcd() {
    for (const dir of ['/usr/share/vulkan/icd.d', '/etc/vulkan/icd.d', '/usr/local/share/vulkan/icd.d']) {
      try {
        const f = fs.readdirSync(dir).find((n) => /nvidia/i.test(n) && n.endsWith('.json'));
        if (f) return path.join(dir, f);
      } catch {
        /* none */
      }
    }
    return null;
  }

  async function convert(job, src, p, info, dst, onProgress) {
    const tmp = dst + '.part.mp4';
    const icd = hwaccel === 'nvenc' ? nvidiaIcd() : null;
    // With the GPU set up, libplacebo is pointed at the NVIDIA driver only, so it never silently runs on the
    // (very slow) software Vulkan instead.
    const vkEnv = icd ? { VK_DRIVER_FILES: icd, VK_ICD_FILENAMES: icd } : undefined;
    const attempt = async (hw) => {
      let last = 0;
      await run(ffmpeg, buildArgs(src, tmp, p, { hw, ...p.limits, codec: info.video && info.video.codec }), {
        job,
        watch: tmp,
        env: /^placebo/.test(String(hw)) ? vkEnv : undefined,
        onLine: (l) => {
          const m = /^out_time_(?:us|ms)=(\d+)/.exec(l);
          if (!m || !info.duration) return;
          const f = Math.min(0.99, Number(m[1]) / 1e6 / info.duration);
          if (f - last >= 0.01) {
            last = f;
            onProgress(f);
          }
        },
      });
    };
    try {
      if (p.action === 'video' && (p.hdr || hwaccel !== 'none')) {
        const nv = hwaccel === 'nvenc';
        // GPU set up but its Vulkan driver missing: libplacebo would crawl along on software Vulkan for hours, so skip it
        const placeboOk = !nv || !!icd;
        if (p.hdr && !placeboOk)
          log.warn(
            'The NVIDIA Vulkan driver is not visible in the container, so libplacebo tone mapping is skipped. Add "graphics" to NVIDIA_DRIVER_CAPABILITIES (compute,video,utility,graphics) and recreate the container.',
          );
        const steps = p.hdr
          ? [
              ...(placeboOk
                ? [
                    ['placebo-up', `HDR tone mapping (libplacebo on ${nv ? 'the NVIDIA card' : 'Vulkan'})`],
                    ...(nv ? [['placebo', 'HDR tone mapping (libplacebo, automatic device), NVIDIA encoding']] : []),
                    ['placebo-cpu', 'HDR tone mapping (libplacebo), CPU encoding'],
                  ]
                : []),
              // the plain tone-mapper ignores Dolby Vision, so a profile 5 file would come out purple and green: never use it there
              ...(p.hdr === 'dv5'
                ? []
                : [
                    ...(nv ? [['zscale', 'HDR tone mapping (CPU), NVIDIA encoding']] : []),
                    ['zscale-cpu', 'HDR tone mapping on the CPU'],
                  ]),
            ]
          : nv
            ? [
                ['full', 'all on the GPU'],
                ['tuned', 'GPU unpacking, CPU scaling'],
                ['plain', 'standard GPU settings'],
                [false, 'CPU'],
              ]
            : [
                ...(hwaccel === 'qsv' ? [['qsv-full', 'all on the GPU (Quick Sync)']] : []),
                ['va-full', 'all on the GPU (VAAPI)'],
                ['va-upload', 'CPU unpacking, GPU encoding (VAAPI)'],
                [false, 'CPU'],
              ];
        let lastErr = null;
        const tried = [];
        for (const [mode, label] of steps) {
          if (job.cancelled) throw lastErr || new Error('cancelled');
          try {
            await attempt(mode);
            if (lastErr) log.warn(`Converted with ${label} (a faster method was not available: ${lastErr.message})`);
            lastErr = null;
            break;
          } catch (e) {
            if (job.cancelled) throw e;
            lastErr = e;
            tried.push(`${label}: ${e.message}`);
            log.warn(`Conversion method "${label}" failed: ${e.message}`);
          }
        }
        if (p.hdr === 'dv5' && !placeboOk)
          throw new Error(
            'This is a Dolby Vision (profile 5) file. Converting it needs the GPU\'s Vulkan driver, which the container can\'t see: add "graphics" to NVIDIA_DRIVER_CAPABILITIES (compute,video,utility,graphics) in docker-compose.yml, recreate the container, then press Prepare again.',
          );
        if (lastErr && p.hdr === 'dv5')
          throw new Error(
            `This is a Dolby Vision (profile 5) file, which needs libplacebo tone mapping, and it failed (${String(lastErr.message).slice(0, 200)}). The server log lists each method tried. A different release of the movie (HDR10 or a normal 1080p version) will work.`,
          );
        if (lastErr) throw lastErr;
      } else await attempt(false);
      fs.renameSync(tmp, dst);
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* already moved or never written */
      }
    }
  }

  /**
   * Inspects a file and, when it needs it, converts it in the background (one job at a time).
   * hooks: onPlan(plan, info) after inspection, onProgress(0..1), onDone({ action, file, subs }), onFail(message)
   */
  function submit(id, src, ext, hooks) {
    cancel(id);
    const job = { cancelled: false, child: null };
    jobs.set(id, job);
    chain = chain
      .then(async () => {
        if (job.cancelled) return;
        activeId = id;
        let done = false;
        try {
          fs.mkdirSync(outDir, { recursive: true });
          let info;
          try {
            info = await probe(src);
          } catch (e) {
            if (!/not installed/.test(e.message)) throw e;
            log.warn('ffprobe is not installed, so files are played as they are');
            hooks.onPlan && hooks.onPlan({ action: 'direct' }, null);
            done = true;
            hooks.onDone({ action: 'direct', file: null, subs: null });
            return;
          }
          const lim = currentLimits();
          const p = {
            ...plan(info, ext, lim),
            limits: lim,
            srcW: info.video ? info.video.width : 0,
            srcH: info.video ? info.video.height : 0,
          };
          if (p.action === 'fail') throw new Error(p.reason);
          hooks.onPlan && hooks.onPlan(p, info);
          let file = null;
          const ladderOn = lim.ladder !== false && ext !== '.webm';
          // share of the progress bar: the main conversion first, then the smaller quality levels
          const split = !ladderOn ? 1 : p.action === 'video' ? 0.6 : p.action === 'direct' ? 0 : 0.1;
          const report = (f) => hooks.onProgress && hooks.onProgress(f);
          if (p.action !== 'direct') {
            file = `${id}-${Date.now()}.mp4`;
            await convert(job, src, p, info, path.join(outDir, file), (f) => report(f * split));
          }
          if (job.cancelled) {
            if (file)
              try {
                fs.unlinkSync(path.join(outDir, file));
              } catch {
                /* never written */
              }
            return;
          }
          let hls = null;
          if (ladderOn) {
            const dirName = `${id}-${Date.now()}-hls`;
            hooks.onStage && hooks.onStage('ladder');
            try {
              const levels = await buildLadder(
                job,
                file ? path.join(outDir, file) : src,
                path.join(outDir, dirName),
                (f) => report(split + (1 - split) * Math.min(0.99, f)),
              );
              if (levels) hls = { dir: dirName, levels };
              else fs.rmSync(path.join(outDir, dirName), { recursive: true, force: true });
            } catch (e) {
              fs.rmSync(path.join(outDir, dirName), { recursive: true, force: true });
              if (job.cancelled) {
                if (file)
                  try {
                    fs.unlinkSync(path.join(outDir, file));
                  } catch {
                    /* never written */
                  }
                return;
              }
              log.warn(
                `Movie ${id}: the smaller quality levels could not be made (${e.message}). It plays in one quality.`,
              );
            }
          }
          let subs = null;
          if (hooks.wantSubs !== false) {
            const vtt = `${id}-${Date.now()}.vtt`;
            if (await extractSubs(src, info, path.join(outDir, vtt))) subs = vtt;
          }
          if (job.cancelled) {
            // cancelled while the subtitles were being pulled out (that step can't be stopped): keep nothing
            for (const f of [file, subs, hls && hls.dir]) remove(f);
            return;
          }
          done = true; // the work itself succeeded: a problem in what happens next isn't a failed conversion
          hooks.onDone({ action: p.action, shrink: !!p.shrink, file, subs, hls });
        } catch (e) {
          if (job.cancelled) return;
          if (done) {
            log.error(`Movie ${id} was prepared, but saving the result failed: ${e.message}`);
            return;
          }
          log.error(`Preparing movie ${id} failed: ${e.message}`);
          try {
            hooks.onFail(e.message);
          } catch (e2) {
            log.error(`Movie ${id}: could not record the failure: ${e2.message}`);
          }
        } finally {
          if (jobs.get(id) === job) jobs.delete(id);
          if (activeId === id) activeId = null;
        }
      })
      .catch((e) => log.error(`Video preparation queue: ${e.message}`)); // the next job always runs
    return job;
  }

  function cancel(id) {
    const j = jobs.get(id);
    if (!j) return;
    j.cancelled = true;
    if (j.child) j.child.kill('SIGKILL');
    jobs.delete(id);
  }

  function remove(file) {
    if (file)
      try {
        fs.rmSync(path.join(outDir, path.basename(file)), { recursive: true, force: true });
      } catch {
        /* cleaned up later */
      }
  }

  const status = () => ({
    activeId,
    queued: Math.max(0, jobs.size - (activeId != null && jobs.has(activeId) ? 1 : 0)),
  });

  // buildArgs is also handed out for test/gpu-commands.test.js: it only writes the ffmpeg command, nothing runs
  // run is handed out for test/transcode-watchdog.test.js
  return { probe, submit, cancel, remove, status, outDir, hwaccel, buildArgs, run };
}

module.exports = { gpuKind, createTranscoder, plan, summarize };
