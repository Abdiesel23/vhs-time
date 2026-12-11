// The Reviews tab: this round's movie and every movie the club has picked before, each with its score, a way to rate
// and review it, and everyone's reviews (shown once you've rated it yourself). Also the club's average.
import { state, reviewsCache } from './state.js';
import { $, api, esc, fmtDate, plural, posterHTML, starsHTML, toast, view } from './helpers.js';
import { reviewsHTML, runtimeBadge } from './home.js';
import { refresh } from './realtime.js';
import { availabilityText } from './watch.js';

let data = null; // what /api/reviews sent: { club, movies }

const clubHTML = (c) =>
  c.avg != null
    ? `<div class="card club-score">${starsHTML(c.avg)} <b>${c.avg.toFixed(1)}</b> <span class="muted small">club average across ${plural(c.rated, 'rated movie')}${c.movies > c.rated ? ` (${c.movies} picked in all)` : ''}</span></div>`
    : '';

function scoreHTML(r) {
  if (!r.n) return '<span class="muted small">No reviews yet</span>';
  if (r.avg == null)
    return `<span class="muted small">${plural(r.n, 'review')} so far · rate it to see the score</span>`;
  return `${starsHTML(r.avg)} <span class="muted small">${r.avg.toFixed(1)} · ${plural(r.n, 'review')}</span>`;
}

function itemHTML(r) {
  const prev = state.S.previous;
  const watch = r.current
    ? '<a class="btn sm" href="#/watch">Watch</a>'
    : prev && prev.weekId === r.weekId
      ? `<a class="btn sm" href="#/watch/${r.weekId}">Watch</a> <span class="small text-accent">${esc(availabilityText(prev))}</span>`
      : '';
  return `
      <div class="hist" id="rv-${r.movieId}">
        ${posterHTML({ title: r.title, posterUrl: r.posterUrl })}
        <div>
          <div class="row"><h3 class="m-0">${esc(r.title)}</h3><span class="muted">${r.year || ''}</span>${r.runtime ? `<span class="muted small">${runtimeBadge(r.runtime)}</span>` : ''}<span class="badge">${esc(r.genre)}</span>${r.current ? '<span class="tag">Now showing</span>' : ''}</div>
          <div class="muted small">Picked by ${esc(r.picker || 'a former member')} · ${fmtDate(r.pickedAt)}</div>
          <div class="mt-2 mb-2">${scoreHTML(r)} ${r.mine ? `<span class="badge">You: ${r.mine.rating}★</span>` : ''}</div>
          <p class="muted small">${esc(r.description)}</p>
          <div class="row">
            <button class="sm ${r.mine ? '' : 'primary'}" data-act="rvOpen" data-id="${r.movieId}">${r.mine ? 'Edit your review' : 'Rate it'}</button>
            <button class="sm" data-act="toggleReviews" data-id="${r.movieId}">Show reviews</button>
            ${watch}
          </div>
          <div id="rf-${r.movieId}"></div>
          <div id="hr-${r.movieId}"></div>
        </div>
      </div>`;
}

/** The rating form for one movie, opened under it. Several can be open at once, so it uses classes, not ids. */
export function reviewFormHTML(r) {
  const rating = (r.mine && r.mine.rating) || 0;
  const stars = [1, 2, 3, 4, 5]
    .map(
      (n) =>
        `<button type="button" class="${rating >= n ? 'on' : ''}" data-act="rvStar" data-v="${n}" aria-label="${n} star${n === 1 ? '' : 's'}">★</button>`,
    )
    .join('');
  return `<form class="rv-inline mt-2" data-movie="${r.movieId}" data-rating="${rating}">
          <div class="starpick" role="group" aria-label="Rating for ${esc(r.title)}">${stars}</div>
          <div class="field mt-2"><label for="rvb-${r.movieId}">Review (optional)</label>
            <textarea id="rvb-${r.movieId}" name="body" maxlength="2000" placeholder="What did you think?">${esc((r.mine && r.mine.body) || '')}</textarea></div>
          <div class="row"><button class="primary sm">${r.mine ? 'Update review' : 'Save review'}</button><button type="button" class="sm" data-act="rvClose" data-id="${r.movieId}">Cancel</button></div>
        </form>`;
}

export const findReviewItem = (movieId) => data && data.movies.find((m) => m.movieId === Number(movieId));

export async function renderReviews() {
  view.innerHTML = '<div class="empty">Loading...</div>';
  try {
    data = await api('/api/reviews');
  } catch (e) {
    if (state.route === 'reviews') view.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    return;
  }
  if (state.route !== 'reviews') return; // the user moved on while this was loading
  if (!data.movies.length) {
    view.innerHTML =
      '<div class="empty"><h2>No reviews yet</h2><p>Once the club\'s first movie is up, you can rate and review it here, and every movie after it.</p></div>';
    return;
  }
  view.innerHTML = `<div class="weekhead"><h2>Reviews</h2></div>
      <p class="muted">Rate and review any movie the club has picked. Everyone else's reviews show once you've rated a movie yourself.</p>
      <div id="clubScore">${clubHTML(data.club)}</div>
      <div class="card">${data.movies.map(itemHTML).join('')}</div>`;
}

/** Saves a review from the tab, then redraws only that movie (other open forms keep what's typed) and its reviews. */
export async function saveInlineReview(form) {
  const movieId = Number(form.dataset.movie);
  const rating = Number(form.dataset.rating);
  if (!rating) return toast('Pick a star rating first', 'err');
  const body = form.body.value;
  try {
    await api(`/api/movies/${movieId}/review`, { method: 'PUT', body: { rating, body } });
  } catch (e) {
    return toast(e.message, 'err');
  }
  delete reviewsCache[movieId];
  // the round page and the watch page start from what was just saved (their own copy of the page data is refreshed too,
  // without waiting for the live update)
  if (state.draft && state.draft.movieId === movieId) state.draft = { movieId, rating, body: body.trim() };
  toast('Review saved', 'ok');
  refresh();
  try {
    data = await api('/api/reviews');
  } catch {
    return;
  }
  const r = findReviewItem(movieId);
  const el = $(`#rv-${movieId}`);
  if (!r || !el) return;
  el.outerHTML = itemHTML(r);
  const club = $('#clubScore');
  if (club) club.innerHTML = clubHTML(data.club);
  const box = $(`#hr-${movieId}`);
  const toggle = $(`#rv-${movieId} [data-act="toggleReviews"]`);
  if (box && toggle) {
    box.innerHTML = `<div class="mt-2">${reviewsHTML(await api(`/api/movies/${movieId}/reviews`))}</div>`;
    toggle.textContent = 'Hide reviews';
  }
}
