// Cast to TV: Chromecast (Chrome, Edge) and AirPlay (Safari). Casting is always solo.
import { state } from './state.js';
import { $, api, ask, esc, post, subsTrack, toast } from './helpers.js';
import { fmtClock, sendPos, setMode } from './party.js';
import { attachVideo, destroyHls, drawQuality } from './quality.js';

// Chrome/Edge: Google Cast to a Chromecast / Google TV. Safari: AirPlay to an Apple TV or AirPlay TV.
// The TV can't sign in, so the server hands out a private, short-lived link for this one movie (see server.js).
export const TV_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6"/><path d="M2 12a9 9 0 0 1 8 8"/><path d="M2 16a5 5 0 0 1 4 4"/><path d="M2 20h.01"/></svg>';
const CAN_AIRPLAY = !!window.WebKitPlaybackTargetAvailabilityEvent;
const CAN_GCAST =
  !CAN_AIRPLAY && /Chrome\/|Edg\//.test(navigator.userAgent) && !/Firefox|CriOS|FxiOS|OPR\//.test(navigator.userAgent);
export const cast = {
  kind: null,
  pass: null,
  movieId: null,
  device: '',
  time: 0,
  duration: 0,
  paused: false,
  subs: false,
  hasSubs: false,
  airplayReady: null,
  savedAt: 0,
};
let castFw = null;
function loadCastSdk() {
  if (!CAN_GCAST) return Promise.reject(new Error('no-cast'));
  if (castFw) return castFw;
  castFw = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no-cast')), 10_000);
    window.__onGCastApiAvailable = (ok) => {
      clearTimeout(t);
      if (!ok || !window.cast || !window.cast.framework) return reject(new Error('no-cast'));
      const fw = window.cast.framework;
      fw.CastContext.getInstance().setOptions({
        receiverApplicationId: window.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
        autoJoinPolicy: window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
      });
      castWire(fw);
      resolve(fw);
    };
    const s = document.createElement('script');
    s.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
    // never tell Google which site asked (the Referrer-Policy header already does this; this holds even if a proxy drops it)
    s.referrerPolicy = 'no-referrer';
    s.onerror = () => {
      clearTimeout(t);
      castFw = null;
      reject(new Error('no-cast'));
    };
    document.head.append(s);
  });
  castFw.catch(() => {});
  return castFw;
}
// remote player events: keep the little panel (and the saved position) up to date
function castWire(fw) {
  const rp = new fw.RemotePlayer(),
    rc = new fw.RemotePlayerController(rp);
  cast.rp = rp;
  cast.rc = rc;
  const E = fw.RemotePlayerEventType;
  rc.addEventListener(E.CURRENT_TIME_CHANGED, () => {
    if (cast.kind !== 'gcast') return;
    cast.time = rp.currentTime;
    cast.duration = rp.duration || cast.duration;
    if (cast.movieId && Date.now() - cast.savedAt > 15_000 && cast.time > 5) {
      cast.savedAt = Date.now();
      sendPos(cast.movieId, cast.time);
    }
    drawCast();
  });
  rc.addEventListener(E.IS_PAUSED_CHANGED, () => {
    cast.paused = rp.isPaused;
    drawCast();
  });
  rc.addEventListener(E.IS_CONNECTED_CHANGED, () => {
    if (!rp.isConnected && cast.kind === 'gcast') castEnded();
  });
  // the TV gave up on the movie (couldn't load or play it): say so instead of leaving a black screen
  rc.addEventListener(E.PLAYER_STATE_CHANGED, () => {
    if (cast.kind !== 'gcast' || rp.playerState !== 'IDLE') return;
    const s = fw.CastContext.getInstance().getCurrentSession();
    const ms = s && s.getMediaSession();
    if (ms && ms.idleReason === 'ERROR') castFailed();
  });
}
/** On the watch page: get the cast button ready (Chrome: load Google's script; Safari: watch for AirPlay devices). */
export function castPrepare(p, m) {
  const btn = $('.cast-btn');
  if (!btn) return;
  if (m.prep.status !== 'ready') {
    btn.disabled = true;
    return;
  }
  if (CAN_GCAST)
    loadCastSdk()
      .then(() => {
        // already casting this movie (e.g. came back to the page): show the panel again
        const s = window.cast.framework.CastContext.getInstance().getCurrentSession();
        if (s && cast.kind === 'gcast' && cast.movieId === m.id) {
          drawCast();
          p.vid.pause();
        }
      })
      .catch(() => {});
  if (CAN_AIRPLAY && p.vid) {
    p.vid.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
      if (state.party !== p) return;
      clearTimeout(cast.offTimer);
      if (p.vid.webkitCurrentPlaybackTargetIsWireless) {
        // a TV was chosen: it is already playing the private link (this player was switched to it before the picker)
        if (cast.airplayReady && cast.airplayReady.movieId === m.id) {
          clearTimeout(cast.giveUpTimer);
          Object.assign(cast, {
            kind: 'airplay',
            pass: cast.airplayReady.pass,
            movieId: m.id,
            device: 'your TV',
            airplayReady: null,
          });
          drawCast();
        }
      } else if (cast.kind === 'airplay') {
        // AirPlay can blink off for a moment while the TV takes over: only treat it as stopped if it stays off
        cast.offTimer = setTimeout(() => {
          if (state.party === p && !p.vid.webkitCurrentPlaybackTargetIsWireless && cast.kind === 'airplay') castEnded();
        }, 4000);
      }
    });
  }
}
export async function startCast() {
  const p = state.party;
  const m =
    p &&
    (state.S.week && state.S.week.movie && state.S.week.movie.id === p.movieId
      ? state.S.week.movie
      : state.S.previous && state.S.previous.movie.id === p.movieId
        ? state.S.previous.movie
        : null);
  if (!p || !m) return;
  if (CAN_AIRPLAY) return startAirplay(p, m);
  if (!CAN_GCAST) {
    await ask({
      title: 'Cast to TV',
      body: "Casting works from Chrome or Edge (to a Chromecast or Google TV) and from Safari on an iPhone, iPad or Mac (to an Apple TV or a TV with AirPlay). This browser can't cast.",
      ok: 'OK',
      cancel: false,
    });
    return;
  }
  let fw;
  try {
    fw = await loadCastSdk();
  } catch {
    toast("Couldn't load Google Cast. Check that the browser allows it, and try again.", 'err', 5000);
    return;
  }
  const ctx = fw.CastContext.getInstance();
  try {
    await ctx.requestSession();
  } catch (e) {
    if (e !== 'cancel') toast('No TV was chosen', 'err', 2500);
    return;
  }
  const session = ctx.getCurrentSession();
  if (!session) return;
  if (state.watchMode !== 'solo') setMode('solo');
  let r;
  try {
    r = await post(`/api/cast/${m.id}`, { device: (session.getCastDevice() || {}).friendlyName || 'Chromecast' });
  } catch (e) {
    ctx.endCurrentSession(true);
    throw e;
  }
  const C = window.chrome.cast.media;
  const info = new C.MediaInfo(r.url, r.type);
  info.textTrackStyle = castSubStyle();
  info.streamType = C.StreamType.BUFFERED;
  if (r.hls) {
    info.hlsSegmentFormat = C.HlsSegmentFormat.FMP4;
    info.hlsVideoSegmentFormat = C.HlsVideoSegmentFormat.FMP4;
  }
  info.metadata = new C.MovieMediaMetadata();
  info.metadata.title = r.title;
  if (r.poster) info.metadata.images = [new window.chrome.cast.Image(r.poster)];
  if (r.subs) {
    const t = new C.Track(1, C.TrackType.TEXT);
    Object.assign(t, {
      trackContentId: r.subs,
      trackContentType: 'text/vtt',
      subtype: C.TextTrackType.SUBTITLES,
      name: subsTrack(m.subsLang).label,
      language: subsTrack(m.subsLang).lang,
    });
    info.tracks = [t];
  }
  const req = new C.LoadRequest(info);
  req.currentTime = Math.max(0, p.vid.currentTime || 0);
  req.autoplay = true;
  try {
    await session.loadMedia(req);
  } catch (e) {
    api('/api/cast-stop', { method: 'POST', body: { pass: r.pass } }).catch(() => {});
    castFailed(true);
    return;
  }
  Object.assign(cast, {
    kind: 'gcast',
    pass: r.pass,
    movieId: m.id,
    device: (session.getCastDevice() || {}).friendlyName || 'your TV',
    time: req.currentTime,
    paused: false,
    subs: false,
    hasSubs: !!r.subs,
  });
  p.expect.pause = true;
  p.vid.pause();
  drawCast();
}
/**
 * AirPlay, in two taps. The TV plays whatever this player is playing, and it can't sign in, so first this player is
 * switched to the private TV link (the 1080p file, same spot). Then "Choose TV" opens Safari's picker: Safari only
 * opens it straight from a tap, which is why it's a second button. Nothing is switched while the TV takes over.
 */
