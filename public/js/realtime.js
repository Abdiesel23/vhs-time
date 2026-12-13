// The live connection to the server (Socket.IO): state changes, presence, chat and sync events.
import { state } from './state.js';
import { loadState, needLogin } from './boot.js';
import { $, seekToast, toast } from './helpers.js';
import { renderHome, tickDeadline } from './home.js';
import { renderMembers } from './members.js';
import { addChat, applyRemote, enterRoom, showReaction, updateNote } from './party.js';
import { renderRoute } from './router.js';

export function connectSocket() {
  if (state.socket) return;
  state.socket = io();
  let t;
  state.socket.on('state:changed', () => {
    clearTimeout(t);
    t = setTimeout(refresh, 150);
  });
  state.socket.on('presence', (ids) => {
    if (!state.S) return;
    const on = new Set(ids);
    state.S.members.forEach((m) => {
      m.online = on.has(m.id);
    });
    if (state.route === 'members') renderMembers();
    if (state.route === 'home') {
      renderHome();
      tickDeadline();
    }
  });
  let connectedBefore = false;
  state.socket.on('connect', () => {
    if (state.party) {
      state.party.inRoom = false;
      enterRoom(state.party);
    }
    // Back after a drop (a restart after an update, a phone switching networks): whatever changed meanwhile (a round
    // that ended, a turn that timed out) was announced while this page wasn't listening, so catch up once. Not on the
    // first connection: the page has only just loaded everything.
    if (connectedBefore) refresh();
    connectedBefore = true;
  }); // the server forgot us: rejoin in the current mode
  state.socket.on('disconnect', () => {
    if (state.party) state.party.inRoom = false; // out of the room until it's rejoined (see connect)
  });
  state.socket.on('connect_error', (e) => {
    if (e && e.message === 'unauthorized') needLogin();
  });
  state.socket.on('party:state', (st) => {
    if (!state.party || !state.party.sync) return;
    applyRemote(st);
    if (st.action === 'play' || st.action === 'pause')
      toast(`${st.by} ${st.action === 'play' ? 'pressed play' : 'paused'}`, '', 1800);
    else if (st.action === 'seek' && Number.isFinite(st.position)) seekToast(st.by, st.position);
  });
  state.socket.on('party:sync', (st) => applyRemote(st, 2.5));
  state.socket.on('party:members', (list) => {
    if (state.party) {
      state.party.members = list;
      updateNote();
    }
  });
  state.socket.on('chat:message', addChat);
  state.socket.on('party:reaction', showReaction);
}
export async function refresh() {
  try {
    await loadState();
  } catch (e) {
    if (e.status === 401) needLogin();
    return;
  }
  renderRoute(true);
}
/** The movie database credit under every page (TMDB asks for this wording). */
export function drawCredit() {
  const f = $('#foot');
  if (!f || !state.S) return;
  const name = state.S.search && state.S.search.name;
  f.textContent =
    name === 'OMDb'
      ? 'Movie data from OMDb (omdbapi.com).'
      : name === 'TMDB' || name === 'Radarr'
        ? `Movie data and images from TMDB${name === 'Radarr' ? ', through Radarr' : ''}. This product uses the TMDB API but is not endorsed or certified by TMDB.`
        : '';
}
