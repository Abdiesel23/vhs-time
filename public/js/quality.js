// Adaptive streaming with hls.js: quality levels (Auto, 1080p, 720p, 480p) and the quality menu.
import { state } from './state.js';
import { $, esc } from './helpers.js';
import { isIOS } from './install.js';

export const GEAR_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
// Quality always starts on Auto at the top level (1080p) on every device. A quality picked by hand only lasts until
// the page is reloaded, so the next visit starts on Auto 1080p again.
const Q_KEY = 'quality';
const qMem = {};
const prefGet = (k) => (k in qMem ? qMem[k] : null);
const prefSet = (k, v) => {
  qMem[k] = v;
};
const labelOf = (lv) => {
  const p = Math.max(lv.height || 0, Math.round(((lv.width || 0) * 9) / 16));
  return [2160, 1440, 1080, 720, 480, 360].find((x) => p >= x * 0.9) || 240;
};
let hlsLoading = null;
function loadHlsLib() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (!hlsLoading) {
    hlsLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor/hls.js';
      s.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('hls.js did not load')));
      s.onerror = () => {
        hlsLoading = null;
        s.remove();
        reject(new Error('hls.js is not available'));
      };
      document.head.append(s);
    });
  }
  return hlsLoading;
}
/**
 * Starts the video. With quality levels, Auto starts at the top level (1080p) unless this device was slow last time, and
 * steps down within a few seconds if the first chunks arrive too slowly; it only steps back up once the connection has
 * stayed good. Anything goes wrong with the levels: it plays the single prepared file instead, as before.
 */
