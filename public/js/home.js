// The home page: genre voting, picking a movie, getting it ready, and the round once it's out.
import { state } from './state.js';
import { MI_NAMES, ago, radarrProblemsHTML } from './admin-settings.js';
import { $, api, esc, fmtDate, genreIcon, plural, posterHTML, starsHTML, thumbHTML, toast, view } from './helpers.js';
import { breakBannerHTML, isoDay } from './my-settings.js';
import { reviewsCache } from './state.js';
import { availabilityText } from './watch.js';

const stepsHTML = (status) => {
  const order = [
    ['voting', 'Vote'],
    ['picking', 'Pick'],
    ['watching', 'Watch & review'],
  ];
  const idx = status === 'awaiting' ? 2 : order.findIndex((o) => o[0] === status);
  return `<div class="steps">${order.map(([, label], i) => `<span class="${i === idx ? 'on' : i < idx ? 'past' : ''}"${i === idx ? ' aria-current="step"' : ''}><i>${i < idx ? '✓' : i + 1}</i>${label}</span>`).join('')}</div>`;
};
// Once the movie is ready to watch, the round runs for two weeks (by default) and the next one starts by itself.
function dueBadge(w) {
  if (!w || !w.dueAt) return '';
  const ms = Date.parse(w.dueAt) - Date.now();
  const d = new Date(w.dueAt).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const tip = w.endsEarly
    ? 'Everyone has rated the movie, so the round ends early: 24 hours after the last rating.'
    : `Each round lasts ${state.cfg.intervalDays} days from when the movie is ready to watch. Then the next genre vote opens automatically.`;
  if (ms <= 0) return `<span class="badge late" title="${esc(tip)}">Round time is up</span>`;
  const days = Math.ceil(ms / 864e5);
  return `<span class="badge" title="${esc(tip)}">Watch by ${d} · ${days > 1 ? plural(days, 'day') + ' left' : 'last day'}</span>`;
}
// Once a movie is picked, the round's heading becomes a rental tag: who picked the movie and when to watch it by.
function rentalTagHTML(w) {
  const tip = w.endsEarly
    ? 'Everyone has rated the movie, so the round ends early: 24 hours after the last rating.'
    : `Each round lasts ${state.cfg.intervalDays} days from when the movie is ready to watch. Then the next genre vote opens automatically.`;
  let by = '';
  if (w.dueAt) {
    const ms = Date.parse(w.dueAt) - Date.now();
    const d = new Date(w.dueAt).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    by =
      ms <= 0
        ? '<b class="late">Time is up</b>'
        : ms <= 864e5
          ? `<b>${d}</b> <span class="last">· last day</span>`
          : `<b>${d}</b>`;
  } else if (w.status === 'awaiting') by = `<b>${esc(state.cfg.intervalDays)} days once it's ready</b>`; // the clock starts then
  return `<div class="rental" title="${esc(tip)}"><h2>Rental</h2><div class="rental-info">${
    w.picker ? `<span><small>Picked by</small> <b>${esc(w.picker.username)}</b></span>` : ''
  }${by ? `<span><small>Watch by</small> ${by}</span>` : ''}</div></div>`;
}
function onlineLine() {
  const names = state.S.members.filter((m) => m.online && m.id !== state.me.id).map((m) => m.username);
  return names.length ? `<span class="badge good">● ${esc(names.join(', '))} online now</span>` : '';
}
// A small reminder that last round's movie can still be watched. It says what fits you: not started, watched but not
// rated (a nudge to rate it), or rated (watch it again).
function previousCalloutHTML() {
  const p = state.S.previous;
  if (!p || !p.movie || p.movie.prep.status !== 'ready') return '';
  const left = availabilityText(p); // "Available for 5 more days"
  const upFor = left
    ? left
        .replace(/^Available to watch/, 'up')
        .replace(/^Available/, 'up')
        .replace(/^Last/, 'last')
    : 'still up to watch';
  const [line, button] = p.myReview
    ? [`You gave it ${p.myReview.rating}★ · ${upFor}`, 'Watch again']
    : p.started
      ? ['You watched it. What did you think?', 'Rate it']
      : [`Haven't seen it yet? ${upFor.charAt(0).toUpperCase()}${upFor.slice(1)}`, 'Watch'];
  return `<div class="card prev-callout">
      ${thumbHTML(p.movie)}
      <div class="grow"><div class="muted small">From last round</div><b>${esc(p.movie.title)}</b> <span class="muted">${p.movie.year || ''}</span>
        <div class="muted small">${esc(line)}</div></div>
      <a class="btn sm" href="#/watch/${p.weekId}">${button}</a>
    </div>`;
}
export function renderHome() {
  const keep = captureFocus();
  const w = state.S.week;
  let html;
  if (!w) html = noWeekHTML();
  else if (w.status === 'voting') html = votingHTML(w);
  else if (w.status === 'picking') html = pickingHTML(w);
  else if (w.status === 'awaiting') html = awaitingHTML(w);
  else html = watchingHTML(w);
  view.innerHTML = breakBannerHTML() + html + previousCalloutHTML();
  restoreFocus(keep);
  if (w && w.status === 'watching' && w.movie) fillReviews(w.movie.id);
  if (w && w.status === 'awaiting' && state.me.isAdmin) fillFileSelect('attachFile');
  if (w && w.status === 'picking') {
    const key = w.id + ':' + w.genre + ':' + ((state.S.search && state.S.search.name) || '');
    if (state.ps.key !== key) {
      state.ps = {
        key,
        q: '',
        results: [],
        page: 0,
        totalPages: 0,
        loading: false,
        error: '',
        note: '',
        token: state.ps.token,
      };
      runSearch(true);
    } else drawResults();
  }
}
function captureFocus() {
  const a = document.activeElement;
  return a && ['rvBody', 'pickQ', 'rvEdit'].includes(a.id)
    ? { id: a.id, s: a.selectionStart, e: a.selectionEnd }
    : null;
}
function restoreFocus(k) {
  if (!k) return;
  const n = $('#' + k.id);
  if (n) {
    n.focus();
    try {
      n.setSelectionRange(k.s, k.e);
    } catch {
      /* not a text field */
    }
  }
}
export function prepBadge(p, idle) {
  if (p.status === 'preparing') return '<span class="badge accent">Preparing...</span>';
  if (p.status === 'failed') return '<span class="badge late">Could not prepare</span>';
  if (p.status === 'ready') return '<span class="badge good">Ready</span>';
  return `<span class="badge">${idle}</span>`;
}
/** 116 -> "1h 56m" */
const fmtRuntime = (min) =>
  !min ? '' : min >= 60 ? `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m` : `${min}m`;
