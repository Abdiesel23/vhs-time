// Start-up and sign-in.
import { state } from './state.js';
import { $, $$, CASSETTE, MARK, api, esc, everyPhrase, sessionStore, view, wordmarkHTML } from './helpers.js';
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
  // sign-in over plain http (OIDC_ISSUER): everyone sees it, signed in or not, on every page
  $('#insecureBanner').classList.toggle('hidden', !state.cfg.insecureSignIn);
  document.title = state.cfg.clubName;
  $('#brand').innerHTML = wordmarkHTML(state.cfg.clubName);
  $('#markslot').innerHTML = MARK;
  const who = await whoAmI();
  if (who.signedOut) return needLogin();
  if (who.down) return cantReach();
  state.me = who.me;
  await start();
}

/**
 * Who's signed in: { me }, { signedOut } or { down }. Only a clear "not signed in" counts as signed out: 401 or 403 from
 * the app, or a front-door proxy (Authentik forward auth) redirecting to its sign-in page, which a background request
 * can't follow and so fails like a dead connection: asking again without following redirects tells the two apart. An
 * error page, or nothing answering at all, means the app is restarting or down: signing in again wouldn't help.
 * (The server checks the sign-in on every request either way; this only decides which screen to show.)
 */
async function whoAmI() {
  try {
    return { me: await api('/api/me') };
  } catch (e) {
    if (e.status === 401 || e.status === 403) return { signedOut: true };
    if (e.status) return { down: true };
  }
  try {
    const r = await fetch('/api/me', { redirect: 'manual', credentials: 'same-origin' });
    if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400)) return { signedOut: true };
    if (r.status === 401 || r.status === 403) return { signedOut: true };
    if (r.ok) return { me: await r.json() };
  } catch {
    /* nothing answers */
  }
  return { down: true };
}

/** The app can't be reached (restarting after an update, say): say so, and keep trying by itself. */
let retryTimer = null;
function cantReach() {
  $('#top').classList.add('hidden');
  view.innerHTML = `
      <div class="auth">
        ${CASSETTE}
        <div class="card member" role="status">
          <p class="mt-0"><b>Can't reach the club right now.</b> It may be restarting. This page tries again by itself.</p>
          <button type="button" class="btn primary big-link" id="retryNow">Try again</button>
        </div>
      </div>`;
  $('#retryNow').onclick = () => location.reload();
  clearTimeout(retryTimer);
  retryTimer = setTimeout(async function again() {
    const who = await whoAmI();
    if (who.down) retryTimer = setTimeout(again, 5000);
    else location.reload(); // back: start over properly (signed in, or off to sign in)
  }, 5000);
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
  } catch (e) {
    if (e.status === 401 || e.status === 403) return needLogin();
    return cantReach();
  }
  sessionStore.remove('vhs-signed-out');
  sessionStore.remove('vhs-left');
  history.replaceState(null, '', location.pathname + location.hash);
  $('#top').classList.remove('hidden');
  $('#meName').textContent = state.me.username;
  $('#meBtnName').textContent = state.me.username; // phones: the name opens the account menu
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
        <p class="muted lead">A movie every ${esc(everyPhrase(state.cfg.intervalDays))}, picked in turn.<br>Watch together or solo.</p>
        <div class="card member">
          ${msg}
          <a class="btn primary big-link" id="ssoBtn" href="/auth/login">Click to continue</a>
          <p class="muted small mt-4 mb-0 center">You'll be passed through ${name}. If you're already signed in there, it's instant.</p>
        </div>
      </div>`;
}