export function attachVideo(p, m) {
  if (!p || m.prep.status !== 'ready' || !m.hls) return;
  const vid = p.vid;
  // The single prepared file instead (also when the quality levels give up mid-movie): carry on from the same moment,
  // playing or paused as it was, without telling the group it paused or jumped (like switching quality on an iPhone).
  const single = () => {
    if (state.party !== p) return;
    const at = vid.currentTime || 0,
      wasPaused = vid.paused;
    destroyHls(p);
    p.q = null;
    p.remoteGuard = Date.now() + 5000;
    vid.src = `/stream/${m.id}`;
    if (at > 0.5 || !wasPaused)
      vid.addEventListener(
        'loadedmetadata',
        () => {
          if (state.party !== p) return;
          p.remoteGuard = Date.now() + 3000;
          if (at > 0.5) vid.currentTime = at;
          if (!wasPaused) {
            p.expect.play = true;
            vid.play().catch(() => {
              p.expect.play = false;
            });
          }
        },
        { once: true },
      );
    drawQuality(p);
  };
  // iPhones and iPads: Apple's own player handles the quality levels (Auto) best, and keeps AirPlay working.
  // (hls.js there would need Apple's ManagedMediaSource, which refuses to play unless AirPlay is switched off.)
  if (isIOS() && vid.canPlayType('application/vnd.apple.mpegurl')) {
    // a fixed quality = that level's own playlist; Auto = the master playlist (Apple's player then picks)
    p.q = {
      native: true,
      levels: m.hls.levels.map((label) => ({ label, url: `/hls/${m.id}/v${label}.m3u8` })),
      master: m.hls.url,
    };
    const pref = prefGet(Q_KEY) || 'auto';
    const fixed = p.q.levels.find((l) => String(l.label) === pref);
    vid.src = fixed ? fixed.url : m.hls.url;
    vid.addEventListener('resize', () => drawQuality(p)); // the picture size tells which level Auto is on
    drawQuality(p);
    return;
  }
  loadHlsLib()
    .then((Hls) => {
      if (state.party !== p) return;
      if (!Hls.isSupported()) {
        // older iPhones: the phone's own player does Auto by itself (no menu there)
        if (vid.canPlayType('application/vnd.apple.mpegurl')) {
          vid.src = m.hls.url;
          return;
        }
        return single();
      }
      // Auto starts at 1080p. The first chunks are the speed test: if they arrive too slowly, the player steps down
      // straight away; after that it only changes on a hiccup, and only steps back up once the connection has stayed good.
      const hls = new Hls({
        startLevel: -1,
        abrEwmaDefaultEstimate: 12e6,
        testBandwidth: false,
        capLevelToPlayerSize: false,
        maxBufferLength: 30,
        backBufferLength: 90,
      });
      p.hls = hls;
      p.q = { levels: [], current: -1 };
      let fatal = 0;
      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        p.q.levels = data.levels.map((lv, i) => ({ i, label: labelOf(lv), bitrate: lv.bitrate }));
        const pref = prefGet(Q_KEY) || 'auto';
        const fixed = p.q.levels.find((l) => String(l.label) === pref);
        const top = p.q.levels.slice().sort((a, b) => b.bitrate - a.bitrate)[0];
        if (fixed) {
          hls.startLevel = fixed.i;
          hls.currentLevel = fixed.i;
        } else {
          hls.startLevel = top.i;
          p.q.current = top.i;
        } // Auto: always 1080p first
        drawQuality(p);
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
        p.q.current = data.level;
        drawQuality(p);
      });
      hls.on(Hls.Events.FRAG_LOADED, () => {
        fatal = 0;
      });
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (++fatal > 3) return single();
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else single();
      });
      hls.loadSource(m.hls.url);
      hls.attachMedia(vid);
    })
    .catch(() => single());
}
export function destroyHls(p) {
  if (p && p.hls) {
    try {
      p.hls.destroy();
    } catch {
      /* already torn down */
    }
    p.hls = null;
  }
}
export function drawQuality(p) {
  const wrap = $('#qWrap');
  if (!wrap || state.party !== p) return;
  const q = p.q;
  if (!q || !q.levels.length) {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  const pref = prefGet(Q_KEY) || 'auto';
  const playing = q.native
    ? {
        label: p.vid.videoHeight
          ? labelOf({ width: p.vid.videoWidth, height: p.vid.videoHeight })
          : Math.max(...q.levels.map((l) => l.label)),
      }
    : q.levels.find((l) => l.i === q.current);
  const auto = !q.levels.some((l) => String(l.label) === pref);
  $('#qNow').textContent = auto ? (playing ? `Auto · ${playing.label}p` : 'Auto') : `${pref}p`;
  const rows = [
    { key: 'auto', text: `Auto${auto && playing ? ` (${playing.label}p)` : ''}` },
    ...q.levels
      .slice()
      .sort((a, b) => (b.bitrate || b.label) - (a.bitrate || a.label))
      .map((l) => ({ key: String(l.label), text: `${l.label}p` })),
  ];
  $('#qMenu').innerHTML = rows
    .map(
      (r) =>
        `<button type="button" role="menuitemradio" aria-checked="${r.key === 'auto' ? auto : r.key === pref}" data-q="${r.key}">${esc(r.text)}</button>`,
    )
    .join('');
}
export function setQuality(key) {
  const p = state.party;
  if (p && p.q && p.q.native) return setNativeQuality(p, key);
  if (!p || !p.hls || !p.q) return;
  prefSet(Q_KEY, key);
  const l = p.q.levels.find((x) => String(x.label) === key);
  p.hls.currentLevel = l ? l.i : -1; // -1 = Auto
  drawQuality(p);
}
/** iPhone/iPad: switch playlists and carry on from the same moment (without telling the group it paused). */
function setNativeQuality(p, key) {
  prefSet(Q_KEY, key);
  const l = p.q.levels.find((x) => String(x.label) === key);
  const url = l ? l.url : p.q.master;
  const vid = p.vid,
    at = vid.currentTime,
    wasPaused = vid.paused;
  p.remoteGuard = Date.now() + 5000; // the switch pauses and seeks for a moment: that's not the viewer doing it
  vid.src = url;
  vid.addEventListener(
    'loadedmetadata',
    () => {
      p.remoteGuard = Date.now() + 3000;
      if (at > 0.5) vid.currentTime = at;
      if (!wasPaused) vid.play().catch(() => {});
    },
    { once: true },
  );
  drawQuality(p);
}
