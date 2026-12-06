// Start-up and sign-in.
import { state } from './state.js';
import { $, $$, CASSETTE, MARK, api, esc, sessionStore, view, wordmarkHTML } from './helpers.js';
import { welcome } from './my-settings.js';
import { checkPush, maybeOfferPush } from './notifications.js';
import { connectSocket, drawCredit } from './realtime.js';
import { navigate } from './router.js';

export async function boot() {
  try {
    state.cfg = await api('/api/config');
  } catch {
    /* keep default */
  }
  document.title = state.cfg.clubName;
  $('#brand').innerHTML = wordmarkHTML(state.cfg.clubName);
  $('#markslot').innerHTML = MARK;
  try {
    state.me = await api('/api/me');
  } catch {
    return needLogin();
  }
  await start();
}
// Not signed in: go straight to the sign-in provider (instant when already signed in there). The sign-in page shows
// instead right after signing out, and when sign-in worked but the cookie didn't stick (avoids a redirect loop).
export function needLogin() {
  let signedOut = false;
  signedOut = sessionStore.get('vhs-signed-out') === '1';
  if (sessionStore.get('vhs-left') === '1') return renderAuth('left');
  if (signedOut) return renderAuth('signedout');
  if (/[?&]signed_in=1/.test(location.search)) return renderAuth('loop');
  location.replace('/auth/login');
}
async function start() {
  try {
    await loadState();
  } catch {
    return needLogin();
  }
  sessionStore.remove('vhs-signed-out');
  sessionStore.remove('vhs-left');
  history.replaceState(null, '', location.pathname + location.hash);
  $('#top').classList.remove('hidden');
  $('#meName').textContent = state.me.username;
  $$('.admin-only').forEach((el) => el.classList.toggle('hidden', !state.me.isAdmin));
  connectSocket();
  await checkPush();
  navigate();
  if (!state.me.onboarded) welcome();
  else maybeOfferPush();
}
export async function loadState() {
  state.S = await api('/api/state');
  state.me = state.S.me;
  drawCredit();
}
function renderAuth(note) {
  $('#top').classList.add('hidden');
  const name = esc(state.cfg.authName || 'Authentik');
  const msg =
    note === 'left'
      ? `<p class="muted mt-0">You've left the club. Thanks for watching with us. You can sign in again any time to rejoin.</p>`
      : note === 'signedout'
        ? `<p class="muted mt-0">You're signed out.</p>`
        : note === 'loop'
          ? `<p class="error mt-0">You signed in, but this site couldn't keep you signed in. Ask the admin to check that PUBLIC_URL matches the address in your browser's address bar, and that cookies are allowed.</p>`
          : '';
  view.innerHTML = `
      <div class="auth">
        ${CASSETTE}
        <p class="muted lead">A movie every two weeks, picked in turn.<br>Watch together or solo.</p>
        <div class="card member">
          ${msg}
          <a class="btn primary big-link" id="ssoBtn" href="/auth/login">Click to continue</a>
          <p class="muted small mt-4 mb-0 center">You'll be passed through ${name}. If you're already signed in there, it's instant.</p>
        </div>
      </div>`;
}
