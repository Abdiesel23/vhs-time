// Who's in the club, for every member: the Members page (everyone, the genres they've voted for, their average), a
// member's card (tap a name: how many reviews, and a link to them), and a member's reviews page. Names and online dots come from the page's state (already shared with everyone); genre votes,
// averages and reviews from /api/club. No spoilers: averages leave out this round's movie until you've rated it, and
// someone's reviews show only for movies you've rated yourself (the server sees to both).
import { state } from './state.js';
import { api, esc, toast, view } from './helpers.js';

const online = (id) => !!(state.S.members.find((m) => m.id === id) || {}).online;
const stars = (n) => (n == null ? '—' : `${n.toFixed(1)}★`);
const dot = (id) => `<span class="dot ${online(id) ? 'on' : ''}" aria-hidden="true"></span>`;
const status = (id) => `<span class="sr-only"> (${online(id) ? 'online' : 'offline'})</span>`;
const tags = (m) =>
  [
    m.isAdmin ? '<span class="badge accent">admin</span>' : '',
    m.id === state.me.id ? '<span class="badge">you</span>' : '',
    m.away ? '<span class="badge">on a break</span>' : '',
  ].join('');
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A member's card: who, whether they're online, how many reviews, and a link to them. */
export async function memberCard(id) {
  let m;
  try {
    m = await api(`/api/club/${id}`);
  } catch (e) {
    return toast(e.message, 'error');
  }
  const dlg = document.createElement('dialog');
  dlg.className = 'member-sheet';
  dlg.setAttribute('aria-label', m.username);
  dlg.innerHTML = `
    <div class="row between items-center"><h3>${dot(m.id)}${esc(m.username)}${status(m.id)}</h3>${online(m.id) ? '<span class="badge good">● online now</span>' : ''}</div>
    <p class="mt-2 mb-0">${m.reviews ? plural(m.reviews, 'review') : 'No reviews yet.'}</p>
    <div class="row end mt-2"><button type="button" data-close>Close</button>${m.reviews ? `<a class="btn primary" href="#/club/${m.id}" data-close>See ${esc(m.username)}'s reviews</a>` : ''}</div>`;
  document.body.append(dlg);
  dlg.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', () => dlg.close()));
  dlg.addEventListener('click', (e) => e.target === dlg && dlg.close()); // a tap outside the card closes it
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

/** The Members page (#/club), or one member's reviews (#/club/<id>). */
export function renderClub() {
  return state.clubMember ? renderMemberReviews(state.clubMember) : renderMembersList();
}

async function renderMembersList() {
  view.innerHTML = '<h2>Members</h2><p class="muted">Loading...</p>';
  let d;
  try {
    d = await api('/api/club');
  } catch (e) {
    view.innerHTML = `<h2>Members</h2><p class="error">${esc(e.message)}</p>`;
    return;
  }
  if (state.route !== 'club' || state.clubMember) return;
  const n = state.S.members.filter((m) => m.online).length;
  const rows = d.members
    .map(
      (m) => `<tr>
        <td><button type="button" class="linklike" data-act="memberCard" data-id="${m.id}">${dot(m.id)}<b>${esc(m.username)}</b>${status(m.id)}</button> ${tags(m)}</td>
        <td class="muted">${esc(m.likes.join(', '))}</td><td>${stars(m.avg)}</td></tr>`,
    )
    .join('');
  const club = d.club.avg == null ? '' : `Club average ${stars(d.club.avg)} over ${plural(d.club.movies, 'movie')}.`;
  const critics = d.toughest
    ? ` Toughest critic: ${esc(d.toughest.username)} (${stars(d.toughest.avg)}) · Most generous: ${esc(d.generous.username)} (${stars(d.generous.avg)})`
    : '';
  view.innerHTML = `
    <div class="row between items-center"><h2>Members</h2><span class="muted">${plural(d.members.length, 'member')}${n ? ` · ${n} online now` : ''}</span></div>
    <p class="muted mb-2">Everyone in the club. Tap a name to see their reviews.${state.me.isAdmin ? ' <a href="#/members">Manage members</a>' : ''}</p>
    <div class="card tablewrap"><table class="club-table"><thead><tr><th scope="col">Member</th><th scope="col">Voted for</th><th scope="col">Average</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${club || critics ? `<p class="muted small mt-2">${club}${critics}</p>` : ''}
    <p class="muted small">Voted for: the genres someone has voted for most, from votes that are over. Averages leave out this round's movie until you've rated it.</p>`;
}

async function renderMemberReviews(id) {
  view.innerHTML = '<p class="muted">Loading...</p>';
  let m;
  try {
    m = await api(`/api/club/${id}`);
  } catch (e) {
    view.innerHTML = `<p><a href="#/club">← Members</a></p><p class="error">${esc(e.message)}</p>`;
    return;
  }
  if (state.route !== 'club' || state.clubMember !== id) return;
  const list = m.reviewList
    .map(
      (
        r,
      ) => `<div class="member-pick">${r.posterUrl ? `<img src="${esc(r.posterUrl)}" alt="" width="44" height="66" loading="lazy">` : ''}
        <div><b>${esc(r.title)}</b> <span class="muted">${r.year || ''}</span>
        <div><span aria-label="${r.rating} out of 5 stars">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</span></div>
        ${r.body ? `<div class="muted">“${esc(r.body)}”</div>` : ''}</div></div>`,
    )
    .join('');
  view.innerHTML = `
    <p class="mb-1"><a href="#/club">← Members</a></p>
    <div class="row between items-center"><h2>${dot(m.id)}${esc(m.username)}'s reviews${status(m.id)}</h2><span class="muted">${plural(m.reviews, 'review')}</span></div>
    ${list ? `<div class="card">${list}</div>` : `<p class="muted">${m.reviews ? 'None you can see yet.' : 'No reviews yet.'}</p>`}
    ${m.hiddenReviews ? `<p class="muted small">${plural(m.hiddenReviews, 'more review')} stay hidden until you've rated those movies (no spoilers).</p>` : ''}`;
}