export const runtimeBadge = (min) =>
  min ? `<span class="runtime${min > 150 ? ' long' : ''}" title="Runtime">${CLOCK_ICON}${fmtRuntime(min)}</span>` : '';
const CLOCK_ICON =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
// ── home: no round yet, and voting ──
function noWeekHTML() {
  return state.me.isAdmin
    ? `<div class="empty"><h2>Ready when you are</h2><p>Start the first round and the club can vote on a genre.</p><button class="primary" data-act="startWeek">Start the first round</button></div>`
    : `<div class="empty"><h2>Nothing yet</h2><p>An admin will start the first round soon.</p></div>`;
}
function votingHTML(w) {
  const v = w.voting;
  const max = Math.max(1, ...v.genres.map((g) => g.votes));
  const mine = (v.myVote || '').toLowerCase();
  const voted = v.genres.reduce((n, g) => n + g.votes, 0);
  const genres = v.genres
    .map(
      (g) => `
      <button class="genre ${mine === g.genre.toLowerCase() ? 'on' : ''}" data-act="vote" data-genre="${esc(g.genre)}">
        <span class="bar" style="--w:${(g.votes / max) * 100}%"></span>
        <span class="g-ico" aria-hidden="true">${genreIcon(g.genre)}</span>
        <span class="g-name">${esc(g.genre)}</span>
        ${g.votes ? `<span class="g-votes">${plural(g.votes, 'vote')}</span>` : ''}
      </button>`,
    )
    .join('');
  return `
      <div class="weekhead"><h2>Current round</h2>${dueBadge(w)}${onlineLine()}</div>
      ${stepsHTML('voting')}
      <div class="card">
        <h3>What genre should we watch next?</h3>
        <p class="muted mt-0 mb-2">Vote for a genre. The most votes wins, then the next person in line picks a movie.</p>
        <details class="how"><summary>How voting works</summary><p class="muted small">Voting closes ${v.deadlineAt ? 'when time runs out, or sooner once' : 'once'} every member in the rotation has voted, and the genre with the most votes wins. Ties are settled randomly, and if nobody votes, the genre is random. You can change your vote until voting closes.</p></details>
        <p class="small vote-status">${v.myVote ? `<b>You voted ${esc(v.myVote)}</b> · ` : ''}${voted} of ${voted + v.waitingOn.length} voted${v.deadlineAt ? ` · <span class="badge" id="deadline" data-at="${esc(v.deadlineAt)}" data-verb="closes"></span>` : ''}</p>
        <div class="genres">${genres}</div>
        <p class="muted small mt-4">${v.waitingOn.length ? `Still to vote: ${esc(v.waitingOn.join(', '))}` : 'Everyone has voted.'}</p>
        ${state.me.isAdmin ? `<button data-act="closeVoting">Close voting now</button>` : ''}
      </div>`;
}
const fmtDeadline = (iso) =>
  new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
