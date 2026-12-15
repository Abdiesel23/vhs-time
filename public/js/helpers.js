// Small helpers used everywhere: DOM shortcuts, API calls, toasts, dialogs, formatting, icons.
import { fmtClock } from './party.js';

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const view = $('#view');
export async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* no body */
  }
  if (!res.ok) {
    const e = new Error((data && data.error) || res.statusText || 'Request failed');
    e.status = res.status;
    throw e;
  }
  return data;
}
export const post = (path, body) => api(path, { method: 'POST', body: body || {} });
export function toast(msg, kind = '', ms = 3500) {
  const d = document.createElement('div');
  d.className = 'toast ' + kind;
  d.textContent = msg;
  $('#toasts').append(d);
  setTimeout(() => d.remove(), ms);
}
// "Sam skipped to 1:02:15": one notice that updates while someone drags the slider, instead of a pile of them
let seekNote = null;
export function seekToast(who, secs) {
  const text = `${who} skipped to ${fmtClock(secs)}`;
  if (seekNote && seekNote.el.isConnected) {
    seekNote.el.textContent = text;
    clearTimeout(seekNote.timer);
  } else {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    $('#toasts').append(el);
    seekNote = { el };
  }
  seekNote.timer = setTimeout(() => {
    seekNote.el.remove();
    seekNote = null;
  }, 2200);
}
export function modal(html, onSubmit, opts = {}) {
  const dlg = document.createElement('dialog');
  if (opts.wide) dlg.className = 'wide';
  if (opts.sheet) dlg.classList.add('sheet'); // phones: a full-screen page instead of a box
  dlg.innerHTML = `<form method="dialog">${html}<div class="error" id="merr"></div>
      <div class="row end">${opts.required ? '' : `<button type="button" data-close>${opts.cancel || 'Cancel'}</button>`}${onSubmit ? `<button class="${opts.danger ? 'danger' : 'primary'}">${opts.submit || 'Save'}</button>` : ''}</div></form>`;
  document.body.append(dlg);
  if (opts.required)
    dlg.addEventListener('cancel', (e) => e.preventDefault()); // the welcome questions can't be dismissed with Esc
  else $('[data-close]', dlg).onclick = () => dlg.close();
  dlg.addEventListener('close', () => dlg.remove());
  let busy = false; // pressed again while it's still working (Send, say): ignored, so nothing goes out twice
  $('form', dlg).addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    const btn = $('button:not([data-close])', $$('.row.end', dlg).pop()); // the box's own Save / Send
    if (btn) btn.disabled = true;
    $('#merr', dlg).textContent = '';
    try {
      await onSubmit(Object.fromEntries(new FormData(e.target)));
      dlg.close();
    } catch (er) {
      $('#merr', dlg).textContent = er.message;
    } finally {
      busy = false;
      if (btn) btn.disabled = false; // back for another try after an error
    }
  });
  dlg.showModal();
}
/** An in-app yes/no box (instead of the browser's own pop-up, which can be blocked). Resolves true or false. */
export function ask({ title, body = '', html = '', ok = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'ask';
    dlg.innerHTML = `${html}<h3 class="mt-0">${esc(title)}</h3>${body ? `<p class="muted pre-line">${esc(body)}</p>` : ''}
        <div class="row end">${cancel === false ? '' : `<button type="button" data-no>${esc(cancel)}</button>`}<button type="button" class="${danger ? 'danger' : 'primary'}" data-yes>${esc(ok)}</button></div>`;
    document.body.append(dlg);
    let answer = false;
    if ($('[data-no]', dlg)) $('[data-no]', dlg).onclick = () => dlg.close();
    $('[data-yes]', dlg).onclick = () => {
      answer = true;
      dlg.close();
    };
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(answer);
    }); // Esc or Cancel = no
    dlg.showModal();
    // a dangerous question starts on Cancel, so a stray Enter or space press can't confirm it
    $(danger && $('[data-no]', dlg) ? '[data-no]' : '[data-yes]', dlg).focus();
  });
}
export const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
/** The picture shown when a movie has no poster (the server sends it too when a poster can't be fetched). */
export const NO_POSTER = '/icons/no-poster.svg';
export const posterHTML = (m) =>
  `<img class="poster" src="${esc(m.posterUrl || NO_POSTER)}" alt="${m.posterUrl ? '' : 'Movie poster unavailable'}" loading="lazy">`;
