// The Library: what members can watch, and the admin's list of every movie.
import { state } from './state.js';
import { api, esc, plural, posterHTML, thumbHTML, view } from './helpers.js';
import { prepBadge, runtimeBadge } from './home.js';
import { availabilityText } from './watch.js';

export async function renderLibrary() {
  view.innerHTML = '<div class="empty">Loading...</div>';
  if (!state.me.isAdmin) return renderMemberLibrary();
  try {
    const [files, movies] = await Promise.all([api('/api/admin/files'), api('/api/movies')]);
    state.lib = { files, movies };
  } catch (e) {
    if (state.route === 'library') view.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    return;
  }
  if (state.route !== 'library') return; // the user moved on while this was loading
  drawLibrary();
}
// what a member sees in the Library: what's up to watch now, and everything the club has picked
async function renderMemberLibrary() {
  let rows;
  try {
    rows = await api('/api/history');
  } catch (e) {
    if (state.route === 'library') view.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    return;
  }
  if (state.route !== 'library') return;
  const cur =
    state.S.week && state.S.week.movie && ['watching', 'awaiting'].includes(state.S.week.status) ? state.S.week : null;
  const prev = state.S.previous;
  const watchable = (r) => prev && r.weekId === prev.weekId;
  const item = (m, extra, btn) => `
      <div class="lib-item">
        ${posterHTML({ title: m.title, posterUrl: m.posterUrl })}
        <div class="grow"><div><b>${esc(m.title)}</b> <span class="muted">${m.year || ''}</span>${m.runtime ? ` <span class="muted small">${runtimeBadge(m.runtime)}</span>` : ''}</div>${extra}</div>
        ${btn}
      </div>`;
  view.innerHTML = `
      <div class="weekhead"><h2>Library</h2></div>
      <p class="muted">The current movie and last round's movie can be watched here. ${state.cfg.keepRounds ? 'Older movies are removed to free up space, but you can still rate and review them under Reviews.' : 'You can rate and review older ones under Reviews.'}</p>
      <div class="card lib">
        ${cur ? item(cur.movie, `<div class="muted small">This round's movie</div>`, cur.status === 'watching' ? '<a class="btn sm primary" href="#/watch">Watch</a>' : '<span class="badge">Coming soon</span>') : ''}
        ${rows
          .map((r) =>
            item(
              r,
              `<div class="muted small">${esc(r.genre || '')}${r.picker ? ` · picked by ${esc(r.picker)}` : ''}</div>${watchable(r) && availabilityText(prev) ? `<div class="small text-accent">${esc(availabilityText(prev))}</div>` : ''}`,
              watchable(r)
                ? `<a class="btn sm" href="#/watch/${r.weekId}">Watch</a>`
                : '<span class="muted small">No longer available</span>',
            ),
          )
          .join('')}
        ${!cur && !rows.length ? '<p class="muted">Nothing here yet. Movies show up as the club picks them.</p>' : ''}
      </div>`;
}
// an older pick whose file was cleaned up (the current pick, still waiting for its file, is not that)
const removedFile = (m) =>
  !m.file &&
  m.used &&
  state.cfg.keepRounds > 0 &&
  !(state.S && state.S.week && state.S.week.movie && state.S.week.movie.id === m.id);
// a long file name may wrap after a dot, dash or underscore ("Casablanca.1942." / "1080p.mkv"), not mid-word
const breakable = (name) => esc(name).replace(/([._-])/g, '$1<wbr>');
function drawLibrary() {
  const { movies } = state.lib;
  view.innerHTML = `
      <div class="weekhead"><h2>Library</h2><span class="muted">${plural(movies.length, 'movie')} picked so far</span></div>
      <p class="muted mb-2">Every pick lands here. Add a video file to a new pick, or swap the one on the current pick.</p>
      ${state.cfg.keepRounds ? `<details class="how mb-3"><summary>How this works</summary><p class="muted small">${` To free up space, the files of older movies (the original and the converted copy) are deleted automatically: ${state.cfg.keepRounds === 2 ? "only this round's movie and last round's are kept, and members can watch both. Last round's movie is removed when this round ends" : `the last ${state.cfg.keepRounds} rounds are kept`}. Reviews and history stay.`.trim()}</p></details>` : ''}
      ${state.S.previous && availabilityText(state.S.previous) ? `<p class="small">Last round's movie, <b>${esc(state.S.previous.movie.title)}</b>: ${esc(availabilityText(state.S.previous).toLowerCase())}.</p>` : ''}
      <div class="card tablewrap">
        <table class="lib-table">
          <thead><tr><th></th><th>Movie</th><th>File</th><th></th></tr></thead>
          <tbody>${
            movies
              .map(
                (m) => `
            <tr>
              <td>${thumbHTML(m)}</td>
              <td><b>${esc(m.title)}</b> <span class="muted">${m.year || ''}</span></td>
              <td>${m.file ? `<span class="small">${breakable(m.file)}</span>` : removedFile(m) ? '<span class="badge" title="Cleanup let this older movie\'s file go. It\'s deleted from a club-only media folder, and only unlinked from one that looks like your main library (see the status card).">older movie, file no longer used</span>' : '<span class="badge accent">No file</span>'}
                ${m.file && !m.fileExists ? '<span class="badge text-danger">file missing</span>' : m.file ? prepBadge(m.prep, '') : ''}
                ${m.prep && m.prep.status === 'failed' ? `<div class="small error">${esc(m.prep.error)}</div>` : ''}
                ${m.subs ? `<div class="small muted">${m.subs.has ? `Subtitles: ${m.subs.source === 'embedded' ? 'from inside the video' : esc(m.subs.note || m.subs.name || 'file next to the video')}` : `No subtitles${m.subs.auto ? ` (${esc(m.subs.auto.toLowerCase())})` : ''}`}</div>` : ''}</td>
              <td><div class="actions-cell">
                ${m.file && m.fileExists && m.prep && m.prep.status !== 'preparing' ? `<button class="sm" data-act="prepareAgain" data-id="${m.id}" title="Check the file again and convert it if a browser can't play it">${m.prep.status === 'failed' ? 'Try again' : 'Prepare again'}</button>` : ''}
                ${state.S.previous && state.S.previous.movie.id === m.id ? `<a class="btn sm" href="#/watch/${state.S.previous.weekId}" title="${esc(availabilityText(state.S.previous))}">Watch</a>` : ''}
                ${state.S.week && state.S.week.status === 'watching' && state.S.week.movie && state.S.week.movie.id === m.id ? '<a class="btn sm" href="#/watch">Watch</a>' : ''}
                ${m.file && !removedFile(m) ? `<button class="sm" data-act="libSubs" data-id="${m.id}">Subtitles</button>` : ''}
                ${removedFile(m) ? '' : `<button class="sm" data-act="libFile" data-id="${m.id}" data-title="${esc(m.title)}" data-file="${esc(m.file || '')}">${m.file ? 'Change file' : 'Add file'}</button>`}
              </div></td>
            </tr>`,
              )
              .join('') ||
            '<tr><td colspan="4" class="muted">Nothing here yet. Movies show up as the club picks them.</td></tr>'
          }
          </tbody>
        </table>
      </div>`;
}