export function tickDeadline() {
  const el = $('#deadline');
  if (!el) return;
  const ms = Date.parse(el.dataset.at) - Date.now();
  const h = Math.floor(ms / 3600e3),
    m = Math.floor((ms % 3600e3) / 60e3);
  el.textContent =
    ms <= 0
      ? "Time's up"
      : `${el.dataset.verb || 'Pick by'} ${fmtDeadline(el.dataset.at)} · ${h >= 1 ? `${h}h ${m}m` : `${m}m`} left`;
  el.classList.toggle('late', ms <= 0 || ms < 6 * 3600e3);
}
// ── home: picking, and movie search ──
// Two well-known titles per genre for the search box's example, so it shows the kind of movie the round wants.
const GENRE_EXAMPLES = {
  action: 'Die Hard, Mad Max: Fury Road',
  adventure: 'Raiders of the Lost Ark, Jurassic Park',
  animation: 'Spirited Away, Toy Story',
  comedy: 'Airplane!, Superbad',
  crime: 'Heat, The Godfather',
  documentary: 'Free Solo, Man on Wire',
  drama: 'The Shawshank Redemption, Moonlight',
  family: 'Paddington 2, The Princess Bride',
  fantasy: 'The Lord of the Rings, Pan\u2019s Labyrinth',
  history: 'Lincoln, Schindler\u2019s List',
  horror: 'The Thing, Get Out',
  music: 'Whiplash, Amadeus',
  mystery: 'Knives Out, Zodiac',
  romance: 'Before Sunrise, When Harry Met Sally',
  'science fiction': 'Blade Runner, Arrival',
  thriller: 'Se7en, Prisoners',
  war: 'Saving Private Ryan, 1917',
  western: 'Unforgiven, True Grit',
};
const genreExamples = (genre) => GENRE_EXAMPLES[String(genre || '').toLowerCase()] || 'a title';
function pickingHTML(w) {
  const p = w.picking;
  const isPicker = !!(w.picker && w.picker.id === state.me.id);
  let banner;
  if (p.allSkipped)
    banner = `Everyone in the rotation skipped. ${state.me.isAdmin ? 'As an admin you can choose for the club, or give everyone another go.' : 'Waiting for an admin to step in.'}`;
  else if (isPicker)
    banner = `<b>It's your turn to pick!</b> Search for a ${esc(w.genre)} movie below, or skip and the next person gets a go.${p.deadlineAt ? ` You have until <b>${fmtDeadline(p.deadlineAt)}</b>, then your turn is skipped (you keep your place).` : ''}`;
  else banner = `<b>${esc(w.picker.username)}</b> is choosing a ${esc(w.genre)} movie. You can browse along.`;

  const queue = p.queue
    .map(
      (u) =>
        `<li class="${w.picker && u.id === w.picker.id ? 'next' : ''} ${u.skipped ? 'skipped' : ''}">${esc(u.username)}${u.skipped ? ' (skipped)' : ''}</li>`,
    )
    .join('');
  const anySkipped = p.queue.some((u) => u.skipped);

  return `
      <div class="weekhead"><h2>Current round</h2><span class="badge accent">${esc(w.genre)}</span>${dueBadge(w)}${onlineLine()}</div>
      ${stepsHTML('picking')}
      <div class="card">
        <p>${banner}</p>
        ${p.deadlineAt && w.picker ? `<p class="muted small mt-1 mb-3"><span class="badge" id="deadline" data-at="${esc(p.deadlineAt)}"></span> to pick, then it moves to the next person.</p>` : ''}
        <ul class="queue" aria-label="Pick order">${queue}</ul>
        ${
          state.me.isAdmin && !isPicker && state.S.members.some((m) => !m.away && (!w.picker || m.id !== w.picker.id))
            ? `<div class="row handover"><div class="field grow m-0"><label for="handTo">Change whose turn it is</label>
          <select id="handTo"><option value="">Choose a member...</option>${state.S.members
            .filter((m) => !m.away && (!w.picker || m.id !== w.picker.id))
            .map(
              (m) =>
                `<option value="${m.id}" data-name="${esc(m.username)}" ${String(m.id) === state.handToChoice ? 'selected' : ''}>${esc(m.username)}${m.active ? '' : ' (not in rotation)'}</option>`,
            )
            .join('')}</select></div>
          <button data-act="setPicker" class="self-end">Hand over the pick</button></div>`
            : ''
        }
        <div class="row mt-3 text-actions">
          ${w.picker && (isPicker || state.me.isAdmin) ? `<button data-act="skip">${isPicker ? 'Skip my turn' : 'Skip ' + esc(w.picker.username) + "'s turn"}</button>` : ''}
          ${state.me.isAdmin && anySkipped ? '<button data-act="resetSkips">Let skippers have another go</button>' : ''}
          ${state.me.isAdmin ? '<button data-act="reopenVoting">Re-run the genre vote</button>' : ''}
        </div>
      </div>
      ${searchOff() ? `<div class="card"><p class="m-0"><b>Movie search isn't set up yet.</b> ${state.me.isAdmin ? 'Add a free TMDB key (recommended) or an OMDb key, or switch on Radarr, in <a href="#/settings">Settings &gt; Movie info</a>.' : 'An admin needs to set it up in Settings first.'}</p></div>` : ''}
      <form id="searchForm" class="row mb-4" role="search" ${searchOff() ? 'hidden' : ''}>
        <div class="grow"><label for="pickQ">${!state.S.search || state.S.search.browse ? `Search for any ${esc(w.genre)} movie you want, or pick a suggestion below` : `Search for any ${esc(w.genre)} movie you want`}</label>
          <input id="pickQ" type="search" value="${esc(state.ps.q)}" placeholder="e.g. ${esc(genreExamples(w.genre))}" autocomplete="off"></div>
        <button class="primary self-end">Search</button>
      </form>
      <div id="results"></div>`;
}
const searchOff = () => !!(state.S && state.S.search && !state.S.search.enabled);
export async function runSearch(reset) {
  const w = state.S && state.S.week;
  if (!w || w.status !== 'picking') return;
  if (searchOff()) {
    state.ps.results = [];
    state.ps.note = '';
    state.ps.error = '';
    drawResults();
    return;
  }
  const page = reset ? 1 : state.ps.page + 1;
  const tok = ++state.ps.token;
  state.ps.loading = true;
  state.ps.error = '';
  drawResults();
  try {
    const r = await api('/api/movies/search?' + new URLSearchParams({ q: state.ps.q.trim(), page }));
    if (tok !== state.ps.token) return;
    const seen = new Set(reset ? [] : state.ps.results.map((m) => m.ref));
    state.ps.results = (reset ? [] : state.ps.results).concat(r.results.filter((m) => !seen.has(m.ref)));
    state.ps.page = r.page;
    state.ps.totalPages = r.totalPages;
    state.ps.note = r.note || '';
    state.ps.fellBack = r.fellBack || null;
  } catch (e) {
    if (tok !== state.ps.token) return;
    state.ps.error = e.message;
    if (reset) state.ps.results = [];
  }
  state.ps.loading = false;
  drawResults();
}
function drawResults() {
  const box = $('#results');
  const w = state.S && state.S.week;
  if (!box || !w || w.status !== 'picking') return;
  const isPicker = !!(w.picker && w.picker.id === state.me.id);
  const canAct = isPicker || state.me.isAdmin;
  let html = '';
  if (state.ps.error) html += `<div class="card"><p class="error min-h-0 m-0">${esc(state.ps.error)}</p></div>`;
  if (state.ps.fellBack && state.me.isAdmin)
    html += `<p class="mi-note warn mt-0 mb-3">These results come from ${esc(MI_NAMES[state.ps.fellBack.to])} because ${esc(MI_NAMES[state.ps.fellBack.from])} isn't working right now (<a href="#/settings">details in Settings</a>). Only admins see this note.</p>`;
  if (state.ps.results.length) {
    html += `<div class="movies">${state.ps.results
      .map((m) => {
        const badge =
          m.state === 'watched'
            ? '<span class="badge">Already watched</span>'
            : m.inLibrary
              ? '<span class="lib-badge" title="Your library already has this movie, so it can be copied instead of downloaded">In library · ready sooner</span>'
              : '';
        const label = isPicker || !w.picker ? 'Pick this' : 'Pick for ' + esc(w.picker.username);
        return `<div class="mcard">${posterHTML(m)}<div class="info">
          <div class="t">${esc(m.title)}</div>
          <div class="muted small">${m.year || 'Year unknown'}${m.rating ? ` · ★ ${m.rating}` : ''}${m.runtime ? ` · ${runtimeBadge(m.runtime)}` : ''}</div>
          ${badge}
          <div class="d">${esc(m.overview)}</div>
          ${canAct && m.state !== 'watched' ? `<div class="actions"><button class="primary sm" data-act="pick" data-id="${esc(m.ref)}" data-title="${esc(m.title)}">${label}</button></div>` : ''}
        </div></div>`;
      })
      .join('')}</div>`;
  } else if (!state.ps.loading && !state.ps.error && searchOff()) {
    html += '';
  } else if (!state.ps.loading && !state.ps.error && state.ps.note === 'needsTitle') {
    html += `<div class="card muted">Type a title above to search. (Browsing popular ${esc(w.genre)} movies needs a TMDB key${state.me.isAdmin ? ', which you can add in <a href="#/settings">Settings &gt; Movie info</a>' : ''}.)</div>`;
  } else if (!state.ps.loading && !state.ps.error && state.ps.note === 'tooMany') {
    html += `<div class="card muted">Too many movies match "${esc(state.ps.q.trim())}". Add another word or two from the title.</div>`;
  } else if (!state.ps.loading && !state.ps.error) {
    html += `<div class="card muted">${state.ps.q.trim() ? `No ${esc(w.genre)} movies on this page match "${esc(state.ps.q.trim())}". Try another spelling${state.ps.page < state.ps.totalPages ? ' or show more' : ''}. Only ${esc(w.genre)} movies can be picked in the current round.` : 'Nothing to show.'}</div>`;
  }
  if (state.ps.loading) html += '<p class="muted" role="status">Searching...</p>';
  else if (state.ps.page < state.ps.totalPages)
    html += '<p class="mt-4"><button data-act="loadMore">Show more</button></p>';
  box.innerHTML = html;
}
// ── home: getting the movie (Radarr) and preparing it ──
// getting the movie through Radarr: progress for everyone, controls for admins
const FETCH_LABEL = {
  checking: 'Checking Radarr',
  copying: 'Copying it from the library',
  searching: 'Searching for the movie',
  downloading: 'Downloading',
  importing: 'Moving it into place',
};
function fetchHTML(m, w) {
  const f = m.fetch;
  if (!f && !(state.me.isAdmin && w.radarrOn)) return '';
  if (!state.me.isAdmin) {
    if (!f || !f.active) return '';
    return `<div class="fetch"><b>${esc(FETCH_LABEL[f.status] || 'Getting the movie')}${f.status === 'downloading' || f.status === 'copying' ? ` · ${f.progress}%` : '...'}</b>
        ${f.status === 'downloading' || f.status === 'copying' ? `<div class="progress"><i style="width:${Math.max(3, f.progress)}%"></i></div>` : ''}
        <p class="muted small mt-1 mb-0">The movie is on its way. It opens here by itself once it's in and ready.</p></div>`;
  }
  const probs =
    w.radarrProblems && w.radarrProblems.length
      ? `<div class="mb-2"><b class="small">Radarr needs attention:</b>${radarrProblemsHTML(w.radarrProblems, false)}</div>`
      : '';
  if (!f || f.status === 'stopped' || f.status === 'done') {
    return w.radarrOn
      ? probs +
          `<div class="fetch"><div class="row m-0"><button type="button" class="primary" data-act="fetchMovie" data-id="${m.id}">Get it with Radarr</button>
        <span class="muted small">${f && f.status === 'stopped' ? 'Radarr was stopped for this movie.' : 'Or add the file by hand below.'}</span></div></div>`
      : '';
  }
  if (f.status === 'failed') {
    return `<div class="fetch">${probs}<p class="error mt-0 mb-2">Radarr couldn't get it: ${esc(f.error)}</p>
        ${w.radarrOn ? `<div class="row m-0"><button type="button" class="primary" data-act="fetchMovie" data-id="${m.id}">Try again</button><span class="muted small">Or add the file by hand below.</span></div>` : ''}</div>`;
  }
  const pct = f.status === 'downloading' || f.status === 'copying';
  return `<div class="fetch">${probs}
        <b>${esc(FETCH_LABEL[f.status] || f.status)}${pct ? ` · ${f.progress}%${f.sizeGB ? ` of ${f.sizeGB} GB` : ''}` : '...'}</b>${f.stage === 2 ? ' <span class="badge">second profile</span>' : ''}
        ${pct ? `<div class="progress"><i style="width:${Math.max(3, f.progress)}%"></i></div>` : ''}
        ${f.release ? `<p class="muted small mt-1 mb-0">${esc(f.release)}</p>` : ''}
        ${f.note ? `<p class="small mt-1 mb-0">${esc(f.note)}</p>` : ''}
        <p class="muted small mt-1 mb-2">Started ${esc(ago(f.startedAt))}. This updates by itself; adding a file by hand below stops Radarr.</p>
        <div class="row m-0">${f.owned || f.status === 'searching' ? `<button type="button" class="sm" data-act="fetchMovie" data-id="${m.id}">Search again</button>` : ''}<button type="button" class="sm danger" data-act="stopFetch" data-id="${m.id}">Stop</button></div>
      </div>`;
}
// what members are told while a picked movie is being prepared
export const readyNote = () =>
  `It's usually ready to watch within an hour. If something needs fixing, it can take until tomorrow. ${state.me.notifyEmail && state.me.contactEmail ? "You'll get an email as soon as it's ready." : "It shows up here as soon as it's ready (turn on email reminders in My settings to get an email)."}`;
