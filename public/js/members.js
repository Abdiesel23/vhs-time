// The admin Members page.
import { state } from './state.js';
import { esc, view } from './helpers.js';

// Where admin status comes from, as set in .env: the provider's admin group, the ADMIN_EMAILS list, or both.
function adminSource(rule = {}) {
  if (rule.group && rule.emails)
    return 'admins are the members of the admin group you set in <code>.env</code>, plus the addresses in <code>ADMIN_EMAILS</code>';
  if (rule.emails) return 'admins are the email addresses in <code>ADMIN_EMAILS</code> in <code>.env</code>';
  return 'admins are the members of the admin group you set in <code>.env</code>';
}

export function renderMembers() {
  const provider = esc(state.cfg.authName || 'Authentik');
  const rows = state.S.members
    .map(
      (m, i) => `
      <tr>
        <td class="muted">${i + 1}</td>
        <td><span class="dot ${m.online ? 'on' : ''}" title="${m.online ? 'online' : 'offline'}" aria-hidden="true"></span><b>${esc(m.username)}</b><span class="sr-only"> (${m.online ? 'online' : 'offline'})</span>
          ${m.isAdmin ? '<span class="badge accent">admin</span>' : ''} ${m.id === state.me.id ? '<span class="badge">you</span>' : ''} ${m.away ? '<span class="badge">on a break</span>' : ''}</td>
        <td><label class="switch"><input type="checkbox" data-act="toggleActive" data-id="${m.id}" ${m.active ? 'checked' : ''}> In rotation</label></td>
        <td><div class="actions-cell">
          <button class="sm" data-act="move" data-id="${m.id}" data-dir="up" aria-label="Move ${esc(m.username)} up" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="sm" data-act="move" data-id="${m.id}" data-dir="down" aria-label="Move ${esc(m.username)} down" ${i === state.S.members.length - 1 ? 'disabled' : ''}>↓</button>
          ${m.id === state.me.id ? '' : `<button class="sm danger" data-act="removeMember" data-id="${m.id}" data-name="${esc(m.username)}">Remove</button>`}
        </div></td>
      </tr>`,
    )
    .join('');
  view.innerHTML = `
      <div class="row between items-center"><h2>Members</h2><div class="row gap-2"><button type="button" data-act="pushMembers">🔔 Notify members</button><button type="button" data-act="emailMembers">✉ Email members</button></div></div>
      <p class="muted">Everyone appears here the first time they sign in with ${provider}, at the back of the line. The order is the pick rotation: whoever is first (and in the rotation) picks next. Picking sends you to the back of the line; skipping keeps your place for next time. Members who are out of the rotation can still watch, vote and review.</p>
      <div class="card tablewrap"><table><thead><tr><th scope="col">#</th><th scope="col">Member</th><th scope="col">Rotation</th><th scope="col">Order</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="muted small">Accounts, passwords and admin access are managed in ${provider}: ${adminSource(state.S.adminRule)}, and their status updates each time they sign in. <b>Remove</b> takes someone out of the club here; to stop them signing back in, also take away their access to the application in ${provider}.</p>`;
}