/** The small poster in lists. */
export const thumbHTML = (m) =>
  `<img class="thumb" src="${esc(m.posterUrl || NO_POSTER)}" alt="${m.posterUrl ? '' : 'Movie poster unavailable'}" loading="lazy">`;
export const starsHTML = (v) => {
  const r = Math.max(0, Math.min(5, Math.round(v || 0)));
  return `<span class="stars" role="img" aria-label="${r} out of 5 stars">${'★'.repeat(r)}<span class="off">${'★'.repeat(5 - r)}</span></span>`;
};
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// Brand: a VHS tape seen from its long edge (the spine), with a rental-store label.
export const MARK =
  '<svg class="mark" viewBox="0 0 100 22" aria-hidden="true">' +
  '<rect x="1" y="1" width="98" height="20" rx="3" fill="#14161f" stroke="#454c68" stroke-width="1.2"/>' +
  '<path d="M6 4v14M10 4v14M90 4v14M94 4v14" stroke="#2b3046" stroke-width="1.2"/>' +
  '<rect x="16" y="3.5" width="68" height="15" rx="1.5" fill="#f4ecd4"/><rect x="16" y="3.5" width="68" height="4.5" rx="1.5" fill="#d8322c"/>' +
  '<path d="M21 12.5h40M21 15.2h26" stroke="#14161f" stroke-width="1.3" opacity=".45"/></svg>';
const F = 'font-family="Helvetica Neue, Arial Black, Arial, sans-serif"';
export const CASSETTE =
  '<svg class="cassette" viewBox="0 0 420 96" role="img" aria-label="A VHS tape spine labelled VHS Time">' +
  '<defs><linearGradient id="vsh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2c3043"/><stop offset=".55" stop-color="#171a26"/><stop offset="1" stop-color="#0c0e15"/></linearGradient></defs>' +
  '<rect x="3" y="3" width="414" height="90" rx="9" fill="url(#vsh)" stroke="#4a5170" stroke-width="2"/>' +
  '<g stroke="#07080d" stroke-width="2.4" opacity=".75"><path d="M18 12v72M27 12v72M36 12v72M384 12v72M393 12v72M402 12v72"/></g>' +
  '<rect x="50" y="10" width="320" height="76" rx="3" fill="#f4ecd4"/>' +
  '<rect x="50" y="10" width="320" height="20" rx="3" fill="#d8322c"/><rect x="50" y="27" width="320" height="4" fill="#f5c518"/>' +
  '<text x="62" y="25" fill="#fff" font-size="11" font-weight="900" letter-spacing="3" ' +
  F +
  '>HI-FI STEREO</text>' +
  '<text x="358" y="25" text-anchor="end" fill="#fff" font-size="11" font-weight="900" letter-spacing="1" ' +
  F +
  '>T-120</text>' +
  '<text x="210" y="68" text-anchor="middle" fill="#14161f" font-size="33" font-weight="900" font-style="italic" letter-spacing="1" ' +
  F +
  '>VHS TIME</text>' +
  '<path d="M62 76h296" stroke="#14161f" stroke-width="1.2" opacity=".25"/>' +
  '<rect x="3" y="3" width="414" height="14" rx="8" fill="#fff" opacity=".05"/></svg>';
