// Starts the page: wires up the global events, registers the service worker, and boots.
import { state } from './state.js';
import { actions } from './actions.js';
import { saveInlineReview } from './reviews.js';
import { renderAdminSettings, saveAdminSettings } from './admin-settings.js';
import { boot } from './boot.js';
import { $, api, localStore, renameOldKeys, toast } from './helpers.js';
import { runSearch, showSavedReview, snForm, tickDeadline } from './home.js';
import { updateInstallUI } from './install.js';
import { installFirst } from './my-settings.js';
import { flushPos } from './party.js';
import { setQuality } from './quality.js';
import { refresh } from './realtime.js';
import { navigate } from './router.js';
import { reviewsCache } from './state.js';
import { applyLayout, onFsChange } from './watch-layout.js';

renameOldKeys();
if (localStore.get('vhs-watch-mode') === 'solo') state.watchMode = 'solo';
window.addEventListener('hashchange', navigate);
setInterval(tickDeadline, 20_000);
document.addEventListener('click', (e) => {
  const menu = $('#qMenu'),
    btn = $('#qBtn');
  if (!menu || !btn) return;
  const opt = e.target.closest('#qMenu [data-q]');
  if (opt) {
    setQuality(opt.dataset.q);
    menu.classList.add('hidden');
    btn.setAttribute('aria-expanded', 'false');
    return;
  }
  if (e.target.closest('#qBtn')) {
    const open = menu.classList.toggle('hidden') === false;
    btn.setAttribute('aria-expanded', String(open));
    return;
  }
  if (!e.target.closest('#qMenu')) {
    menu.classList.add('hidden');
    btn.setAttribute('aria-expanded', 'false');
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const menu = $('#qMenu');
    if (menu && !menu.classList.contains('hidden')) {
      menu.classList.add('hidden');
      $('#qBtn').setAttribute('aria-expanded', 'false');
    }
  }
});
document.addEventListener('fullscreenchange', onFsChange);
document.addEventListener('webkitfullscreenchange', onFsChange);
window.addEventListener('resize', () => applyLayout());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushPos();
});
window.addEventListener('pagehide', flushPos);
document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'secondNightForm') return;
  e.preventDefault();
  const v = $('#sn2').value;
  if (!v) return;
  try {
    await api('/api/week/second-night', { method: 'PUT', body: { at: new Date(v).toISOString() } }); // the browser reads it as local time
    snForm.open = false;
    toast('Second watch night saved', 'ok');
    await refresh();
  } catch (er) {
    toast(er.message, 'err');
  }
});
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || !actions[el.dataset.act]) return;
  try {
    await actions[el.dataset.act](el, e);
  } catch (er) {
    toast(er.message, 'err');
  }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'rvBody') state.draft.body = e.target.value;
  else if (e.target.id === 'pickQ') {
    state.ps.q = e.target.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => runSearch(true), 400);
  }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'sn2') snForm.value = e.target.value;
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'attachFile') state.attachChoice = e.target.value;
  if (e.target.id === 'handTo') state.handToChoice = e.target.value;
  if (e.target.id === 'miSource') actions.testMovieInfo();
});
document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (f.id === 'backupScheduleForm') {
    e.preventDefault();
    await actions.saveBackupSchedule(f);
  } else if (f.id === 'adminSettingsForm') {
    e.preventDefault();
    try {
      await saveAdminSettings();
      await renderAdminSettings();
      toast('Settings saved', 'ok');
    } catch (er) {
      $('#settingsErr').textContent = er.message;
    }
  } else if (f.classList.contains('rv-inline')) {
    e.preventDefault();
    await saveInlineReview(f);
  } else if (f.id === 'reviewForm') {
    e.preventDefault();
    if (!state.draft.rating) return toast('Pick a star rating first', 'err');
    const { movieId, rating, body } = state.draft;
    try {
      await api(`/api/movies/${movieId}/review`, { method: 'PUT', body: { rating, body } });
      delete reviewsCache[movieId];
      toast('Review saved', 'ok');
      showSavedReview(movieId, { rating, body: String(body || '').trim() }, '#rvEdit'); // read only, until Edit
      await refresh();
    } catch (er) {
      toast(er.message, 'err');
    }
  } else if (f.id === 'searchForm') {
    e.preventDefault();
    clearTimeout(state.searchTimer);
    runSearch(true);
  } else if (f.id === 'attachForm') {
    e.preventDefault();
    const file = $('#attachFile').value;
    if (!file) return toast('Choose a video file first', 'err');
    try {
      await api('/api/movies/' + state.S.week.movie.id, { method: 'PUT', body: { file } });
      state.attachChoice = '';
      toast('File attached. Checking it now...', 'ok');
      await refresh();
    } catch (er) {
      toast(er.message, 'err');
    }
  }
});
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.installPrompt = e;
  updateInstallUI();
  if (installFirst.redraw) installFirst.redraw();
});
window.addEventListener('appinstalled', () => {
  state.installPrompt = null;
  updateInstallUI();
});
if ('serviceWorker' in navigator) {
  // a tapped notification: go to its page, but only ever a page of this site (the exact site, not one whose address
  // merely starts the same way, like this site's name followed by .evil.net); anything else is ignored
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'open' || typeof e.data.url !== 'string') return;
    let to;
    try {
      to = new URL(e.data.url);
    } catch {
      return; // not an address
    }
    if (to.origin === location.origin) location.href = to.href;
  });
}
if ('serviceWorker' in navigator && !window.__demo && /^https?:$/.test(location.protocol)) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
boot();
