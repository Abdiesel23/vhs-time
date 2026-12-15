// The watch page layout: resizing the video and full screen.
import { $, localStore, sessionStore, toast } from './helpers.js';
import { isIOS } from './install.js';

export const FS_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" class="icon-inline"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
const sizeMem = {};
const store = {
  get: (k) => (k in sizeMem ? sizeMem[k] : Number(localStore.get(k)) || 0),
  set: (k, v) => {
    sizeMem[k] = Math.round(v);
    localStore.set(k, Math.round(v));
  },
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const wideLayout = () => window.matchMedia('(min-width: 901px)').matches;
/**
 * One size setting for the watch area, from -0.45 (smaller) through 0 (normal) to 1 (as big as the window allows).
 * Bigger widens the whole area past the page's normal width, up to the edges of the window, and lets the video grow
 * taller too. The chat keeps its own width, and the video always keeps its shape (black bars, never stretched).
 */
// the little "resize" label shows until someone uses the corner once; then it stays away for the rest of their visit
let hintSeen = false;
export const resizeHintSeen = () => {
  if (hintSeen) return true;
  return sessionStore.get('vhs-resize-hint') === '1';
};
const hideResizeHint = () => {
  if (!hintSeen) {
    hintSeen = true;
    sessionStore.set('vhs-resize-hint', '1');
  }
  const h = $('#gripHint');
  if (h) h.classList.add('gone');
};
const IS_FIREFOX = /firefox\//i.test(navigator.userAgent);
const SIZE_KEY = 'vhs-watch-size';
const getSize = () => store.get(SIZE_KEY) / 1000;
const smallest = (watch) => (watch.classList.contains('solo') ? -0.45 : -0.2); // smaller without the chat beside it
// The resize corner is a slider for screen readers: its range, where it is now, and that position in words, which is
// read out each time it changes. The numbers are the size setting in percent (-45 or -20 to 100, normal is 0).
function describeGrip(s, lo) {
  const grip = $('#grip');
  if (!grip) return;
  const words =
    s <= lo + 0.005
      ? 'smallest'
      : s < -0.005
        ? 'smaller than normal'
        : s <= 0.005
          ? 'normal size'
          : s >= 0.995
            ? 'largest'
            : 'larger than normal';
  grip.setAttribute('aria-valuemin', String(Math.round(lo * 100)));
  grip.setAttribute('aria-valuemax', '100');
  grip.setAttribute('aria-valuenow', String(Math.round(s * 100)));
  grip.setAttribute('aria-valuetext', words);
}
export function applyLayout() {
  const watch = $('.watch'),
    main = $('#view'),
    vid = $('#vid'),
    chat = $('.chat');
  if (!watch || !main) return;
  const reset = () => {
    watch.style.width = '';
    watch.style.marginLeft = '';
    watch.style.gridTemplateColumns = '';
    if (vid) vid.style.maxHeight = '';
    if (chat) chat.style.height = '';
  };
  const lo = smallest(watch);
  describeGrip(clamp(getSize(), lo, 1), lo);
  if (!wideLayout() || document.fullscreenElement || document.webkitFullscreenElement) return reset();
  const cs = getComputedStyle(main);
  const base = main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); // the normal content width
  const maxW = Math.max(base, document.documentElement.clientWidth - 32);
  const solo = watch.classList.contains('solo');
  const s = clamp(getSize(), lo, 1);
  const w = s >= 0 ? base + (maxW - base) * s : base * (1 + s);
  watch.style.width = `${Math.round(w)}px`;
  watch.style.marginLeft = `${Math.round((base - w) / 2)}px`; // stays centred on the page, spilling evenly into both sides
  watch.style.gridTemplateColumns = solo ? '' : `minmax(0, 1fr) ${w > 1300 ? 380 : 340}px`;
  if (vid) vid.style.maxHeight = s > 0 ? `calc(${72 + 23 * s}vh - ${Math.round(90 * s)}px)` : '';
  const pw = $('.player-wrap');
  if (!solo && chat && pw)
    chat.style.height = `${Math.max(380, pw.offsetHeight + ($('.watchbar') ? $('.watchbar').offsetHeight : 0))}px`;
}
// Everything setupLayout attaches outside the watch area itself (a document listener, size watchers). The watch area is
// rebuilt each time the Watch page opens, so the previous set is removed first instead of piling up.
let teardown = null;
// Firefox shrinks its video controls on narrow videos and moves or drops its full-screen button, so the invisible
// button that stands in for it is only used when the video is wide enough for the full set of controls.
const FIREFOX_FULL_CONTROLS_PX = 480;
export function setupLayout() {
  if (teardown) teardown();
  teardown = null;
  const grip = $('#grip'),
    watch = $('.watch');
  if (!grip || !watch) return;
  // iPhone and iPad: Safari draws its own buttons in the video's top corners (sound at the top right), so the app's quality
  // and full-screen buttons sit a little in from the right, clear of it, and show the way Safari's own controls do:
  // while paused, and for a few seconds after a tap on the video, then fade while it plays (touchControls). On an iPhone
  // only the video itself can go full screen, which Safari's own button already does, so the app's is left out there.
  const appleTouch = isIOS();
  watch.classList.toggle('apple-touch', appleTouch);
  watch.classList.toggle('video-fs-only', !watch.requestFullscreen && !watch.webkitRequestFullscreen);
  const gone = new AbortController(),
    watchers = [];
  let touchTimer = null;
  if (appleTouch) {
    const wrap = watch.querySelector('.player-wrap'),
      vid = $('#vid');
    const menuOpen = () => {
      const m = $('#qMenu');
      return !!m && !m.classList.contains('hidden');
    };
    const hideLater = () => {
      clearTimeout(touchTimer);
      touchTimer = setTimeout(() => {
        if (vid.paused || menuOpen()) return hideLater(); // stays while paused or choosing
        wrap.classList.remove('touch-show');
      }, 3000);
    };
    const show = () => {
      wrap.classList.add('touch-show');
      hideLater();
    };
    if (wrap && vid) {
      wrap.addEventListener('touchstart', show, { passive: true, signal: gone.signal });
      for (const ev of ['play', 'pause']) vid.addEventListener(ev, show, { signal: gone.signal });
      show();
    }
  }
  const watchSize = (el, fn) => {
    const ro = new ResizeObserver(fn);
    ro.observe(el);
    watchers.push(ro);
  };
  teardown = () => {
    gone.abort();
    clearTimeout(touchTimer);
    watchers.forEach((ro) => ro.disconnect());
  };
  const step = (px) => {
    // px of drag -> change in size
    const main = $('#view');
    const span = Math.max(200, document.documentElement.clientWidth - 32 - main.clientWidth);
    store.set(SIZE_KEY, clamp(getSize() + px / span, smallest(watch), 1) * 1000);
    applyLayout();
  };
  const jump = (size) => {
    store.set(SIZE_KEY, size * 1000);
    applyLayout();
  };
  grip.addEventListener('pointerdown', (e) => {
    if (!wideLayout()) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    let x = e.clientX,
      y = e.clientY;
    watch.classList.add('resizing');
    const move = (ev) => {
      const d = ev.clientX - x + (ev.clientY - y) * 1.78; // dragging right or down makes it bigger
      x = ev.clientX;
      y = ev.clientY;
      if (d) step(d);
    };
    const up = () => {
      hideResizeHint();
      watch.classList.remove('resizing');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
  // Keys as on any slider: Right or Up bigger, Left or Down smaller, Home smallest, End largest.
  const keys = {
    ArrowRight: () => step(40),
    ArrowUp: () => step(40),
    ArrowLeft: () => step(-40),
    ArrowDown: () => step(-40),
    Home: () => jump(smallest(watch)),
    End: () => jump(1),
  };
  grip.addEventListener('keydown', (e) => {
    if (!keys[e.key]) return;
    e.preventDefault();
    hideResizeHint();
    keys[e.key]();
  });
  grip.addEventListener('dblclick', () => {
    store.set(SIZE_KEY, 0);
    applyLayout();
    toast('Back to the normal size', 'ok', 1200);
  });
  const pw = $('.player-wrap');
  if (window.ResizeObserver && pw) watchSize(pw, () => applyLayout());

  // full screen: the whole watch area goes full screen, so the chat can be brought up over the movie (hidden at first)
  const fsBtn = $('#fsBtn'),
    fsChat = $('#fsChat'),
    fsExit = $('#fsExit'),
    vid = $('#vid');
  fsBtn.addEventListener('click', () => {
    if (watch.requestFullscreen) watch.requestFullscreen().catch(() => {});
    else if (watch.webkitRequestFullscreen) watch.webkitRequestFullscreen();
    else if (vid && vid.webkitEnterFullscreen) vid.webkitEnterFullscreen(); // iPhone: only the video itself can go full screen
  });
  if (vid && vid.controlsList && vid.controlsList.add) vid.controlsList.add('nofullscreen');
  // Firefox ignores "no full-screen button" and won't let a page swap its video-only full screen afterwards,
  // so an invisible button sits over Firefox's own full-screen button and opens ours instead.
  const fsCatch = $('#fsCatch');
  if (fsCatch) {
    fsCatch.addEventListener('click', (e) => {
      e.stopPropagation();
      if (document.fullscreenElement) fsExit.click();
      else fsBtn.click();
    });
    const placeCatch = () => {
      if (!vid || !IS_FIREFOX || vid.classList.contains('hidden') || vid.offsetWidth < FIREFOX_FULL_CONTROLS_PX) {
        fsCatch.style.display = 'none';
        return;
      }
      fsCatch.style.display = 'block';
      fsCatch.style.left = vid.offsetLeft + vid.offsetWidth - 40 + 'px';
      fsCatch.style.top = vid.offsetTop + vid.offsetHeight - 40 + 'px';
    };
    placeCatch();
    if (window.ResizeObserver && vid) watchSize(vid, placeCatch);
    if (vid) vid.addEventListener('loadedmetadata', placeCatch);
    document.addEventListener('fullscreenchange', () => setTimeout(placeCatch, 60), { signal: gone.signal });
  }
  if (vid && watch.webkitRequestFullscreen && !watch.requestFullscreen)
    vid.addEventListener('webkitbeginfullscreen', () => {
      try {
        vid.webkitExitFullscreen();
      } catch {
        /* not in the video's own full screen */
      }
      setTimeout(() => {
        try {
          watch.webkitRequestFullscreen();
        } catch {
          /* the browser refused: stay as is */
        }
      }, 50);
    });
  // double-clicking the video uses this full screen too (so the chat button is there), not the browser's video-only one
  if (vid)
    vid.addEventListener('dblclick', (e) => {
      e.preventDefault();
      if (document.fullscreenElement) fsExit.click();
      else fsBtn.click();
    });
  fsExit.addEventListener('click', () => {
    if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  });
  fsChat.addEventListener('click', () => {
    const shown = watch.classList.toggle('chat-shown');
    fsChat.textContent = shown ? 'Hide chat' : 'Show chat';
    fsChat.setAttribute('aria-pressed', String(shown));
  });
  applyLayout();
}
// The browser's own full-screen button (Firefox and Safari show one even though we ask them not to) only takes the video,
// which leaves no room for the chat. Swap that for our full screen of the whole watch area, so it works the same either way.
let fsSwap = false;
function swapVideoFullscreen() {
  const w = $('.watch');
  if (!w || fsSwap) return;
  fsSwap = true;
  const enter = () => (w.requestFullscreen ? w.requestFullscreen() : (w.webkitRequestFullscreen(), Promise.resolve()));
  const leave = () =>
    document.exitFullscreen
      ? document.exitFullscreen()
      : (document.webkitExitFullscreen(), new Promise((r) => setTimeout(r, 350)));
  Promise.resolve()
    .then(leave)
    .then(enter)
    .catch(() =>
      toast('For full screen with the chat button, use the full-screen icon at the top right of the video', 'ok', 5000),
    )
    .finally(() => {
      fsSwap = false;
    });
}
export const onFsChange = () => {
  const fe = document.fullscreenElement || document.webkitFullscreenElement;
  if (
    fe &&
    fe.id === 'vid' &&
    !IS_FIREFOX &&
    (document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen)
  )
    return swapVideoFullscreen();
  const w = $('.watch');
  if (w) w.classList.remove('chat-shown');
  const b = $('#fsChat');
  if (b) {
    b.textContent = 'Show chat';
    b.setAttribute('aria-pressed', 'false');
  }
  applyLayout();
};
