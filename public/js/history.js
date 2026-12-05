// Past rounds.
import { state } from './state.js';
import { api, esc, fmtDate, plural, posterHTML, starsHTML, view } from './helpers.js';
import { runtimeBadge } from './home.js';
import { availabilityText } from './watch.js';

export async function renderHistory() {
  view.innerHTML = '<div class="empty">Loading...</div>';
  let rows;
  try {
    rows = await api('/api/history');
  } catch (e) {
    if (state.route === 'history') view.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    return;
  }
  if (state.route !== 'history') return; // the user moved on while this was loading
  if (!rows.length) {
    view.innerHTML =
      '<div class="empty"><h2>No history yet</h2><p>Finished rounds will show up here with their ratings and reviews.</p></div>';
    return;
  }
  view.innerHTML = `<h2>Past movies</h2><div class="card">${rows
    .map(
      (r) => `
      <div class="hist">
        ${posterHTML({ title: r.title, posterUrl: r.posterUrl })}
        <div>
          <div class="row"><h3 class="m-0">${esc(r.title)}</h3><span class="muted">${r.year || ''}</span>${r.runtime ? `<span class="muted small">${runtimeBadge(r.runtime)}</span>` : ''}<span class="badge">${esc(r.genre)}</span></div>
          <div class="muted small">Picked by ${esc(r.picker || 'a former member')} · ${fmtDate(r.pickedAt)}</div>
          <div class="mt-2 mb-2">
            ${r.n ? `${starsHTML(r.avg)} <span class="muted small">${r.avg.toFixed(1)} · ${plural(r.n, 'review')}</span>` : '<span class="muted small">No reviews</span>'}
            ${r.mine ? `<span class="badge">You: ${r.mine}★</span>` : ''}
          </div>
          <p class="muted small">${esc(r.description)}</p>
          <button class="sm" data-act="toggleReviews" data-id="${r.movieId}">Show reviews</button>
          ${state.S.previous && state.S.previous.weekId === r.weekId ? `<a class="btn sm" href="#/watch/${r.weekId}">Watch</a> <span class="small text-accent">${esc(availabilityText(state.S.previous))}</span>` : ''}
          <div id="hr-${r.movieId}"></div>
        </div>
      </div>`,
    )
    .join('')}</div>`;
}