async function startAirplay(p, m) {
  if (cast.kind === 'airplay') return;
  if (state.watchMode !== 'solo') setMode('solo');
  let r =
    cast.airplayReady && cast.airplayReady.movieId === m.id && cast.airplayReady.p === p ? cast.airplayReady : null;
  if (!r) {
    try {
      r = { ...(await post(`/api/cast/${m.id}`, { device: 'AirPlay' })), movieId: m.id, p };
    } catch (e) {
      toast(`Couldn't get a link for the TV: ${e.message}`, 'err', 5000);
      return;
    }
    if (state.party !== p) return;
    const vid = p.vid,
      at = vid.currentTime,
      wasPaused = vid.paused;
    destroyHls(p);
    p.q = null;
    drawQuality(p);
    p.remoteGuard = Date.now() + 5000;
    vid.src = r.url;
    vid.addEventListener(
      'loadedmetadata',
      () => {
        p.remoteGuard = Date.now() + 3000;
        if (at > 1) vid.currentTime = at;
        if (!wasPaused) vid.play().catch(() => {});
      },
      { once: true },
    );
    cast.airplayReady = r;
  }
  const dlg = document.createElement('dialog');
  dlg.className = 'ask';
  dlg.innerHTML = `<h3 class="mt-0">${TV_ICON} Ready to cast</h3><p>Tap <b>Choose TV</b>, then pick your TV or Mac. It plays in 1080p, and this phone becomes the remote.</p>
      <div class="ap-tip"></div>
      <div class="row end"><button type="button" data-no>Cancel</button><button type="button" class="primary" data-yes>Choose TV</button></div>`;
  document.body.append(dlg);
  // iPhones can only cast to AirPlay TVs. Google TV and Fire TV can become one with the free AirScreen app, installed once.
  // Safari says whether any AirPlay device is reachable: when none is, the tip becomes a clear heads-up.
  const drawTip = () => {
    const none = p.airplayAvail === 'not-available';
    $('.ap-tip', dlg).innerHTML = none
      ? '<p class="ap-tip-box"><b>No AirPlay TV found on this Wi-Fi.</b> If yours is a <b>Google TV</b> or <b>Fire TV</b>, install the free <b>AirScreen</b> app on the TV once (from its app store), open it, then try again. It\'ll show up here from then on. Your phone and TV need to be on the same Wi-Fi.</p>'
      : "<p class=\"muted small\">Don't see your TV? <b>Google TV</b> and <b>Fire TV</b> don't do AirPlay on their own: install the free <b>AirScreen</b> app on the TV once, and it'll show up from then on.</p>";
  };
  p.airplayTip = () => {
    if (dlg.isConnected) drawTip();
  }; // the box that's open now
  if (!p.airplayWatch) {
    p.airplayWatch = true;
    p.vid.addEventListener('webkitplaybacktargetavailabilitychanged', (e) => {
      p.airplayAvail = e.availability;
      if (p.airplayTip) p.airplayTip();
    });
  }
  drawTip();
  const close = () => {
    try {
      dlg.close();
    } catch {
      /* closed */
    }
    dlg.remove();
  };
  $('[data-yes]', dlg).onclick = () => {
    close();
    try {
      p.vid.webkitShowPlaybackTargetPicker();
    } catch {
      toast("This browser can't open the AirPlay picker. Try Safari.", 'err', 5000);
      return;
    }
    // nothing chosen within a minute: go back to normal playback here
    clearTimeout(cast.giveUpTimer);
    cast.giveUpTimer = setTimeout(() => {
      if (state.party === p && cast.airplayReady && !p.vid.webkitCurrentPlaybackTargetIsWireless) airplayUndo(p, m);
    }, 60_000);
  };
  $('[data-no]', dlg).onclick = () => {
    close();
    airplayUndo(p, m);
  };
  dlg.addEventListener('cancel', () => {
    close();
    airplayUndo(p, m);
  });
  dlg.showModal();
}
/** Back from the TV link to normal playback here (quality levels), at the same spot. */
function airplayUndo(p, m) {
  const r = cast.airplayReady;
  cast.airplayReady = null;
  if (r) api('/api/cast-stop', { method: 'POST', body: { pass: r.pass } }).catch(() => {});
  if (state.party !== p || !m || !m.hls) return;
  const vid = p.vid,
    at = vid.currentTime,
    wasPaused = vid.paused;
  p.remoteGuard = Date.now() + 5000;
  vid.removeAttribute('src');
  vid.load();
  attachVideo(p, m);
  vid.addEventListener(
    'loadedmetadata',
    () => {
      p.remoteGuard = Date.now() + 3000;
      if (at > 1) vid.currentTime = at;
      if (!wasPaused) vid.play().catch(() => {});
    },
    { once: true },
  );
}
/**
 * Checks, from this browser, that /cast/ links reach the app without the Authentik login in between (on the direct
 * video address when there is one: TVs are sent there then).
 */