function awaitingHTML(w) {
  const m = w.movie;
  if (!m) return '<div class="empty"><h2>This pick is no longer available</h2></div>';
  return `
      <div class="weekhead">${rentalTagHTML(w)}${onlineLine()}</div>
      ${stepsHTML('awaiting')}
      <div class="card hero">
        ${posterHTML(m)}
        <div class="hero-main">
          <h2>${esc(m.title)} <span class="muted fs-1">${m.year || ''}</span></h2>
          ${m.runtime ? `<div class="muted small mt-neg mb-2 hero-runtime">${runtimeBadge(m.runtime)}</div>` : ''}
          <div class="meta">
            <span class="badge accent">${esc(w.genre)}</span>
            ${prepBadge(m.prep, m.fetch && m.fetch.active ? 'Radarr is getting it' : 'Waiting for the video file')}
          </div>
          <p>${esc(m.description)}</p>
          ${watchNightHTML(w)}
          ${m.prep.status === 'none' ? fetchHTML(m, w) : ''}
          ${
            m.prep.status === 'preparing'
              ? `
            <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${m.prep.progress}"><i style="width:${Math.max(3, m.prep.progress)}%"></i></div>
            <p class="muted small">${esc(m.prep.note || 'Getting the video ready')}${m.prep.progress ? ` · ${m.prep.progress}%` : ''}. This page updates by itself and the watch buttons appear when it's ready.</p>
            ${state.me.isAdmin ? '<div class="row"><button type="button" class="danger" data-act="unpick">Change the pick</button></div>' : ''}`
              : m.prep.status === 'failed'
                ? `
            <p class="error">The video could not be prepared: ${esc(m.prep.error)}</p>
            ${state.me.isAdmin ? `<div class="row"><button type="button" class="primary" data-act="prepareAgain" data-id="${m.id}">Try again</button></div>` : '<p class="muted">An admin needs to look at this file.</p>'}`
                : ''
          }
          ${
            state.me.isAdmin && m.prep.status !== 'preparing'
              ? `
            <form id="attachForm">
              <div class="field"><label for="attachFile">Video file from your media folder</label>
                <select id="attachFile" name="file" required><option value="">Loading files...</option></select></div>
              <div class="row">
                <button class="primary">Attach &amp; start watching</button>
                <button type="button" data-act="rescanAttach">Rescan media folder</button>
                <button type="button" class="danger" data-act="unpick">Change the pick</button>
              </div>
            </form>`
              : `<p class="muted">${readyNote()}</p>`
          }
        </div>
      </div>`;
}
export async function fillFileSelect(id) {
  try {
    const f = await api('/api/admin/files');
    const el = $('#' + id);
    if (!el) return;
    const free = f.videos.filter((v) => !v.inLibrary);
    el.innerHTML =
      `<option value="">${free.length ? 'Choose a file...' : 'No unused video files found. Copy one into the media folder, then rescan.'}</option>` +
      free.map((v) => `<option value="${esc(v.file)}">${esc(v.file)}</option>`).join('');
    if (state.attachChoice && free.some((v) => v.file === state.attachChoice)) el.value = state.attachChoice;
  } catch (e) {
    toast(e.message, 'err');
  }
}
// ── home: watch nights, watching and reviews ──
const CAL_ICON =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
const localInput = (iso) => {
  const d = new Date(iso);
  return `${isoDay(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const fmtNight = (iso) =>
  new Date(iso).toLocaleString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
export const nextNight = (w) => (w.watchNights || []).find((n) => !n.past);
export const snForm = { open: false, value: '' };
// Suggested group nights: the automatic one, plus an optional second one the picker can add for the round's second week.
const fmtShort = (iso) => {
  const d = new Date(iso);
  const day = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: d.getMinutes() ? '2-digit' : undefined });
  return `${day}, ${time}`;
};
function watchNightHTML(w) {
  const nights = w.watchNights || [];
  const sn = w.secondNight;
  const hasSecond = nights.some((n) => n.n === 2);
  const rows = nights
    .map((n) =>
      n.past
        ? `<p class="muted small mt-1 mb-1">Watch night was ${esc(n.label)}.</p>`
        : `
      <div class="watchnight">
        <span class="wn-ico">${CAL_ICON}</span>
        <div class="grow"><div class="muted small">${nights.length > 1 ? (n === nights[0] ? 'First watch night' : 'Second watch night') : 'Suggested watch night'}</div><b>${esc(n.label)}</b></div>
        ${w.status === 'watching' ? `<a class="btn sm" href="/api/week/watch-night.ics${n.n === 2 ? '?n=2' : ''}" data-act="addToCalendar">Add to calendar</a>` : ''}
        ${n.n === 2 && sn ? '<button type="button" class="sm" data-act="secondNightEdit">Change</button><button type="button" class="sm" data-act="secondNightRemove">Remove</button>' : ''}
      </div>`,
    )
    .join('');
  const pending =
    w.status === 'awaiting'
      ? '<p class="muted small mt-1 mb-1">The first group watch night is set automatically once the movie is ready.</p>'
      : '';
  const offer =
    sn && !hasSecond
      ? `
      <div class="second-night one-line" title="${w.picker && w.picker.id === state.me.id ? 'You picked the movie, so you can add' : `${esc(w.picker ? w.picker.username : 'The picker')} picked the movie and can add one; as an admin, you can too. Add`} one more group watch night in the round's second week. Totally optional.">
        <span class="small"><b>Second night?</b></span>
        ${sn.suggest ? `<button type="button" class="sm primary" data-act="secondNightSet" data-at="${esc(sn.suggest)}" aria-label="Add a second watch night, same time next week: ${esc(fmtNight(sn.suggest))}">${esc(fmtShort(sn.suggest))}</button>` : ''}
        <button type="button" class="sm" data-act="secondNightEdit">${sn.suggest ? '<span aria-hidden="true">Other…</span><span class="sr-only">Choose another time</span>' : 'Choose a time'}</button>
      </div>`
      : '';
  const form = sn
    ? `
      <form class="second-night ${snForm.open ? '' : 'hidden'}" id="secondNightForm">
        <div class="field mt-0 mb-2"><label for="sn2">Second watch night</label>
          <input id="sn2" type="datetime-local" required min="${localInput(sn.from)}" max="${localInput(sn.to)}" value="${snForm.open && snForm.value ? snForm.value : localInput((nights.find((n) => n.n === 2) || {}).at || sn.suggest || sn.from)}">
          <span class="muted small">Any time from ${esc(fmtNight(sn.from))} to ${esc(fmtNight(sn.to))}.</span></div>
        <div class="row m-0"><button class="sm primary">Save</button><button type="button" class="sm" data-act="secondNightCancel">Cancel</button></div>
      </form>`
    : '';
  return rows + pending + offer + form;
}
function watchingHTML(w) {
  const m = w.movie;
  if (!m) return '<div class="empty"><h2>This movie is no longer available</h2></div>';
  const st = w.stats || { n: 0, avg: null };
  const others = state.S.members.filter((x) => x.online && x.id !== state.me.id);
  return `
      <div class="weekhead">${rentalTagHTML(w)}${onlineLine()}</div>
      ${stepsHTML('watching')}
      <div class="card hero">
        ${
          state.me.isAdmin
            ? `<details class="card-menu"><summary class="btn sm">Admin <span aria-hidden="true">⋯</span></summary>
          <div class="card-menu-list"><button type="button" data-act="finishWeek">Finish the round now &amp; start the next vote</button>
          ${w.dueAt ? `<p class="muted small m-0">Otherwise the next round starts by itself on ${esc(fmtNight(w.dueAt))}.</p>` : ''}</div></details>`
            : ''
        }
        ${posterHTML(m)}
        <div class="hero-main">
          <h2>${esc(m.title)} <span class="muted fs-1">${m.year || ''}</span></h2>
          ${m.runtime ? `<div class="muted small mt-neg mb-2 hero-runtime">${runtimeBadge(m.runtime)}</div>` : ''}
          <div class="meta">
            <span class="tag">Now showing</span>
            <span class="badge accent">${esc(w.genre)}</span>
            ${st.n ? (st.avg != null ? `${starsHTML(st.avg)} <span class="muted small">${st.avg.toFixed(1)} · ${plural(st.n, 'review')}</span>` : `<span class="muted small">${plural(st.n, 'review')} so far · rate it to see the score</span>`) : ''}
          </div>
          <p>${esc(m.description)}</p>
          ${w.endsEarly && w.dueAt ? `<p class="small"><b>Everyone has rated it</b>, so the round wraps up early, on ${esc(fmtNight(w.dueAt))}, and the next vote opens.</p>` : ''}
          ${watchNightHTML(w)}
          <div class="row">
            <a class="btn primary" href="#/watch" data-act="mode" data-mode="group">▶ Watch with group</a>
            <a class="btn" href="#/watch" data-act="mode" data-mode="solo">Watch solo</a>
            ${others.length ? `<span class="muted small">${esc(others.map((x) => x.username).join(', '))} ${others.length === 1 ? 'is' : 'are'} online now</span>` : ''}
          </div>
        </div>
      </div>
      ${reviewCardsHTML(m.id, w.myReview)}
      `;
}
/**
 * "Your rating" and "What everyone thought", on the round page and under the video on the watch page. Only one of the
 * two pages is ever showing, so they share the same ids and handlers. The draft is shared too: a half-written review
 * follows you from one page to the other.
 */
export function reviewCardsHTML(movieId, myReview) {
  if (state.draft.movieId !== movieId) {
    state.draft = { movieId, rating: (myReview && myReview.rating) || 0, body: (myReview && myReview.body) || '' };
    state.reviewEditing = null;
  }
  shownReview = { movieId, myReview: myReview || null };
  return `<div class="card" id="myReviewCard">${myReviewHTML(movieId, myReview)}</div>
      <div class="card"><h3>What everyone thought</h3><div id="reviews" class="muted">Loading...</div></div>`;
}
// "Your rating". Once you've saved a review it shows as you wrote it, with an Edit button; the form is only open while
// writing your first review, or after Edit (state.reviewEditing: the movie whose saved review is being edited).
let shownReview = { movieId: null, myReview: null }; // what the card shows, so it can be redrawn by itself
function myReviewHTML(movieId, myReview) {
  if (myReview && state.reviewEditing !== movieId)
    return `<h3>Your rating</h3>
        <div class="my-review">${starsHTML(myReview.rating)} <span class="muted small">${myReview.rating} out of 5</span></div>
        ${myReview.body ? `<p class="my-review-body">${esc(myReview.body)}</p>` : '<p class="muted small">No written review.</p>'}
        <button type="button" class="sm" id="rvEdit" data-act="rvEdit">Edit</button>`;
  const stars = [1, 2, 3, 4, 5]
    .map(
      (n) =>
        `<button type="button" class="${state.draft.rating >= n ? 'on' : ''}" data-act="star" data-v="${n}" aria-label="${n} star${n === 1 ? '' : 's'}">★</button>`,
    )
    .join('');
  return `<h3>Your rating</h3>
        <form id="reviewForm">
          <div class="starpick" role="group" aria-label="Rating">${stars}</div>
          <div class="field mt-2"><label for="rvBody">Review (optional)</label>
            <textarea id="rvBody" maxlength="2000" placeholder="What did you think?">${esc(state.draft.body)}</textarea></div>
          <div class="row"><button class="primary" id="rvSave">${myReview ? 'Save changes' : 'Save review'}</button>${myReview ? '<button type="button" data-act="rvEditCancel">Cancel</button>' : ''}</div>
        </form>`;
}
/** Redraws only the "Your rating" card (nothing else on the page, so a video keeps playing), then focuses `focus`. */
export function redrawMyReview(focus) {
  const card = $('#myReviewCard');
  if (!card) return;
  card.innerHTML = myReviewHTML(shownReview.movieId, shownReview.myReview);
  const el = focus && $(focus);
  if (el) el.focus();
}
/** Edit opens the form with the saved review in it; Cancel closes it again, unchanged. */
export function editMyReview(open) {
  const { movieId, myReview } = shownReview;
  if (!myReview) return;
  state.reviewEditing = open ? movieId : null;
  state.draft = { movieId, rating: myReview.rating, body: myReview.body || '' };
  redrawMyReview(open ? '#rvBody' : '#rvEdit');
}
/** After saving (here, or elsewhere: another page, another device): show the saved review, read only. */
export function showSavedReview(movieId, saved, focus) {
  if (shownReview.movieId !== movieId) return;
  shownReview.myReview = saved;
  state.reviewEditing = null;
  state.draft = { movieId, rating: saved.rating, body: saved.body || '' };
  redrawMyReview(focus);
}
/** The review the card currently shows (the watch page compares it with what the server says). */
export const myShownReview = () => shownReview;
export function reviewsHTML(r) {
  if (r.hidden)
    return `<p class="muted">Rate the movie to unlock everyone's reviews${r.stats && r.stats.n ? ` (${plural(r.stats.n, 'review')} so far)` : ''}.</p>`;
  if (!r.reviews.length) return '<p class="muted">No reviews yet. Be the first.</p>';
  return r.reviews
    .map(
      (rv) => `
      <div class="review">
        <div class="who"><b>${esc(rv.username)}</b>${starsHTML(rv.rating)}<span class="muted small">${fmtDate(rv.updated_at)}</span></div>
        ${rv.body ? `<p>${esc(rv.body)}</p>` : ''}
      </div>`,
    )
    .join('');
}
export async function fillReviews(movieId) {
  const box = () => $('#reviews');
  if (reviewsCache[movieId] && box()) box().innerHTML = reviewsHTML(reviewsCache[movieId]);
  try {
    const r = await api(`/api/movies/${movieId}/reviews`);
    reviewsCache[movieId] = r;
    if (box()) box().innerHTML = reviewsHTML(r);
  } catch {
    /* keep showing the cached reviews */
  }
}
