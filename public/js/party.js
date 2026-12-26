// Watching together: keeping players in sync, chat, reactions, and where you stopped.
import { state } from './state.js';
import { $, $$, localStore, toast } from './helpers.js';
import { destroyHls, playingFrom } from './quality.js';
import { applyLayout } from './watch-layout.js';

export function setupParty(m, weekId) {
  const vid = $('#vid');
  const p = {
    movieId: m.id,
    weekId,
    vid,
    sync: state.watchMode === 'group',
    joined: false,
    inRoom: false,
    remoteGuard: 0,
    remoteSeekTarget: null,
    expect: { play: false, pause: false },
    seekTimer: null,
    lastSaved: 0,
    members: [],
    ready: Promise.resolve(),
    modeSeq: 0,
  };
  state.party = p;
  const posKey = 'vhs-pos-' + m.id;
  const alive = () => state.party === p;
  p.lastSent = 0;
  // where you stopped last time, on any device (falls back to this browser's copy if the server can't be reached)
  p.resumeAt = fetch(`/api/movies/${m.id}/position`, { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((d) => Number(d.seconds) || 0)
    .catch(() => Number(localStore.get(posKey)) || 0);
  const ctl = (action) => {
    if (alive() && p.sync && p.joined) state.socket.emit('party:control', { action, time: vid.currentTime });
  };

  // A play/pause we caused ourselves (to follow the group) is never sent back, however long the browser took to do it:
  // on a slow connection play() can finish seconds later, and echoing it would drag everyone back to an old position.
  vid.addEventListener('play', () => {
    if (!alive()) return;
    if (p.expect.play) {
      p.expect.play = false;
      return;
    }
    if (Date.now() >= p.remoteGuard) ctl('play');
  });
  vid.addEventListener('pause', () => {
    if (!alive()) return;
    if (p.expect.pause) {
      p.expect.pause = false;
      return;
    }
    if (Date.now() >= p.remoteGuard) ctl('pause');
  });
  vid.addEventListener('seeked', () => {
    if (!alive()) return;
    if (p.remoteSeekTarget !== null && Math.abs(vid.currentTime - p.remoteSeekTarget) < 1.5) {
      p.remoteSeekTarget = null;
      return;
    }
    if (Date.now() < p.remoteGuard) {
      p.remoteSeekTarget = null;
      return;
    } // a jump we caused while catching up to the room is not the user seeking
    clearTimeout(p.seekTimer);
    p.seekTimer = setTimeout(() => ctl('seek'), 150);
  });
  vid.addEventListener('timeupdate', () => {
    if (Math.abs(vid.currentTime - p.lastSaved) > 5) {
      p.lastSaved = vid.currentTime;
      localStore.set(posKey, Math.floor(vid.currentTime));
    }
    if (!vid.paused && Math.abs(vid.currentTime - p.lastSent) >= 15) {
      p.lastSent = vid.currentTime;
      sendPos(m.id, vid.currentTime);
    }
  });
  vid.addEventListener('pause', () => {
    if (alive() && vid.currentTime > 5 && !vid.ended) {
      p.lastSent = vid.currentTime;
      sendPos(m.id, vid.currentTime);
    }
  });
  vid.addEventListener('ended', () => {
    localStore.remove(posKey);
    sendPos(m.id, 0);
  });
  vid.addEventListener('error', () => {
    if (p.src && p.src.kind !== 'club') return; // storage or the direct address had a hiccup: the player moves on (quality.js)
    const n = $('#partyNote');
    if (n) n.textContent = "Your browser couldn't play this file. MP4 (H.264/AAC) or WebM works best.";
  });
  // tapping only starts this player where the group is; it doesn't send 'play' to everyone
  $('#tap').addEventListener('click', () => {
    $('#tap').classList.add('hidden');
    p.expect.play = true;
    vid.play().catch(() => {
      p.expect.play = false;
    });
  });
  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const i = $('#chatInput');
    const t = i.value.trim();
    if (!t) return;
    // Not connected, or not back in the room yet after reconnecting: the server would drop it (and the connection
    // would only send it once it's back, before rejoining). Keep it in the box instead of losing it.
    if (!state.socket.connected || !p.inRoom) {
      toast("Reconnecting... your message wasn't sent yet. Press Enter again in a moment.", 'err', 4000);
      return;
    }
    state.socket.emit('chat:send', t);
    i.value = '';
  });
  enterRoom(p);
  if (!p.sync) resumeSolo(p);
}
export const fmtClock = (sec) => {
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600),
    mm = Math.floor((sec % 3600) / 60),
    ss = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
};
/** Save where you are, so another device can pick up from here. */
export function sendPos(movieId, sec, beacon) {
  const url = `/api/movies/${movieId}/position`;
  const p = state.party;
  const from = p && p.movieId === movieId ? playingFrom(p) : null; // playing from video storage: for the Streams page
  const body = JSON.stringify({ seconds: Math.max(0, Math.floor(sec)), ...(from || {}) });
  if (beacon && navigator.sendBeacon) {
    try {
      if (navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))) return;
    } catch {
      /* fall through */
    }
  }
  fetch(url, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {});
}
export const flushPos = () => {
  const p = state.party;
  if (p && p.vid && p.vid.currentTime > 5 && !p.vid.ended) sendPos(p.movieId, p.vid.currentTime, true);
};
/** Watching solo: start where you stopped last time, on whichever device that was. */
function resumeSolo(p) {
  p.resumeAt.then((saved) => {
    if (state.party !== p || p.sync || saved <= 5) return;
    const go = () => {
      if (state.party !== p || p.sync || p.vid.currentTime > 5) return; // they already started somewhere else
      p.vid.currentTime = saved;
      toast(`Picking up where you left off (${fmtClock(saved)})`, 'ok', 3500);
    };
    if (p.vid.readyState >= 1) go();
    else p.vid.addEventListener('loadedmetadata', go, { once: true });
  });
}
/** Join the watch page's room: chat and who's here always; playback sync only in group mode. */
export function enterRoom(p) {
  if (state.party !== p) return;
  clearTimeout(p.seekTimer);
  p.joined = false;
  const seq = ++p.modeSeq;
  const t0 = performance.now();
  state.socket.emit('party:join', { solo: !p.sync, weekId: p.weekId }, (res) => {
    if (state.party !== p || seq !== p.modeSeq) return; // the user switched again meanwhile; a newer reply will follow
    const note = $('#partyNote');
    if (!res || res.error) {
      if (note) note.textContent = (res && res.error) || 'Could not join the room';
      return;
    }
    p.inRoom = true;
    p.members = res.members;
    renderChat(res.chat);
    if (p.sync) catchUp(p, res, t0);
    else updateNote();
  });
}
/** Switch modes without leaving the room, so chat keeps going. */
function switchSync(p) {
  if (!p.inRoom) return enterRoom(p);
  clearTimeout(p.seekTimer); // a half-finished seek must never reach the room
  p.joined = false; // nothing the user does is sent until the switch is confirmed
  const seq = ++p.modeSeq;
  const t0 = performance.now();
  state.socket.emit('party:mode', { sync: p.sync }, (res) => {
    if (state.party !== p || seq !== p.modeSeq) return;
    if (!res || res.error) {
      p.inRoom = false;
      enterRoom(p);
      return;
    }
    p.members = res.members;
    if (p.sync) catchUp(p, res, t0);
    else updateNote();
  });
}
/** Just joined the group: follow it, or lead it if nobody else is watching together. Sends nothing while catching up. */
function catchUp(p, res, t0) {
  const others = res.members.filter((x) => x.id !== state.me.id && !x.solo).length;
  if (!others) {
    // alone in the group: carry on from wherever this person is (or stopped last time, on any device), and the room follows
    p.joined = true;
    const go = async () => {
      const saved = await p.resumeAt;
      if (state.party !== p || !p.sync) return;
      if (saved > 5 && p.vid.currentTime < 5) p.vid.currentTime = saved;
      ctlNow(p, p.vid.paused ? 'pause' : 'play');
    };
    if (p.vid.readyState >= 1) go();
    else p.vid.addEventListener('loadedmetadata', go, { once: true });
  } else if (res.state) {
    // others are watching: jump to where the group is right now (allowing for the network delay) and follow
    const lag = (performance.now() - t0) / 2000;
    p.remoteGuard = Date.now() + 2000;
    applyRemote({ ...res.state, position: res.state.position + (res.state.playing ? lag : 0) });
    p.remoteGuard = Math.max(p.remoteGuard, Date.now() + 2000);
    p.joined = true;
  } else p.joined = true;
  updateNote();
}
function ctlNow(p, action) {
  if (state.party === p && p.sync && p.joined) state.socket.emit('party:control', { action, time: p.vid.currentTime });
}
export function applyRemote(st, threshold = 1.5) {
  const p = state.party;
  if (!p || !p.sync || !st) return;
  const vid = p.vid;
  p.remoteGuard = Date.now() + 800;
  if (Math.abs(vid.currentTime - st.position) > threshold) {
    p.remoteSeekTarget = st.position;
    vid.currentTime = st.position;
  }
  if (st.playing && vid.paused) {
    p.expect.play = true;
    vid
      .play()
      .then(() => {
        const t = $('#tap');
        if (t) t.classList.add('hidden');
      })
      .catch(() => {
        p.expect.play = false;
        const t = $('#tap');
        if (t) t.classList.remove('hidden');
      }); // autoplay blocked: ask for a tap
  } else if (!st.playing && !vid.paused) {
    p.expect.pause = true;
    vid.pause();
  }
}
export function updateNote() {
  const n = $('#partyNote');
  if (!n || !state.party) return;
  $$('.seg button').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.mode === (state.party.sync ? 'group' : 'solo'))),
  );
  const room = $('.watch');
  if (room) room.classList.toggle('solo', !state.party.sync);
  applyLayout();
  const group = state.party.members.filter((x) => x.id !== state.me.id && !x.solo).map((x) => x.username);
  n.textContent = !state.party.sync
    ? 'Watching solo. Your player is your own and nobody else sees what you do.'
    : group.length
      ? `Watching with the group: ${group.join(', ')}.`
      : 'Watching with the group. Nobody else is watching together yet; anyone who joins will sync up with you.';
}
/** Switch between the synced group room and a private player, on the watch page or before arriving. */
export function setMode(mode) {
  state.watchMode = mode === 'solo' ? 'solo' : 'group';
  localStore.set('vhs-watch-mode', state.watchMode);
  const p = state.party;
  if (!p) return; // not on the watch page yet: the choice applies when it opens
  const group = state.watchMode === 'group';
  if (group === p.sync) return;
  p.sync = group;
  p.expect.play = p.expect.pause = false;
  switchSync(p); // group: catch up to everyone without sending anything; solo: stop following, nothing is sent
  updateNote();
}
function renderChat(list) {
  const box = $('#msgs');
  if (!box) return;
  box.innerHTML = '';
  list.forEach((m) => addChat(m, true));
  box.scrollTop = box.scrollHeight;
}
export function addChat(msg, bulk) {
  const box = $('#msgs');
  if (!state.party || !box) return;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const d = document.createElement('div');
  d.className = 'msg' + (msg.kind === 'system' ? ' system' : '');
  if (msg.kind === 'system') {
    d.textContent = msg.body;
  } else {
    const b = document.createElement('b');
    b.textContent = (msg.username || 'Former member') + ': ';
    d.append(b, document.createTextNode(msg.body));
  }
  box.append(d);
  if (!bulk && nearBottom) box.scrollTop = box.scrollHeight;
}
export function showReaction({ emoji, username }) {
  const f = $('#floaters');
  if (!f) return;
  const d = document.createElement('div');
  d.className = 'floater';
  d.style.left = 8 + Math.random() * 78 + '%';
  d.textContent = emoji;
  const s = document.createElement('small');
  s.textContent = username;
  d.append(s);
  f.append(d);
  setTimeout(() => d.remove(), 3100);
}
export function teardownParty() {
  if (!state.party) return;
  flushPos();
  const p = state.party;
  state.party = null; // handlers check this, so leaving never sends a stray "pause" to the room
  destroyHls(p);
  clearTimeout(p.seekTimer);
  try {
    state.socket.emit('party:leave');
  } catch {
    /* disconnected: the server already dropped us */
  }
}