export async function castRouteOk() {
  try {
    const res = await fetch(`${(state.S && state.S.videoUrl) || ''}/cast/${'0'.repeat(43)}/master.m3u8`, {
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
    });
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return false; // sent to the login page
    return res.headers.get('X-VHS-Cast') === '1';
  } catch {
    return null;
  }
}
/** Subtitles on the TV: white text, black outline, no background (the same look as in the browser player). */
export function castSubStyle() {
  const C = window.chrome.cast.media;
  const st = new C.TextTrackStyle();
  Object.assign(st, {
    foregroundColor: '#FFFFFFFF',
    backgroundColor: '#00000000',
    windowColor: '#00000000',
    windowType: C.TextTrackWindowType.NONE,
    edgeType: C.TextTrackEdgeType.OUTLINE,
    edgeColor: '#000000FF',
    fontScale: 1,
  });
  return st;
}
async function castFailed(atLoad) {
  const s = window.cast && window.cast.framework.CastContext.getInstance();
  if (cast.kind) {
    if (s) s.endCurrentSession(true);
    castEnded(true);
  }
  const ok = await castRouteOk();
  if (ok === false) {
    await ask({
      title: "The TV can't reach the movie",
      body: state.me.isAdmin
        ? 'Links for TVs are being sent to the sign-in page. Add the /cast/ exception to your reverse proxy (see docs/reverse-proxy.md, "Cast links"), then try again.'
        : "The TV couldn't get to the movie. Let an admin know: casting needs one more setting on the server.",
      ok: 'OK',
      cancel: false,
    });
  } else {
    toast(
      `The TV couldn't ${atLoad ? 'start' : 'play'} the movie. Try again; if it keeps happening, restart the TV or Chromecast.`,
      'err',
      7000,
    );
  }
}
export function drawCast() {
  const o = $('#castOverlay');
  if (!o) return;
  const on = !!cast.kind && state.party && cast.movieId === state.party.movieId;
  o.classList.toggle('hidden', !on);
  if (!on) return;
  if (cast.kind === 'airplay') {
    o.innerHTML = `<div class="cast-card"><div>${TV_ICON} <b>Playing on ${esc(cast.device)}</b></div><p class="muted small">Use the player's controls or your TV remote. Casting watches solo.</p></div>`;
    o.classList.add('airplay');
    return;
  }
  o.classList.remove('airplay');
  o.innerHTML = `<div class="cast-card">
        <div>${TV_ICON} <b>Casting to ${esc(cast.device)}</b> <span class="muted small">· solo</span></div>
        <div class="cast-time">${fmtClock(cast.time || 0)}${cast.duration ? ` / ${fmtClock(cast.duration)}` : ''}</div>
        <div class="row justify-center mt-2 mb-0">
          <button type="button" class="sm" data-act="castSeek" data-s="-10" aria-label="Back 10 seconds">−10s</button>
          <button type="button" class="sm primary" data-act="castToggle">${cast.paused ? 'Play' : 'Pause'}</button>
          <button type="button" class="sm" data-act="castSeek" data-s="30" aria-label="Forward 30 seconds">+30s</button>
          ${cast.hasSubs ? `<button type="button" class="sm" data-act="castSubs" aria-pressed="${cast.subs}">Subtitles ${cast.subs ? 'on' : 'off'}</button>` : ''}
          <button type="button" class="sm danger" data-act="castStop">Stop casting</button>
        </div></div>`;
}
/** Casting stopped (from here, the TV, or the connection): end the link and carry on here from where the TV was. */
export function castEnded(quiet) {
  if (!cast.kind) return; // already handled (Stop pressed here, then the TV reports it too)
  const pass = cast.pass,
    at = cast.kind === 'gcast' ? cast.time : null,
    movieId = cast.movieId,
    kind = cast.kind;
  Object.assign(cast, { kind: null, pass: null, movieId: null });
  if (pass) api('/api/cast-stop', { method: 'POST', body: { pass } }).catch(() => {});
  drawCast();
  const p = state.party;
  if (p && p.movieId === movieId) {
    if (at && at > 1) {
      p.vid.currentTime = at;
      sendPos(movieId, at);
    }
    if (kind === 'airplay') {
      // the link was already ended above; carry on here with the normal player
      const m =
        state.S.week && state.S.week.movie && state.S.week.movie.id === movieId
          ? state.S.week.movie
          : state.S.previous && state.S.previous.movie;
      cast.airplayReady = null;
      airplayUndo(p, m);
    }
  }
  if (!quiet) toast('Stopped casting', 'ok', 2000);
}
