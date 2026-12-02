(() => {
  'use strict';

  // ───────────── tiny helpers ─────────────
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const view = $('#view');
  const REACTIONS = ['😂', '😮', '😢', '👏', '❤️', '🔥', '😱', '🍿'];

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    if (!res.ok) {
      const e = new Error((data && data.error) || res.statusText || 'Request failed');
      e.status = res.status;
      throw e;
    }
    return data;
  }
  const post = (path, body) => api(path, { method: 'POST', body: body || {} });

  function toast(msg, kind = '', ms = 3500) {
    const d = document.createElement('div');
    d.className = 'toast ' + kind;
    d.textContent = msg;
    $('#toasts').append(d);
    setTimeout(() => d.remove(), ms);
  }

  // "Sam skipped to 1:02:15": one notice that updates while someone drags the slider, instead of a pile of them
  let seekNote = null;
  function seekToast(who, secs) {
    const text = `${who} skipped to ${fmtClock(secs)}`;
    if (seekNote && seekNote.el.isConnected) { seekNote.el.textContent = text; clearTimeout(seekNote.timer); }
    else { const el = document.createElement('div'); el.className = 'toast'; el.textContent = text; $('#toasts').append(el); seekNote = { el }; }
    seekNote.timer = setTimeout(() => { seekNote.el.remove(); seekNote = null; }, 2200);
  }

  function modal(html, onSubmit, opts = {}) {
    const dlg = document.createElement('dialog');
    if (opts.wide) dlg.className = 'wide';
    dlg.innerHTML = `<form method="dialog">${html}<div class="error" id="merr"></div>
      <div class="row" style="justify-content:flex-end">${opts.required ? '' : `<button type="button" data-close>${opts.cancel || 'Cancel'}</button>`}${onSubmit ? `<button class="primary">${opts.submit || 'Save'}</button>` : ''}</div></form>`;
    document.body.append(dlg);
    if (opts.required) dlg.addEventListener('cancel', (e) => e.preventDefault()); // the welcome questions can't be dismissed with Esc
    else $('[data-close]', dlg).onclick = () => dlg.close();
    dlg.addEventListener('close', () => dlg.remove());
    $('form', dlg).addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await onSubmit(Object.fromEntries(new FormData(e.target))); dlg.close(); }
      catch (er) { $('#merr', dlg).textContent = er.message; }
    });
    dlg.showModal();
  }

  /** An in-app yes/no box (instead of the browser's own pop-up, which can be blocked). Resolves true or false. */
  function ask({ title, body = '', html = '', ok = 'OK', cancel = 'Cancel', danger = false }) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog');
      dlg.className = 'ask';
      dlg.innerHTML = `${html}<h3 style="margin-top:0">${esc(title)}</h3>${body ? `<p class="muted" style="white-space:pre-line">${esc(body)}</p>` : ''}
        <div class="row" style="justify-content:flex-end">${cancel === false ? '' : `<button type="button" data-no>${esc(cancel)}</button>`}<button type="button" class="${danger ? 'danger' : 'primary'}" data-yes>${esc(ok)}</button></div>`;
      document.body.append(dlg);
      let answer = false;
      if ($('[data-no]', dlg)) $('[data-no]', dlg).onclick = () => dlg.close();
      $('[data-yes]', dlg).onclick = () => { answer = true; dlg.close(); };
      dlg.addEventListener('close', () => { dlg.remove(); resolve(answer); }); // Esc or Cancel = no
      dlg.showModal();
      $('[data-yes]', dlg).focus();
    });
  }

  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const initials = (t) => String(t || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const posterHTML = (m) => (m.posterUrl
    ? `<img class="poster" src="${esc(m.posterUrl)}" alt="" loading="lazy">`
    : `<div class="poster ph" aria-hidden="true">${esc(initials(m.title))}</div>`);
  const starsHTML = (v) => {
    const r = Math.max(0, Math.min(5, Math.round(v || 0)));
    return `<span class="stars" role="img" aria-label="${r} out of 5 stars">${'★'.repeat(r)}<span class="off">${'★'.repeat(5 - r)}</span></span>`;
  };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  // Brand: a VHS tape seen from its long edge (the spine), with a rental-store label.
  const MARK = '<svg class="mark" viewBox="0 0 100 22" aria-hidden="true">'
    + '<rect x="1" y="1" width="98" height="20" rx="3" fill="#14161f" stroke="#454c68" stroke-width="1.2"/>'
    + '<path d="M6 4v14M10 4v14M90 4v14M94 4v14" stroke="#2b3046" stroke-width="1.2"/>'
    + '<rect x="16" y="3.5" width="68" height="15" rx="1.5" fill="#f4ecd4"/><rect x="16" y="3.5" width="68" height="4.5" rx="1.5" fill="#d8322c"/>'
    + '<path d="M21 12.5h40M21 15.2h26" stroke="#14161f" stroke-width="1.3" opacity=".45"/></svg>';
  const F = 'font-family="Helvetica Neue, Arial Black, Arial, sans-serif"';
  const CASSETTE = '<svg class="cassette" viewBox="0 0 420 96" role="img" aria-label="A VHS tape spine labelled VHS Time">'
    + '<defs><linearGradient id="vsh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2c3043"/><stop offset=".55" stop-color="#171a26"/><stop offset="1" stop-color="#0c0e15"/></linearGradient></defs>'
    + '<rect x="3" y="3" width="414" height="90" rx="9" fill="url(#vsh)" stroke="#4a5170" stroke-width="2"/>'
    + '<g stroke="#07080d" stroke-width="2.4" opacity=".75"><path d="M18 12v72M27 12v72M36 12v72M384 12v72M393 12v72M402 12v72"/></g>'
    + '<rect x="50" y="10" width="320" height="76" rx="3" fill="#f4ecd4"/>'
    + '<rect x="50" y="10" width="320" height="20" rx="3" fill="#d8322c"/><rect x="50" y="27" width="320" height="4" fill="#f5c518"/>'
    + '<text x="62" y="25" fill="#fff" font-size="11" font-weight="900" letter-spacing="3" ' + F + '>HI-FI STEREO</text>'
    + '<text x="358" y="25" text-anchor="end" fill="#fff" font-size="11" font-weight="900" letter-spacing="1" ' + F + '>T-120</text>'
    + '<text x="210" y="68" text-anchor="middle" fill="#14161f" font-size="33" font-weight="900" font-style="italic" letter-spacing="1" ' + F + '>VHS TIME</text>'
    + '<path d="M62 76h296" stroke="#14161f" stroke-width="1.2" opacity=".25"/>'
    + '<rect x="3" y="3" width="414" height="14" rx="8" fill="#fff" opacity=".05"/></svg>';
  const GENRE_PATH = {"action": "M13 2 4 14h7l-1 8 9-12h-7z", "adventure": "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM15.5 8.5l-2 5-5 2 2-5z", "animation": "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3", "comedy": "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 14c1 2.4 7 2.4 8 0M9 9.5h.01M15 9.5h.01", "crime": "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4", "documentary": "M3 7h13v10H3zM16 11l5-3v8l-5-3", "drama": "M5 4h14v7a7 7 0 0 1-14 0zM9 9h.01M15 9h.01M9 15c1.5-1.6 4.5-1.6 6 0", "family": "M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6", "fantasy": "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z", "history": "M3 9l9-5 9 5M5 9v9M10 9v9M14 9v9M19 9v9M3 20h18", "horror": "M6 21V11a6 6 0 0 1 12 0v10l-3-2-3 2-3-2zM10 11h.01M14 11h.01", "music": "M9 18V5l11-2v13M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM17 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "mystery": "M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l6 6", "romance": "M12 21s-8-5-8-11a4.5 4.5 0 0 1 8-2.5A4.5 4.5 0 0 1 20 10c0 6-8 11-8 11z", "science fiction": "M12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM20.5 9c1.5 2.5-2.5 6.5-9 8.5S2.5 18.5 3.5 15", "thriller": "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z", "war": "M5 21V3M5 4h13l-2.5 4.5L18 13H5", "western": "M12 2l2.2 6.2H21l-5.3 4 2 6.8L12 15l-5.7 4 2-6.8L3 8.2h6.8z", "_": "M3 6h18v13H3zM3 10h18M7 6l2.5 4M12 6l2.5 4M17 6l2.5 4"};
  const genreIcon = (g) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${GENRE_PATH[g.toLowerCase()] || GENRE_PATH._}"/></svg>`;
  const wordmarkHTML = (name) => {
    const i = String(name).indexOf(' ');
    return i < 0 ? `<b>${esc(name)}</b>` : `<b>${esc(name.slice(0, i))}</b> <span>${esc(name.slice(i + 1))}</span>`;
  };

  // ───────────── state ─────────────
  let cfg = { clubName: 'VHS Time', authName: 'Authentik', intervalDays: 14, keepRounds: 0 };
  let me = null;
  let S = null;
  let socket = null;
  let route = 'home';
  let watchWeek = null; // set by a link like watch/<round>: last round's movie instead of this round's
  let party = null;
  let draft = { movieId: null, rating: 0, body: '' };
  let lib = null;
  let watchMode = 'group'; // 'group' = synced room with chat, 'solo' = your own player
  try { if (localStorage.getItem('mc-watch-mode') === 'solo') watchMode = 'solo'; } catch { /* ignore */ }
  let ps = { key: '', q: '', results: [], page: 0, totalPages: 0, loading: false, error: '', token: 0 }; // pick search
  let searchTimer = null;
  let attachChoice = '';
  let handToChoice = '';
  let adminSettings = null; // admin Settings page data
  const reviewsCache = {};

  // ───────────── boot / auth ─────────────
  async function boot() {
    try { cfg = await api('/api/config'); } catch { /* keep default */ }
    document.title = cfg.clubName;
    $('#brand').innerHTML = wordmarkHTML(cfg.clubName);
    $('#markslot').innerHTML = MARK;
    try { me = await api('/api/me'); } catch { return needLogin(); }
    await start();
  }

  // Not signed in: go straight to Authentik (one click if you're already signed in there).
  // Two cases show the sign-in page instead: you just signed out, or sign-in worked but the cookie did not stick (avoids a redirect loop).
  function needLogin() {
    let signedOut = false;
    try { signedOut = sessionStorage.getItem('mc-signed-out') === '1'; } catch { /* ignore */ }
    if (signedOut) return renderAuth('signedout');
    if (/[?&]signed_in=1/.test(location.search)) return renderAuth('loop');
    location.replace('/auth/login');
  }

  async function start() {
    try { await loadState(); } catch { return needLogin(); }
    try { sessionStorage.removeItem('mc-signed-out'); history.replaceState(null, '', location.pathname + location.hash); } catch { /* ignore */ }
    $('#top').classList.remove('hidden');
    $('#meName').textContent = me.username;
    $$('.admin-only').forEach((el) => el.classList.toggle('hidden', !me.isAdmin));
    connectSocket();
    await checkPush();
    navigate();
    if (!me.onboarded) welcome();
    else maybeOfferPush();
  }

  async function loadState() {
    S = await api('/api/state');
    me = S.me;
  }

  function renderAuth(note) {
    $('#top').classList.add('hidden');
    const name = esc(cfg.authName || 'Authentik');
    const msg = note === 'signedout' ? `<p class="muted" style="margin-top:0">You're signed out.</p>`
      : note === 'loop' ? `<p class="error" style="margin-top:0">You signed in, but this site couldn't keep you signed in. Ask the admin to check that PUBLIC_URL matches the address in your browser's address bar, and that cookies are allowed.</p>` : '';
    view.innerHTML = `
      <div class="auth">
        ${CASSETTE}
        <p class="muted lead">A movie every two weeks, picked in turn.<br>Watch together or solo.</p>
        <div class="card member">
          ${msg}
          <a class="btn primary" id="ssoBtn" href="/auth/login" style="display:block;text-align:center;padding:.8rem;font-size:1rem">Click to continue</a>
          <p class="muted small" style="margin:.9rem 0 0;text-align:center">You'll be passed through ${name}. If you're already signed in there, it's instant.</p>
        </div>
      </div>`;
  }

  // ───────────── realtime ─────────────
  function connectSocket() {
    if (socket) return;
    socket = io();
    let t;
    socket.on('state:changed', () => { clearTimeout(t); t = setTimeout(refresh, 150); });
    socket.on('presence', (ids) => {
      if (!S) return;
      const on = new Set(ids);
      S.members.forEach((m) => { m.online = on.has(m.id); });
      if (route === 'members') renderMembers();
      if (route === 'home') { renderHome(); tickDeadline(); }
    });
    socket.on('connect', () => { if (party) { party.inRoom = false; enterRoom(party); } }); // the server forgot us: rejoin in the current mode
    socket.on('connect_error', (e) => { if (e && e.message === 'unauthorized') needLogin(); });
    socket.on('party:state', (st) => {
      if (!party || !party.sync) return;
      applyRemote(st);
      if (st.action === 'play' || st.action === 'pause') toast(`${st.by} ${st.action === 'play' ? 'pressed play' : 'paused'}`, '', 1800);
      else if (st.action === 'seek' && Number.isFinite(st.position)) seekToast(st.by, st.position);
    });
    socket.on('party:sync', (st) => applyRemote(st, 2.5));
    socket.on('party:members', (list) => { if (party) { party.members = list; updateNote(); } });
    socket.on('chat:message', addChat);
    socket.on('party:reaction', showReaction);
  }

  async function refresh() {
    try { await loadState(); } catch (e) { if (e.status === 401) needLogin(); return; }
    renderRoute(true);
  }

  // ───────────── routing ─────────────
  function navigate() {
    if (!me || !S) return;
    const [wanted, arg] = (location.hash.replace(/^#\//, '') || 'home').split('/');
    let next = ['home', 'watch', 'history', 'library', 'streams', 'members', 'settings'].includes(wanted) ? wanted : 'home';
    if (['members', 'settings', 'streams'].includes(next) && !me.isAdmin) next = 'home';
    if (route === 'streams' && next !== 'streams') stopStreams();
    watchWeek = next === 'watch' && Number(arg) > 0 ? Number(arg) : null;
    if (route === 'watch' && next !== 'watch') teardownParty();
    route = next;
    $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.route === route));
    renderRoute(false);
  }
  window.addEventListener('hashchange', navigate);

  function renderRoute(fromState) {
    if (route === 'home') { renderHome(); tickDeadline(); }
    else if (route === 'watch') renderWatch();
    else if (route === 'members') renderMembers();
    else if (!fromState && route === 'streams') renderStreams();
    else if (route === 'settings') renderAdminSettings();
    else if (!fromState && route === 'history') renderHistory();
    else if (!fromState && route === 'library') renderLibrary();
  }

  // ───────────── home: vote → pick → watch ─────────────
  const stepsHTML = (status) => {
    const order = [['voting', 'Vote'], ['picking', 'Pick'], ['watching', 'Watch & review']];
    const idx = status === 'awaiting' ? 2 : order.findIndex((o) => o[0] === status);
    return `<div class="steps">${order.map(([, label], i) => `<span class="${i === idx ? 'on' : i < idx ? 'past' : ''}"${i === idx ? ' aria-current="step"' : ''}><i>${i < idx ? '✓' : i + 1}</i>${label}</span>`).join('')}</div>`;
  };

  // Once a movie is picked, the round runs for two weeks (by default) and the next one starts by itself.
  function dueBadge(w) {
    if (!w || !w.dueAt) return '';
    const ms = Date.parse(w.dueAt) - Date.now();
    const d = new Date(w.dueAt).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    const tip = `Each round lasts ${cfg.intervalDays} days from the pick. Then the next genre vote opens automatically.`;
    if (ms <= 0) return `<span class="badge late" title="${esc(tip)}">Round time is up</span>`;
    const days = Math.ceil(ms / 864e5);
    return `<span class="badge" title="${esc(tip)}">Watch by ${d} · ${days > 1 ? plural(days, 'day') + ' left' : 'last day'}</span>`;
  }

  function onlineLine() {
    const names = S.members.filter((m) => m.online && m.id !== me.id).map((m) => m.username);
    return names.length ? `<span class="badge good">● ${esc(names.join(', '))} online now</span>` : '';
  }

  // a small reminder that last round's movie can still be watched
  function previousCalloutHTML() {
    const p = S.previous;
    if (!p || !p.movie || p.movie.prep.status !== 'ready') return '';
    return `<div class="card prev-callout">
      ${p.movie.posterUrl ? `<img class="thumb" src="${esc(p.movie.posterUrl)}" alt="" loading="lazy">` : ''}
      <div class="grow"><div class="muted small">Missed last round's movie?</div><b>${esc(p.movie.title)}</b> <span class="muted">${p.movie.year || ''}</span>
        <div class="muted small">${esc(availabilityText(p) || 'Still up to watch')}</div></div>
      <a class="btn sm" href="#/watch/${p.weekId}">Watch</a>
    </div>`;
  }

  function renderHome() {
    const keep = captureFocus();
    const w = S.week;
    let html;
    if (!w) html = noWeekHTML();
    else if (w.status === 'voting') html = votingHTML(w);
    else if (w.status === 'picking') html = pickingHTML(w);
    else if (w.status === 'awaiting') html = awaitingHTML(w);
    else html = watchingHTML(w);
    view.innerHTML = breakBannerHTML() + html + previousCalloutHTML();
    restoreFocus(keep);
    if (w && w.status === 'watching' && w.movie) fillReviews(w.movie.id);
    if (w && w.status === 'awaiting' && me.isAdmin) fillFileSelect('attachFile');
    if (w && w.status === 'picking') {
      const key = w.id + ':' + w.genre;
      if (ps.key !== key) { ps = { key, q: '', results: [], page: 0, totalPages: 0, loading: false, error: '', token: ps.token }; runSearch(true); }
      else drawResults();
    }
  }

  function captureFocus() {
    const a = document.activeElement;
    return a && (a.id === 'rvBody' || a.id === 'pickQ') ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
  }
  function restoreFocus(k) {
    if (!k) return;
    const n = $('#' + k.id);
    if (n) { n.focus(); try { n.setSelectionRange(k.s, k.e); } catch { /* ignore */ } }
  }

  function prepBadge(p, idle) {
    if (p.status === 'preparing') return '<span class="badge accent">Preparing…</span>';
    if (p.status === 'failed') return '<span class="badge late">Could not prepare</span>';
    if (p.status === 'ready') return '<span class="badge good">Ready</span>';
    return `<span class="badge">${idle}</span>`;
  }

  /** 116 -> "1h 56m" */
  const fmtRuntime = (min) => (!min ? '' : min >= 60 ? `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m` : `${min}m`);
  const runtimeBadge = (min) => (min ? `<span class="runtime${min > 150 ? ' long' : ''}" title="Runtime">${CLOCK_ICON}${fmtRuntime(min)}</span>` : '');
  const CLOCK_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

  function noWeekHTML() {
    return me.isAdmin
      ? `<div class="empty"><h2>Ready when you are</h2><p>Start the first round and the club can vote on a genre.</p><button class="primary" data-act="startWeek">Start the first round</button></div>`
      : `<div class="empty"><h2>Nothing yet</h2><p>An admin will start the first round soon.</p></div>`;
  }

  function votingHTML(w) {
    const v = w.voting;
    const max = Math.max(1, ...v.genres.map((g) => g.votes));
    const mine = (v.myVote || '').toLowerCase();
    const genres = v.genres.map((g) => `
      <button class="genre ${mine === g.genre.toLowerCase() ? 'on' : ''}" data-act="vote" data-genre="${esc(g.genre)}">
        <span class="bar" style="--w:${(g.votes / max) * 100}%"></span>
        <span class="g-ico" aria-hidden="true">${genreIcon(g.genre)}</span>
        <span class="g-name">${esc(g.genre)}</span>
        <span class="g-votes">${plural(g.votes, 'vote')}</span>
      </button>`).join('');
    return `
      <div class="weekhead"><h2>Current round</h2>${dueBadge(w)}${onlineLine()}</div>
      ${stepsHTML('voting')}
      <div class="card">
        <h3>What genre should we watch next?</h3>
        <p class="muted">Everyone votes for a genre. Voting closes ${v.deadlineAt ? 'when time runs out, or sooner once' : 'once'} every member in the rotation has voted, and the genre with the most votes wins (ties are settled randomly; if nobody votes, the genre is random). Then the next person in line searches for a movie in that genre.</p>
        ${v.deadlineAt ? `<p class="muted small" style="margin:-.25rem 0 .75rem"><span class="badge" id="deadline" data-at="${esc(v.deadlineAt)}" data-verb="Voting closes"></span></p>` : ''}
        <div class="genres">${genres}</div>
        <p class="muted small" style="margin-top:1rem">${v.waitingOn.length ? `Still to vote: ${esc(v.waitingOn.join(', '))}` : 'Everyone has voted.'}</p>
        ${me.isAdmin ? `<button data-act="closeVoting">Close voting now</button>` : ''}
      </div>`;
  }

  const fmtDeadline = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  function tickDeadline() {
    const el = $('#deadline');
    if (!el) return;
    const ms = Date.parse(el.dataset.at) - Date.now();
    const h = Math.floor(ms / 3600e3), m = Math.floor((ms % 3600e3) / 60e3);
    el.textContent = ms <= 0 ? "Time's up" : `${el.dataset.verb || 'Pick by'} ${fmtDeadline(el.dataset.at)} · ${h >= 1 ? `${h}h ${m}m` : `${m}m`} left`;
    el.classList.toggle('late', ms <= 0 || ms < 6 * 3600e3);
  }
  setInterval(tickDeadline, 20_000);

  function pickingHTML(w) {
    const p = w.picking;
    const isPicker = !!(w.picker && w.picker.id === me.id);
    let banner;
    if (p.allSkipped) banner = `Everyone in the rotation skipped. ${me.isAdmin ? 'As an admin you can choose for the club, or give everyone another go.' : 'Waiting for an admin to step in.'}`;
    else if (isPicker) banner = `<b>It's your turn to pick!</b> Search for a ${esc(w.genre)} movie below, or skip and the next person gets a go.${p.deadlineAt ? ` You have until <b>${fmtDeadline(p.deadlineAt)}</b>, then your turn is skipped (you keep your place).` : ''}`;
    else banner = `<b>${esc(w.picker.username)}</b> is choosing a ${esc(w.genre)} movie. You can browse along.`;

    const queue = p.queue.map((u) =>
      `<li class="${w.picker && u.id === w.picker.id ? 'next' : ''} ${u.skipped ? 'skipped' : ''}">${esc(u.username)}${u.skipped ? ' (skipped)' : ''}</li>`).join('');
    const anySkipped = p.queue.some((u) => u.skipped);

    return `
      <div class="weekhead"><h2>Current round</h2><span class="badge accent">${esc(w.genre)}</span>${dueBadge(w)}${onlineLine()}</div>
      ${stepsHTML('picking')}
      <div class="card">
        <p>${banner}</p>
        ${p.deadlineAt && w.picker ? `<p class="muted small" style="margin:.25rem 0 .75rem"><span class="badge" id="deadline" data-at="${esc(p.deadlineAt)}"></span> to pick, then it moves to the next person.</p>` : ''}
        <ul class="queue" aria-label="Pick order">${queue}</ul>
        ${me.isAdmin && !isPicker && S.members.some((m) => !m.away && (!w.picker || m.id !== w.picker.id)) ? `<div class="row handover"><div class="field grow" style="margin:0"><label for="handTo">Change whose turn it is</label>
          <select id="handTo"><option value="">Choose a member…</option>${S.members.filter((m) => !m.away && (!w.picker || m.id !== w.picker.id)).map((m) => `<option value="${m.id}" data-name="${esc(m.username)}" ${String(m.id) === handToChoice ? 'selected' : ''}>${esc(m.username)}${m.active ? '' : ' (not in rotation)'}</option>`).join('')}</select></div>
          <button data-act="setPicker" style="align-self:flex-end">Hand over the pick</button></div>` : ''}
        <div class="row" style="margin-top:1rem">
          ${w.picker && (isPicker || me.isAdmin) ? `<button data-act="skip">${isPicker ? 'Skip my turn' : 'Skip ' + esc(w.picker.username) + "'s turn"}</button>` : ''}
          ${me.isAdmin && anySkipped ? '<button data-act="resetSkips">Let skippers have another go</button>' : ''}
          ${me.isAdmin ? '<button data-act="reopenVoting">Re-run the genre vote</button>' : ''}
        </div>
      </div>
      <form id="searchForm" class="row" role="search" style="margin-bottom:1rem">
        <div class="grow"><label for="pickQ">Search by title, or browse popular ${esc(w.genre)} movies</label>
          <input id="pickQ" type="search" value="${esc(ps.q)}" placeholder="e.g. The Big Lebowski" autocomplete="off"></div>
        <button class="primary" style="align-self:flex-end">Search</button>
      </form>
      <div id="results"></div>`;
  }

  async function runSearch(reset) {
    const w = S && S.week;
    if (!w || w.status !== 'picking') return;
    const page = reset ? 1 : ps.page + 1;
    const tok = ++ps.token;
    ps.loading = true; ps.error = '';
    drawResults();
    try {
      const r = await api('/api/tmdb/search?' + new URLSearchParams({ q: ps.q.trim(), page }));
      if (tok !== ps.token) return;
      const seen = new Set(reset ? [] : ps.results.map((m) => m.tmdbId));
      ps.results = (reset ? [] : ps.results).concat(r.results.filter((m) => !seen.has(m.tmdbId)));
      ps.page = r.page; ps.totalPages = r.totalPages;
    } catch (e) {
      if (tok !== ps.token) return;
      ps.error = e.message;
      if (reset) ps.results = [];
    }
    ps.loading = false;
    drawResults();
  }

  function drawResults() {
    const box = $('#results');
    const w = S && S.week;
    if (!box || !w || w.status !== 'picking') return;
    const isPicker = !!(w.picker && w.picker.id === me.id);
    const canAct = isPicker || me.isAdmin;
    let html = '';
    if (ps.error) html += `<div class="card"><p class="error" style="min-height:0;margin:0">${esc(ps.error)}</p></div>`;
    if (ps.results.length) {
      html += `<div class="movies">${ps.results.map((m) => {
        const badge = m.state === 'watched' ? '<span class="badge">Already watched</span>' : '';
        const label = isPicker || !w.picker ? 'Pick this' : 'Pick for ' + esc(w.picker.username);
        return `<div class="mcard">${posterHTML(m)}<div class="info">
          <div class="t">${esc(m.title)}</div>
          <div class="muted small">${m.year || 'Year unknown'}${m.rating ? ` · ★ ${m.rating}` : ''}${m.runtime ? ` · ${runtimeBadge(m.runtime)}` : ''}</div>
          ${badge}
          <div class="d">${esc(m.overview)}</div>
          ${canAct && m.state !== 'watched' ? `<div class="actions"><button class="primary sm" data-act="pick" data-id="${m.tmdbId}" data-title="${esc(m.title)}">${label}</button></div>` : ''}
        </div></div>`;
      }).join('')}</div>`;
    } else if (!ps.loading && !ps.error) {
      html += `<div class="card muted">${ps.q.trim() ? `No ${esc(w.genre)} movies on this page match “${esc(ps.q.trim())}”. Try another spelling${ps.page < ps.totalPages ? ' or show more' : ''}. Only ${esc(w.genre)} movies can be picked in the current round.` : 'Nothing to show.'}</div>`;
    }
    if (ps.loading) html += '<p class="muted" role="status">Searching…</p>';
    else if (ps.page < ps.totalPages) html += '<p style="margin-top:1rem"><button data-act="loadMore">Show more</button></p>';
    box.innerHTML = html;
  }

  // getting the movie through Radarr: progress for everyone, controls for admins
  const FETCH_LABEL = { checking: 'Checking Radarr', copying: 'Copying it from the library', searching: 'Searching for the movie', downloading: 'Downloading', importing: 'Moving it into place' };
  function fetchHTML(m, w) {
    const f = m.fetch;
    if (!f && !(me.isAdmin && w.radarrOn)) return '';
    if (!me.isAdmin) {
      if (!f || !f.active) return '';
      return `<div class="fetch"><b>${esc(FETCH_LABEL[f.status] || 'Getting the movie')}${f.status === 'downloading' || f.status === 'copying' ? ` · ${f.progress}%` : '…'}</b>
        ${f.status === 'downloading' || f.status === 'copying' ? `<div class="progress"><i style="width:${Math.max(3, f.progress)}%"></i></div>` : ''}
        <p class="muted small" style="margin:.3rem 0 0">The movie is on its way. It opens here by itself once it's in and ready.</p></div>`;
    }
    const probs = w.radarrProblems && w.radarrProblems.length ? `<div style="margin-bottom:.5rem"><b class="small">Radarr needs attention:</b>${radarrProblemsHTML(w.radarrProblems, false)}</div>` : '';
    if (!f || f.status === 'stopped' || f.status === 'done') {
      return w.radarrOn ? probs + `<div class="fetch"><div class="row" style="margin:0"><button type="button" class="primary" data-act="fetchMovie" data-id="${m.id}">Get it with Radarr</button>
        <span class="muted small">${f && f.status === 'stopped' ? 'Radarr was stopped for this movie.' : 'Or add the file by hand below.'}</span></div></div>` : '';
    }
    if (f.status === 'failed') {
      return `<div class="fetch">${probs}<p class="error" style="margin:0 0 .4rem">Radarr couldn't get it: ${esc(f.error)}</p>
        ${w.radarrOn ? `<div class="row" style="margin:0"><button type="button" class="primary" data-act="fetchMovie" data-id="${m.id}">Try again</button><span class="muted small">Or add the file by hand below.</span></div>` : ''}</div>`;
    }
    const pct = f.status === 'downloading' || f.status === 'copying';
    return `<div class="fetch">${probs}
        <b>${esc(FETCH_LABEL[f.status] || f.status)}${pct ? ` · ${f.progress}%${f.sizeGB ? ` of ${f.sizeGB} GB` : ''}` : '…'}</b>${f.stage === 2 ? ' <span class="badge">second profile</span>' : ''}
        ${pct ? `<div class="progress"><i style="width:${Math.max(3, f.progress)}%"></i></div>` : ''}
        ${f.release ? `<p class="muted small" style="margin:.3rem 0 0">${esc(f.release)}</p>` : ''}
        ${f.note ? `<p class="small" style="margin:.3rem 0 0">${esc(f.note)}</p>` : ''}
        <p class="muted small" style="margin:.3rem 0 .5rem">Started ${esc(ago(f.startedAt))}. This updates by itself; adding a file by hand below stops Radarr.</p>
        <div class="row" style="margin:0">${f.owned || f.status === 'searching' ? `<button type="button" class="sm" data-act="fetchMovie" data-id="${m.id}">Search again</button>` : ''}<button type="button" class="sm danger" data-act="stopFetch" data-id="${m.id}">Stop</button></div>
      </div>`;
  }

  // what members are told while a picked movie is being prepared
  const readyNote = () => `It's usually ready to watch within an hour. If something needs fixing, it can take until tomorrow. ${me.notifyEmail && me.contactEmail ? "You'll get an email as soon as it's ready." : 'It shows up here as soon as it\'s ready (turn on email reminders in My settings to get an email).'}`;

  function awaitingHTML(w) {
    const m = w.movie;
    if (!m) return '<div class="empty"><h2>This pick is no longer available</h2></div>';
    return `
      <div class="weekhead"><h2>Current round</h2><span class="badge accent">${esc(w.genre)}</span>${dueBadge(w)}${onlineLine()}</div>
      ${stepsHTML('awaiting')}
      <div class="card hero">
        ${posterHTML(m)}
        <div>
          <h2>${esc(m.title)} <span class="muted" style="font-size:1rem">${m.year || ''}</span></h2>
          ${m.runtime ? `<div class="muted small" style="margin:-.35rem 0 .5rem">${runtimeBadge(m.runtime)}</div>` : ''}
          <div class="meta">
            <span class="badge accent">${esc(w.genre)}</span>
            ${w.picker ? `<span class="muted small">picked by <b>${esc(w.picker.username)}</b></span>` : ''}
            ${prepBadge(m.prep, m.fetch && m.fetch.active ? 'Radarr is getting it' : 'Waiting for the video file')}
          </div>
          <p>${esc(m.description)}</p>
          ${watchNightHTML(w)}
          ${m.prep.status === 'none' ? fetchHTML(m, w) : ''}
          ${m.prep.status === 'preparing' ? `
            <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${m.prep.progress}"><i style="width:${Math.max(3, m.prep.progress)}%"></i></div>
            <p class="muted small">${esc(m.prep.note || 'Getting the video ready')}${m.prep.progress ? ` · ${m.prep.progress}%` : ''}. This page updates by itself and the watch buttons appear when it's ready.</p>
            ${me.isAdmin ? '<div class="row"><button type="button" class="danger" data-act="unpick">Change the pick</button></div>' : ''}`
          : m.prep.status === 'failed' ? `
            <p class="error">The video could not be prepared: ${esc(m.prep.error)}</p>
            ${me.isAdmin ? `<div class="row"><button type="button" class="primary" data-act="prepareAgain" data-id="${m.id}">Try again</button></div>` : '<p class="muted">An admin needs to look at this file.</p>'}`
          : ''}
          ${me.isAdmin && m.prep.status !== 'preparing' ? `
            <form id="attachForm">
              <div class="field"><label for="attachFile">Video file from your media folder</label>
                <select id="attachFile" name="file" required><option value="">Loading files…</option></select></div>
              <div class="row">
                <button class="primary">Attach &amp; start watching</button>
                <button type="button" data-act="rescanAttach">Rescan media folder</button>
                <button type="button" class="danger" data-act="unpick">Change the pick</button>
              </div>
            </form>`
            : `<p class="muted">${readyNote()}</p>`}
        </div>
      </div>`;
  }

  async function fillFileSelect(id) {
    try {
      const f = await api('/api/admin/files');
      const el = $('#' + id);
      if (!el) return;
      const free = f.videos.filter((v) => !v.inLibrary);
      el.innerHTML = `<option value="">${free.length ? 'Choose a file…' : 'No unused video files found. Copy one into the media folder, then rescan.'}</option>`
        + free.map((v) => `<option value="${esc(v.file)}">${esc(v.file)}</option>`).join('');
      if (attachChoice && free.some((v) => v.file === attachChoice)) el.value = attachChoice;
    } catch (e) { toast(e.message, 'err'); }
  }

  const CAL_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
  const localInput = (iso) => { const d = new Date(iso); return `${isoDay(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const fmtNight = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const nextNight = (w) => (w.watchNights || []).find((n) => !n.past);
  const snForm = { open: false, value: '' }; // keeps the half-filled form open when the page refreshes itself

  // Suggested group nights: the automatic one, plus an optional second one the picker can add for the round's second week.
  function watchNightHTML(w) {
    const nights = w.watchNights || [];
    const sn = w.secondNight;
    const hasSecond = nights.some((n) => n.n === 2);
    const rows = nights.map((n) => n.past
      ? `<p class="muted small" style="margin:.25rem 0">Watch night was ${esc(n.label)}.</p>`
      : `
      <div class="watchnight">
        <span class="wn-ico">${CAL_ICON}</span>
        <div class="grow"><div class="muted small">${nights.length > 1 ? (n === nights[0] ? 'First watch night' : 'Second watch night') : 'Suggested watch night'}</div><b>${esc(n.label)}</b></div>
        ${w.status === 'watching' ? `<a class="btn sm" href="/api/week/watch-night.ics${n.n === 2 ? '?n=2' : ''}" data-act="addToCalendar">Add to calendar</a>` : ''}
        ${n.n === 2 && sn ? '<button type="button" class="sm" data-act="secondNightEdit">Change</button><button type="button" class="sm" data-act="secondNightRemove">Remove</button>' : ''}
      </div>`).join('');
    const pending = w.status === 'awaiting' ? '<p class="muted small" style="margin:.25rem 0">The first group watch night is set automatically once the movie is ready.</p>' : '';
    const offer = sn && !hasSecond ? `
      <div class="second-night">
        <p class="small" style="margin:0 0 .4rem"><b>Want a second group night?</b> <span class="muted">${w.picker && w.picker.id === me.id ? 'You picked the movie, so you can add' : `${esc(w.picker ? w.picker.username : 'The picker')} picked the movie and can add one; as an admin, you can too. Add`} one more watch night in the round's second week. Totally optional.</span></p>
        <div class="row" style="margin:0">
          ${sn.suggest ? `<button type="button" class="sm primary" data-act="secondNightSet" data-at="${esc(sn.suggest)}">Same time next week: ${esc(fmtNight(sn.suggest))}</button>` : ''}
          <button type="button" class="sm" data-act="secondNightEdit">${sn.suggest ? 'Choose another time' : 'Choose a time'}</button>
        </div>
      </div>` : '';
    const form = sn ? `
      <form class="second-night ${snForm.open ? '' : 'hidden'}" id="secondNightForm">
        <div class="field" style="margin:0 0 .4rem"><label for="sn2">Second watch night</label>
          <input id="sn2" type="datetime-local" required min="${localInput(sn.from)}" max="${localInput(sn.to)}" value="${snForm.open && snForm.value ? snForm.value : localInput((nights.find((n) => n.n === 2) || {}).at || sn.suggest || sn.from)}">
          <span class="muted small">Any time from ${esc(fmtNight(sn.from))} to ${esc(fmtNight(sn.to))}.</span></div>
        <div class="row" style="margin:0"><button class="sm primary">Save</button><button type="button" class="sm" data-act="secondNightCancel">Cancel</button></div>
      </form>` : '';
    return rows + pending + offer + form;
  }

  function watchingHTML(w) {
    const m = w.movie;
    if (!m) return '<div class="empty"><h2>This movie is no longer available</h2></div>';
    if (draft.movieId !== m.id) draft = { movieId: m.id, rating: (w.myReview && w.myReview.rating) || 0, body: (w.myReview && w.myReview.body) || '' };
    const st = w.stats || { n: 0, avg: null };
    const others = S.members.filter((x) => x.online && x.id !== me.id);
    const stars = [1, 2, 3, 4, 5].map((n) =>
      `<button type="button" class="${draft.rating >= n ? 'on' : ''}" data-act="star" data-v="${n}" aria-label="${n} star${n === 1 ? '' : 's'}">★</button>`).join('');
    return `
      <div class="weekhead"><h2>Current round</h2>${dueBadge(w)}${onlineLine()}</div>
      ${stepsHTML('watching')}
      <div class="card hero">
        ${posterHTML(m)}
        <div>
          <h2>${esc(m.title)} <span class="muted" style="font-size:1rem">${m.year || ''}</span></h2>
          ${m.runtime ? `<div class="muted small" style="margin:-.35rem 0 .5rem">${runtimeBadge(m.runtime)}</div>` : ''}
          <div class="meta">
            <span class="tag">Now showing</span>
            <span class="badge accent">${esc(w.genre)}</span>
            ${w.picker ? `<span class="muted small">picked by <b>${esc(w.picker.username)}</b></span>` : ''}
            ${st.n ? (st.avg != null ? `${starsHTML(st.avg)} <span class="muted small">${st.avg.toFixed(1)} · ${plural(st.n, 'review')}</span>` : `<span class="muted small">${plural(st.n, 'review')} so far · rate it to see the score</span>`) : ''}
          </div>
          <p>${esc(m.description)}</p>
          ${watchNightHTML(w)}
          <div class="row">
            <a class="btn primary" href="#/watch" data-act="mode" data-mode="group">▶ Watch with group</a>
            <a class="btn" href="#/watch" data-act="mode" data-mode="solo">Watch solo</a>
            ${others.length ? `<span class="muted small">${esc(others.map((x) => x.username).join(', '))} ${others.length === 1 ? 'is' : 'are'} online now</span>` : ''}
          </div>
        </div>
      </div>
      <div class="card">
        <h3>Your rating</h3>
        <form id="reviewForm">
          <div class="starpick" role="group" aria-label="Rating">${stars}</div>
          <div class="field" style="margin-top:.5rem"><label for="rvBody">Review (optional)</label>
            <textarea id="rvBody" maxlength="2000" placeholder="What did you think?">${esc(draft.body)}</textarea></div>
          <button class="primary">${w.myReview ? 'Update review' : 'Save review'}</button>
        </form>
      </div>
      <div class="card"><h3>What everyone thought</h3><div id="reviews" class="muted">Loading…</div></div>
      ${me.isAdmin ? `<div class="row"><button data-act="finishWeek">Finish the round now &amp; start the next vote</button>${w.dueAt ? `<span class="muted small">Otherwise the next round starts by itself on ${esc(fmtNight(w.dueAt))}.</span>` : ''}</div>` : ''}`;
  }

  function reviewsHTML(r) {
    if (r.hidden) return `<p class="muted">Rate the movie to unlock everyone's reviews${r.stats && r.stats.n ? ` (${plural(r.stats.n, 'review')} so far)` : ''}.</p>`;
    if (!r.reviews.length) return '<p class="muted">No reviews yet — be the first.</p>';
    return r.reviews.map((rv) => `
      <div class="review">
        <div class="who"><b>${esc(rv.username)}</b>${starsHTML(rv.rating)}<span class="muted small">${fmtDate(rv.updated_at)}</span></div>
        ${rv.body ? `<p>${esc(rv.body)}</p>` : ''}
      </div>`).join('');
  }

  async function fillReviews(movieId) {
    const box = () => $('#reviews');
    if (reviewsCache[movieId] && box()) box().innerHTML = reviewsHTML(reviewsCache[movieId]);
    try {
      const r = await api(`/api/movies/${movieId}/reviews`);
      reviewsCache[movieId] = r;
      if (box()) box().innerHTML = reviewsHTML(r);
    } catch { /* ignore */ }
  }

  // ───────────── watch together ─────────────
  // how long last round's movie stays up (it is removed when the current round ends, to free up space)
  function availabilityText(prev) {
    if (!prev || !prev.endsWithRound) return '';
    if (!prev.until) return 'Available until this round ends';
    const days = Math.ceil((Date.parse(prev.until) - Date.now()) / 864e5);
    return days > 1 ? `Available to watch for ${days} more days` : 'Last day to watch';
  }

  function renderWatch() {
    const prev = S.previous;
    const cur = S.week && S.week.status === 'watching' && S.week.movie ? S.week : null;
    const isCurrent = !watchWeek || (cur && watchWeek === cur.id);
    const target = isCurrent ? cur : (prev && prev.weekId === watchWeek ? prev : null);
    if (!target) {
      teardownParty();
      view.innerHTML = isCurrent
        ? `<div class="empty"><h2>Nothing to watch yet</h2><p>The movie shows up here once the current round's pick is made.</p>${prev ? `<p>Meanwhile, last round's movie, <b>${esc(prev.movie.title)}</b>, is still up. <span class="muted">${esc(availabilityText(prev))}.</span></p><a class="btn primary" href="#/watch/${prev.weekId}">Watch ${esc(prev.movie.title)}</a> ` : ''}<a class="btn" href="#/home">Back to the current round</a></div>`
        : `<div class="empty"><h2>No longer available</h2><p>That movie's file was removed to free up space. Its reviews are still in History.</p><a class="btn" href="#/watch">Watch the current movie</a></div>`;
      return;
    }
    const weekId = isCurrent ? target.id : target.weekId;
    const m = target.movie;
    const w = target;
    const head = `<h2>${esc(m.title)}</h2><span class="muted">${m.year || ''}</span>${m.runtime ? `<span class="muted small">${runtimeBadge(m.runtime)}</span>` : ''}${isCurrent && nextNight(w) ? `<span class="badge accent">Watch night: ${esc(nextNight(w).label)}</span>` : ''}
        ${isCurrent ? '' : `<span class="badge">Last round's movie</span>${availabilityText(prev) ? `<span class="badge accent">${esc(availabilityText(prev))}</span>` : ''}${cur ? `<a class="small" href="#/watch" style="margin-left:auto">Go to this round's movie, ${esc(cur.movie.title)} →</a>` : ''}`}`;
    const vidNow = $('#vid');
    if (party && party.movieId === m.id && party.weekId === weekId && vidNow && vidNow.dataset.ready === (m.prep.status === 'ready' ? '1' : '0')) { // keep the player running
      const h = $('.weekhead'); if (h) h.innerHTML = head;
      return;
    }
    teardownParty();
    view.innerHTML = `
      <div class="weekhead">${head}</div>
      <div class="watch ${watchMode === 'solo' ? 'solo' : ''}">
        <section>
          <div class="player-box">
          <div class="player-wrap">
            ${m.prep.status !== 'ready' ? `<div class="empty"><h2>${m.prep.status === 'failed' ? 'This video could not be prepared' : 'Getting the video ready…'}</h2><p class="muted">${m.prep.status === 'failed' ? esc(m.prep.error) : 'It will start loading here by itself when it is ready.'}</p></div>` : ''}
            <video id="vid" data-ready="${m.prep.status === 'ready' ? 1 : 0}" ${m.prep.status !== 'ready' ? 'class="hidden"' : ''} controls controlslist="nofullscreen" playsinline preload="metadata" ${m.prep.status === 'ready' && !m.hls ? `src="/stream/${m.id}"` : ''}>${m.hasSubs ? `<track kind="subtitles" src="/subs/${m.id}" srclang="en" label="Subtitles">` : ''}</video>
            <button class="fs-catch" id="fsCatch" type="button" title="Full screen" aria-label="Full screen"></button>
            <button class="tap hidden" id="tap" type="button">▶ Tap to join playback</button>
            <div class="cast-overlay hidden" id="castOverlay" aria-live="polite"></div>
            <div class="floaters" id="floaters"></div>
            <div class="q-wrap hidden" id="qWrap">
              <button type="button" class="q-btn" id="qBtn" aria-haspopup="menu" aria-expanded="false" title="Quality">${GEAR_ICON}<span id="qNow">Auto</span></button>
              <div class="q-menu hidden" id="qMenu" role="menu"></div>
            </div>
            <button type="button" class="fs-icon" id="fsBtn" aria-label="Full screen" title="Full screen (or double-click the video)">${FS_ICON}</button>
          </div>
            <span class="grip" id="grip" role="slider" tabindex="0" aria-label="Video size: drag the corner, or use the arrow keys" title="Drag the corner to resize"></span>
            <span class="grip-hint ${resizeHintSeen() ? 'gone' : ''}" id="gripHint" aria-hidden="true">resize <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 10L10 2M4.5 2H10V7.5"/></svg></span>
          </div>
          <div class="watchbar">
            <div class="seg" role="group" aria-label="How do you want to watch?">
              <button type="button" data-act="mode" data-mode="group" aria-pressed="${watchMode === 'group'}">Watch with group</button>
              <button type="button" data-act="mode" data-mode="solo" aria-pressed="${watchMode === 'solo'}">Watch solo</button>
            </div>
            <button type="button" class="cast-btn" data-act="cast" title="Cast to TV (watches solo)" aria-label="Cast to TV. Casting watches solo.">${TV_ICON}<span>Cast <small>(solo)</small></span></button>
            <span class="muted small" id="partyNote">Connecting…</span>
            <div class="reacts">${REACTIONS.map((e) => `<button type="button" data-act="react" data-e="${e}" aria-label="React ${e}">${e}</button>`).join('')}</div>
          </div>
        </section>
        <aside class="chat">
          <h3>Chat</h3>
          <div id="msgs" aria-live="polite"></div>
          <form id="chatForm"><input id="chatInput" maxlength="500" placeholder="Say something…" autocomplete="off" aria-label="Chat message"><button class="primary">Send</button></form>
        </aside>
        <div class="fs-bar">
          <button type="button" class="sm" id="fsChat" aria-pressed="false">Show chat</button>
          <button type="button" class="sm" id="fsExit">Exit full screen</button>
        </div>
      </div>`;
    setupParty(m, weekId);
    setupLayout();
    attachVideo(party, m);
    castPrepare(party, m);
  }

  // ───────────── Cast to TV (always solo) ─────────────
  // Chrome/Edge: Google Cast to a Chromecast / Google TV. Safari: AirPlay to an Apple TV or AirPlay TV.
  // The TV can't sign in, so the server hands out a private, short-lived link for this one movie (see server.js).
  const TV_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6"/><path d="M2 12a9 9 0 0 1 8 8"/><path d="M2 16a5 5 0 0 1 4 4"/><path d="M2 20h.01"/></svg>';
  const CAN_AIRPLAY = !!window.WebKitPlaybackTargetAvailabilityEvent;
  const CAN_GCAST = !CAN_AIRPLAY && /Chrome\/|Edg\//.test(navigator.userAgent) && !/Firefox|CriOS|FxiOS|OPR\//.test(navigator.userAgent);
  const cast = { kind: null, pass: null, movieId: null, device: '', time: 0, duration: 0, paused: false, subs: false, hasSubs: false, airplayReady: null, savedAt: 0 };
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
        fw.CastContext.getInstance().setOptions({ receiverApplicationId: window.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID, autoJoinPolicy: window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED });
        castWire(fw);
        resolve(fw);
      };
      const s = document.createElement('script');
      s.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
      s.onerror = () => { clearTimeout(t); castFw = null; reject(new Error('no-cast')); };
      document.head.append(s);
    });
    castFw.catch(() => {});
    return castFw;
  }
  // remote player events: keep the little panel (and the saved position) up to date
  function castWire(fw) {
    const rp = new fw.RemotePlayer(), rc = new fw.RemotePlayerController(rp);
    cast.rp = rp; cast.rc = rc;
    const E = fw.RemotePlayerEventType;
    rc.addEventListener(E.CURRENT_TIME_CHANGED, () => {
      if (cast.kind !== 'gcast') return;
      cast.time = rp.currentTime; cast.duration = rp.duration || cast.duration;
      if (cast.movieId && Date.now() - cast.savedAt > 15_000 && cast.time > 5) { cast.savedAt = Date.now(); sendPos(cast.movieId, cast.time); }
      drawCast();
    });
    rc.addEventListener(E.IS_PAUSED_CHANGED, () => { cast.paused = rp.isPaused; drawCast(); });
    rc.addEventListener(E.IS_CONNECTED_CHANGED, () => { if (!rp.isConnected && cast.kind === 'gcast') castEnded(); });
    // the TV gave up on the movie (couldn't load or play it): say so instead of leaving a black screen
    rc.addEventListener(E.PLAYER_STATE_CHANGED, () => {
      if (cast.kind !== 'gcast' || rp.playerState !== 'IDLE') return;
      const s = fw.CastContext.getInstance().getCurrentSession();
      const ms = s && s.getMediaSession();
      if (ms && ms.idleReason === 'ERROR') castFailed();
    });
  }

  /** On the watch page: get the cast button ready (Chrome: load Google's script; Safari: watch for AirPlay devices). */
  function castPrepare(p, m) {
    const btn = $('.cast-btn');
    if (!btn) return;
    if (m.prep.status !== 'ready') { btn.disabled = true; return; }
    if (CAN_GCAST) loadCastSdk().then(() => {
      // already casting this movie (e.g. came back to the page): show the panel again
      const s = window.cast.framework.CastContext.getInstance().getCurrentSession();
      if (s && cast.kind === 'gcast' && cast.movieId === m.id) { drawCast(); p.vid.pause(); }
    }).catch(() => {});
    if (CAN_AIRPLAY && p.vid) {
      p.vid.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
        if (party !== p) return;
        clearTimeout(cast.offTimer);
        if (p.vid.webkitCurrentPlaybackTargetIsWireless) {
          // a TV was chosen: it is already playing the private link (this player was switched to it before the picker)
          if (cast.airplayReady && cast.airplayReady.movieId === m.id) {
            clearTimeout(cast.giveUpTimer);
            Object.assign(cast, { kind: 'airplay', pass: cast.airplayReady.pass, movieId: m.id, device: 'your TV', airplayReady: null });
            drawCast();
          }
        } else if (cast.kind === 'airplay') {
          // AirPlay can blink off for a moment while the TV takes over: only treat it as stopped if it stays off
          cast.offTimer = setTimeout(() => { if (party === p && !p.vid.webkitCurrentPlaybackTargetIsWireless && cast.kind === 'airplay') castEnded(); }, 4000);
        }
      });
    }
  }

  async function startCast() {
    const p = party;
    const m = p && (S.week && S.week.movie && S.week.movie.id === p.movieId ? S.week.movie : S.previous && S.previous.movie.id === p.movieId ? S.previous.movie : null);
    if (!p || !m) return;
    if (CAN_AIRPLAY) return startAirplay(p, m);
    if (!CAN_GCAST) {
      await ask({ title: 'Cast to TV', body: 'Casting works from Chrome or Edge (to a Chromecast or Google TV) and from Safari on an iPhone, iPad or Mac (to an Apple TV or a TV with AirPlay). This browser can\'t cast.', ok: 'OK', cancel: false });
      return;
    }
    let fw;
    try { fw = await loadCastSdk(); } catch { toast("Couldn't load Google Cast. Check that the browser allows it, and try again.", 'err', 5000); return; }
    const ctx = fw.CastContext.getInstance();
    try { await ctx.requestSession(); } catch (e) { if (e !== 'cancel') toast('No TV was chosen', 'err', 2500); return; }
    const session = ctx.getCurrentSession();
    if (!session) return;
    if (watchMode !== 'solo') setMode('solo');
    let r;
    try { r = await post(`/api/cast/${m.id}`, { device: (session.getCastDevice() || {}).friendlyName || 'Chromecast' }); } catch (e) { ctx.endCurrentSession(true); throw e; }
    const C = window.chrome.cast.media;
    const info = new C.MediaInfo(r.url, r.type);
    info.textTrackStyle = castSubStyle();
    info.streamType = C.StreamType.BUFFERED;
    if (r.hls) { info.hlsSegmentFormat = C.HlsSegmentFormat.FMP4; info.hlsVideoSegmentFormat = C.HlsVideoSegmentFormat.FMP4; }
    info.metadata = new C.MovieMediaMetadata();
    info.metadata.title = r.title;
    if (r.poster) info.metadata.images = [new window.chrome.cast.Image(r.poster)];
    if (r.subs) {
      const t = new C.Track(1, C.TrackType.TEXT);
      Object.assign(t, { trackContentId: r.subs, trackContentType: 'text/vtt', subtype: C.TextTrackType.SUBTITLES, name: 'Subtitles', language: 'en' });
      info.tracks = [t];
    }
    const req = new C.LoadRequest(info);
    req.currentTime = Math.max(0, p.vid.currentTime || 0);
    req.autoplay = true;
    try { await session.loadMedia(req); } catch (e) {
      api('/api/cast-stop', { method: 'POST', body: { pass: r.pass } }).catch(() => {});
      castFailed(true);
      return;
    }
    Object.assign(cast, { kind: 'gcast', pass: r.pass, movieId: m.id, device: (session.getCastDevice() || {}).friendlyName || 'your TV', time: req.currentTime, paused: false, subs: false, hasSubs: !!r.subs });
    p.expect.pause = true; p.vid.pause();
    drawCast();
  }

  /**
   * AirPlay, in two taps. The TV plays whatever this player is playing, and it can't sign in, so first this player is
   * switched to the private TV link (the 1080p file, same spot). Then "Choose TV" opens Safari's picker: Safari only
   * opens it straight from a tap, which is why it's a second button. Nothing is switched while the TV takes over.
   */
  async function startAirplay(p, m) {
    if (cast.kind === 'airplay') return;
    if (watchMode !== 'solo') setMode('solo');
    let r = cast.airplayReady && cast.airplayReady.movieId === m.id && cast.airplayReady.p === p ? cast.airplayReady : null;
    if (!r) {
      try { r = { ...(await post(`/api/cast/${m.id}`, { device: 'AirPlay' })), movieId: m.id, p }; } catch (e) { toast(`Couldn't get a link for the TV: ${e.message}`, 'err', 5000); return; }
      if (party !== p) return;
      const vid = p.vid, at = vid.currentTime, wasPaused = vid.paused;
      destroyHls(p); p.q = null; drawQuality(p);
      p.remoteGuard = Date.now() + 5000;
      vid.src = r.url;
      vid.addEventListener('loadedmetadata', () => { p.remoteGuard = Date.now() + 3000; if (at > 1) vid.currentTime = at; if (!wasPaused) vid.play().catch(() => {}); }, { once: true });
      cast.airplayReady = r;
    }
    const dlg = document.createElement('dialog');
    dlg.className = 'ask';
    dlg.innerHTML = `<h3 style="margin-top:0">${TV_ICON} Ready to cast</h3><p>Tap <b>Choose TV</b>, then pick your TV or Mac. It plays in 1080p, and this phone becomes the remote.</p>
      <div class="ap-tip"></div>
      <div class="row" style="justify-content:flex-end"><button type="button" data-no>Cancel</button><button type="button" class="primary" data-yes>Choose TV</button></div>`;
    document.body.append(dlg);
    // iPhones can only cast to AirPlay TVs. Google TV and Fire TV can become one with the free AirScreen app, installed once.
    // Safari says whether any AirPlay device is reachable: when none is, the tip becomes a clear heads-up.
    const drawTip = () => {
      const none = p.airplayAvail === 'not-available';
      $('.ap-tip', dlg).innerHTML = none
        ? '<p class="ap-tip-box"><b>No AirPlay TV found on this Wi-Fi.</b> If yours is a <b>Google TV</b> or <b>Fire TV</b>, install the free <b>AirScreen</b> app on the TV once (from its app store), open it, then try again. It\'ll show up here from then on. Your phone and TV need to be on the same Wi-Fi.</p>'
        : '<p class="muted small">Don\'t see your TV? <b>Google TV</b> and <b>Fire TV</b> don\'t do AirPlay on their own: install the free <b>AirScreen</b> app on the TV once, and it\'ll show up from then on.</p>';
    };
    p.airplayTip = () => { if (dlg.isConnected) drawTip(); }; // the box that's open now
    if (!p.airplayWatch) {
      p.airplayWatch = true;
      p.vid.addEventListener('webkitplaybacktargetavailabilitychanged', (e) => { p.airplayAvail = e.availability; if (p.airplayTip) p.airplayTip(); });
    }
    drawTip();
    const close = () => { try { dlg.close(); } catch { /* closed */ } dlg.remove(); };
    $('[data-yes]', dlg).onclick = () => {
      close();
      try { p.vid.webkitShowPlaybackTargetPicker(); } catch { toast("This browser can't open the AirPlay picker. Try Safari.", 'err', 5000); return; }
      // nothing chosen within a minute: go back to normal playback here
      clearTimeout(cast.giveUpTimer);
      cast.giveUpTimer = setTimeout(() => { if (party === p && cast.airplayReady && !p.vid.webkitCurrentPlaybackTargetIsWireless) airplayUndo(p, m); }, 60_000);
    };
    $('[data-no]', dlg).onclick = () => { close(); airplayUndo(p, m); };
    dlg.addEventListener('cancel', () => { close(); airplayUndo(p, m); });
    dlg.showModal();
  }

  /** Back from the TV link to normal playback here (quality levels), at the same spot. */
  function airplayUndo(p, m) {
    const r = cast.airplayReady;
    cast.airplayReady = null;
    if (r) api('/api/cast-stop', { method: 'POST', body: { pass: r.pass } }).catch(() => {});
    if (party !== p || !m || !m.hls) return;
    const vid = p.vid, at = vid.currentTime, wasPaused = vid.paused;
    p.remoteGuard = Date.now() + 5000;
    vid.removeAttribute('src'); vid.load();
    attachVideo(p, m);
    vid.addEventListener('loadedmetadata', () => { p.remoteGuard = Date.now() + 3000; if (at > 1) vid.currentTime = at; if (!wasPaused) vid.play().catch(() => {}); }, { once: true });
  }

  /** Checks, from this browser, that /cast/ links reach the app without the Authentik login in between. */
  async function castRouteOk() {
    try {
      const res = await fetch(`/cast/${'0'.repeat(43)}/master.m3u8`, { credentials: 'omit', redirect: 'manual', cache: 'no-store' });
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return false; // sent to the login page
      return res.headers.get('X-VHS-Cast') === '1';
    } catch { return null; }
  }
  /** Subtitles on the TV: white text, black outline, no background (the same look as in the browser player). */
  function castSubStyle() {
    const C = window.chrome.cast.media;
    const st = new C.TextTrackStyle();
    Object.assign(st, {
      foregroundColor: '#FFFFFFFF', backgroundColor: '#00000000', windowColor: '#00000000', windowType: C.TextTrackWindowType.NONE,
      edgeType: C.TextTrackEdgeType.OUTLINE, edgeColor: '#000000FF', fontScale: 1,
    });
    return st;
  }

  async function castFailed(atLoad) {
    const s = window.cast && window.cast.framework.CastContext.getInstance();
    if (cast.kind) { if (s) s.endCurrentSession(true); castEnded(true); }
    const ok = await castRouteOk();
    if (ok === false) {
      await ask({ title: "The TV can't reach the movie", body: me.isAdmin
        ? 'Links for TVs are being sent to the Authentik login. Add the /cast/ exception to this site in Nginx Proxy Manager (see the README, "Cast to TV"), then try again.'
        : "The TV couldn't get to the movie. Let an admin know: casting needs one more setting on the server.", ok: 'OK', cancel: false });
    } else {
      toast(`The TV couldn't ${atLoad ? 'start' : 'play'} the movie. Try again; if it keeps happening, restart the TV or Chromecast.`, 'err', 7000);
    }
  }

  function drawCast() {
    const o = $('#castOverlay');
    if (!o) return;
    const on = !!cast.kind && party && cast.movieId === party.movieId;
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
        <div class="row" style="justify-content:center;margin:.4rem 0 0">
          <button type="button" class="sm" data-act="castSeek" data-s="-10" aria-label="Back 10 seconds">−10s</button>
          <button type="button" class="sm primary" data-act="castToggle">${cast.paused ? 'Play' : 'Pause'}</button>
          <button type="button" class="sm" data-act="castSeek" data-s="30" aria-label="Forward 30 seconds">+30s</button>
          ${cast.hasSubs ? `<button type="button" class="sm" data-act="castSubs" aria-pressed="${cast.subs}">Subtitles ${cast.subs ? 'on' : 'off'}</button>` : ''}
          <button type="button" class="sm danger" data-act="castStop">Stop casting</button>
        </div></div>`;
  }

  /** Casting stopped (from here, the TV, or the connection): end the link and carry on here from where the TV was. */
  function castEnded(quiet) {
    if (!cast.kind) return; // already handled (Stop pressed here, then the TV reports it too)
    const pass = cast.pass, at = cast.kind === 'gcast' ? cast.time : null, movieId = cast.movieId, kind = cast.kind;
    Object.assign(cast, { kind: null, pass: null, movieId: null });
    if (pass) api('/api/cast-stop', { method: 'POST', body: { pass } }).catch(() => {});
    drawCast();
    const p = party;
    if (p && p.movieId === movieId) {
      if (at && at > 1) { p.vid.currentTime = at; sendPos(movieId, at); }
      if (kind === 'airplay') { // the link was already ended above; carry on here with the normal player
        const m = S.week && S.week.movie && S.week.movie.id === movieId ? S.week.movie : S.previous && S.previous.movie;
        cast.airplayReady = null;
        airplayUndo(p, m);
      }
    }
    if (!quiet) toast('Stopped casting', 'ok', 2000);
  }

  // ───────────── adaptive streaming: quality levels (Auto, 1080p, 720p, 480p) ─────────────
  const GEAR_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
  // Quality always starts on Auto at the top level (1080p) on every device. A quality picked by hand only lasts until
  // the page is reloaded, so the next visit starts on Auto 1080p again.
  const Q_KEY = 'mc-quality';
  const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const qMem = {};
  const prefGet = (k) => (k in qMem ? qMem[k] : null);
  const prefSet = (k, v) => { qMem[k] = v; };
  try { localStorage.removeItem('mc-quality'); localStorage.removeItem('mc-bandwidth'); } catch { /* left over from an earlier version */ }
  const labelOf = (lv) => { const p = Math.max(lv.height || 0, Math.round(((lv.width || 0) * 9) / 16)); return [2160, 1440, 1080, 720, 480, 360].find((x) => p >= x * 0.9) || 240; };
  let hlsLoading = null;
  function loadHlsLib() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (!hlsLoading) {
      hlsLoading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '/vendor/hls.js';
        s.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('hls.js did not load')));
        s.onerror = () => { hlsLoading = null; s.remove(); reject(new Error('hls.js is not available')); };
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
  function attachVideo(p, m) {
    if (!p || m.prep.status !== 'ready' || !m.hls) return;
    const vid = p.vid;
    const single = () => { if (party !== p) return; destroyHls(p); p.q = null; vid.src = `/stream/${m.id}`; drawQuality(p); };
    // iPhones and iPads: Apple's own player handles the quality levels (Auto) best, and keeps AirPlay working.
    // (hls.js there would need Apple's ManagedMediaSource, which refuses to play unless AirPlay is switched off.)
    if (IS_IOS && vid.canPlayType('application/vnd.apple.mpegurl')) {
      // a fixed quality = that level's own playlist; Auto = the master playlist (Apple's player then picks)
      p.q = { native: true, levels: m.hls.levels.map((label) => ({ label, url: `/hls/${m.id}/v${label}.m3u8` })), master: m.hls.url };
      const pref = prefGet(Q_KEY) || 'auto';
      const fixed = p.q.levels.find((l) => String(l.label) === pref);
      vid.src = fixed ? fixed.url : m.hls.url;
      vid.addEventListener('resize', () => drawQuality(p)); // the picture size tells which level Auto is on
      drawQuality(p);
      return;
    }
    loadHlsLib().then((Hls) => {
      if (party !== p) return;
      if (!Hls.isSupported()) {
        // older iPhones: the phone's own player does Auto by itself (no menu there)
        if (vid.canPlayType('application/vnd.apple.mpegurl')) { vid.src = m.hls.url; return; }
        return single();
      }
      // Auto starts at 1080p. The first chunks are the speed test: if they arrive too slowly, the player steps down
      // straight away; after that it only changes on a hiccup, and only steps back up once the connection has stayed good.
      const hls = new Hls({ startLevel: -1, abrEwmaDefaultEstimate: 12e6, testBandwidth: false, capLevelToPlayerSize: false, maxBufferLength: 30, backBufferLength: 90 });
      p.hls = hls;
      p.q = { levels: [], current: -1 };
      let fatal = 0;
      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        p.q.levels = data.levels.map((lv, i) => ({ i, label: labelOf(lv), bitrate: lv.bitrate }));
        const pref = prefGet(Q_KEY) || 'auto';
        const fixed = p.q.levels.find((l) => String(l.label) === pref);
        const top = p.q.levels.slice().sort((a, b) => b.bitrate - a.bitrate)[0];
        if (fixed) { hls.startLevel = fixed.i; hls.currentLevel = fixed.i; } else { hls.startLevel = top.i; p.q.current = top.i; } // Auto: always 1080p first
        drawQuality(p);
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => { p.q.current = data.level; drawQuality(p); });
      hls.on(Hls.Events.FRAG_LOADED, () => { fatal = 0; });
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (++fatal > 3) return single();
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else single();
      });
      hls.loadSource(m.hls.url);
      hls.attachMedia(vid);
    }).catch(() => single());
  }
  function destroyHls(p) { if (p && p.hls) { try { p.hls.destroy(); } catch { /* ignore */ } p.hls = null; } }

  function drawQuality(p) {
    const wrap = $('#qWrap');
    if (!wrap || party !== p) return;
    const q = p.q;
    if (!q || !q.levels.length) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    const pref = prefGet(Q_KEY) || 'auto';
    const playing = q.native
      ? { label: p.vid.videoHeight ? labelOf({ width: p.vid.videoWidth, height: p.vid.videoHeight }) : Math.max(...q.levels.map((l) => l.label)) }
      : q.levels.find((l) => l.i === q.current);
    const auto = !q.levels.some((l) => String(l.label) === pref);
    $('#qNow').textContent = auto ? (playing ? `Auto · ${playing.label}p` : 'Auto') : `${pref}p`;
    const rows = [{ key: 'auto', text: `Auto${auto && playing ? ` (${playing.label}p)` : ''}` },
      ...q.levels.slice().sort((a, b) => (b.bitrate || b.label) - (a.bitrate || a.label)).map((l) => ({ key: String(l.label), text: `${l.label}p` }))];
    $('#qMenu').innerHTML = rows.map((r) => `<button type="button" role="menuitemradio" aria-checked="${(r.key === 'auto' ? auto : r.key === pref)}" data-q="${r.key}">${esc(r.text)}</button>`).join('');
  }
  function setQuality(key) {
    const p = party;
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
    const vid = p.vid, at = vid.currentTime, wasPaused = vid.paused;
    p.remoteGuard = Date.now() + 5000; // the switch pauses and seeks for a moment: that's not the viewer doing it
    vid.src = url;
    vid.addEventListener('loadedmetadata', () => {
      p.remoteGuard = Date.now() + 3000;
      if (at > 0.5) vid.currentTime = at;
      if (!wasPaused) vid.play().catch(() => {});
    }, { once: true });
    drawQuality(p);
  }
  document.addEventListener('click', (e) => {
    const menu = $('#qMenu'), btn = $('#qBtn');
    if (!menu || !btn) return;
    const opt = e.target.closest('#qMenu [data-q]');
    if (opt) { setQuality(opt.dataset.q); menu.classList.add('hidden'); btn.setAttribute('aria-expanded', 'false'); return; }
    if (e.target.closest('#qBtn')) { const open = menu.classList.toggle('hidden') === false; btn.setAttribute('aria-expanded', String(open)); return; }
    if (!e.target.closest('#qMenu')) { menu.classList.add('hidden'); btn.setAttribute('aria-expanded', 'false'); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const menu = $('#qMenu'); if (menu && !menu.classList.contains('hidden')) { menu.classList.add('hidden'); $('#qBtn').setAttribute('aria-expanded', 'false'); } } });

  // ───────────── watch page layout: resizing and full screen ─────────────
  const FS_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="vertical-align:-2px"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
  const sizeMem = {}; // also kept in memory, for browsers where storage is blocked
  const store = {
    get: (k) => { if (k in sizeMem) return sizeMem[k]; try { return Number(localStorage.getItem(k)) || 0; } catch { return 0; } },
    set: (k, v) => { sizeMem[k] = Math.round(v); try { localStorage.setItem(k, String(Math.round(v))); } catch { /* ignore */ } },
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
  const resizeHintSeen = () => { if (hintSeen) return true; try { return sessionStorage.getItem('mc-resize-hint') === '1'; } catch { return false; } };
  const hideResizeHint = () => {
    if (!hintSeen) { hintSeen = true; try { sessionStorage.setItem('mc-resize-hint', '1'); } catch { /* ignore */ } }
    const h = $('#gripHint'); if (h) h.classList.add('gone');
  };
  const IS_FIREFOX = /firefox\//i.test(navigator.userAgent);
  const SIZE_KEY = 'mc-watch-size';
  const getSize = () => store.get(SIZE_KEY) / 1000; // stored x1000, since the store keeps whole numbers
  function applyLayout() {
    const watch = $('.watch'), main = $('#view'), vid = $('#vid'), chat = $('.chat');
    if (!watch || !main) return;
    const reset = () => { watch.style.width = ''; watch.style.marginLeft = ''; watch.style.gridTemplateColumns = ''; if (vid) vid.style.maxHeight = ''; if (chat) chat.style.height = ''; };
    if (!wideLayout() || document.fullscreenElement || document.webkitFullscreenElement) return reset();
    const cs = getComputedStyle(main);
    const base = main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); // the normal content width
    const maxW = Math.max(base, document.documentElement.clientWidth - 32);
    const solo = watch.classList.contains('solo');
    const s = clamp(getSize(), solo ? -0.45 : -0.2, 1);
    const w = s >= 0 ? base + (maxW - base) * s : base * (1 + s);
    watch.style.width = `${Math.round(w)}px`;
    watch.style.marginLeft = `${Math.round((base - w) / 2)}px`; // stays centred on the page, spilling evenly into both sides
    watch.style.gridTemplateColumns = solo ? '' : `minmax(0, 1fr) ${w > 1300 ? 380 : 340}px`;
    if (vid) vid.style.maxHeight = s > 0 ? `calc(${72 + 23 * s}vh - ${Math.round(90 * s)}px)` : '';
    const pw = $('.player-wrap');
    if (!solo && chat && pw) chat.style.height = `${Math.max(380, pw.offsetHeight + ($('.watchbar') ? $('.watchbar').offsetHeight : 0))}px`;
  }

  function setupLayout() {
    const grip = $('#grip'), watch = $('.watch');
    if (!grip || !watch) return;
    const step = (px) => { // px of drag -> change in size
      const main = $('#view');
      const span = Math.max(200, document.documentElement.clientWidth - 32 - main.clientWidth);
      store.set(SIZE_KEY, clamp(getSize() + px / span, watch.classList.contains('solo') ? -0.45 : -0.2, 1) * 1000);
      applyLayout();
    };
    grip.addEventListener('pointerdown', (e) => {
      if (!wideLayout()) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      let x = e.clientX, y = e.clientY;
      watch.classList.add('resizing');
      const move = (ev) => {
        const d = (ev.clientX - x) + (ev.clientY - y) * 1.78; // dragging right or down makes it bigger
        x = ev.clientX; y = ev.clientY;
        if (d) step(d);
      };
      const up = () => { hideResizeHint(); watch.classList.remove('resizing'); grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('keydown', (e) => {
      if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) hideResizeHint();
      if (['ArrowRight', 'ArrowDown'].includes(e.key)) { e.preventDefault(); step(40); }
      if (['ArrowLeft', 'ArrowUp'].includes(e.key)) { e.preventDefault(); step(-40); }
    });
    grip.addEventListener('dblclick', () => { store.set(SIZE_KEY, 0); applyLayout(); toast('Back to the normal size', 'ok', 1200); });
    const pw = $('.player-wrap');
    if (window.ResizeObserver && pw) new ResizeObserver(() => applyLayout()).observe(pw);

    // full screen: the whole watch area goes full screen, so the chat can be brought up over the movie (hidden at first)
    const fsBtn = $('#fsBtn'), fsChat = $('#fsChat'), fsExit = $('#fsExit'), vid = $('#vid');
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
      fsCatch.addEventListener('click', (e) => { e.stopPropagation(); if (document.fullscreenElement) fsExit.click(); else fsBtn.click(); });
      const placeCatch = () => {
        if (!vid || !IS_FIREFOX || vid.classList.contains('hidden')) { fsCatch.style.display = 'none'; return; }
        fsCatch.style.display = 'block';
        fsCatch.style.left = (vid.offsetLeft + vid.offsetWidth - 40) + 'px';
        fsCatch.style.top = (vid.offsetTop + vid.offsetHeight - 40) + 'px';
      };
      placeCatch();
      if (window.ResizeObserver && vid) new ResizeObserver(placeCatch).observe(vid);
      if (vid) vid.addEventListener('loadedmetadata', placeCatch);
      document.addEventListener('fullscreenchange', () => setTimeout(placeCatch, 60));
    }
    if (vid && watch.webkitRequestFullscreen && !watch.requestFullscreen) vid.addEventListener('webkitbeginfullscreen', () => {
      try { vid.webkitExitFullscreen(); } catch { /* ignore */ }
      setTimeout(() => { try { watch.webkitRequestFullscreen(); } catch { /* ignore */ } }, 50);
    });
    // double-clicking the video uses this full screen too (so the chat button is there), not the browser's video-only one
    if (vid) vid.addEventListener('dblclick', (e) => { e.preventDefault(); if (document.fullscreenElement) fsExit.click(); else fsBtn.click(); });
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
    const leave = () => (document.exitFullscreen ? document.exitFullscreen() : (document.webkitExitFullscreen(), new Promise((r) => setTimeout(r, 350))));
    Promise.resolve().then(leave).then(enter)
      .catch(() => toast('For full screen with the chat button, use the full-screen icon at the top right of the video', 'ok', 5000))
      .finally(() => { fsSwap = false; });
  }
  const onFsChange = () => {
    const fe = document.fullscreenElement || document.webkitFullscreenElement;
    if (fe && fe.id === 'vid' && !IS_FIREFOX && (document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen)) return swapVideoFullscreen();
    const w = $('.watch'); if (w) w.classList.remove('chat-shown'); const b = $('#fsChat'); if (b) { b.textContent = 'Show chat'; b.setAttribute('aria-pressed', 'false'); } applyLayout(); };
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
  window.addEventListener('resize', () => applyLayout());

  function setupParty(m, weekId) {
    const vid = $('#vid');
    const p = { movieId: m.id, weekId, vid, sync: watchMode === 'group', joined: false, inRoom: false, remoteGuard: 0, remoteSeekTarget: null, expect: { play: false, pause: false }, seekTimer: null, lastSaved: 0, members: [], ready: Promise.resolve(), modeSeq: 0 };
    party = p;
    const posKey = 'mc-pos-' + m.id;
    const alive = () => party === p;
    p.lastSent = 0;
    // where you stopped last time, on any device (falls back to this browser's copy if the server can't be reached)
    p.resumeAt = fetch(`/api/movies/${m.id}/position`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : Promise.reject())).then((d) => Number(d.seconds) || 0)
      .catch(() => { try { return Number(localStorage.getItem(posKey)) || 0; } catch { return 0; } });
    const ctl = (action) => { if (alive() && p.sync && p.joined) socket.emit('party:control', { action, time: vid.currentTime }); };

    // A play/pause we caused ourselves (to follow the group) is never sent back, however long the browser took to do it:
    // on a slow connection play() can finish seconds later, and echoing it would drag everyone back to an old position.
    vid.addEventListener('play', () => { if (!alive()) return; if (p.expect.play) { p.expect.play = false; return; } if (Date.now() >= p.remoteGuard) ctl('play'); });
    vid.addEventListener('pause', () => { if (!alive()) return; if (p.expect.pause) { p.expect.pause = false; return; } if (Date.now() >= p.remoteGuard) ctl('pause'); });
    vid.addEventListener('seeked', () => {
      if (!alive()) return;
      if (p.remoteSeekTarget !== null && Math.abs(vid.currentTime - p.remoteSeekTarget) < 1.5) { p.remoteSeekTarget = null; return; }
      if (Date.now() < p.remoteGuard) { p.remoteSeekTarget = null; return; } // a jump we caused while catching up to the room is not the user seeking
      clearTimeout(p.seekTimer);
      p.seekTimer = setTimeout(() => ctl('seek'), 150);
    });
    vid.addEventListener('timeupdate', () => {
      if (Math.abs(vid.currentTime - p.lastSaved) > 5) {
        p.lastSaved = vid.currentTime;
        try { localStorage.setItem(posKey, String(Math.floor(vid.currentTime))); } catch { /* ignore */ }
      }
      if (!vid.paused && Math.abs(vid.currentTime - p.lastSent) >= 15) { p.lastSent = vid.currentTime; sendPos(m.id, vid.currentTime); }
    });
    vid.addEventListener('pause', () => { if (alive() && vid.currentTime > 5 && !vid.ended) { p.lastSent = vid.currentTime; sendPos(m.id, vid.currentTime); } });
    vid.addEventListener('ended', () => { try { localStorage.removeItem(posKey); } catch { /* ignore */ } sendPos(m.id, 0); });
    vid.addEventListener('error', () => {
      const n = $('#partyNote');
      if (n) n.textContent = "Your browser couldn't play this file. MP4 (H.264/AAC) or WebM works best.";
    });
    // tapping only starts this player where the group is; it doesn't send 'play' to everyone
    $('#tap').addEventListener('click', () => { $('#tap').classList.add('hidden'); p.expect.play = true; vid.play().catch(() => { p.expect.play = false; }); });
    $('#chatForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const i = $('#chatInput');
      const t = i.value.trim();
      if (t) socket.emit('chat:send', t);
      i.value = '';
    });
    enterRoom(p);
    if (!p.sync) resumeSolo(p);
  }

  const fmtClock = (sec) => {
    sec = Math.floor(sec);
    const h = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = String(sec % 60).padStart(2, '0');
    return h ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
  };

  /** Save where you are, so another device can pick up from here. */
  function sendPos(movieId, sec, beacon) {
    const url = `/api/movies/${movieId}/position`;
    const body = JSON.stringify({ seconds: Math.max(0, Math.floor(sec)) });
    if (beacon && navigator.sendBeacon) { try { if (navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))) return; } catch { /* fall through */ } }
    fetch(url, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  }
  const flushPos = () => { const p = party; if (p && p.vid && p.vid.currentTime > 5 && !p.vid.ended) sendPos(p.movieId, p.vid.currentTime, true); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushPos(); });
  window.addEventListener('pagehide', flushPos);

  /** Watching solo: start where you stopped last time, on whichever device that was. */
  function resumeSolo(p) {
    p.resumeAt.then((saved) => {
      if (party !== p || p.sync || saved <= 5) return;
      const go = () => {
        if (party !== p || p.sync || p.vid.currentTime > 5) return; // they already started somewhere else
        p.vid.currentTime = saved;
        toast(`Picking up where you left off (${fmtClock(saved)})`, 'ok', 3500);
      };
      if (p.vid.readyState >= 1) go(); else p.vid.addEventListener('loadedmetadata', go, { once: true });
    });
  }

  /** Join the watch page's room: chat and who's here always; playback sync only in group mode. */
  function enterRoom(p) {
    if (party !== p) return;
    clearTimeout(p.seekTimer);
    p.joined = false;
    const seq = ++p.modeSeq;
    const t0 = performance.now();
    socket.emit('party:join', { solo: !p.sync, weekId: p.weekId }, (res) => {
      if (party !== p || seq !== p.modeSeq) return; // the user switched again meanwhile; a newer reply will follow
      const note = $('#partyNote');
      if (!res || res.error) { if (note) note.textContent = (res && res.error) || 'Could not join the room'; return; }
      p.inRoom = true;
      p.members = res.members;
      renderChat(res.chat);
      if (p.sync) catchUp(p, res, t0); else updateNote();
    });
  }

  /** Switch modes without leaving the room, so chat keeps going. */
  function switchSync(p) {
    if (!p.inRoom) return enterRoom(p);
    clearTimeout(p.seekTimer); // a half-finished seek must never reach the room
    p.joined = false;          // nothing the user does is sent until the switch is confirmed
    const seq = ++p.modeSeq;
    const t0 = performance.now();
    socket.emit('party:mode', { sync: p.sync }, (res) => {
      if (party !== p || seq !== p.modeSeq) return;
      if (!res || res.error) { p.inRoom = false; enterRoom(p); return; }
      p.members = res.members;
      if (p.sync) catchUp(p, res, t0); else updateNote();
    });
  }

  /** Just joined the group: follow it, or lead it if nobody else is watching together. Sends nothing while catching up. */
  function catchUp(p, res, t0) {
    const others = res.members.filter((x) => x.id !== me.id && !x.solo).length;
    if (!others) {
      // alone in the group: carry on from wherever this person is (or stopped last time, on any device), and the room follows
      p.joined = true;
      const go = async () => {
        const saved = await p.resumeAt;
        if (party !== p || !p.sync) return;
        if (saved > 5 && p.vid.currentTime < 5) p.vid.currentTime = saved;
        ctlNow(p, p.vid.paused ? 'pause' : 'play');
      };
      if (p.vid.readyState >= 1) go(); else p.vid.addEventListener('loadedmetadata', go, { once: true });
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
    if (party === p && p.sync && p.joined) socket.emit('party:control', { action, time: p.vid.currentTime });
  }

  function applyRemote(st, threshold = 1.5) {
    const p = party;
    if (!p || !p.sync || !st) return;
    const vid = p.vid;
    p.remoteGuard = Date.now() + 800;
    if (Math.abs(vid.currentTime - st.position) > threshold) {
      p.remoteSeekTarget = st.position;
      vid.currentTime = st.position;
    }
    if (st.playing && vid.paused) {
      p.expect.play = true;
      vid.play().then(() => { const t = $('#tap'); if (t) t.classList.add('hidden'); })
        .catch(() => { p.expect.play = false; const t = $('#tap'); if (t) t.classList.remove('hidden'); }); // autoplay blocked: ask for a tap
    } else if (!st.playing && !vid.paused) {
      p.expect.pause = true;
      vid.pause();
    }
  }

  function updateNote() {
    const n = $('#partyNote');
    if (!n || !party) return;
    $$('.seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === (party.sync ? 'group' : 'solo'))));
    const room = $('.watch');
    if (room) room.classList.toggle('solo', !party.sync);
    applyLayout();
    const group = party.members.filter((x) => x.id !== me.id && !x.solo).map((x) => x.username);
    n.textContent = !party.sync
      ? 'Watching solo. Your player is your own and nobody else sees what you do.'
      : group.length ? `Watching with the group: ${group.join(', ')}.`
        : 'Watching with the group. Nobody else is watching together yet; anyone who joins will sync up with you.';
  }

  /** Switch between the synced group room and a private player, on the watch page or before arriving. */
  function setMode(mode) {
    watchMode = mode === 'solo' ? 'solo' : 'group';
    try { localStorage.setItem('mc-watch-mode', watchMode); } catch { /* ignore */ }
    const p = party;
    if (!p) return; // not on the watch page yet: the choice applies when it opens
    const group = watchMode === 'group';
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

  function addChat(msg, bulk) {
    const box = $('#msgs');
    if (!party || !box) return;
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

  function showReaction({ emoji, username }) {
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

  function teardownParty() {
    if (!party) return;
    flushPos();
    const p = party;
    party = null; // handlers check this, so leaving never sends a stray "pause" to the room
    destroyHls(p);
    clearTimeout(p.seekTimer);
    try { socket.emit('party:leave'); } catch { /* ignore */ }
  }

  // ───────────── history ─────────────
  async function renderHistory() {
    view.innerHTML = '<div class="empty">Loading…</div>';
    let rows;
    try { rows = await api('/api/history'); } catch (e) { if (route === 'history') view.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (route !== 'history') return; // the user moved on while this was loading
    if (!rows.length) {
      view.innerHTML = '<div class="empty"><h2>No history yet</h2><p>Finished rounds will show up here with their ratings and reviews.</p></div>';
      return;
    }
    view.innerHTML = `<h2>Past movies</h2><div class="card">${rows.map((r) => `
      <div class="hist">
        ${posterHTML({ title: r.title, posterUrl: r.posterUrl })}
        <div>
          <div class="row"><h3 style="margin:0">${esc(r.title)}</h3><span class="muted">${r.year || ''}</span>${r.runtime ? `<span class="muted small">${runtimeBadge(r.runtime)}</span>` : ''}<span class="badge">${esc(r.genre)}</span></div>
          <div class="muted small">Picked by ${esc(r.picker || 'a former member')} · ${fmtDate(r.pickedAt)}</div>
          <div style="margin:.35rem 0">
            ${r.n ? `${starsHTML(r.avg)} <span class="muted small">${r.avg.toFixed(1)} · ${plural(r.n, 'review')}</span>` : '<span class="muted small">No reviews</span>'}
            ${r.mine ? `<span class="badge">You: ${r.mine}★</span>` : ''}
          </div>
          <p class="muted small">${esc(r.description)}</p>
          <button class="sm" data-act="toggleReviews" data-id="${r.movieId}">Show reviews</button>
          ${S.previous && S.previous.weekId === r.weekId ? `<a class="btn sm" href="#/watch/${r.weekId}">Watch</a> <span class="small" style="color:var(--accent)">${esc(availabilityText(S.previous))}</span>` : ''}
          <div id="hr-${r.movieId}"></div>
        </div>
      </div>`).join('')}</div>`;
  }

  // ───────────── library (admin) ─────────────
  async function renderLibrary() {
    view.innerHTML = '<div class="empty">Loading…</div>';
    if (!me.isAdmin) return renderMemberLibrary();
    try {
      const [files, movies] = await Promise.all([api('/api/admin/files'), api('/api/movies')]);
      lib = { files, movies };
    } catch (e) { if (route === 'library') view.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (route !== 'library') return; // the user moved on while this was loading
    drawLibrary();
  }

  // what a member sees in the Library: what's up to watch now, and everything the club has picked
  async function renderMemberLibrary() {
    let rows;
    try { rows = await api('/api/history'); } catch (e) { if (route === 'library') view.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (route !== 'library') return;
    const cur = S.week && S.week.movie && ['watching', 'awaiting'].includes(S.week.status) ? S.week : null;
    const prev = S.previous;
    const watchable = (r) => prev && r.weekId === prev.weekId;
    const item = (m, extra, btn) => `
      <div class="lib-item">
        ${posterHTML({ title: m.title, posterUrl: m.posterUrl })}
        <div class="grow"><div><b>${esc(m.title)}</b> <span class="muted">${m.year || ''}</span>${m.runtime ? ` <span class="muted small">${runtimeBadge(m.runtime)}</span>` : ''}</div>${extra}</div>
        ${btn}
      </div>`;
    view.innerHTML = `
      <div class="weekhead"><h2>Library</h2></div>
      <p class="muted">The current movie and last round's movie can be watched here. Older movies are removed to free up space, but their reviews stay in History.</p>
      <div class="card lib">
        ${cur ? item(cur.movie, `<div class="muted small">This round's movie</div>`, cur.status === 'watching' ? '<a class="btn sm primary" href="#/watch">Watch</a>' : '<span class="badge">Coming soon</span>') : ''}
        ${rows.map((r) => item(r, `<div class="muted small">${esc(r.genre || '')}${r.picker ? ` · picked by ${esc(r.picker)}` : ''}</div>${watchable(r) && availabilityText(prev) ? `<div class="small" style="color:var(--accent)">${esc(availabilityText(prev))}</div>` : ''}`,
          watchable(r) ? `<a class="btn sm" href="#/watch/${r.weekId}">Watch</a>` : '<span class="muted small">No longer available</span>')).join('')}
        ${!cur && !rows.length ? '<p class="muted">Nothing here yet. Movies show up as the club picks them.</p>' : ''}
      </div>`;
  }

  const thumbHTML = (m) => (m.posterUrl ? `<img class="thumb" src="${esc(m.posterUrl)}" alt="" loading="lazy">` : '<div class="thumb"></div>');

  // an older pick whose file was cleaned up (the current pick, still waiting for its file, is not that)
  const removedFile = (m) => !m.file && m.used && cfg.keepRounds > 0 && !(S && S.week && S.week.movie && S.week.movie.id === m.id);

  function drawLibrary() {
    const { movies } = lib;
    view.innerHTML = `
      <div class="weekhead"><h2>Library</h2><span class="muted">${plural(movies.length, 'movie')} picked so far</span></div>
      <p class="muted">Every movie the club picks lands here. Attach a video file to a new pick, or swap the file on the current one.${cfg.keepRounds ? ` To free up space, the files of older movies (the original and the converted copy) are deleted automatically: ${cfg.keepRounds === 2 ? "only this round's movie and last round's are kept, and members can watch both. Last round's movie is removed when this round ends" : `the last ${cfg.keepRounds} rounds are kept`}. Reviews and history stay.` : ''}</p>
      ${S.previous && availabilityText(S.previous) ? `<p class="small">Last round's movie, <b>${esc(S.previous.movie.title)}</b>: ${esc(availabilityText(S.previous).toLowerCase())}.</p>` : ''}
      <div class="card tablewrap">
        <table>
          <thead><tr><th></th><th>Movie</th><th>File</th><th></th></tr></thead>
          <tbody>${movies.map((m) => `
            <tr>
              <td>${thumbHTML(m)}</td>
              <td><b>${esc(m.title)}</b> <span class="muted">${m.year || ''}</span></td>
              <td>${m.file ? `<span class="small">${esc(m.file)}</span>` : (removedFile(m) ? '<span class="badge">file removed to save space</span>' : '<span class="badge accent">needs a file</span>')}
                ${m.file && !m.fileExists ? '<span class="badge" style="color:var(--danger)">file missing</span>' : (m.file ? prepBadge(m.prep, '') : '')}
                ${m.prep && m.prep.status === 'failed' ? `<div class="small error">${esc(m.prep.error)}</div>` : ''}
                ${m.subs ? `<div class="small muted">${m.subs.has ? `Subtitles: ${m.subs.source === 'embedded' ? 'from inside the video' : esc(m.subs.note || m.subs.name || 'file next to the video')}` : `No subtitles${m.subs.auto ? ` (${esc(m.subs.auto.toLowerCase())})` : ''}`}</div>` : ''}</td>
              <td><div class="actions-cell">
                ${m.file && m.fileExists && m.prep && m.prep.status !== 'preparing' ? `<button class="sm" data-act="prepareAgain" data-id="${m.id}" title="Check the file again and convert it if a browser can't play it">${m.prep.status === 'failed' ? 'Try again' : 'Prepare again'}</button>` : ''}
                ${S.previous && S.previous.movie.id === m.id ? `<a class="btn sm" href="#/watch/${S.previous.weekId}" title="${esc(availabilityText(S.previous))}">Watch</a>` : ''}
                ${S.week && S.week.status === 'watching' && S.week.movie && S.week.movie.id === m.id ? '<a class="btn sm" href="#/watch">Watch</a>' : ''}
                ${m.file && !removedFile(m) ? `<button class="sm" data-act="libSubs" data-id="${m.id}">Subtitles</button>` : ''}
                ${removedFile(m) ? '' : `<button class="sm" data-act="libFile" data-id="${m.id}" data-title="${esc(m.title)}" data-file="${esc(m.file || '')}">${m.file ? 'Change file' : 'Attach file'}</button>`}
              </div></td>
            </tr>`).join('') || '<tr><td colspan="4" class="muted">Nothing here yet. Movies show up as the club picks them.</td></tr>'}
          </tbody>
        </table>
      </div>`;
  }

  // ───────────── subtitles (admin, from the Library) ─────────────
  const SUB_LANGS = [['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt-br', 'Portuguese (Brazil)'], ['pt-pt', 'Portuguese'], ['tl', 'Tagalog'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['zh-cn', 'Chinese (simplified)'], ['ja', 'Japanese'], ['ko', 'Korean'], ['ru', 'Russian'], ['vi', 'Vietnamese']];
  const refreshLibrary = () => { if (route === 'library') renderLibrary(); };
  async function manageSubs(id) {
    const m = (lib && lib.movies || []).find((x) => x.id === id) || { id, title: 'this movie' };
    let info;
    try { info = await api(`/api/movies/${id}/subs`); } catch (e) { return toast(e.message, 'err'); }
    const can = info.search && info.search.configured;
    const now = info.has
      ? `<p><b>This movie has subtitles</b> <span class="muted">${info.source === 'embedded' ? '(from inside the video file)' : `(${esc(info.note || info.name || 'a file next to the video')})`}</span></p>`
      : `<p><b>No subtitles yet.</b>${info.auto ? ` <span class="muted">${esc(info.auto)}.</span>` : ''}</p>`;
    const dlg = modal(`<h3 style="margin-top:0">Subtitles: ${esc(m.title)}</h3>${now}
      <div class="subs-actions">
        <button type="button" class="primary" data-sub="add">Add subtitles</button>
        ${info.has ? '<button type="button" class="danger" data-sub="delete">Delete subtitles</button>' : ''}
      </div>
      <p class="muted small" style="margin-bottom:0">${can ? '<b>Add subtitles</b> searches OpenSubtitles, closest match first, or lets you upload an .srt or .vtt file.' : '<b>Add subtitles</b> uploads an .srt or .vtt file. To search OpenSubtitles instead, add your API key in <b>Settings > Subtitles</b>.'}${info.has ? ' A movie has one set of subtitles, so adding new ones replaces these.' : ''} Members see the change after reloading the player.</p>`,
    null, { cancel: 'Close' });
    const close = () => { const d = $('dialog[open]'); if (d) { d.close(); d.remove(); } };
    $$('[data-sub]').forEach((b) => b.addEventListener('click', async () => {
      const what = b.dataset.sub;
      if (what === 'add') { if (can) { close(); searchSubs(m); } else uploadSubs(m, close); }
      if (what === 'delete') {
        if (!(await ask({ title: 'Delete these subtitles?', body: 'The movie will play without subtitles until you add new ones.', ok: 'Delete', danger: true }))) return;
        try { await api(`/api/movies/${m.id}/subs`, { method: 'DELETE' }); toast('Subtitles deleted', 'ok'); close(); refreshLibrary(); } catch (e) { toast(e.message, 'err'); }
      }
    }));
    return dlg;
  }
  function uploadSubs(m, done) {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.srt,.vtt';
    input.addEventListener('change', async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      if (f.size > 5 * 1024 * 1024) return toast('That file is too big for a subtitle file', 'err');
      const bytes = new Uint8Array(await f.arrayBuffer());
      let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      try {
        await post(`/api/movies/${m.id}/subs/upload`, { name: f.name, data: btoa(bin) });
        toast('Subtitles added', 'ok'); if (done) done(); refreshLibrary();
      } catch (e) { toast(e.message, 'err', 6000); }
    });
    input.click();
  }
  function searchSubs(m, lang = 'en') {
    const langOpts = SUB_LANGS.map(([c, n]) => `<option value="${c}" ${c === lang ? 'selected' : ''}>${n}</option>`).join('');
    modal(`<h3 style="margin-top:0">Find subtitles: ${esc(m.title)}</h3>
      <div class="row" style="gap:.5rem;align-items:flex-end;flex-wrap:wrap">
        <div class="field" style="margin:0"><label for="subLang">Language</label><select id="subLang" name="lang">${langOpts}</select></div>
        <span class="muted small" id="subMeta"></span>
        <button type="button" class="sm" id="subUpload" style="margin-left:auto">Upload a file instead</button>
      </div>
      <div id="subResults" class="sub-results"><p class="muted">Searching OpenSubtitles…</p></div>`,
    async (d) => {
      const fileId = Number(d.pick);
      if (!fileId) throw new Error('Choose subtitles from the list');
      const chosen = (searchSubs.last || []).find((x) => x.fileId === fileId) || {};
      const r = await post(`/api/movies/${m.id}/subs/download`, { fileId, lang: d.lang, release: chosen.release || '' });
      toast(`Subtitles added${r.remaining != null ? `. ${plural(r.remaining, 'download')} left today` : ''}`, 'ok', 5000);
      refreshLibrary();
    }, { wide: true, submit: 'Use selected subtitles' });
    const load = async () => {
      const box = $('#subResults'), meta = $('#subMeta');
      if (!box) return;
      box.innerHTML = '<p class="muted">Searching OpenSubtitles…</p>';
      try {
        const r = await api(`/api/movies/${m.id}/subs/search?lang=${encodeURIComponent($('#subLang').value)}`);
        searchSubs.last = r.results;
        meta.textContent = `${r.hashUsed ? 'Checked against your video file. ' : ''}${r.quota && r.quota.remaining != null ? `${plural(r.quota.remaining, 'download')} left today.` : ''}`;
        box.innerHTML = r.results.length ? r.results.map((x, i) => `
          <label class="sub-row">
            <input type="radio" name="pick" value="${x.fileId}" ${i === 0 ? 'checked' : ''}>
            <span class="grow">
              <b class="sub-rel">${esc(x.release || x.fileName || 'Untitled')}</b>
              ${i === 0 ? '<span class="badge good">Best match</span>' : ''}
              ${x.why.map((w) => `<span class="badge${/exactly|Same release/.test(w) ? ' accent' : ''}">${esc(w)}</span>`).join(' ')}
              <span class="muted small sub-meta">${Number(x.downloads).toLocaleString()} downloads${x.uploaded ? ` · uploaded ${esc(new Date(x.uploaded).toLocaleDateString())}` : ''}${x.fps ? ` · ${x.fps} fps` : ''}</span>
            </span>
          </label>`).join('') : '<p class="muted">No subtitles found in this language. Try another language, or upload a file instead.</p>';
      } catch (e) { box.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
    };
    $('#subLang').addEventListener('change', load);
    $('#subUpload').addEventListener('click', () => uploadSubs(m, () => { const d = $('dialog[open]'); if (d) { d.close(); d.remove(); } }));
    load();
  }

  // ───────────── my settings + welcome questions ─────────────
  const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const fmtDay = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const CHAT_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg>';
  function chatFieldsHTML() {
    const inv = S.club && S.club.discordInvite;
    if (!inv) return '';
    return `
      <fieldset class="choice">
        <legend>Club group chat</legend>
        <p class="muted small" style="margin:0 0 .6rem">The club has a Discord server for chatting about movies. Voting, pick turns and "the movie is ready" are posted there too, so it's an easy way to keep up.</p>
        <a class="btn" href="${esc(inv)}" target="_blank" rel="noopener noreferrer">${CHAT_ICON} Join the club on Discord</a>
      </fieldset>`;
  }
  function breakFieldsHTML() {
    const tomorrow = new Date(Date.now() + 86400e3);
    const until = me.away && me.awayUntil ? isoDay(new Date(me.awayUntil)) : '';
    return `
      <fieldset class="choice">
        <legend>Take a break</legend>
        <input type="hidden" name="breakShown" value="1">
        <p class="muted small" style="margin:0 0 .5rem">Busy stretch of shifts, a vacation, or just need some space? While you're on a break you're <b>skipped for picks</b> (you keep your place in line), you get <b>no reminders</b>, and nobody waits on your vote. You can still watch, vote and review whenever you like, and come back any time.</p>
        <label class="check"><input type="checkbox" name="away" ${me.away ? 'checked' : ''}> I'm taking a break</label>
        <div class="field" style="margin:.4rem 0 0"><label for="pfUntil">Come back automatically on <span class="muted">(optional)</span></label>
          <input id="pfUntil" name="awayUntil" type="date" min="${isoDay(tomorrow)}" value="${until}">
          <span class="muted small">Leave it empty to stay on a break until you switch it off.</span></div>
      </fieldset>`;
  }
  function breakBannerHTML() {
    if (!me.away) return '';
    return `<div class="callout away-banner"><div><b>You're taking a break${me.awayUntil ? ` until ${esc(fmtDay(me.awayUntil))}` : ''}.</b>
      <span class="muted">You're skipped for picks and won't get reminders. Watch, vote or review any time you like.</span></div>
      <button type="button" class="primary sm" data-act="endBreak">I'm back</button></div>`;
  }

  function prefsFieldsHTML(first) {
    const n = S.notify || {};
    const emailNote = n.emailReady ? '' : '<p class="muted small" style="margin:.25rem 0 0">Email reminders are not switched on yet. An admin can set them up in Settings, and yours will start working then.</p>';
    return `
      <fieldset class="choice">
        <legend>Do you want to take turns picking the movie?</legend>
        <label class="radio"><input type="radio" name="rot" value="yes" ${me.inRotation || first ? 'checked' : ''}><span><b>Yes, put me in the pick rotation</b><br><span class="muted small">You'll get a turn to choose a movie, and can skip any turn you don't want.</span></span></label>
        <label class="radio"><input type="radio" name="rot" value="no" ${!me.inRotation && !first ? 'checked' : ''}><span><b>No, I'll just watch, vote and review</b><br><span class="muted small">You still vote on genres and join the watch parties.</span></span></label>
      </fieldset>
      <fieldset class="choice">
        <legend>Email reminders</legend>
        <p class="muted small" style="margin:0 0 .5rem">You'll get an email when <b>genre voting opens</b> for a new round, when <b>it's your turn to pick</b> a movie, and when <b>the movie is ready</b> to watch (with the suggested watch night).</p>
        <label class="check"><input type="checkbox" name="notifyEmail" ${me.notifyEmail || (first && me.contactEmail) ? 'checked' : ''}> Email me these reminders</label>
        <div class="field" style="margin:.4rem 0 .6rem"><label for="pfEmail">Email address</label><input id="pfEmail" name="contactEmail" type="email" autocomplete="email" value="${esc(me.contactEmail)}" placeholder="you@example.com"></div>${emailNote}
        </fieldset>
      ${pushFieldsHTML(first)}
      ${chatFieldsHTML()}
      ${first ? '' : breakFieldsHTML()}
      <p class="muted small" style="margin-top:0">${first ? 'You can change any of this later, any time, from <b>My settings</b> at the top right.' : 'Changes apply right away. Leaving the rotation never affects your votes or reviews.'}</p>`;
  }
  async function savePrefs(d) {
    let pushJob = null;
    const wantPush = d.notifyPush === 'on';
    if (d.pushShown && wantPush !== pushOn) {
      try { localStorage.setItem('vhs-push-offered', '1'); } catch { /* ignore */ }
      pushJob = (wantPush ? enablePush() : disablePush()).then(() => null, (e) => e); // the Allow prompt must open right away
    }
    const body = { inRotation: d.rot === 'yes', notifyEmail: d.notifyEmail === 'on', contactEmail: d.contactEmail };
    if (d.breakShown) { body.away = d.away === 'on'; body.awayUntil = body.away ? (d.awayUntil || '') : ''; }
    const wasAway = me.away;
    await api('/api/me/prefs', { method: 'PUT', body });
    await refresh();
    if (pushJob) {
      const err = await pushJob;
      if (err) { toast(err.message, 'error', 7000); return true; }
      if (wantPush) { toast('Notifications are on for this device', 'ok'); return true; }
    }
    if (d.breakShown && body.away && !wasAway) { toast('Enjoy your break. The club will be here when you get back', 'ok', 4000); return true; }
    if (d.breakShown && !body.away && wasAway) { toast('Welcome back!', 'ok'); return true; }
    return false;
  }
  // first sign-in: a short "how the club works" card, then the settings questions
  // First visit: on a phone that isn't using the installed app yet, ask them to install it before anything else.
  const isPhone = () => isIOS() || /android/i.test(navigator.userAgent);
  const needsInstall = () => isPhone() && !isStandalone();
  const stepLabel = (n) => `<p class="step-of">Step ${needsInstall() ? n : n - 1} of ${needsInstall() ? 3 : 2}</p>`;
  function welcome() { if (needsInstall()) installFirst(); else welcomeIntro(); }
  let installDlg = null;
  function installFirst() {
    const dlg = document.createElement('dialog');
    dlg.className = 'wide intro install-first';
    installDlg = dlg;
    const shareIcon = '<svg class="ios-share" viewBox="0 0 20 24" aria-hidden="true"><path d="M10 15V2.5M5.5 7 10 2.5 14.5 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M6.5 10H4a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 4 22h12a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 16 10h-2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    const draw = () => {
      const ios = isIOS();
      const steps = ios ? [
        ['Tap the Share button', `It looks like ${shareIcon}. In Safari it's at the bottom of the screen (or tap <b>•••</b> first); in Chrome it's at the top right.`],
        ['Tap “Add to Home Screen”', 'Scroll down the list if you don\'t see it, then tap <b>Add</b>.'],
        ['Open VHS Time from your home screen', 'Close this tab and tap the new <b>VHS Time</b> icon. You\'ll sign in once more, then carry on from there.'],
      ] : installPrompt ? [
        ['Tap “Install VHS Time” below', 'Then tap <b>Install</b> when your phone asks.'],
        ['Open VHS Time from your home screen', 'Close this tab and tap the new <b>VHS Time</b> icon, then carry on from there.'],
      ] : [
        ['Open the browser menu', 'In Chrome, tap <b>⋮</b> at the top right. In Samsung Internet, tap <b>≡</b> at the bottom.'],
        ['Tap “Install app” or “Add to Home screen”', 'Then tap <b>Install</b> (or <b>Add</b>).'],
        ['Open VHS Time from your home screen', 'Close this tab and tap the new <b>VHS Time</b> icon, then carry on from there.'],
      ];
      dlg.innerHTML = `${stepLabel(1)}<h3 style="margin-top:0">Wait! Put ${esc(cfg.clubName)} on your home screen first</h3>
        <p class="muted">It opens full screen like a real app, it's easy to find on movie night, and${ios ? " on iPhone it's the <b>only way to get notifications</b>" : ' it gets <b>notifications</b> when voting opens, when it\'s your turn, and when the movie is ready'}. It takes about 20 seconds.</p>
        <ol class="intro-steps">${steps.map(([t, d]) => `<li><b>${t}</b><span>${d}</span></li>`).join('')}</ol>
        <p class="muted small">Don't see it? You may be inside another app's browser (like Discord or Gmail). Open this page in ${ios ? 'Safari' : 'Chrome'} first.</p>
        <div class="row" style="justify-content:flex-end;gap:.5rem;flex-wrap:wrap">
          <button type="button" data-skip>Skip for now</button>
          ${!ios && installPrompt ? '<button type="button" class="primary" data-install>Install VHS Time</button>' : ''}
        </div>`;
      $('[data-skip]', dlg).onclick = () => { installDlg = null; dlg.close(); dlg.remove(); welcomeIntro(); };
      const ib = $('[data-install]', dlg);
      if (ib) ib.onclick = async () => {
        const evt = installPrompt; installPrompt = null; updateInstallUI();
        evt.prompt();
        const { outcome } = await evt.userChoice.catch(() => ({ outcome: 'dismissed' }));
        if (outcome === 'accepted') {
          $('.intro-steps', dlg).outerHTML = '<p class="install-done"><b>Installed!</b> Close this tab and open <b>VHS Time</b> from your home screen to carry on.</p>';
          ib.remove();
          $('[data-skip]', dlg).textContent = 'Keep going here instead';
        } else draw();
      };
    };
    draw();
    installFirst.redraw = () => { if (installDlg === dlg && dlg.open) draw(); };
    document.body.append(dlg);
    dlg.addEventListener('cancel', (e) => e.preventDefault());
    dlg.showModal();
  }

  function welcomeIntro() {
    const days = Number(cfg.intervalDays) || 14;
    const every = days === 14 ? 'two weeks' : days === 7 ? 'week' : `${days} days`;
    const steps = [
      ['A new movie every ' + every, `Each cycle, the whole club watches one movie. Once it's picked, everyone has ${every} to watch it, then the next cycle starts on its own.`],
      ['The group picks a genre', `At the start of every cycle, everyone votes on a genre. ${Number(cfg.voteHours) > 0 ? `Voting stays open for up to ${cfg.voteHours} hours, and the` : 'The'} genre with the most votes wins.`],
      ['Members take turns picking', "One member picks a movie from the winning genre. The turn rotates each cycle, and joining the rotation is optional. You can sit out and just watch."],
      ['Watch together, or whenever', 'Each cycle has a suggested group watch night, sometimes two (you can add them to your calendar), but you can watch any time that fits your schedule. Afterward, rate and review the movie to see what everyone else thought.'],
    ];
    const dlg = document.createElement('dialog');
    dlg.className = 'wide intro';
    dlg.innerHTML = `${stepLabel(2)}<h3 style="margin-top:0">Welcome to ${esc(cfg.clubName)}, ${esc(me.username)}!</h3>
      <p class="muted">Here's how the club works.</p>
      <ol class="intro-steps">${steps.map(([t, d]) => `<li><b>${esc(t)}</b><span>${esc(d)}</span></li>`).join('')}</ol>
      <div class="row" style="justify-content:flex-end"><button type="button" class="primary" data-next>Got it, go to settings</button></div>`;
    document.body.append(dlg);
    dlg.addEventListener('cancel', (e) => e.preventDefault()); // read it first; the button moves on
    $('[data-next]', dlg).onclick = () => { dlg.close(); dlg.remove(); welcomeSettings(); };
    dlg.showModal();
    $('[data-next]', dlg).focus();
  }
  function welcomeSettings() {
    modal(`${stepLabel(3)}<h3 style="margin-top:0">Your settings</h3>
      <p class="muted">A few quick questions before you join in. You can change these any time in <b>My settings</b>.</p>${prefsFieldsHTML(true)}`,
      async (d) => { if (!(await savePrefs(d))) toast("You're all set", 'ok'); }, { required: true, submit: 'Save and continue', wide: true });
  }

  // ───────────── admin settings: email and timing ─────────────
  async function renderAdminSettings() {
    if (!adminSettings) {
      view.innerHTML = '<p class="muted">Loading…</p>';
      try { adminSettings = await api('/api/admin/settings'); } catch (e) { if (route === 'settings') view.innerHTML = `<div class="error">${esc(e.message)}</div>`; return; }
      if (route !== 'settings') return; // the user moved on while this was loading
    }
    const s = adminSettings, m = s.mail;
    setTimeout(loadStatus, 0);
    const status = (ok, onText, offText) => `<span class="badge ${ok ? 'good' : ''}">${ok ? onText : offText}</span>`;
    view.innerHTML = `
      <h2>Settings</h2>
      <div class="card" id="statusCard">${statusHTML(adminStatus)}</div>
      <p class="muted">Members who turn on email reminders (in <b>My settings</b>) are told when genre voting opens, when it's their turn to pick, and when the movie is ready.</p>
      <form id="adminSettingsForm" autocomplete="off">
        <div class="card">
          <div class="row" style="justify-content:space-between"><h3 style="margin:0">Email (SMTP)</h3>${status(s.emailReady, 'Ready', 'Not set up')}</div>
${m.fromEnv ? envMailHTML(m) : `
          <p class="muted small">Works with Gmail or any SMTP server. For Gmail, turn on 2-Step Verification, then create an <b>app password</b> at Google Account &gt; Security &gt; App passwords, and use your full Gmail address as the username.
            <button type="button" class="sm" data-act="gmailPreset">Use Gmail settings</button></p>
          <div class="grid2">
            <div class="field"><label for="sHost">SMTP server</label><input id="sHost" name="host" value="${esc(m.host)}" placeholder="smtp.gmail.com" autocapitalize="off"></div>
            <div class="field"><label for="sPort">Port</label><input id="sPort" name="port" type="number" min="1" max="65535" value="${esc(m.port)}"></div>
            <div class="field"><label for="sSecure">Connection security</label><select id="sSecure" name="secure"><option value="false" ${m.secure ? '' : 'selected'}>STARTTLS (usually port 587)</option><option value="true" ${m.secure ? 'selected' : ''}>SSL/TLS (usually port 465)</option></select></div>
            <div class="field"><label for="sUser">Username</label><input id="sUser" name="user" value="${esc(m.user)}" placeholder="you@gmail.com" autocapitalize="off" autocomplete="off"></div>
            <div class="field"><label for="sPass">App password</label><input id="sPass" name="password" type="password" autocomplete="new-password" placeholder="${m.hasPassword ? '•••••••• saved. Type to replace' : 'Paste the 16-character app password'}"></div>
            <div class="field"><label for="sFromName">From name <span class="muted">(optional)</span></label><input id="sFromName" name="fromName" value="${esc(m.fromName)}" placeholder="${esc(cfg.clubName)}"></div>
            <div class="field"><label for="sFrom">From address <span class="muted">(optional)</span></label><input id="sFrom" name="from" value="${esc(m.from)}" placeholder="Defaults to the username. Gmail may replace it."></div>
          </div>
`}
          <div class="row"><div class="field grow" style="margin:0"><label for="tEmail">Send a test email to</label><input id="tEmail" type="email" value="${esc(me.contactEmail)}" placeholder="you@example.com"></div>
            <button type="button" data-act="testEmail" style="align-self:flex-end">${m.fromEnv ? 'Send test email' : 'Save and send test'}</button></div>
        </div>

        ${videoCardHTML(s.video || { maxMbps: 6, maxHeight: 1080 })}

        ${notifyCardHTML(s.notifyEvents)}
        ${discordCardHTML(s.discord || {})}
        ${radarrCardHTML(s.radarr || {})}
        ${subsCardHTML(s.subtitles)}

        <div class="card">
          <h3 style="margin-top:0">Time limits</h3>
          <div class="grid2">
            <div class="field"><label for="tVote">Hours for genre voting</label><input id="tVote" name="voteHours" type="number" min="0" max="336" value="${esc(s.timing.voteHours ?? 48)}"><span class="muted small">Voting closes after this long even if not everyone has voted; the top genre wins (random if nobody voted). 0 means no time limit.</span></div>
            <div class="field"></div>
            <div class="field"><label for="tHours">Hours to pick a movie</label><input id="tHours" name="pickHours" type="number" min="0" max="720" value="${esc(s.timing.pickHours)}"><span class="muted small">After this long, their turn is skipped to the next person (they keep their place). 0 means no time limit.</span></div>
            <div class="field"><label for="tRemind">Remind them when this many hours are left</label><input id="tRemind" name="remindHoursBefore" type="number" min="0" max="719" value="${esc(s.timing.remindHoursBefore)}"><span class="muted small">0 means no second reminder.</span></div>
          </div>
        </div>
        <div class="error" id="settingsErr"></div>
        <div class="row"><button class="primary">Save settings</button></div>
      </form>`;
  }

  let adminStatus = null;
  const gb = (n) => (n >= 1e12 ? (n / 1e12).toFixed(1) + ' TB' : (n / 1e9).toFixed(n >= 1e11 ? 0 : 1) + ' GB');
  const ago = (iso) => {
    if (!iso) return '';
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
  };
  function diskTile(label, d) {
    if (!d) return `<div class="tile"><h4>${label}</h4><p class="muted">Unknown</p></div>`;
    const used = 1 - d.free / d.total, low = d.free < 20e9 || d.free / d.total < 0.1;
    return `<div class="tile"><h4>${label}</h4><b>${gb(d.free)} free</b> <span class="muted small">of ${gb(d.total)}</span>
      <div class="meter ${low ? 'warn' : ''}"><i style="width:${Math.round(used * 100)}%"></i></div>${low ? '<p class="small error">Running low. A converted movie can take several GB.</p>' : ''}</div>`;
  }
  function statusHTML(st) {
    if (!st) return '<div class="row" style="justify-content:space-between"><h3 style="margin:0">Status</h3></div><p class="muted">Loading…</p>';
    const c = st.conversion, e = st.email, cl = st.cleanup;
    const badge = (ok, t) => `<span class="badge ${ok ? 'good' : 'late'}">${t}</span>`;
    const conv = c.active ? `<b>Preparing “${esc(c.active.title)}”</b> · ${c.active.progress}%<div class="meter"><i style="width:${c.active.progress}%"></i></div>` : '<b>Idle</b>';
    return `
      <div class="row" style="justify-content:space-between"><h3 style="margin:0">Status</h3><button type="button" class="sm" data-act="refreshStatus">Refresh</button></div>
      <div class="status-grid" style="margin-top:.75rem">
        ${diskTile('Media folder', st.disk.media)}
        ${diskTile('App data and converted copies', st.disk.data)}
        <div class="tile"><h4>Video preparation</h4>${conv}${c.limits ? `<p class="small muted">Limit: ${c.limits.maxHeight ? c.limits.maxHeight + 'p' : 'original size'} · ${c.limits.maxMbps ? c.limits.maxMbps + ' Mbps' : 'no bitrate limit'}${c.limits.ladder !== false ? ' · plus 720p and 480p' : ''}</p>` : ''}${c.queued ? `<p class="small muted">${c.queued} more waiting</p>` : ''}
          <p class="small">${c.ffmpeg ? (c.ffmpeg.ok ? badge(true, 'ffmpeg ok') : badge(false, 'no ffmpeg')) : ''} ${c.gpu ? (c.gpu.off ? '<span class="badge">CPU</span>' : badge(c.gpu.ok, c.gpu.ok ? 'GPU ok' : 'GPU failed')) : ''}</p>
          ${c.gpu && !c.gpu.ok && !c.gpu.off ? `<p class="small error">${esc(c.gpu.message)}</p>` : ''}
          ${c.failed.length ? `<p class="small error">Could not prepare: ${esc(c.failed.map((f) => f.title).join(', '))}</p>` : ''}</div>
        <div class="tile"><h4>Email</h4>${e.ready ? badge(true, 'Set up') : badge(false, 'Not set up')}
          ${e.last ? `<p class="small ${e.last.ok ? 'muted' : 'error'}">Last ${e.last.ok ? 'sent' : 'failed'} ${ago(e.last.at)}${e.last.ok ? '' : `: ${esc(e.last.error)}`}</p>` : '<p class="small muted">Nothing sent since the app started.</p>'}</div>
        <div class="tile"><h4>Discord</h4>${st.discord.ready ? badge(true, 'Posting') : '<span class="badge">Off</span>'}
          ${st.discord.last ? `<p class="small ${st.discord.last.ok ? 'muted' : 'error'}">Last post ${st.discord.last.ok ? 'worked' : 'failed'} ${ago(st.discord.last.at)}${st.discord.last.ok ? '' : `: ${esc(st.discord.last.error)}`}</p>` : ''}</div>
        ${st.radarr ? `<div class="tile"><h4>Radarr</h4>${st.radarr.on ? badge(true, 'On') : `<span class="badge">${st.radarr.configured ? 'Off' : 'Not set up'}</span>`}
          ${st.radarr.last ? `<p class="small ${st.radarr.last.ok ? 'muted' : 'error'}">${st.radarr.last.ok ? `Reached ${ago(st.radarr.last.at)}` : `Problem ${ago(st.radarr.last.at)}: ${esc(st.radarr.last.error)}`}</p>` : ''}
          <p class="small muted">Library mount: ${st.radarr.library ? 'found' : 'not mounted'}</p>
          ${st.radarr.on && st.radarr.problems && st.radarr.problems.list.length ? radarrProblemsHTML(st.radarr.problems.list, false) : ''}</div>` : ''}
        ${st.casts ? `<div class="tile"><h4>Cast to TV</h4>${st.casts.length ? `<b>${plural(st.casts.length, 'live link')}</b>
          ${st.casts.slice(0, 4).map((c) => `<p class="small muted" style="margin:.15rem 0">${esc(c.username)} · ${esc(c.title)}${c.inUse ? ' · <span style="color:var(--accent)">playing</span>' : ''} · until ${esc(new Date(c.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</p>`).join('')}
          <button type="button" class="sm danger" data-act="revokeCasts" style="margin-top:.3rem">Revoke all</button>` : '<b>None</b> <span class="muted small">no TV links in use</span>'}
          <div><button type="button" class="sm" data-act="testCastRoute" style="margin-top:.4rem">Test TV links</button></div></div>` : ''}
        <div class="tile"><h4>Cleanup</h4>${cl.enabled ? `<b>On</b> <span class="muted small">keeps the last ${cl.keepRounds} rounds</span>` : '<b>Off</b>'}
          ${cl.last ? `<p class="small muted">Checked ${ago(cl.last.at)}${cl.last.removed.length ? `, removed ${esc(cl.last.removed.join(', '))}` : ', nothing to remove'}</p>` : ''}</div>
        ${st.visitor ? `<div class="tile"><h4>Visitor addresses</h4>${st.visitor.private
          ? `${badge(false, 'Check setup')}<p class="small">The app sees you as <b>${esc(st.visitor.ip)}</b>, a private network address. If you're on your home network, that's expected: check again from a phone on mobile data. If it's still private there, the app sees every member as the same address. ${st.visitor.trustProxy ? 'Add your other proxy hops to <code>TRUST_PROXY</code> (e.g. <code>2</code>).' : 'Set <code>TRUST_PROXY=true</code> in <code>.env</code>.'}</p>`
          : `${badge(true, 'Working')}<p class="small muted">The app sees you as ${esc(st.visitor.ip)}${st.visitor.viaCloudflare ? ', from Cloudflare' : ''}. Each member is told apart correctly.</p>`}</div>` : ''}
        <div class="tile"><h4>App</h4><b>Up ${st.uptimeSec < 3600 ? Math.round(st.uptimeSec / 60) + ' min' : st.uptimeSec < 86400 ? Math.round(st.uptimeSec / 3600) + ' h' : Math.round(st.uptimeSec / 86400) + ' days'}</b> <span class="muted small">v${esc(st.version)}</span>
          <p class="small">${st.tmdb ? badge(true, 'TMDB ok') : badge(false, 'No TMDB key')}</p>
          <p class="small muted">Watch nights: alternate Thu/Fri at ${((st.watchNight.hour + 11) % 12) + 1} ${st.watchNight.hour < 12 ? 'AM' : 'PM'}, ${esc(st.watchNight.timezone)}</p></div>
      </div>`;
  }
  async function loadStatus() {
    try { adminStatus = await api('/api/admin/status'); } catch { return; }
    const box = $('#statusCard');
    if (box && route === 'settings') box.innerHTML = statusHTML(adminStatus);
  }

  function envMailHTML(m) {
    return `
          <p class="muted small">These settings come from the server's <code>.env</code> file, so they can't be changed here. To change them, edit <code>SMTP_HOST</code>, <code>SMTP_USER</code>, <code>SMTP_PASSWORD</code> and the rest in <code>.env</code>, then recreate the container.</p>
          <div class="grid2">
            <div class="field"><label>SMTP server</label><input value="${esc(m.host)}:${esc(m.port)} (${m.secure ? 'SSL/TLS' : 'STARTTLS'})" disabled></div>
            <div class="field"><label>Username</label><input value="${esc(m.user)}" disabled></div>
            <div class="field"><label>Password</label><input value="${m.hasPassword ? 'Set in .env' : 'Missing: add SMTP_PASSWORD to .env'}" disabled></div>
            <div class="field"><label>From</label><input value="${esc(m.fromName ? `${m.fromName} <${m.from || m.user}>` : (m.from || m.user))}" disabled></div>
          </div>`;
  }

  function videoCardHTML(v) {
    const sizes = [[0, 'Keep the original size'], [2160, '4K (2160p)'], [1440, '1440p'], [1080, '1080p (recommended)'], [720, '720p'], [480, '480p']];
    return `
        <div class="card">
          <h3 style="margin-top:0">Video quality for streaming</h3>
          <p class="muted small">Big rips are re-encoded into a smaller copy so lots of people can watch at once without buffering. Your original file is never changed.
            Each viewer streams at up to this rate, so <b>10 people need about 10 × the limit</b> of upload speed. For 1080p: <b>6 Mbps</b> looks good and leaves plenty of headroom (recommended), 8 to 10 is excellent, and below 4 dark or grainy scenes start to look blocky.</p>
          <div class="grid2">
            <div class="field"><label for="vMbps">Maximum bitrate (Mbps)</label><input id="vMbps" name="maxMbps" type="number" min="0" max="100" step="0.5" value="${esc(v.maxMbps)}">
              <span class="muted small">Files above this are made smaller. 0 means no limit.</span></div>
            <div class="field"><label for="vHeight">Maximum picture size</label><select id="vHeight" name="maxHeight">${sizes.map(([h, l]) => `<option value="${h}" ${Number(v.maxHeight) === h ? 'selected' : ''}>${l}</option>`).join('')}</select>
              <span class="muted small">Larger video (like 4K) is scaled down to this.</span></div>
          </div>
          <label class="check" style="margin:.25rem 0 .6rem"><input type="checkbox" name="vLadder" ${v.ladder !== false ? 'checked' : ''}> <span>Also make <b>720p and 480p versions</b> for weaker connections <span class="muted">(the player switches by itself on Auto, and viewers can pick a quality. Takes a bit longer to prepare and about 60% more space.)</span></span></label>
          <p class="muted small" style="margin:0">Applies to files attached from now on. To redo one already attached, use <b>Prepare again</b> in the Library.</p>
        </div>`;
  }

  function discordCardHTML(d) {
    const ev = d.events || {}, labels = d.eventLabels || {};
    return `
        <div class="card">
          <div class="row" style="justify-content:space-between"><h3 style="margin:0">Discord</h3><span class="badge ${d.ready ? 'good' : ''}">${d.ready ? 'Posting' : d.hasWebhook ? 'Off' : 'Not set up'}</span></div>
          <p class="muted small">Club updates are posted to a channel in your Discord server. Voting and picking still happen here; Discord is where people hear about it.
            To get a webhook: in Discord open <b>Server Settings &gt; Integrations &gt; Webhooks &gt; New Webhook</b>, choose the channel, then <b>Copy Webhook URL</b>.</p>
          <label class="check"><input type="checkbox" name="dEnabled" ${d.enabled ? 'checked' : ''}> Post club updates to Discord</label>
          <div class="grid2" style="margin-top:.5rem">
            <div class="field"><label for="dWebhook">Webhook URL</label><input id="dWebhook" name="dWebhook" type="password" autocomplete="off" autocapitalize="off" ${d.webhookFromEnv ? 'disabled' : ''} placeholder="${d.webhookFromEnv ? 'Set in .env (DISCORD_WEBHOOK_URL)' : d.hasWebhook ? '•••••••• saved. Paste a new one to replace' : 'https://discord.com/api/webhooks/…'}">
              ${d.envWebhookBad ? '<span class="small error">DISCORD_WEBHOOK_URL in .env is not a valid webhook URL.</span>' : d.webhookFromEnv ? '<span class="muted small">Set in .env. To change it, edit DISCORD_WEBHOOK_URL and recreate the container.</span>' : ''}</div>
            <div class="field"><label for="dInvite">Invite link for members <span class="muted">(optional)</span></label><input id="dInvite" name="dInvite" value="${esc(d.invite || '')}" placeholder="https://discord.gg/…" autocapitalize="off" ${d.inviteFromEnv ? 'disabled' : ''}>
              <span class="muted small">${d.inviteFromEnv ? 'Set in .env (DISCORD_INVITE).' : 'Shown to members when they join and in My settings. In Discord, use <b>Invite People</b> and set the link to never expire.'}</span></div>
          </div>
          <fieldset class="choice events" style="margin-top:.25rem"><legend>Post when</legend>
            ${Object.keys(labels).map((k) => `<label class="check"><input type="checkbox" name="ev_${k}" ${ev[k] !== false ? 'checked' : ''}> <span>${esc(labels[k])}</span></label>`).join('')}
            <label class="check" style="margin-top:.4rem"><input type="checkbox" name="dPing" ${d.ping ? 'checked' : ''}> <span>Notify everyone online (<code>@here</code>) when voting opens and when the movie is ready</span></label>
          </fieldset>
          <div class="row"><button type="button" data-act="testDiscord">Save and send a test message</button></div>
        </div>`;
  }

  // Radarr problems (from the 5-minute health check), shown wherever an admin would look
  function radarrProblemsHTML(list, checkBtn) {
    if (!list) return '';
    if (!list.length) return checkBtn ? `<p class="small" style="margin:.2rem 0 .6rem"><span class="badge good">No problems found</span> <button type="button" class="sm link" data-act="checkRadarr">Check now</button></p>` : '';
    return `<div class="problems">${list.map((p) => `<p class="${p.level === 'error' ? 'error' : 'warn'} small" style="margin:.15rem 0">${p.level === 'error' ? '⚠' : '•'} ${esc(p.text)}</p>`).join('')}
      ${checkBtn ? '<button type="button" class="sm" data-act="checkRadarr" style="margin-top:.4rem">Check again</button>' : ''}</div>`;
  }

  // ── Radarr (admin settings) ──
  let radarrMeta = null; // { version, profiles, rootFolders, library } from "Test connection"
  function radarrCardHTML(r) {
    const meta = radarrMeta || {};
    const profiles = meta.profiles || [];
    const roots = meta.rootFolders || [];
    const opt = (list, val, label) => list.map((x) => `<option value="${esc(x.id ?? x.path)}" ${String(x.id ?? x.path) === String(val ?? '') ? 'selected' : ''}>${esc(x.name ?? x.path)}</option>`).join('')
      + (val && !list.some((x) => String(x.id ?? x.path) === String(val)) ? `<option value="${esc(val)}" selected>${esc(label(val))}</option>` : '');
    const lib = r.library || {};
    return `
        <div class="card" id="radarrCard">
          <div class="row" style="justify-content:space-between"><h3 style="margin:0">Radarr (get movies automatically)</h3><span class="badge ${r.ready ? 'good' : ''}">${r.ready ? 'On' : r.configured ? 'Off' : 'Not set up'}</span></div>
          <p class="muted small">When a movie is picked, Radarr gets it for you. If it's already in your library, the file is copied over. If not, Radarr downloads it straight into the VHS Time folder, using the quality profile you choose here.
            Then it's converted and the round opens by itself. You can always still add a file by hand, and that stops Radarr for that movie.</p>
          ${r.ready || (r.problems && r.problems.at) ? radarrProblemsHTML((r.problems && r.problems.at) ? r.problems.list : null, true) : ''}
          <label class="check"><input type="checkbox" name="rEnabled" ${r.enabled ? 'checked' : ''}> Get picked movies with Radarr</label>
          <div class="grid2" style="margin-top:.5rem">
            <div class="field"><label for="rUrl">Radarr address</label><input id="rUrl" name="rUrl" value="${esc(r.url || '')}" placeholder="http://192.168.1.50:7878" autocapitalize="off" ${r.urlFromEnv ? 'disabled' : ''}>
              <span class="muted small">${r.urlFromEnv ? 'Set in .env (RADARR_URL).' : "The local address, not through Authentik. Include the port."}</span></div>
            <div class="field"><label for="rKey">API key</label><input id="rKey" name="rKey" type="password" autocomplete="off" autocapitalize="off" ${r.keyFromEnv ? 'disabled' : ''} placeholder="${r.keyFromEnv ? 'Set in .env (RADARR_API_KEY)' : r.hasApiKey ? '•••••••• saved. Paste a new one to replace' : 'Radarr: Settings > General > Security'}"></div>
          </div>
          <div class="row"><button type="button" data-act="testRadarr">Test connection${profiles.length ? '' : ' and load profiles'}</button>
            <span class="muted small" id="radarrInfo">${meta.version ? `Connected to Radarr ${esc(meta.version)}.` : ''}</span></div>
          <div class="grid2">
            <div class="field"><label for="rProfile">Quality profile</label><select id="rProfile" name="rProfile"><option value="">Choose…</option>${opt(profiles, r.profileId, (v) => `Profile #${v}`)}</select>
              <span class="muted small">Used for club downloads. The guide suggests one named "VHS Time".</span></div>
            <div class="field"><label for="rProfile2">Second profile <span class="muted">(optional)</span></label><select id="rProfile2" name="rProfile2"><option value="">None</option>${opt(profiles, r.fallbackProfileId, (v) => `Profile #${v}`)}</select>
              <span class="muted small">Tried if the first finds nothing for a while.</span></div>
            <div class="field"><label for="rFallbackH">Switch to the second profile after (hours)</label><input id="rFallbackH" name="rFallbackH" type="number" min="1" max="168" value="${esc(r.fallbackAfterHours ?? 6)}"></div>
            <div class="field"><label for="rMax">Largest download allowed (GB)</label><input id="rMax" name="rMax" type="number" min="0" max="500" step="0.5" value="${esc(r.maxSizeGB ?? 16)}">
              <span class="muted small">A bigger release is cancelled and blocked, and Radarr looks for another. 0 means no limit.</span></div>
            <div class="field"><label for="rRoot">VHS Time folder, as Radarr sees it</label><select id="rRoot" name="rRoot"><option value="">Choose…</option>${opt(roots, r.rootFolder, (v) => v)}</select>
              <span class="muted small">Add VHS Time's media folder to Radarr as a root folder first (Settings > Media Management).</span></div>
            <div class="field"><label for="rLib">Your movie library, as Radarr sees it</label><select id="rLib" name="rLib"><option value="">None</option>${opt(roots, r.libraryPath, (v) => v)}</select>
              <span class="muted small">${lib.mounted ? `Mounted here at <code>${esc(lib.path)}</code> (read-only).` : `Not mounted yet: add your library to the compose file as <code>${esc(lib.path || '/library')}</code>, read-only.`}</span></div>
            <div class="field"><label for="rRetry">Search again every (hours)</label><input id="rRetry" name="rRetry" type="number" min="1" max="72" value="${esc(r.retrySearchHours ?? 6)}"></div>
            <div class="field"><label for="rAlert">Email the admins if nothing is found after (hours)</label><input id="rAlert" name="rAlert" type="number" min="1" max="336" value="${esc(r.alertAfterHours ?? 12)}"></div>
          </div>
          <fieldset class="choice events"><legend>Behavior</legend>
            <label class="check"><input type="checkbox" name="rAuto" ${r.autoStart !== false ? 'checked' : ''}> <span>Start as soon as a movie is picked <span class="muted">(off: press "Get it with Radarr" yourself)</span></span></label>
            <label class="check"><input type="checkbox" name="rUseLib" ${r.useLibrary !== false ? 'checked' : ''}> <span>Use movies already in my library (copied over, any quality)</span></label>
            <label class="check"><input type="checkbox" name="rDelete" ${r.deleteOriginal !== false ? 'checked' : ''}> <span>After converting, delete the downloaded or copied original <span class="muted">(files you add by hand are never deleted)</span></span></label>
            <label class="check"><input type="checkbox" name="rForget" ${r.removeAfterImport !== false ? 'checked' : ''}> <span>Remove the movie from Radarr once it's handed over <span class="muted">(keeps your Radarr list clean and stops re-downloads after cleanup)</span></span></label>
          </fieldset>
          ${r.last && r.last.error ? `<p class="small error">Last problem: ${esc(r.last.error)}</p>` : ''}
        </div>`;
  }

  /** Admin Settings > Notifications: which events send an email and which send a phone/browser notification. */
  function notifyCardHTML(n) {
    if (!n) return '';
    const rows = Object.entries(n.events).map(([k, e]) => `<tr>
        <th scope="row">${esc(e.label)}<span class="muted small">${esc(e.who)}</span></th>
        <td><label class="ne-box"><input type="checkbox" name="ne_${k}_email" ${n.on[k].email ? 'checked' : ''} aria-label="${esc(e.label)}: email"></label></td>
        <td><label class="ne-box"><input type="checkbox" name="ne_${k}_push" ${n.on[k].push ? 'checked' : ''} aria-label="${esc(e.label)}: notification"></label></td>
      </tr>`).join('');
    return `<div class="card">
        <h3 style="margin-top:0">Notifications</h3>
        <p class="muted small" style="margin-top:0">Choose which events send an email and which send a phone or browser notification. Changes apply from the next event. Members' own choices still count: email only goes to members with reminders on, and notifications only to devices that turned them on. <b>Email members</b>, <b>Notify members</b> and test messages always send. When the pick reminder goes out is set under <b>Time limits</b>.</p>
        <table class="ne-table">
          <thead><tr><th scope="col">Event</th><th scope="col">Email</th><th scope="col">Push</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  function subsCardHTML(o) {
    if (!o) return '';
    return `<div class="card">
        <div class="row" style="justify-content:space-between"><h3 style="margin:0">Subtitles (OpenSubtitles)</h3><span class="badge ${o.configured ? 'good' : ''}">${o.configured ? 'Set up' : 'Not set up'}</span></div>
        <p class="muted small">Lets you search OpenSubtitles from <b>Library > Subtitles</b>, closest match first, and adds the one you choose next to the video. You need a free account at opensubtitles.com: then <b>Profile > API consumers > New consumer</b> gives you an API key. Adding your username and password is recommended: downloads then count against your account (about 20 a day on a free one).</p>
        <div class="grid2">
          <div class="field"><label for="osKey">API key</label><input id="osKey" name="osKey" type="password" autocomplete="off" autocapitalize="off" ${o.keyFromEnv ? 'disabled' : ''} placeholder="${o.keyFromEnv ? 'Set in .env (OPENSUBTITLES_API_KEY)' : o.hasApiKey ? 'Saved. Type a new one to replace it' : ''}"></div>
          <div class="field"><label for="osUser">Username <span class="muted">(recommended)</span></label><input id="osUser" name="osUser" autocomplete="off" autocapitalize="off" value="${esc(o.username || '')}" ${o.userFromEnv ? 'disabled' : ''}></div>
          <div class="field"><label for="osPass">Password</label><input id="osPass" name="osPass" type="password" autocomplete="new-password" ${o.passFromEnv ? 'disabled' : ''} placeholder="${o.passFromEnv ? 'Set in .env (OPENSUBTITLES_PASSWORD)' : o.hasPassword ? 'Saved. Type a new one to replace it' : ''}"></div>
        </div>
        <label class="check" style="margin:.2rem 0 .6rem"><input type="checkbox" name="osAuto" ${o.auto ? 'checked' : ''}> Add English subtitles automatically when a movie is prepared</label>
        <p class="muted small" style="margin-top:-.4rem">Only when the movie has none, and only a close match: one OpenSubtitles recognizes as your exact file, or one made for the same kind of release (Blu-ray, WEB, DVD). Otherwise it's skipped and you can add subtitles yourself from the Library.</p>
        <div class="row"><button type="button" data-act="testSubs">Test connection</button><span class="muted small" id="subsInfo">${o.quota && o.quota.remaining != null ? `${plural(o.quota.remaining, 'download')} left today (as of the last download).` : ''}</span></div>
      </div>`;
  }

  function readAdminForm() {
    const f = $('#adminSettingsForm');
    const fd = new FormData(f);
    const envMail = adminSettings && adminSettings.mail && adminSettings.mail.fromEnv;
    return {
      ...(envMail ? {} : {
        mail: { host: fd.get('host').trim(), port: Number(fd.get('port')), secure: fd.get('secure') === 'true', user: fd.get('user').trim(), from: fd.get('from').trim(), fromName: fd.get('fromName').trim() },
        password: fd.get('password'),
      }),
      timing: { voteHours: Number(fd.get('voteHours')), pickHours: Number(fd.get('pickHours')), remindHoursBefore: Number(fd.get('remindHoursBefore')) },
      video: { maxMbps: Number(fd.get('maxMbps')), maxHeight: Number(fd.get('maxHeight')), ladder: fd.get('vLadder') === 'on' },
      radarr: {
        enabled: fd.get('rEnabled') === 'on', ...(adminSettings.radarr && adminSettings.radarr.urlFromEnv ? {} : { url: (fd.get('rUrl') || '').trim() }),
        apiKey: (fd.get('rKey') || '').trim(), profileId: Number(fd.get('rProfile')) || null, fallbackProfileId: Number(fd.get('rProfile2')) || null,
        fallbackAfterHours: Number(fd.get('rFallbackH')), maxSizeGB: Number(fd.get('rMax')), rootFolder: fd.get('rRoot') || '', libraryPath: fd.get('rLib') || '',
        retrySearchHours: Number(fd.get('rRetry')), alertAfterHours: Number(fd.get('rAlert')),
        autoStart: fd.get('rAuto') === 'on', useLibrary: fd.get('rUseLib') === 'on', deleteOriginal: fd.get('rDelete') === 'on', removeAfterImport: fd.get('rForget') === 'on',
      },
      subtitles: {
        ...(adminSettings.subtitles && adminSettings.subtitles.keyFromEnv ? {} : { apiKey: (fd.get('osKey') || '').trim() }),
        ...(adminSettings.subtitles && adminSettings.subtitles.userFromEnv ? {} : { username: (fd.get('osUser') || '').trim() }),
        ...(adminSettings.subtitles && adminSettings.subtitles.passFromEnv ? {} : { password: fd.get('osPass') || '' }),
        auto: fd.get('osAuto') === 'on',
      },
      notifyEvents: Object.fromEntries(Object.keys(((adminSettings.notifyEvents || {}).events) || {}).map((k) => [k, { email: fd.get(`ne_${k}_email`) === 'on', push: fd.get(`ne_${k}_push`) === 'on' }])),
      discord: {
        enabled: fd.get('dEnabled') === 'on', ...(adminSettings.discord && adminSettings.discord.inviteFromEnv ? {} : { invite: (fd.get('dInvite') || '').trim() }), webhook: (fd.get('dWebhook') || '').trim(), ping: fd.get('dPing') === 'on',
        events: Object.fromEntries(Object.keys((adminSettings.discord || {}).eventLabels || {}).map((k) => [k, fd.get('ev_' + k) === 'on'])),
      },
    };
  }
  async function saveAdminSettings() {
    adminSettings = await api('/api/admin/settings', { method: 'PUT', body: readAdminForm() });
    await refresh(); // the rest of the app shows whether email is ready
  }
  const keepDraft = () => { const d = readAdminForm(); if (d.mail) adminSettings.mail = { ...adminSettings.mail, ...d.mail }; adminSettings.timing = d.timing; adminSettings.video = d.video; if (adminSettings.notifyEvents) adminSettings.notifyEvents = { ...adminSettings.notifyEvents, on: d.notifyEvents }; const { webhook, ...dc } = d.discord; adminSettings.discord = { ...adminSettings.discord, ...dc }; const { apiKey, ...rc } = d.radarr; adminSettings.radarr = { ...adminSettings.radarr, ...rc }; };

  // ───────────── streams (admin): who is watching, and how much bandwidth it takes ─────────────
  let streamsTimer = null, streamsData = null, streamsHover = null;
  const fmtRate = (bps) => (bps >= 1e6 ? `${(bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1)} Mbps` : bps >= 1e3 ? `${Math.round(bps / 1e3)} kbps` : `${Math.round(bps)} bps`);
  const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.round(n / 1e3)} kB`);
  const fmtAgo = (iso) => { const s = Math.round((Date.now() - Date.parse(iso)) / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`; };
  function stopStreams() { clearInterval(streamsTimer); streamsTimer = null; streamsData = null; }
  async function renderStreams() {
    stopStreams();
    view.innerHTML = '<div class="empty">Loading…</div>';
    const load = async () => {
      try { streamsData = await api('/api/admin/streams'); } catch (e) { if (route === 'streams' && !streamsData) view.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
      if (route === 'streams') drawStreams();
    };
    await load();
    streamsTimer = setInterval(() => { if (route !== 'streams') return stopStreams(); if (document.visibilityState === 'visible') load(); }, 3000);
  }

  /** Line chart: one series (bits per second over time), recessive grid, crosshair + tooltip on hover. */
  function lineChart(series, { w = 760, h = 220, id, small = false, yMax } = {}) {
    if (!series.length) return `<div class="muted small" style="padding:1rem 0">No data yet: it fills in every few seconds.</div>`;
    const padL = small ? 0 : 56, padB = small ? 0 : 24, padT = small ? 2 : 10, padR = small ? 0 : 8;
    const t0 = series[0][0], t1 = Math.max(series[series.length - 1][0], t0 + 1);
    // Scale to normal traffic, not to the odd burst: a reverse proxy reading ahead (e.g. Nginx Proxy Manager filling its
    // buffer) can briefly pull hundreds of Mbps from the app, which would squash the rest of the line flat. Bursts far
    // above the usual level are cut off at the top edge and marked; hovering still shows their real value.
    const vals = series.map((p) => p[1]).filter((v) => v > 0).sort((a, b) => a - b);
    const peak = vals.length ? vals[vals.length - 1] : 0;
    const usual = vals.length ? vals[Math.floor(0.9 * (vals.length - 1))] : 0;
    const floor = Math.max(yMax || 0, 1e6);
    const capped = Math.max(floor, usual * 1.6);
    const clip = peak > capped * 2;
    const top = (clip ? capped : Math.max(floor, peak)) * 1.15;
    // nice round ticks in Mbps
    const stepM = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500].find((s) => (top / 1e6) / s <= 4) || 1000;
    const ticks = []; for (let v = 0; v <= top / 1e6; v += stepM) ticks.push(v * 1e6);
    const X = (t) => padL + ((t - t0) / (t1 - t0)) * (w - padL - padR), Y = (v) => padT + (1 - v / top) * (h - padT - padB);
    const line = series.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(Math.min(p[1], top)).toFixed(1)}`).join('');
    const spikes = clip && !small ? series.filter((p) => p[1] > top) : [];
    const peakAt = clip ? series.find((p) => p[1] === peak) : null;
    const area = `${line}L${X(series[series.length - 1][0]).toFixed(1)},${Y(0)}L${X(series[0][0]).toFixed(1)},${Y(0)}Z`;
    const timeLbl = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return `<svg class="chart ${small ? 'spark' : ''}" ${id ? `id="${id}"` : ''} viewBox="0 0 ${w} ${h}" role="img" aria-label="Bandwidth over time"
        data-t0="${t0}" data-t1="${t1}" data-top="${top}" data-padl="${padL}" data-padr="${padR}" data-padt="${padT}" data-padb="${padB}" data-w="${w}" data-h="${h}">
      ${small ? '' : ticks.map((v) => `<line class="grid" x1="${padL}" x2="${w - padR}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${padL - 8}" y="${Y(v) + 4}" text-anchor="end">${v / 1e6} Mbps</text>`).join('')}
      ${small ? '' : `<text class="axis" x="${padL}" y="${h - 6}">${timeLbl(t0)}</text><text class="axis" x="${w - padR}" y="${h - 6}" text-anchor="end">${timeLbl(t1)}</text>`}
      <path class="area" d="${area}"/><path class="line" d="${line}"/>
      ${spikes.map((p) => `<path class="spike" d="M${X(p[0]).toFixed(1)},${padT - 1}l-4,7h8z"><title>${fmtRate(p[1])}</title></path>`).join('')}
      ${small ? '' : '<line class="xhair hidden" y1="0" y2="0"/><circle class="dot hidden" r="4"/>'}
    </svg>${clip && !small ? `<p class="muted small chart-note">▲ Short bursts above ${fmtRate(top)} are cut off so the rest stays readable (highest ${fmtRate(peak)} at ${new Date(peakAt[0]).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}). They're usually your reverse proxy reading ahead from the app over the local network, not internet traffic. Hover to see any point's real value.</p>` : ''}`;
  }

  function drawStreams() {
    const d = streamsData;
    if (!d) return;
    const live = d.streams.filter((s) => s.active), recent = d.streams.filter((s) => !s.active);
    const tv = live.filter((s) => s.kind === 'tv').length;
    const tile = (label, value, note) => `<div class="tile"><h4>${label}</h4><div class="hero-num">${value}</div>${note ? `<p class="small muted">${note}</p>` : ''}</div>`;
    const row = (s) => `
        <tr class="${s.active ? '' : 'dim'}">
          <td><b>${esc(s.username)}</b><div class="muted small">${s.kind === 'tv' ? `${TV_ICON} ${esc(s.device)}` : esc(s.device)}</div></td>
          <td>${esc(s.title)}${s.quality ? `<div class="muted small">${esc(s.quality)}</div>` : ''}</td>
          <td class="num"><b>${s.active ? fmtRate(s.bps) : '—'}</b><div class="muted small">avg ${fmtRate(s.avgBps)}</div></td>
          <td class="spark-cell">${lineChart(s.series, { w: 160, h: 36, small: true, yMax: 8e6 })}</td>
          <td class="num">${fmtBytes(s.bytes)}</td>
          <td class="muted small">${s.active ? `for ${fmtAgo(s.since)}` : `stopped ${fmtAgo(s.lastSeen)} ago`}</td>
        </tr>`;
    const keepScroll = window.scrollY;
    view.innerHTML = `
      <div class="weekhead"><h2>Streams</h2><span class="muted small">Live, updates every few seconds. Counting since ${esc(new Date(d.since).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}.</span></div>
      <div class="status-grid streams-tiles">
        ${tile('Live bandwidth', fmtRate(d.totalBps), `${live.length ? `about ${fmtRate(live.length ? d.totalBps / live.length : 0)} per stream` : 'nobody is downloading right now'}`)}
        ${tile('Streams', String(live.length), `${tv ? `${tv} on a TV · ` : ''}${recent.length} recently stopped`)}
        ${tile('On the Watch page', String(d.viewers.length), d.viewers.length ? `${d.viewers.filter((v) => v.mode === 'group').length} with the group, ${d.viewers.filter((v) => v.mode === 'solo').length} solo` : 'nobody right now')}
        ${tile('Peak', fmtRate(d.peak.bps), d.peak.at ? `at ${esc(new Date(d.peak.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}, including short bursts` : '')}
        ${tile('Sent', fmtBytes(d.sentTotal), 'since the app started')}
      </div>
      <div class="card">
        <div class="row" style="justify-content:space-between;margin:0 0 .4rem"><h3 style="margin:0">Total bandwidth, last 30 minutes</h3><span class="muted small" id="chartTip"></span></div>
        <div class="chart-wrap">${lineChart(d.series, { id: 'totalChart', w: Math.max(320, Math.round((view.clientWidth || 800) - 48)) })}</div>
      </div>
      <div class="card tablewrap">
        <h3 style="margin-top:0">Streams</h3>
        <table class="streams">
          <thead><tr><th>Member</th><th>Movie</th><th class="num">Now</th><th>Last 10 minutes</th><th class="num">Sent</th><th></th></tr></thead>
          <tbody>${[...live, ...recent].map(row).join('') || '<tr><td colspan="6" class="muted">No video has been sent recently.</td></tr>'}</tbody>
        </table>
        <p class="muted small" style="margin:.6rem 0 0">A stream shows here while video is downloading. Players download ahead, so someone watching can look idle for a minute while their buffer is full. "On the Watch page" counts everyone with the player open, paused or not. Each viewer uses up to about ${esc(d.limits.maxMbps || 6)} Mbps at 1080p, less on 720p and 480p.</p>
      </div>
      ${d.viewers.length ? `<div class="card"><h3 style="margin-top:0">On the Watch page</h3>${d.viewers.map((v) => `<p class="small" style="margin:.2rem 0"><b>${esc(v.username)}</b> · ${esc(v.title || '')} · ${v.mode === 'group' ? 'with the group' : 'solo'} <span class="muted">· ${esc(v.device)}</span></p>`).join('')}</div>` : ''}`;
    window.scrollTo(0, keepScroll);
    hookChart();
  }

  // hover: crosshair + the value at that moment
  function hookChart() {
    const svg = $('#totalChart'), tip = $('#chartTip');
    if (!svg || !streamsData) return;
    const pts = streamsData.series, ds = svg.dataset;
    const show = (clientX) => {
      const r = svg.getBoundingClientRect();
      const x = ((clientX - r.left) / r.width) * Number(ds.w);
      const t = Number(ds.t0) + ((x - Number(ds.padl)) / (Number(ds.w) - Number(ds.padl) - Number(ds.padr))) * (Number(ds.t1) - Number(ds.t0));
      let best = pts[0];
      for (const p of pts) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
      const X = Number(ds.padl) + ((best[0] - Number(ds.t0)) / (Number(ds.t1) - Number(ds.t0))) * (Number(ds.w) - Number(ds.padl) - Number(ds.padr));
      const Y = Number(ds.padt) + (1 - Math.min(best[1], Number(ds.top)) / Number(ds.top)) * (Number(ds.h) - Number(ds.padt) - Number(ds.padb));
      const xh = $('.xhair', svg), dot = $('.dot', svg);
      xh.setAttribute('x1', X); xh.setAttribute('x2', X); xh.setAttribute('y1', ds.padt); xh.setAttribute('y2', Number(ds.h) - Number(ds.padb));
      dot.setAttribute('cx', X); dot.setAttribute('cy', Y);
      xh.classList.remove('hidden'); dot.classList.remove('hidden');
      tip.textContent = `${new Date(best[0]).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })} · ${fmtRate(best[1])}${best[1] > Number(ds.top) ? ' (burst, cut off on the chart)' : ''}`;
      streamsHover = clientX;
    };
    const hide = () => { $$('.xhair, .dot', svg).forEach((e) => e.classList.add('hidden')); tip.textContent = ''; streamsHover = null; };
    svg.addEventListener('pointermove', (e) => show(e.clientX));
    svg.addEventListener('pointerleave', hide);
    if (streamsHover != null) show(streamsHover); // keep the crosshair where it was across refreshes
  }

  // ───────────── members (admin) ─────────────
  function renderMembers() {
    const provider = esc(cfg.authName || 'Authentik');
    const rows = S.members.map((m, i) => `
      <tr>
        <td class="muted">${i + 1}</td>
        <td><span class="dot ${m.online ? 'on' : ''}" title="${m.online ? 'online' : 'offline'}"></span><b>${esc(m.username)}</b>
          ${m.isAdmin ? '<span class="badge accent">admin</span>' : ''} ${m.id === me.id ? '<span class="badge">you</span>' : ''} ${m.away ? '<span class="badge">on a break</span>' : ''}</td>
        <td><label class="switch"><input type="checkbox" data-act="toggleActive" data-id="${m.id}" ${m.active ? 'checked' : ''}> In rotation</label></td>
        <td><div class="actions-cell">
          <button class="sm" data-act="move" data-id="${m.id}" data-dir="up" aria-label="Move ${esc(m.username)} up" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="sm" data-act="move" data-id="${m.id}" data-dir="down" aria-label="Move ${esc(m.username)} down" ${i === S.members.length - 1 ? 'disabled' : ''}>↓</button>
          ${m.id === me.id ? '' : `<button class="sm danger" data-act="removeMember" data-id="${m.id}" data-name="${esc(m.username)}">Remove</button>`}
        </div></td>
      </tr>`).join('');
    view.innerHTML = `
      <div class="row" style="justify-content:space-between;align-items:center"><h2>Members</h2><div class="row" style="gap:.5rem"><button type="button" data-act="pushMembers">🔔 Notify members</button><button type="button" data-act="emailMembers">✉ Email members</button></div></div>
      <p class="muted">Everyone appears here the first time they sign in with ${provider}, at the back of the line. The order is the pick rotation: whoever is first (and in the rotation) picks next. Picking sends you to the back of the line; skipping keeps your place for next time. Members who are out of the rotation can still watch, vote and review.</p>
      <div class="card tablewrap"><table><thead><tr><th>#</th><th>Member</th><th>Picks</th><th>Order</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="muted small">Accounts, passwords and admin access are managed in ${provider}: admins are the members of the admin group you set in <code>.env</code>, and their status updates each time they sign in. <b>Remove</b> takes someone out of the club here; to stop them signing back in, also take away their access to the application in ${provider}.</p>`;
  }

  // ───────────── actions ─────────────
  const actions = {
    async logout() { await post('/api/logout'); try { sessionStorage.setItem('mc-signed-out', '1'); } catch { /* ignore */ } location.reload(); },
    async startWeek() { await post('/api/week/start'); await refresh(); },
    async vote(el) { await post('/api/week/vote', { genre: el.dataset.genre }); await refresh(); },
    async closeVoting() { await post('/api/week/close-voting'); await refresh(); },
    async reopenVoting() { if (await ask({ title: 'Vote again?', body: 'This throws out the current genre and votes.', ok: 'Vote again', danger: true })) { await post('/api/week/reopen-voting'); await refresh(); } },
    gmailPreset() { $('#sHost').value = 'smtp.gmail.com'; $('#sPort').value = 587; $('#sSecure').value = 'false'; toast('Gmail settings filled in. Add your address and app password', 'ok'); },
    async testEmail() {
      const to = $('#tEmail').value.trim();
      await saveAdminSettings(); await renderAdminSettings();
      const r = await post('/api/admin/settings/test-email', { to });
      toast(`Test email sent to ${r.to}. Check the inbox`, 'ok', 6000);
    },
    async testDiscord() {
      await saveAdminSettings(); await renderAdminSettings();
      await post('/api/admin/settings/test-discord');
      toast('Test message posted. Check your Discord channel', 'ok', 6000);
    },
    async testRadarr() {
      const d = readAdminForm().radarr;
      keepDraft();
      const info = $('#radarrInfo'); if (info) info.textContent = 'Connecting…';
      try {
        radarrMeta = await post('/api/admin/radarr/test', { ...(d.url !== undefined ? { url: d.url } : {}), apiKey: d.apiKey });
      } catch (e) { if (info) info.textContent = ''; throw e; }
      adminSettings = { ...adminSettings, radarr: { ...adminSettings.radarr, hasApiKey: true, configured: true, problems: { at: new Date().toISOString(), list: radarrMeta.health || [] } } };
      renderAdminSettings();
      toast(`Connected to Radarr ${radarrMeta.version}. Choose the profile and folders, then Save`, 'ok', 5000);
    },
    async checkRadarr() {
      const r = await post('/api/admin/radarr/health');
      if (adminSettings && adminSettings.radarr) adminSettings.radarr.problems = r;
      if (route === 'settings') { keepDraft(); renderAdminSettings(); } else await refresh();
      toast(r.list.length ? `Radarr: ${r.list.length} problem${r.list.length === 1 ? '' : 's'} found` : 'Radarr: no problems found', r.list.length ? 'err' : 'ok', 4000);
    },
    async fetchMovie(el) { await post(`/api/movies/${el.dataset.id}/fetch`); toast('Radarr is on it', 'ok'); await refresh(); },
    async stopFetch(el) {
      if (!(await ask({ title: 'Stop Radarr for this movie?', body: 'Any download in progress is cancelled and removed from Radarr. You can add the file by hand, or start Radarr again.', ok: 'Stop', danger: true }))) return;
      await post(`/api/movies/${el.dataset.id}/fetch/stop`); await refresh();
    },
    async testCastRoute() {
      const ok = await castRouteOk();
      if (ok) toast('TV links work: /cast/ reaches the app without the login', 'ok', 5000);
      else if (ok === false) await ask({ title: 'TV links are blocked', body: '/cast/ links are being sent to the Authentik login, so TVs can\'t play anything. Add the /cast/ block to this site\'s Advanced settings in Nginx Proxy Manager (README, "Cast to TV").', ok: 'OK', cancel: false });
      else toast("Couldn't test TV links from here (the request didn't reach the app). Check the /cast/ rule in Nginx Proxy Manager.", 'err', 6000);
    },
    async revokeCasts() {
      if (!(await ask({ title: 'Revoke all cast links?', body: 'Anything playing on a TV stops within seconds. Members can start casting again.', ok: 'Revoke all', danger: true }))) return;
      const r = await post('/api/admin/cast/revoke-all');
      toast(`Revoked ${plural(r.revoked, 'link')}`, 'ok'); await loadStatus();
    },
    async refreshStatus() { await loadStatus(); toast('Status updated', 'ok', 1500); },
    addToCalendar(el, e) {
      if (!window.__demo) return; // the real app just follows the link; phones open their calendar
      e.preventDefault();
      toast('In the real app this downloads a calendar file (.ics) with a reminder an hour before', 'ok', 5000);
    },
    libSubs(el) { manageSubs(Number(el.dataset.id)); },
    async testSubs() {
      const info = $('#subsInfo');
      info.textContent = 'Checking…';
      try {
        const body = { apiKey: ($('#osKey') && $('#osKey').value.trim()) || undefined, username: $('#osUser') && !$('#osUser').disabled ? $('#osUser').value.trim() : undefined, password: ($('#osPass') && $('#osPass').value) || undefined };
        const r = await post('/api/admin/subtitles/test', body);
        info.textContent = `Connected${r.signedIn ? `, signed in${r.level ? ` (${r.level})` : ''}` : ' (not signed in: fewer downloads a day)'}${r.remaining != null ? `. ${plural(r.remaining, 'download')} left today.` : '.'}`;
        adminSettings.subtitles = { ...(adminSettings.subtitles || {}), configured: true, hasApiKey: true };
      } catch (e) { info.textContent = e.message; }
    },
    async testPush() {
      try {
        const r = await api('/api/push/test', { method: 'POST' });
        toast(r.sent ? 'Sent. It should pop up in a few seconds' : "Couldn't send it. Turn notifications off and on again in My settings", r.sent ? 'ok' : 'error', 5000);
      } catch (e) { toast(e.message, 'error'); }
    },
    async installApp() {
      if (!installPrompt) return;
      installPrompt.prompt();
      const choice = await installPrompt.userChoice.catch(() => null);
      installPrompt = null;
      updateInstallUI();
      if (choice && choice.outcome === 'accepted') toast('Installed. Look for VHS Time on your home screen', 'ok');
    },
    async endBreak() {
      await api('/api/me/prefs', { method: 'PUT', body: { inRotation: me.inRotation, notifyEmail: me.notifyEmail, contactEmail: me.contactEmail, away: false } });
      await refresh();
      toast('Welcome back!', 'ok');
    },
    mySettings() { modal(`<h3 style="margin-top:0">My settings</h3>${prefsFieldsHTML(false)}${installHTML()}`, async (d) => { if (!(await savePrefs(d))) toast('Saved', 'ok'); }, { wide: true }); },
    async setPicker() {
      const sel = $('#handTo');
      if (!sel || !sel.value) { toast('Choose who should pick', 'err'); return; }
      const name = sel.options[sel.selectedIndex].dataset.name;
      if (!(await ask({ title: `Make it ${name}'s turn to pick?`, body: `They'll be notified, and get a fresh ${(S.week.picking && S.week.picking.pickHours) || 48} hours.`, ok: 'Hand over' }))) return;
      await post('/api/week/set-picker', { userId: Number(sel.value) });
      handToChoice = '';
      toast(`It's ${name}'s turn`, 'ok');
      await refresh();
    },
    async resetSkips() { await post('/api/week/reset-skips'); await refresh(); },
    async skip() { if (await ask({ title: 'Skip your turn?', body: 'You keep your place in line for next time.', ok: 'Skip' })) { await post('/api/week/skip'); await refresh(); } },
    async pick(el) {
      const card = el.closest('.mcard');
      const poster = card && card.querySelector('.poster');
      const meta = card && card.querySelector('.muted.small');
      const ok = await ask({
        title: 'Pick this movie?',
        html: poster || meta ? `<div class="ask-movie">${poster ? poster.outerHTML : ''}<div><b>${esc(el.dataset.title)}</b>${meta ? `<div class="muted small">${meta.innerHTML}</div>` : ''}</div></div>` : `<p style="margin:0"><b>${esc(el.dataset.title)}</b></p>`,
        ok: 'Pick',
      });
      if (!ok) return;
      await post('/api/week/pick', { tmdbId: Number(el.dataset.id) });
      await refresh();
      await ask({ title: 'Great pick!', body: readyNote(), ok: 'OK', cancel: false });
    },
    async loadMore() { await runSearch(false); },
    async unpick() {
      if (!(await ask({ title: 'Change the pick?', body: 'The same person gets to choose again. A movie with no file is dropped from the library.', ok: 'Change the pick', danger: true }))) return;
      await post('/api/week/unpick');
      attachChoice = '';
      await refresh();
    },
    async prepareAgain(el) {
      const live = S.week && S.week.status === 'watching' && S.week.movie && String(S.week.movie.id) === String(el.dataset.id);
      if (live && !(await ask({ title: 'Prepare it again?', body: 'The club is watching this movie right now. Checking it again stops playback for everyone until it is ready.', ok: 'Prepare again', danger: true }))) return;
      await post(`/api/movies/${el.dataset.id}/prepare`);
      toast('Checking the video…', 'ok', 1800);
      if (route === 'library') await renderLibrary(); else await refresh();
    },
    async rescanAttach() { await fillFileSelect('attachFile'); toast('Media folder rescanned', 'ok', 1500); },
    async finishWeek() {
      if (!(await ask({ title: 'Finish the current round now?', body: 'Voting opens for the next one right away.', ok: 'Finish round' }))) return;
      await post('/api/week/finish');
      await refresh();
    },

    star(el) {
      draft.rating = Number(el.dataset.v);
      $$('.starpick button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) <= draft.rating));
    },
    react(el) { if (socket && party) socket.emit('party:reaction', el.dataset.e); },

    async toggleReviews(el) {
      const box = $('#hr-' + el.dataset.id);
      if (box.innerHTML) { box.innerHTML = ''; el.textContent = 'Show reviews'; return; }
      const r = await api(`/api/movies/${el.dataset.id}/reviews`);
      box.innerHTML = `<div style="margin-top:.5rem">${reviewsHTML(r)}</div>`;
      el.textContent = 'Hide reviews';
    },

    mode(el) { setMode(el.dataset.mode); },
    async cast() { await startCast(); },
    castToggle() { if (cast.rc) cast.rc.playOrPause(); },
    castSeek(el) { if (!cast.rp) return; cast.rp.currentTime = Math.max(0, (cast.rp.currentTime || 0) + Number(el.dataset.s)); cast.rc.seek(); },
    castSubs() {
      const s = window.cast && window.cast.framework.CastContext.getInstance().getCurrentSession();
      const media = s && s.getMediaSession();
      if (!media) return;
      cast.subs = !cast.subs;
      media.editTracksInfo(new window.chrome.cast.media.EditTracksInfoRequest(cast.subs ? [1] : [], castSubStyle()), () => drawCast(), () => { cast.subs = !cast.subs; toast("Subtitles couldn't be changed on the TV", 'err'); });
      drawCast();
    },
    castStop() { const s = window.cast && window.cast.framework.CastContext.getInstance(); if (s) s.endCurrentSession(true); castEnded(); },
    libFile(el) {
      const cur = el.dataset.file;
      const opts = lib.files.videos.filter((f) => !f.inLibrary || f.file === cur);
      modal(`<h3>${esc(el.dataset.title)}</h3>
        <div class="field"><label for="mfile">Video file</label>
          <select id="mfile" name="file" required><option value="">Choose a file…</option>${opts.map((f) => `<option value="${esc(f.file)}" ${f.file === cur ? 'selected' : ''}>${esc(f.file)}</option>`).join('')}</select></div>`,
      async (f) => { await api('/api/movies/' + el.dataset.id, { method: 'PUT', body: { file: f.file } }); toast('Saved', 'ok'); await renderLibrary(); await refresh(); });
    },
    async toggleActive(el) {
      try { await api('/api/members/' + el.dataset.id, { method: 'PATCH', body: { active: el.checked } }); }
      catch (e) { el.checked = !el.checked; throw e; }
    },
    async emailMembers() {
      const a = await api('/api/admin/email/audience');
      if (!a.ready) { await ask({ title: 'Email is not set up yet', body: 'Add the SMTP details first (Settings > Email, or SMTP_ in .env).', ok: 'OK', cancel: false }); return; }
      const none = a.members.filter((m) => !m.hasEmail).map((m) => m.username);
      modal(`<h3 style="margin-top:0">Email members</h3>
        <fieldset class="choice"><legend>Send to</legend>
          <label class="check"><input type="radio" name="audience" value="reminders" checked> <span>Members with email reminders on <span class="muted">(${a.reminders.length})</span></span></label>
          <label class="check"><input type="radio" name="audience" value="all"> <span>Everyone with an email address <span class="muted">(${a.all.length}, not counting anyone on a break)</span></span></label>
          <label class="check"><input type="radio" name="audience" value="selected"> <span>Choose members…</span></label>
          <div id="emailPick" class="email-pick hidden">${a.members.map((m) => `<label class="check"><input type="checkbox" value="${m.id}" ${m.hasEmail ? '' : 'disabled'}> ${esc(m.username)}${m.hasEmail ? '' : ' <span class="muted small">(no email address)</span>'}${m.away ? ' <span class="muted small">(on a break)</span>' : ''}</label>`).join('')}</div>
        </fieldset>
        <div class="field"><label for="eSubj">Subject</label><input id="eSubj" name="subject" maxlength="150" required placeholder="e.g. Movie night moved to Saturday"></div>
        <div class="field"><label for="eBody">Message</label><textarea id="eBody" name="body" rows="7" maxlength="5000" required></textarea>
          <span class="muted small">Each member gets their own copy, so nobody sees who else got it. Your name and the club's link are added at the end${me.contactEmail ? ', and replies come to you' : ''}.</span></div>
        ${none.length ? `<p class="muted small" style="margin:0">No email address on file: ${esc(none.join(', '))}. They can add one in My settings.</p>` : ''}`,
      async (d) => {
        const ids = $$('#emailPick input:checked').map((x) => Number(x.value));
        const n = d.audience === 'selected' ? ids.length : d.audience === 'all' ? a.all.length : a.reminders.length;
        if (!n) throw new Error(d.audience === 'selected' ? 'Choose at least one member' : 'Nobody in that group has an email address');
        if (!(await ask({ title: `Send to ${plural(n, 'member')}?`, body: `“${d.subject}”`, ok: 'Send' }))) throw new Error('Not sent');
        const r = await post('/api/admin/email', { subject: d.subject, body: d.body, audience: d.audience, userIds: ids });
        toast(r.failed.length ? `Sent to ${r.sent}; couldn't reach ${r.failed.join(', ')}` : `Sent to ${plural(r.sent, 'member')}`, r.failed.length ? 'err' : 'ok', 5000);
      }, { wide: true, submit: 'Send…' });
      for (const r of $$('input[name="audience"]')) r.addEventListener('change', () => $('#emailPick').classList.toggle('hidden', $('input[name="audience"]:checked').value !== 'selected'));
    },
    async pushMembers() {
      const a = await api('/api/admin/push/audience');
      const off = a.members.filter((m) => !m.devices).map((m) => m.username);
      modal(`<h3 style="margin-top:0">Notify members</h3>
        <fieldset class="choice"><legend>Send to</legend>
          <label class="check"><input type="radio" name="audience" value="all" checked> <span>Everyone with notifications on <span class="muted">(${a.all.length}, not counting anyone on a break)</span></span></label>
          <label class="check"><input type="radio" name="audience" value="selected"> <span>Choose members…</span></label>
          <div id="pushPick" class="email-pick hidden">${a.members.map((m) => `<label class="check"><input type="checkbox" value="${m.id}" ${m.devices ? '' : 'disabled'}> ${esc(m.username)}${m.devices ? (m.devices > 1 ? ` <span class="muted small">(${m.devices} devices)</span>` : '') : ' <span class="muted small">(notifications off)</span>'}${m.away ? ' <span class="muted small">(on a break)</span>' : ''}</label>`).join('')}</div>
        </fieldset>
        <div class="field"><label for="pTitle">Title</label><input id="pTitle" name="title" maxlength="80" required placeholder="e.g. Movie night moved to Saturday"></div>
        <div class="field"><label for="pBody">Message</label><textarea id="pBody" name="body" rows="3" maxlength="300" required></textarea>
          <span class="muted small">It pops up on their phone or computer like any app's notification, and tapping it opens the club. Keep it short: phones show the first line or two. Your name is added at the end.</span></div>
        ${off.length ? `<p class="muted small" style="margin:0">Notifications off: ${esc(off.join(', '))}. They can turn them on in My settings.</p>` : ''}`,
      async (d) => {
        const ids = $$('#pushPick input:checked').map((x) => Number(x.value));
        const n = d.audience === 'selected' ? ids.length : a.all.length;
        if (!n) throw new Error(d.audience === 'selected' ? 'Choose at least one member' : 'Nobody has notifications turned on yet');
        if (!(await ask({ title: `Notify ${plural(n, 'member')}?`, body: `“${d.title}”`, ok: 'Send' }))) throw new Error('Not sent');
        const r = await post('/api/admin/push', { title: d.title, body: d.body, audience: d.audience, userIds: ids });
        const bad = r.failed ? ` ${plural(r.failed, 'device')} couldn't be reached.` : '';
        toast(`Sent to ${plural(r.members, 'member')} (${plural(r.sent, 'device')}).${bad}`, r.failed ? 'err' : 'ok', 6000);
      }, { wide: true, submit: 'Send…' });
      for (const r of $$('input[name="audience"]')) r.addEventListener('change', () => $('#pushPick').classList.toggle('hidden', $('input[name="audience"]:checked').value !== 'selected'));
    },
    async removeMember(el) {
      const name = el.dataset.name;
      const ok = await ask({
        title: `Remove ${name} from the club?`,
        body: `This deletes ${name}'s votes, reviews and saved spots in movies, and signs them out everywhere. Their chat messages stay, without a name. This can't be undone.\n\nIf ${name} can still sign in with ${cfg.authName || 'Authentik'}, they'll come back as a brand-new member, so also remove or deactivate them there.`,
        ok: `Remove ${name}`, danger: true,
      });
      if (!ok) return;
      await api(`/api/members/${el.dataset.id}`, { method: 'DELETE' });
      toast(`${name} was removed`, 'ok');
      await refresh();
    },
    async move(el) { await post(`/api/members/${el.dataset.id}/move`, { dir: el.dataset.dir }); await refresh(); },
    async secondNightSet(el) {
      await api('/api/week/second-night', { method: 'PUT', body: { at: el.dataset.at } });
      toast('Second watch night added', 'ok'); await refresh();
    },
    secondNightEdit() { const f = $('#secondNightForm'); if (f) { snForm.open = true; snForm.value = ''; f.classList.remove('hidden'); $('#sn2', f).focus(); } },
    secondNightCancel() { const f = $('#secondNightForm'); snForm.open = false; if (f) f.classList.add('hidden'); },
    async secondNightRemove() {
      if (!(await ask({ title: 'Remove the second watch night?', ok: 'Remove', danger: true }))) return;
      await api('/api/week/second-night', { method: 'PUT', body: { at: null } });
      toast('Second watch night removed', 'ok'); await refresh();
    },
  };
  document.addEventListener('submit', async (e) => {
    if (e.target.id !== 'secondNightForm') return;
    e.preventDefault();
    const v = $('#sn2').value;
    if (!v) return;
    try {
      await api('/api/week/second-night', { method: 'PUT', body: { at: new Date(v).toISOString() } }); // the browser reads it as local time
      snForm.open = false; toast('Second watch night saved', 'ok'); await refresh();
    } catch (er) { toast(er.message, 'err'); }
  });

  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || !actions[el.dataset.act]) return;
    try { await actions[el.dataset.act](el, e); } catch (er) { toast(er.message, 'err'); }
  });

  document.addEventListener('input', (e) => {
    if (e.target.id === 'rvBody') draft.body = e.target.value;
    else if (e.target.id === 'pickQ') {
      ps.q = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => runSearch(true), 400);
    }
  });
  document.addEventListener('input', (e) => { if (e.target.id === 'sn2') snForm.value = e.target.value; });
  document.addEventListener('change', (e) => { if (e.target.id === 'attachFile') attachChoice = e.target.value; if (e.target.id === 'handTo') handToChoice = e.target.value; });

  document.addEventListener('submit', async (e) => {
    const f = e.target;
    if (f.id === 'adminSettingsForm') {
      e.preventDefault();
      try { await saveAdminSettings(); await renderAdminSettings(); toast('Settings saved', 'ok'); }
      catch (er) { $('#settingsErr').textContent = er.message; }
    } else if (f.id === 'reviewForm') {
      e.preventDefault();
      if (!draft.rating) return toast('Pick a star rating first', 'err');
      try {
        await api(`/api/movies/${draft.movieId}/review`, { method: 'PUT', body: { rating: draft.rating, body: draft.body } });
        delete reviewsCache[draft.movieId];
        toast('Review saved', 'ok');
        await refresh();
      } catch (er) { toast(er.message, 'err'); }
    } else if (f.id === 'searchForm') {
      e.preventDefault();
      clearTimeout(searchTimer);
      runSearch(true);
    } else if (f.id === 'attachForm') {
      e.preventDefault();
      const file = $('#attachFile').value;
      if (!file) return toast('Choose a video file first', 'err');
      try {
        await api('/api/movies/' + S.week.movie.id, { method: 'PUT', body: { file } });
        attachChoice = '';
        toast('File attached. Checking it now…', 'ok');
        await refresh();
      } catch (er) { toast(er.message, 'err'); }
    }
  });

  // ───────────── install as an app ─────────────
  let installPrompt = null;
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function updateInstallUI() { const b = $('#installBtn'); if (b) b.classList.toggle('hidden', !installPrompt || isStandalone()); }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; updateInstallUI(); if (installFirst.redraw) installFirst.redraw(); });
  window.addEventListener('appinstalled', () => { installPrompt = null; updateInstallUI(); });
  // ───────────── notifications on this device (Web Push; the server side is push.js) ─────────────
  let pushOn = false; // this browser is signed up for notifications
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
  /** 'on' | 'off' | 'denied' | 'ios-install' (iPhone in a Safari tab: Apple only allows it from the Home Screen) | 'unsupported' */
  function pushState() {
    if (isIOS() && !isStandalone()) return 'ios-install';
    if (!pushSupported()) return 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    return pushOn ? 'on' : 'off';
  }
  async function checkPush() {
    pushOn = false;
    if (!pushSupported() || Notification.permission !== 'granted') return false;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub) {
        pushOn = true;
        let last = 0; try { last = Number(localStorage.getItem('vhs-push-synced')) || 0; } catch { /* ignore */ }
        if (Date.now() - last > 86400e3) { // keep the server's copy fresh, at most once a day
          api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } }).then(() => { try { localStorage.setItem('vhs-push-synced', String(Date.now())); } catch { /* ignore */ } }, () => {});
        }
      }
    } catch { /* leave it off */ }
    return pushOn;
  }
  const keyBytes = (b64) => { const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4)); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };
  /** Turn notifications on for this device. Call it straight from a tap: browsers only show the Allow prompt then. */
  function enablePush() {
    const perm = Notification.permission === 'granted' ? Promise.resolve('granted') : Promise.resolve(Notification.requestPermission());
    return (async () => {
      const answer = await perm;
      if (answer !== 'granted') {
        throw new Error(answer === 'denied' ? 'Notifications are blocked for this site. You can allow them in your browser or phone settings, then turn them on in My settings.' : "Notifications weren't turned on. You can do it any time in My settings.");
      }
      const reg = await navigator.serviceWorker.register('/sw.js');
      try { Promise.resolve(reg.update()).catch(() => {}); } catch { /* optional: pick up the newest version, which shows notifications */ }
      await navigator.serviceWorker.ready;
      const { publicKey } = await api('/api/push');
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
      try { localStorage.setItem('vhs-push-synced', String(Date.now())); } catch { /* ignore */ }
      pushOn = true;
    })();
  }
  async function disablePush() {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) { await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
    pushOn = false;
  }
  function pushFieldsHTML(first) {
    const st = pushState();
    const say = (t) => `<p class="muted small" style="margin:0">${t}</p>`;
    const body = st === 'ios-install' ? say('On iPhone and iPad, notifications work once VHS Time is on your Home Screen. In <b>Safari</b>, tap <b>Share</b>, then <b>Add to Home Screen</b>, then open VHS Time from the new icon. It will offer to turn them on.')
      : st === 'unsupported' ? say("This browser can't show notifications. Email reminders still work.")
        : st === 'denied' ? say('Notifications are blocked for this site. To get them, allow notifications for this site in your browser or phone settings, then come back here.')
          : `<input type="hidden" name="pushShown" value="1">
        <label class="check"><input type="checkbox" name="notifyPush" ${pushOn || first ? 'checked' : ''}> Notify me on this device</label>
        ${say(`The same moments as the emails: <b>voting opens</b>, <b>it's your turn</b>, and <b>the movie is ready</b>.${pushOn ? '' : ' Your browser will ask you to allow them.'}`)}
        ${pushOn ? '<p style="margin:.5rem 0 0"><button type="button" class="sm" data-act="testPush">Send a test notification</button></p>' : ''}`;
    return `<fieldset class="choice"><legend>Notifications on this device</legend>${body}</fieldset>`;
  }
  /** Once per device: offer notifications to members who joined before they existed, or who just added the app to their Home Screen. */
  function maybeOfferPush() {
    let seen = false;
    try { seen = localStorage.getItem('vhs-push-offered') === '1'; localStorage.setItem('vhs-push-offered', '1'); } catch { seen = true; }
    if (seen || !me.onboarded || pushState() !== 'off' || Notification.permission !== 'default') return;
    modal(`<h3 style="margin-top:0">Get notifications${isIOS() ? ' on this iPhone' : ''}?</h3>
      <p class="muted">${esc(cfg.clubName)} can tell you when <b>genre voting opens</b>, when <b>it's your turn to pick</b>, and when <b>the movie is ready</b>. You can turn them off any time in My settings.</p>`,
    async () => {
      try { await enablePush(); toast('Notifications are on for this device', 'ok'); }
      catch (e) { toast(e.message, 'error', 7000); }
    }, { submit: 'Turn on notifications', cancel: 'Not now' });
  }

  function installHTML() {
    const body = isStandalone() ? "You're using the installed app."
      : installPrompt ? '<button type="button" class="sm" data-act="installApp">Install VHS Time</button> It opens full screen from your home screen, like any other app.'
        : isIOS() ? 'On iPhone or iPad: open this site in <b>Safari</b>, tap the <b>Share</b> button, then <b>Add to Home Screen</b>.'
          : 'On Android: in Chrome, open the <b>⋮</b> menu and choose <b>Install app</b> (or <b>Add to Home screen</b>). On a computer, look for the install icon in the address bar.';
    return `<fieldset class="choice"><legend>Put it on your home screen</legend><p class="muted small" style="margin:0">${body}</p></fieldset>`;
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'open' && typeof e.data.url === 'string' && e.data.url.startsWith(location.origin)) location.href = e.data.url;
    });
  }
  if ('serviceWorker' in navigator && !window.__demo && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }

  boot();
})();
