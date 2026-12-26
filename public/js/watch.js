// The watch page.
import { state } from './state.js';
import { TV_ICON, castPrepare } from './cast.js';
import { $, esc, plural, starsHTML, subsTrack, view } from './helpers.js';
import { fillReviews, myShownReview, nextNight, reviewCardsHTML, runtimeBadge, showSavedReview } from './home.js';
import { setupParty, teardownParty } from './party.js';
import { GEAR_ICON, attachVideo } from './quality.js';
import { keepSubsChoice } from './subs-choice.js';
import { FS_ICON, resizeHintSeen, setupLayout } from './watch-layout.js';

// how long last round's movie stays up (it is removed when the current round ends, to free up space)
export function availabilityText(prev) {
  if (!prev || !prev.endsWithRound) return '';
  if (!prev.until) return 'Available until this round ends';
  const days = Math.ceil((Date.parse(prev.until) - Date.now()) / 864e5);
  return days > 1 ? `Available to watch for ${days} more days` : 'Last day to watch';
}
// The rating form and everyone's reviews, under the player. It's drawn with the page, and afterwards only its parts
// that change are updated (never the form itself, so typing isn't interrupted, and never anything near the video).
let reviewsShown = ''; // which movie, and when its latest review was saved, the list was last loaded for
// Under the video the rating folds into one line ("Rate Alien ★★★★★ · 2 reviews"), so the page stays about watching;
// a tap opens the full form and everyone's reviews. The round page and the Reviews tab show them in full.
function rateLineHTML(m, w) {
  const mine = w.myReview;
  const n = (w.stats && w.stats.n) || 0;
  return `<span class="rate-what"><b>${mine ? 'Your rating' : `Rate ${esc(m.title)}`}</b> ${mine ? starsHTML(mine.rating) : '<span class="rate-empty" aria-hidden="true">★★★★★</span>'}</span>
    <span class="muted small">${n ? plural(n, 'review') : 'No reviews yet'}</span>`;
}
function updateReviews(m, w) {
  const box = $('#watchReview');
  if (!box) return;
  const line = box.querySelector(':scope > summary');
  if (line) line.innerHTML = rateLineHTML(m, w);
  // A review saved somewhere else (the Reviews tab, another device) shows here too, read only. Not while you're editing
  // or typing in the form, so nothing you've written is lost.
  const shown = myShownReview();
  const mine = w.myReview || null;
  const changed =
    shown.movieId === m.id &&
    mine &&
    (!shown.myReview || shown.myReview.rating !== mine.rating || (shown.myReview.body || '') !== (mine.body || ''));
  const typing = document.activeElement && document.activeElement.id === 'rvBody';
  if (changed && state.reviewEditing !== m.id && !typing) showSavedReview(m.id, mine);
  const key = `${m.id}|${(w.stats && w.stats.n) || 0}|${(w.stats && w.stats.changed) || ''}`;
  if (key !== reviewsShown) {
    reviewsShown = key;
    fillReviews(m.id);
  }
}
export function renderWatch() {
  const prev = state.S.previous;
  const cur = state.S.week && state.S.week.status === 'watching' && state.S.week.movie ? state.S.week : null;
  const isCurrent = !state.watchWeek || (cur && state.watchWeek === cur.id);
  const target = isCurrent ? cur : prev && prev.weekId === state.watchWeek ? prev : null;
  if (!target) {
    teardownParty();
    view.innerHTML = isCurrent
      ? `<div class="empty"><h2>Nothing to watch yet</h2><p>The movie shows up here once the current round's pick is made.</p>${prev ? `<p>Meanwhile, last round's movie, <b>${esc(prev.movie.title)}</b>, is still up. <span class="muted">${esc(availabilityText(prev))}.</span></p><a class="btn primary" href="#/watch/${prev.weekId}">Watch ${esc(prev.movie.title)}</a> ` : ''}<a class="btn" href="#/home">Back to the current round</a></div>`
      : `<div class="empty"><h2>No longer available</h2><p>That movie's file was removed to free up space. You can still rate and review it under Reviews.</p><a class="btn" href="#/watch">Watch the current movie</a></div>`;
    return;
  }
  const weekId = isCurrent ? target.id : target.weekId;
  const m = target.movie;
  const w = target;
  const head = `<h2>${esc(m.title)}</h2><span class="muted">${m.year || ''}</span>${m.runtime ? `<span class="muted small">${runtimeBadge(m.runtime)}</span>` : ''}${isCurrent && nextNight(w) ? `<span class="badge accent">Watch night: ${esc(nextNight(w).label)}</span>` : ''}
        ${isCurrent ? '' : `<span class="badge">Last round's movie</span>${availabilityText(prev) ? `<span class="badge accent">${esc(availabilityText(prev))}</span>` : ''}${cur ? `<a class="small ml-auto" href="#/watch">Go to this round's movie, ${esc(cur.movie.title)} →</a>` : ''}`}`;
  const vidNow = $('#vid');
  if (
    state.party &&
    state.party.movieId === m.id &&
    state.party.weekId === weekId &&
    vidNow &&
    vidNow.dataset.ready === (m.prep.status === 'ready' ? '1' : '0')
  ) {
    // keep the player running
    const h = $('.weekhead');
    if (h) h.innerHTML = head;
    updateReviews(m, w);
    return;
  }
  teardownParty();
  view.innerHTML = `
      <div class="weekhead">${head}</div>
      <div class="watch ${state.watchMode === 'solo' ? 'solo' : ''}">
        <section>
          <div class="player-box">
          <div class="player-wrap">
            ${m.prep.status !== 'ready' ? `<div class="empty"><h2>${m.prep.status === 'failed' ? 'This video could not be prepared' : 'Getting the video ready...'}</h2><p class="muted">${m.prep.status === 'failed' ? esc(m.prep.error) : 'It will start loading here by itself when it is ready.'}</p></div>` : ''}
            <video id="vid" data-ready="${m.prep.status === 'ready' ? 1 : 0}" ${m.prep.status !== 'ready' ? 'class="hidden"' : ''} controls controlslist="nofullscreen" playsinline preload="metadata" ${m.prep.status === 'ready' && !m.hls && !state.S.videoUrl && !state.S.videoStorage ? `src="/stream/${m.id}"` : ''}>${m.hasSubs ? `<track kind="subtitles" src="/subs/${m.id}" srclang="${esc(subsTrack(m.subsLang).lang)}" label="${esc(subsTrack(m.subsLang).label)}">` : ''}</video>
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
            <span class="grip" id="grip" role="slider" tabindex="0" aria-label="Video size" aria-description="Drag the corner, or use the arrow keys: right or up for bigger, left or down for smaller, Home and End for smallest and largest" title="Drag the corner to resize"></span>
            <span class="grip-hint ${resizeHintSeen() ? 'gone' : ''}" id="gripHint" aria-hidden="true">resize <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 10L10 2M4.5 2H10V7.5"/></svg></span>
          </div>
          <div class="watchbar">
            <div class="seg" role="group" aria-label="How do you want to watch?">
              <button type="button" data-act="mode" data-mode="group" aria-pressed="${state.watchMode === 'group'}">Watch with group</button>
              <button type="button" data-act="mode" data-mode="solo" aria-pressed="${state.watchMode === 'solo'}">Watch solo</button>
            </div>
            <button type="button" class="cast-btn" data-act="cast" title="Cast to TV (watches solo)" aria-label="Cast to TV. Casting watches solo.">${TV_ICON}<span>Cast <small>(solo)</small></span></button>
            <span class="muted small" id="partyNote"></span>
            <div class="reacts">${(state.cfg.reactions || []).map((e) => `<button type="button" data-act="react" data-e="${esc(e)}" aria-label="React ${esc(e)}">${esc(e)}</button>`).join('')}</div>
          </div>
        </section>
        <aside class="chat">
          <h3>Chat</h3>
          <div id="msgs" aria-live="polite"></div>
          <form id="chatForm"><input id="chatInput" maxlength="500" placeholder="Say something..." autocomplete="off" aria-label="Chat message"><button class="primary">Send</button></form>
        </aside>
        <div class="fs-bar">
          <button type="button" class="sm" id="fsChat" aria-pressed="false">Show chat</button>
          <button type="button" class="sm" id="fsExit">Exit full screen</button>
        </div>
      </div>
      <details class="watch-review rate-fold" id="watchReview" ${state.rateOpen ? 'open' : ''}>
        <summary>${rateLineHTML(m, w)}</summary>
        ${reviewCardsHTML(m.id, w.myReview)}
      </details>`;
  $('#watchReview').addEventListener('toggle', (e) => (state.rateOpen = e.target.open));
  reviewsShown = '';
  updateReviews(m, w);
  setTimeout(() => {
    const n = $('#partyNote');
    // only if joining the room takes a moment
    if (n && !n.textContent && state.party && !state.party.inRoom) n.textContent = 'Connecting...';
  }, 2000);
  setupParty(m, weekId);
  setupLayout();
  keepSubsChoice(state.party.vid); // before the source is attached, so its first load is seen
  attachVideo(state.party, m);
  castPrepare(state.party, m);
}
