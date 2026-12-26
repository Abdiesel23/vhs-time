// Hash routes (#/, #/watch, #/library, ...) and drawing the page for the current one.
import { state } from './state.js';
import { renderAdminSettings } from './admin-settings.js';
import { $, $$ } from './helpers.js';
import { actions } from './actions.js';
import { renderHome, tickDeadline } from './home.js';
import { renderLibrary } from './library.js';
import { renderMembers } from './members.js';
import { renderClub } from './club.js';
import { renderReviews } from './reviews.js';
import { teardownParty } from './party.js';
import { renderStreams, stopStreams } from './streams.js';
import { renderWatch } from './watch.js';

const ADMIN_ROUTES = ['streams', 'members', 'settings'];
/** Phones: the Admin tab's menu (Streams, Members, Settings). Opens or closes it; focus goes to its first page. */
export function adminMenu(open, focus) {
  const menu = $('#adminMenu'),
    tab = $('#adminTab');
  if (!menu || !tab) return;
  menu.classList.toggle('hidden', !open);
  tab.setAttribute('aria-expanded', String(!!open));
  if (open && focus) menu.querySelector('a').focus();
  if (!open && focus) tab.focus();
}
export const adminMenuOpen = () => !!$('#adminMenu') && !$('#adminMenu').classList.contains('hidden');

export function navigate() {
  if (!state.me || !state.S) return;
  const [wanted, arg] = (location.hash.replace(/^#\//, '') || 'home').split('/');
  if (wanted === 'me') {
    // a link to My settings (the one in emails): open it over the current round
    history.replaceState(null, '', '#/');
    setTimeout(() => actions.mySettings());
    return navigate();
  }
  if (wanted === 'history') {
    // History became Reviews (1.13): old links and bookmarks still land there
    history.replaceState(null, '', '#/reviews');
    return navigate();
  }
  let next = ['home', 'watch', 'reviews', 'library', 'streams', 'members', 'settings', 'club'].includes(wanted)
    ? wanted
    : 'home';
  if (ADMIN_ROUTES.includes(next) && !state.me.isAdmin) next = 'home';
  if (state.route === 'streams' && next !== 'streams') stopStreams();
  state.watchWeek = next === 'watch' && Number(arg) > 0 ? Number(arg) : null;
  state.clubMember = next === 'club' && Number(arg) > 0 ? Number(arg) : null; // #/club/<id>: one member's reviews
  if (state.route === 'watch' && next !== 'watch') teardownParty();
  // opening Settings: fresh from the server, so a change made meanwhile (by another admin, on another device, or a
  // restored backup) is shown, and saving can't put older values back over it
  if (next === 'settings' && state.route !== 'settings') state.adminSettings = null;
  state.route = next;
  $$('#nav a, #adminMenu a').forEach((a) => a.classList.toggle('on', a.dataset.route === state.route));
  const adminTab = $('#adminTab');
  if (adminTab) adminTab.classList.toggle('on', ADMIN_ROUTES.includes(state.route));
  adminMenu(false);
  renderRoute(false);
}
export function renderRoute(fromState) {
  if (state.route === 'home') {
    renderHome();
    tickDeadline();
  } else if (state.route === 'watch') renderWatch();
  else if (state.route === 'members') renderMembers();
  else if (!fromState && state.route === 'streams') renderStreams();
  // Settings is only drawn when it's opened (and by its own buttons), never by a background refresh: redrawing it from
  // the saved settings would wipe whatever the admin is typing. Nothing on it depends on the club's live state.
  else if (!fromState && state.route === 'settings') renderAdminSettings();
  else if (!fromState && state.route === 'reviews') renderReviews();
  else if (!fromState && state.route === 'club') renderClub();
  else if (!fromState && state.route === 'library') renderLibrary();
}