const GENRE_PATH = {
  action: 'M13 2 4 14h7l-1 8 9-12h-7z',
  adventure: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM15.5 8.5l-2 5-5 2 2-5z',
  animation: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  comedy: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 14c1 2.4 7 2.4 8 0M9 9.5h.01M15 9.5h.01',
  crime: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  documentary: 'M3 7h13v10H3zM16 11l5-3v8l-5-3',
  drama: 'M5 4h14v7a7 7 0 0 1-14 0zM9 9h.01M15 9h.01M9 15c1.5-1.6 4.5-1.6 6 0',
  family: 'M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6',
  fantasy: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',
  history: 'M3 9l9-5 9 5M5 9v9M10 9v9M14 9v9M19 9v9M3 20h18',
  horror: 'M6 21V11a6 6 0 0 1 12 0v10l-3-2-3 2-3-2zM10 11h.01M14 11h.01',
  music: 'M9 18V5l11-2v13M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM17 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  mystery: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l6 6',
  romance: 'M12 21s-8-5-8-11a4.5 4.5 0 0 1 8-2.5A4.5 4.5 0 0 1 20 10c0 6-8 11-8 11z',
  'science fiction': 'M12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM20.5 9c1.5 2.5-2.5 6.5-9 8.5S2.5 18.5 3.5 15',
  thriller: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  war: 'M5 21V3M5 4h13l-2.5 4.5L18 13H5',
  western: 'M12 2l2.2 6.2H21l-5.3 4 2 6.8L12 15l-5.7 4 2-6.8L3 8.2h6.8z',
  _: 'M3 6h18v13H3zM3 10h18M7 6l2.5 4M12 6l2.5 4M17 6l2.5 4',
};
export const genreIcon = (g) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${GENRE_PATH[g.toLowerCase()] || GENRE_PATH._}"/></svg>`;
/** A subtitle track's language and label: { lang: 'de', label: 'Deutsch' }, or English "Subtitles" when unknown. */
export function subsTrack(lang) {
  if (!lang) return { lang: 'en', label: 'Subtitles' };
  let label = '';
  try {
    const name = new Intl.DisplayNames([lang], { type: 'language' }).of(lang); // the language's own name
    label = name ? name.charAt(0).toUpperCase() + name.slice(1) : '';
  } catch {
    /* an unknown code */
  }
  return { lang, label: label || `Subtitles (${lang})` };
}
/** How often there's a new movie, for sentences: "week", "two weeks", "10 days" (CLUB_INTERVAL_DAYS). */
export const everyPhrase = (days) => {
  const d = Number(days) || 14;
  return d === 14 ? 'two weeks' : d === 7 ? 'week' : d === 1 ? 'day' : `${d} days`;
};
export const wordmarkHTML = (name) => {
  const i = String(name).indexOf(' ');
  return i < 0 ? `<b>${esc(name)}</b>` : `<b>${esc(name.slice(0, i))}</b> <span>${esc(name.slice(i + 1))}</span>`;
};

// Browser storage can be switched off (private browsing, strict privacy settings), so these never throw:
// reading gives null and writing is skipped.
const safeStorage = (area) => ({
  get(key) {
    try {
      return window[area].getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      window[area].setItem(key, String(value));
    } catch {
      /* storage is off */
    }
  },
  remove(key) {
    try {
      window[area].removeItem(key);
    } catch {
      /* storage is off */
    }
  },
});
export const localStore = safeStorage('localStorage'); // kept on this device
export const sessionStore = safeStorage('sessionStorage'); // until the tab is closed
/** Saved keys were named "mc-..." before version 1.2; this renames them to "vhs-..." once. */
export function renameOldKeys() {
  for (const area of ['localStorage', 'sessionStorage']) {
    try {
      for (const k of Object.keys(window[area])) {
        if (!k.startsWith('mc-')) continue;
        window[area].setItem('vhs-' + k.slice(3), window[area].getItem(k));
        window[area].removeItem(k);
      }
    } catch {
      /* storage is off */
    }
  }
}
