// The admin Settings page: status card and every settings card.
import { state } from './state.js';
import { $, api, esc, plural, post, view } from './helpers.js';
import { refresh } from './realtime.js';

export async function renderAdminSettings() {
  if (!state.adminSettings) {
    view.innerHTML = '<p class="muted">Loading...</p>';
    try {
      state.adminSettings = await api('/api/admin/settings');
    } catch (e) {
      if (state.route === 'settings') view.innerHTML = `<div class="error">${esc(e.message)}</div>`;
      return;
    }
    if (state.route !== 'settings') return; // the user moved on while this was loading
  }
  const s = state.adminSettings,
    m = s.mail;
  setTimeout(loadStatus, 0);
  setTimeout(autoCheckMovieInfo, 0);
  setTimeout(loadRadarrLists, 0);
  const status = (ok, onText, offText) => `<span class="badge ${ok ? 'good' : ''}">${ok ? onText : offText}</span>`;
  view.innerHTML = `
      <h2>Settings</h2>
      ${s.movieInfo && !s.movieInfo.provider ? '<div class="card warn-card"><b>Movie search is off.</b> Members can\'t search for movies to pick until you set it up below, in <b>Movie info</b>: a free TMDB key is recommended, or use OMDb or Radarr.</div>' : ''}
      <div class="card" id="statusCard">${statusHTML(adminStatus)}</div>
      <form id="adminSettingsForm" autocomplete="off">
        ${movieInfoCardHTML(s.movieInfo)}
        <div class="card">
          <div class="row between"><h3 class="m-0">Email (SMTP)</h3>${status(s.emailReady, 'Ready', m.problems && m.problems.length ? 'Not working' : 'Not set up')}</div>
          <p class="muted small">Members who turn on email reminders (in <b>My settings</b>) are told when genre voting opens, when it's their turn to pick, and when the movie is ready.</p>
${
  m.fromEnv
    ? envMailHTML(m)
    : `
          <p class="muted small">Works with Gmail or any SMTP server. For Gmail, turn on 2-Step Verification, then create an <b>app password</b> at Google Account &gt; Security &gt; App passwords, and use your full Gmail address as the username.
            <button type="button" class="sm" data-act="gmailPreset">Use Gmail settings</button></p>
          <div class="grid2">
            <div class="field"><label for="sHost">SMTP server</label><input id="sHost" name="host" value="${esc(m.host)}" placeholder="smtp.gmail.com" autocapitalize="off"></div>
            <div class="field"><label for="sPort">Port</label><input id="sPort" name="port" type="number" min="1" max="65535" value="${esc(m.port)}"></div>
            <div class="field"><label for="sSecure">Connection security</label><select id="sSecure" name="secure"><option value="false" ${m.secure ? '' : 'selected'}>STARTTLS (usually port 587)</option><option value="true" ${m.secure ? 'selected' : ''}>SSL/TLS (usually port 465)</option></select></div>
            <div class="field"><label for="sUser">Username</label><input id="sUser" name="user" value="${esc(m.user)}" placeholder="you@gmail.com" autocapitalize="off" autocomplete="off"></div>
            <div class="field"><label for="sPass">App password</label><input id="sPass" name="password" type="password" autocomplete="new-password" placeholder="${m.hasPassword ? '•••••••• saved. Type to replace' : 'Paste the 16-character app password'}"></div>
            <div class="field"><label for="sFromName">From name <span class="muted">(optional)</span></label><input id="sFromName" name="fromName" value="${esc(m.fromName)}" placeholder="${esc(state.cfg.clubName)}"></div>
            <div class="field"><label for="sFrom">From address <span class="muted">(optional)</span></label><input id="sFrom" name="from" value="${esc(m.from)}" placeholder="Defaults to the username. Gmail may replace it."></div>
          </div>
`
}
          <div class="row"><div class="field grow m-0"><label for="tEmail">Send a test email to</label><input id="tEmail" type="email" value="${esc(state.me.contactEmail)}" placeholder="you@example.com"></div>
            <button type="button" data-act="testEmail" class="self-end">${m.fromEnv ? 'Send test email' : 'Save and send test'}</button></div>
        </div>

        ${videoCardHTML(s.video || { maxMbps: 6, maxHeight: 1080 })}
        ${videoAddressCardHTML(s.videoAddress || {})}
        ${storageCardHTML(s.storage || {})}

        ${notifyCardHTML(s.notifyEvents, s.pushOn !== false)}
        ${discordCardHTML(s.discord || {})}
        ${radarrCardHTML(s.radarr || {})}
        ${subsCardHTML(s.subtitles)}

        <div class="card" data-summary="Voting ${(s.timing.voteHours ?? 48) ? `${esc(s.timing.voteHours ?? 48)} h` : 'no limit'} · picking ${Number(s.timing.pickHours) ? `${esc(s.timing.pickHours)} h` : 'no limit'}">
          <h3 class="mt-0">Time limits</h3>
          <div class="grid2">
            <div class="field"><label for="tVote">Hours for genre voting</label><input id="tVote" name="voteHours" type="number" min="0" max="336" value="${esc(s.timing.voteHours ?? 48)}"><span class="muted small">Voting closes after this long even if not everyone has voted; the top genre wins (random if nobody voted). 0 means no time limit.</span></div>
            <div class="field"></div>
            <div class="field"><label for="tHours">Hours to pick a movie</label><input id="tHours" name="pickHours" type="number" min="0" max="720" value="${esc(s.timing.pickHours)}"><span class="muted small">After this long, their turn is skipped to the next person (they keep their place). 0 means no time limit.</span></div>
            <div class="field"><label for="tRemind">Remind them when this many hours are left</label><input id="tRemind" name="remindHoursBefore" type="number" min="0" max="719" value="${esc(s.timing.remindHoursBefore)}"><span class="muted small">0 means no second reminder.</span></div>
          </div>
          <label class="check mt-1"><input type="checkbox" name="tEndEarly" ${s.timing.endEarly !== false ? 'checked' : ''}> <span><b>End the round early once everyone has rated the movie</b> <span class="muted">(24 hours after the last rating, so anyone joining meanwhile can catch up. Never later than usual, and not while a second watch night is still ahead.)</span></span></label>
        </div>
        <div class="error" id="settingsErr"></div>
        <div class="row"><button class="primary">Save settings</button></div>
      </form>
      ${backupCardHTML(s.backups)}`;
  foldSettings();
  checkVideoAddress();
}
// ── section shortcuts, and cards folded to one line ──
// Each card folds to its title and status ("Using TMDB · tap to change"), so the page shows what needs attention.
// Cards with a problem, and Movie info until it's set up, stay open. What you open or close stays that way while you're
// on the page. On a computer, folded cards sit two to a row (CSS).
const SECTION_NAMES = {
  'Email (SMTP)': 'Email',
  'Video quality for streaming': 'Video',
  'Direct video address': 'Video address',
  'Video storage (Cloudflare R2)': 'Storage',
  'Radarr (get movies automatically)': 'Radarr',
  'Subtitles (OpenSubtitles)': 'Subtitles',
};
const foldChoice = new Map(); // card id -> open (true) or folded (false), as the admin left it
export function foldSettings() {
  const cards = [...view.querySelectorAll('#adminSettingsForm > .card, #backupCard')].filter((c) =>
    c.querySelector('h3'),
  );
  const chips = [['statusCard', 'Status']];
  for (const card of cards) {
    const h3 = card.querySelector('h3');
    const title = h3.textContent.trim();
    if (!card.id)
      card.id = `set-${title
        .toLowerCase()
        .replace(/[^a-z]+/g, '-')
        .replace(/^-|-$/g, '')}`;
    chips.push([card.id, SECTION_NAMES[title] || title]);
    const badge = card.querySelector(':scope > .row.between > .badge, :scope > .row.between > span > .badge');
    const text = badge ? badge.textContent.trim() : card.dataset.summary || '';
    const problem = !!badge && (/\b(late|warn)\b/.test(badge.className) || /not working/i.test(text));
    const needed = card.id === 'movieInfoCard' && /not set up/i.test(text);
    const open = foldChoice.has(card.id) ? foldChoice.get(card.id) : problem || needed;
    card.classList.add('fold-card');
    card.classList.toggle('folded', !open);
    if (!h3.querySelector('.fold-btn')) {
      h3.innerHTML = `<button type="button" class="fold-btn" aria-expanded="${open}">${h3.innerHTML}</button>`;
      const line = document.createElement('p');
      line.className = 'fold-line muted small';
      const verb = matchMedia('(hover: hover)').matches ? 'click' : 'tap'; // a mouse clicks, a finger taps
      line.textContent = `${text ? `${text} · ` : ''}${verb} to ${/not set up/i.test(text) ? 'set up' : 'change'}`;
      (h3.closest('.row.between') || h3).after(line);
    }
  }
  if (!view.querySelector('.secs')) {
    const nav = document.createElement('div');
    nav.className = 'secs';
    nav.setAttribute('aria-label', 'Settings sections');
    nav.innerHTML = chips.map(([id, name]) => `<a href="#${id}" data-sec="${id}">${esc(name)}</a>`).join('');
    view.querySelector('h2').after(nav);
  }
  const form = $('#adminSettingsForm');
  if (form && !form.dataset.folds) {
    form.dataset.folds = '1';
    // a required field the browser flags on Save is opened, so the admin can see what it's asking for
    form.addEventListener('invalid', (e) => setFold(e.target.closest('.fold-card'), true), true);
  }
}
export function setFold(card, open) {
  if (!card) return;
  foldChoice.set(card.id, open);
  card.classList.toggle('folded', !open);
  const b = card.querySelector('.fold-btn');
  if (b) b.setAttribute('aria-expanded', String(open));
}
// ── backups card ──
const fmtBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
// in the club's time zone (the schedule's), whatever the admin's own device uses
// how many backups are kept, and how much space they take up
const keptHTML = (b) => {
  const { count, totalMB } = b.limits || {};
  const rule =
    count && totalMB
      ? `Keeps up to ${plural(count, 'backup')} and ${totalMB} MB in all; the oldest are deleted first.`
      : count
        ? `Keeps up to ${plural(count, 'backup')}; the oldest are deleted first.`
        : totalMB
          ? `Keeps up to ${totalMB} MB of backups in all; the oldest are deleted first.`
          : 'Keeps every backup (no limit is set): delete old ones yourself, or set <code>BACKUP_MAX_COUNT</code> or <code>BACKUP_MAX_TOTAL_MB</code> in .env.';
  const now = b.list.length ? `${plural(b.list.length, 'backup')}, ${fmtBytes(b.used || 0)}` : 'no backups yet';
  return `${rule} <span class="muted">Now: ${now}.</span>`;
};
const when = (iso, tz) =>
  new Date(iso).toLocaleString([], {
    timeZone: tz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
// note: the result of the last press, kept on the card: { ok: true|false, text }; schedNote: the same for the schedule
export function backupCardHTML(b, note = null, schedNote = null) {
  if (!b) return '';
  const upcoming = b.schedule
    ? b.next.length
      ? `Next: ${b.next.map((t) => esc(when(t, b.tz))).join(' · ')}`
      : 'No upcoming runs.'
    : 'Scheduled backups are off.';
  const lastAuto = b.lastAuto
    ? `<p class="small ${b.lastAuto.ok ? 'ok-text' : 'error'}">Last scheduled backup, ${esc(when(b.lastAuto.at, b.tz))}: ${b.lastAuto.ok ? '✓ ' : 'failed. '}${esc(b.lastAuto.text)}</p>`
    : '';
  const sched = `<form id="backupScheduleForm" class="mt-4">
          <div class="field"><label for="bkCron">Schedule</label><input id="bkCron" name="schedule" value="${esc(b.schedule)}" placeholder="0 4 * * *" autocomplete="off" spellcheck="false">
          <span class="muted small">A cron line: minute, hour, day of the month, month, day of the week, in the club's time zone (${esc(b.tz)}). For example <code>0 4 * * *</code> is every day at 4:00, and <code>30 3 * * 0</code> is Sundays at 3:30. Leave it empty to turn scheduled backups off. At most once an hour.</span></div>
          <div class="row"><button class="btn">Save schedule</button></div>
          ${schedNote ? `<p class="small ${schedNote.ok ? 'ok-text' : 'error'}" role="status">${schedNote.ok ? '✓ ' : ''}${esc(schedNote.text)}</p>` : ''}
          <p class="small muted">${upcoming}</p>
          ${lastAuto}
        </form>`;
  const result = note
    ? `<p class="small ${note.ok ? 'ok-text' : 'error'}" id="backupInfo" role="status">${note.ok ? '✓ ' : ''}${esc(note.text)}</p>`
    : '<p class="small" id="backupInfo" role="status"></p>';
  const rows = b.list.length
    ? `<ul class="small">${b.list
        .slice(0, 10) // the newest ten; the rest are counted below
        .map(
          (x) =>
            `<li>${esc(new Date(x.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))} <span class="muted">· ${esc(x.name)} · ${fmtBytes(x.bytes)}</span></li>`,
        )
        .join(
          '',
        )}${b.list.length > 10 ? `<li class="muted">and ${plural(b.list.length - 10, 'older backup')}</li>` : ''}</ul>`
    : '<p class="muted small">No backups saved yet.</p>';
  return `<div class="card mt-4" id="backupCard">
        <h3 class="mt-0">Backups</h3>
        <p class="muted small">Saves a copy of the database and its keys in the backups folder on your server (inside the data folder, or <code>BACKUP_PATH</code> in .env), while the club keeps running. Nothing is downloaded. Movie files, converted copies and your .env file aren't included: keep your own copy of .env. <code>RESTORE.txt</code> in each explains how to put it back.</p>
        <p class="small">${keptHTML(b)}</p>
        ${b.problem && !(note && !note.ok) ? `<p class="error">Can't save backups right now. ${esc(b.problem)}</p>` : ''}
        <div class="row"><button class="btn" data-act="saveBackup">Save a backup now</button></div>
        ${result}
        ${rows}
        ${sched}
      </div>`;
}
// ── status card ──
let adminStatus = null;
const gb = (n) => (n >= 1e12 ? (n / 1e12).toFixed(1) + ' TB' : (n / 1e9).toFixed(n >= 1e11 ? 0 : 1) + ' GB');
export const ago = (iso) => {
  if (!iso) return '';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1
    ? 'just now'
    : m < 60
      ? `${m} min ago`
      : m < 1440
        ? `${Math.round(m / 60)} h ago`
        : `${Math.round(m / 1440)} d ago`;
};
function diskTile(label, d) {
  if (!d) return `<div class="tile"><h4>${label}</h4><p class="muted">Unknown</p></div>`;
  const used = 1 - d.free / d.total,
    low = d.free < 20e9 || d.free / d.total < 0.1;
  return `<div class="tile"><h4>${label}</h4><b>${gb(d.free)} free</b> <span class="muted small">of ${gb(d.total)}</span>
      <div class="meter ${low ? 'warn' : ''}"><i style="width:${Math.round(used * 100)}%"></i></div>${low ? '<p class="small error">Running low.<span class="label-long"> A converted movie can take several GB.</span></p>' : ''}</div>`;
}
function statusHTML(st) {
  if (!st) return '<div class="row between"><h3 class="m-0">Status</h3></div><p class="muted">Loading...</p>';
  const c = st.conversion,
    e = st.email,
    cl = st.cleanup;
  const badge = (ok, t) => `<span class="badge ${ok ? 'good' : 'late'}">${t}</span>`;
  const conv = c.active
    ? `<b>Preparing "${esc(c.active.title)}"</b> · ${c.active.progress}%<div class="meter"><i style="width:${c.active.progress}%"></i></div>`
    : '<b>Idle</b>';
  return `
      <div class="row between"><h3 class="m-0">Status</h3><button type="button" class="sm" data-act="refreshStatus">Refresh</button></div>
      ${st.lockedSecrets && st.lockedSecrets.length ? `<p class="small error mt-2"><b>Saved settings that can't be unlocked:</b> ${esc(st.lockedSecrets.join(', '))}. ${esc(st.lockedSecretsAdvice || '')}</p>` : ''}
      <div class="status-grid mt-3">
        ${diskTile('Media folder', st.disk.media)}
        ${diskTile('<span class="label-long">App data and converted copies</span><span class="label-short">App data</span>', st.disk.data)}
        <div class="tile"><h4><span class="label-long">Video preparation</span><span class="label-short">Converting</span></h4>${conv}${c.limits ? `<p class="small muted">Limit: ${c.limits.maxHeight ? c.limits.maxHeight + 'p' : 'original size'} · ${c.limits.maxMbps ? c.limits.maxMbps + ' Mbps' : 'no bitrate limit'}${c.limits.ladder !== false ? ' · plus 720p and 480p' : ''}</p>` : ''}${c.queued ? `<p class="small muted">${c.queued} more waiting</p>` : ''}
          <p class="small">${c.ffmpeg ? (c.ffmpeg.ok ? badge(true, 'ffmpeg ok') : badge(false, 'no ffmpeg')) : ''} ${c.gpu ? (c.gpu.off ? '<span class="badge">CPU</span>' : badge(c.gpu.ok, c.gpu.ok ? `GPU ok${{ nvenc: ' (NVIDIA)', qsv: ' (Intel)', vaapi: ' (VAAPI)' }[c.hwaccel] || ''}` : 'GPU failed')) : ''}</p>
          ${c.gpu && !c.gpu.ok && !c.gpu.off ? `<p class="small error">${esc(c.gpu.message)}</p>` : c.gpu && c.gpu.ok && /VAAPI|Quick Sync/.test(c.gpu.message) ? `<p class="small muted">${esc(c.gpu.message)}</p>` : ''}
          ${c.failed.length ? `<p class="small error">Could not prepare: ${esc(c.failed.map((f) => f.title).join(', '))}</p>` : ''}</div>
        <div class="tile"><h4>Email</h4>${e.ready ? badge(true, 'Set up') : e.problems && e.problems.length ? badge(false, 'Not working') : badge(false, 'Not set up')}
          ${e.problems && e.problems.length ? `<p class="small error">SMTP settings in .env need fixing: ${esc(e.problems.join(' '))}</p>` : ''}
          ${e.last ? `<p class="small ${e.last.ok ? 'muted' : 'error'}">Last ${e.last.ok ? 'sent' : 'failed'} ${ago(e.last.at)}${e.last.ok ? '' : `: ${esc(e.last.error)}`}</p>` : '<p class="small muted">Nothing sent since the app started.</p>'}</div>
        <div class="tile"><h4>Discord</h4>${st.discord.ready ? badge(true, 'Posting') : '<span class="badge">Off</span>'}
          ${st.discord.last ? `<p class="small ${st.discord.last.ok ? 'muted' : 'error'}">Last post ${st.discord.last.ok ? 'worked' : 'failed'} ${ago(st.discord.last.at)}${st.discord.last.ok ? '' : `: ${esc(st.discord.last.error)}`}</p>` : ''}</div>
        ${
          st.radarr
            ? `<div class="tile"><h4>Radarr</h4>${st.radarr.on ? badge(true, 'On') : `<span class="badge">${st.radarr.configured ? 'Off' : 'Not set up'}</span>`}
          ${st.radarr.last ? `<p class="small ${st.radarr.last.ok ? 'muted' : 'error'}">${st.radarr.last.ok ? `Reached ${ago(st.radarr.last.at)}` : `Problem ${ago(st.radarr.last.at)}: ${esc(st.radarr.last.error)}`}</p>` : ''}
          <p class="small muted">Library mount: ${st.radarr.library ? 'found' : 'not mounted'}</p>
          ${st.radarr.on && st.radarr.problems && st.radarr.problems.list.length ? radarrProblemsHTML(st.radarr.problems.list, false) : ''}</div>`
            : ''
        }
        ${
          st.casts
            ? `<div class="tile"><h4>Cast to TV</h4>${
                st.casts.length
                  ? `<b>${plural(st.casts.length, 'live link')}</b>
          ${st.casts
            .slice(0, 4)
            .map(
              (c) =>
                `<p class="small muted mt-1 mb-1">${esc(c.username)} · ${esc(c.title)}${c.inUse ? ' · <span class="text-accent">playing</span>' : ''} · until ${esc(new Date(c.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</p>`,
            )
            .join('')}
          <button type="button" class="sm danger mt-1" data-act="revokeCasts">Revoke all</button>`
                  : '<b>None</b> <span class="muted small">no TV links in use</span>'
              }
          <div><button type="button" class="sm mt-2" data-act="testCastRoute">Test TV links</button></div></div>`
            : ''
        }
        <div class="tile"><h4>Cleanup</h4>${cl.enabled ? `<b>On</b> <span class="muted small">keeps the last ${cl.keepRounds} rounds</span>` : '<b>Off</b>'}
          ${cl.last ? `<p class="small muted">Checked ${ago(cl.last.at)}${cl.last.removed.length ? `, removed ${esc(cl.last.removed.join(', '))}` : ', nothing to remove'}</p>` : ''}
          ${cl.last && cl.last.sharedMedia ? "<p class=\"small error\">The media folder looks shared with your main library (more than 20 videos the club isn't using), so movies attached by hand aren't deleted, only the app's own copies. Give the club its own media folder.</p>" : ''}</div>
        ${st.visitor ? `<div class="tile"><h4><span class="label-long">Visitor addresses</span><span class="label-short">Visitors</span></h4>${visitorTileHTML(st.visitor)}</div>` : ''}
        <div class="tile"><h4>App</h4><b>Up ${st.uptimeSec < 3600 ? Math.round(st.uptimeSec / 60) + ' min' : st.uptimeSec < 86400 ? Math.round(st.uptimeSec / 3600) + ' h' : Math.round(st.uptimeSec / 86400) + ' days'}</b> <span class="muted small">v${esc(st.version)}</span>
          <p class="small">${!st.movieSearch ? badge(false, 'No movie search') : st.movieInfo && st.movieInfo.fallback ? badge(false, `Movie search: ${esc(MI_NAMES[st.movieInfo.fallback.to])} standing in`) : st.movieInfo && st.movieInfo.health && !st.movieInfo.health.ok ? badge(false, `Movie search: ${esc(st.movieInfo.name)} not working`) : badge(true, `Movie search: ${esc((st.movieInfo && st.movieInfo.name) || 'TMDB')}`)}</p>
          ${st.movieInfo && st.movieInfo.fallback ? `<p class="small muted">${esc(MI_NAMES[st.movieInfo.fallback.from])} isn't working, see Movie info below</p>` : ''}
          <p class="small muted">Watch nights: alternate Thu/Fri at ${((st.watchNight.hour + 11) % 12) + 1} ${st.watchNight.hour < 12 ? 'AM' : 'PM'}, ${esc(st.watchNight.timezone)}</p></div>
      </div>`;
}
/**
 * Settings > Status: can the app tell members apart (their real addresses), or does everyone look like the proxy or
 * Cloudflare? When not, it says what that breaks (TV links above all) and the exact settings to change.
 */
function visitorTileHTML(v) {
  const badge = (ok, t) => `<span class="badge ${ok ? 'good' : 'late'}">${t}</span>`;
  const code = (t) => `<code>${esc(t)}</code>`;
  const ignored = v.ignoredHeader
    ? `<p class="small">${code('REAL_IP_HEADER=x-forwarded-for')} is ignored (visitors can fake that header's first address): leave it empty and use the settings below.</p>`
    : '';
  const after = `<p class="small muted">On Unraid's template these are <b>Behind a reverse proxy</b> and <b>Real visitor address header</b> (under Show more settings). Restart the app, then check here again from a phone on mobile data. More in docs/reverse-proxy.md.</p>`;
  if (v.cloudflareAddr) {
    return `${badge(false, 'Needs fixing')}<p class="small">The app sees you at <b>one of Cloudflare's addresses</b> instead of your own, so it can't tell members apart.</p>
      <p class="small"><b>What that breaks:</b> a TV link only works from two places, and Cloudflare reaches the app from many addresses, so a TV can look like it's in several places: its link may switch itself off partway through a movie, and the member has to cast again. Sign-in limits are also shared by everyone.</p>${ignored}
      <p class="small"><b>To fix it,</b> in ${code('.env')}:</p>
      <ul class="small">
        <li>Behind <b>Nginx Proxy Manager</b>: ${code('TRUST_PROXY=true')} and ${code('REAL_IP_HEADER=x-real-ip')}, with NPM set up for Cloudflare as in the guide.</li>
        <li>Behind <b>another proxy</b> (Caddy, Traefik, nginx): ${code('TRUST_PROXY=2')}, counting Cloudflare and your proxy.</li>
      </ul>${after}`;
  }
  if (v.private) {
    return `${badge(false, 'Check setup')}<p class="small">The app sees you at <b>a private network address</b>. On your home network that's expected: check again from a phone on mobile data.</p>
      <p class="small">If it's still private there, the app sees every member as your proxy. <b>What that breaks:</b> TV links can't tell one place from another, so a link passed on to someone else keeps working, and sign-in limits are shared by everyone.</p>${ignored}
      <p class="small"><b>To fix it,</b> in ${code('.env')}: ${
        v.trustProxy
          ? `${code('REAL_IP_HEADER=x-real-ip')} behind Nginx Proxy Manager, or count every proxy in front of the app in ${code('TRUST_PROXY')} (${code('2')} for two, ${code('3')} for three).`
          : `${code('TRUST_PROXY=true')} (and ${code('REAL_IP_HEADER=x-real-ip')} behind Nginx Proxy Manager).`
      }</p>${after}`;
  }
  return `${badge(true, 'Working')}<p class="small muted">The app sees you at a public address${v.viaCloudflare ? ', through Cloudflare' : ''}${v.realIpHeader ? ` (from ${code(v.realIpHeader)})` : ''}. Each member is told apart correctly.</p>${ignored}`;
}
export async function loadStatus() {
  try {
    adminStatus = await api('/api/admin/status');
  } catch {
    return;
  }
  const box = $('#statusCard');
  if (box && state.route === 'settings') box.innerHTML = statusHTML(adminStatus);
}
// ── settings cards: email, video quality, Discord ──
function envMailHTML(m) {
  const problems = m.problems || [];
  return `${
    problems.length
      ? `
          <p class="error small"><b>Email is off: SMTP isn't working.</b> ${problems.length === 1 ? 'This setting needs' : 'These settings need'} fixing in <code>.env</code> (or the Unraid template), then recreate the container:</p>
          <ul class="error small">${problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`
      : ''
  }
          <p class="muted small">These settings come from the server's <code>.env</code> file, so they can't be changed here. To change them, edit <code>SMTP_HOST</code>, <code>SMTP_USER</code>, <code>SMTP_PASSWORD</code> and the rest in <code>.env</code>, then recreate the container.</p>
          <div class="grid2">
            <div class="field"><label>SMTP server</label><input value="${esc(m.host)}:${esc(m.port)} (${m.secure ? 'SSL/TLS' : 'STARTTLS'})" disabled></div>
            <div class="field"><label>Username</label><input value="${esc(m.user)}" disabled></div>
            <div class="field"><label>Password</label><input value="${m.hasPassword ? 'Set in .env' : 'Missing: add SMTP_PASSWORD to .env'}" disabled></div>
            <div class="field"><label>From</label><input value="${esc(m.fromName ? `${m.fromName} <${m.from || m.user}>` : m.from || m.user)}" disabled></div>
          </div>`;
}
function videoCardHTML(v) {
  const sizes = [
    [0, 'Keep the original size'],
    [2160, '4K (2160p)'],
    [1440, '1440p'],
    [1080, '1080p (recommended)'],
    [720, '720p'],
    [480, '480p'],
  ];
  return `
        <div class="card" data-summary="Up to ${v.maxHeight ? `${esc(v.maxHeight)}p` : 'original size'} · ${Number(v.maxMbps) ? `${esc(v.maxMbps)} Mbps` : 'no bitrate limit'}">
          <h3 class="mt-0">Video quality for streaming</h3>
          <p class="muted small">Big rips are re-encoded into a smaller copy so lots of people can watch at once without buffering. Your original file is never changed.
            Each viewer streams at up to this rate, so <b>10 people need about 10 × the limit</b> of upload speed. For 1080p: <b>6 Mbps</b> looks good and leaves plenty of headroom (recommended), 8 to 10 is excellent, and below 4 dark or grainy scenes start to look blocky.</p>
          <div class="grid2">
            <div class="field"><label for="vMbps">Maximum bitrate (Mbps)</label><input id="vMbps" name="maxMbps" type="number" min="0" max="100" step="0.5" value="${esc(v.maxMbps)}">
              <span class="muted small">Files above this are made smaller. 0 means no limit.</span></div>
            <div class="field"><label for="vHeight">Maximum picture size</label><select id="vHeight" name="maxHeight">${sizes.map(([h, l]) => `<option value="${h}" ${Number(v.maxHeight) === h ? 'selected' : ''}>${l}</option>`).join('')}</select>
              <span class="muted small">Larger video (like 4K) is scaled down to this.</span></div>
          </div>
          <label class="check mt-1 mb-3"><input type="checkbox" name="vLadder" ${v.ladder !== false ? 'checked' : ''}> <span>Also make <b>720p and 480p versions</b> for weaker connections <span class="muted">(the player switches by itself on Auto, and viewers can pick a quality. Takes a bit longer to prepare and about 60% more space.)</span></span></label>
          <p class="muted small m-0">Applies to files attached from now on. To redo one already attached, use <b>Prepare again</b> in the Library.</p>
        </div>`;
}
// The direct video address (see src/video-address.js and docs/reverse-proxy.md, "Direct video address").
function videoAddressCardHTML(a) {
  return `
        <div class="card" id="videoAddressCard">
          <div class="row between"><h3 class="m-0">Direct video address</h3><span class="badge" id="vaBadge">${a.url ? 'Checking...' : 'Off'}</span></div>
          <p class="muted small">Send the video itself straight from this server, around Cloudflare, while pages and sign-in stay on the club's own address. Cloudflare's terms don't allow video through its proxy on plans below Enterprise.</p>
          <details class="how mb-2"><summary>How this works</summary>
            <p class="muted small">Make a second address, such as <b>video.${esc(location.hostname.split('.').slice(-2).join('.'))}</b>, that points straight at your server: in Cloudflare, its DNS record is <b>DNS only</b> (grey cloud), and in your reverse proxy it goes to this app <b>without</b> the sign-in in front. The app then gives each member's browser a private link for the movie, good for 12 hours and only while they're signed in, and TVs get their links there too. That address answers nothing else. It does show your server's internet address publicly. Setup, step by step: docs/reverse-proxy.md, "Direct video address".</p>
          </details>
          <div class="field"><label for="vaUrl">Video address <span class="muted">(leave empty to send video from the club's own address, as now)</span></label>
            <input id="vaUrl" name="videoUrl" value="${esc(a.draft ?? a.url ?? '')}" placeholder="https://video.example.com" autocapitalize="off" autocomplete="off" ${a.fromEnv ? 'disabled' : ''}>
            ${a.fromEnv ? '<span class="muted small">Set by VIDEO_URL in .env.</span>' : ''}${a.envProblem ? `<span class="small error">${esc(a.envProblem)}</span>` : ''}</div>
          <div class="row"><button type="button" data-act="checkVideoAddress"${a.url ? '' : ' disabled'}>Check the address</button><span class="muted small" id="vaInfo"></span></div>
        </div>`;
}
/**
 * Checks the saved video address from this browser: does it answer as this app, with no sign-in page in between, and
 * not through Cloudflare's proxy? Returns { ok, text } and updates the card's badge.
 */
export async function checkVideoAddress() {
  const url = state.S && state.S.videoUrl;
  const badge = $('#vaBadge'),
    info = $('#vaInfo');
  const show = (cls, chip, text) => {
    if (badge) {
      badge.className = `badge ${cls}`;
      badge.textContent = chip;
    }
    if (info) info.textContent = text;
    const line = $('#videoAddressCard .fold-line'); // the folded card's one line
    if (line) line.textContent = `${chip} · ${matchMedia('(hover: hover)').matches ? 'click' : 'tap'} to change`;
    if (cls === 'warn' && $('#videoAddressCard')) setFold($('#videoAddressCard'), true); // a problem: show the card
  };
  if (!url) return show('', 'Off', '');
  show('', 'Checking...', 'Checking...');
  try {
    const res = await fetch(`${url}/v/check`, { credentials: 'omit', redirect: 'manual', cache: 'no-store' });
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400))
      return show(
        'warn',
        'Not working',
        'The address is sending people to a sign-in page. Take the sign-in off that address in your reverse proxy.',
      );
    const d = await res.json().catch(() => null);
    if (!d || !d.vhsVideo)
      return show(
        'warn',
        'Not working',
        "Something answers there, but it isn't this app. Check where the address points in your reverse proxy.",
      );
    if (d.throughCloudflare)
      return show(
        'warn',
        'Through Cloudflare',
        'It works, but still goes through Cloudflare. Set its DNS record to DNS only (grey cloud).',
      );
    return show('good', 'Working', `Video comes straight from your server at ${url.replace(/^https?:\/\//, '')}.`);
  } catch {
    return show(
      'warn',
      'Not working',
      "Can't reach it from here. Check its DNS record, your reverse proxy, and its certificate. Until it works, video comes from the club's own address.",
    );
  }
}
// Video storage on Cloudflare R2 (see src/storage.js and docs/video-storage.md).
const size = (n) => (n >= 1e9 ? gb(n) : `${Math.max(1, Math.round(n / 1e6))} MB`);
function storageCardHTML(o) {
  const env = o.fromEnv || {};
  const stored = o.stored || [];
  const failed = stored.filter((r) => r.status === 'failed');
  const uploading = stored.find((r) => r.status === 'uploading');
  const used = stored.filter((r) => r.status === 'ready').reduce((n, r) => n + r.bytes, 0);
  const [cls, chip] = !o.enabled
    ? ['', 'Off']
    : failed.length
      ? ['warn', 'Upload failed']
      : uploading
        ? ['', `Uploading ${Math.round(uploading.progress * 100)}%`]
        : ['good', 'On'];
  const status = (r) =>
    r.status === 'ready'
      ? `In storage · ${size(r.bytes)}`
      : r.status === 'uploading'
        ? `Uploading · ${Math.round(r.progress * 100)}% of ${size(r.bytes)}`
        : `<span class="error">Couldn't upload: ${esc(r.error)}</span>`;
  const field = (id, name, label, value, k, extra = '') =>
    `<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${name}" value="${esc(value || '')}" autocapitalize="off" autocomplete="off" spellcheck="false" ${env[k] ? 'disabled' : ''} ${extra}>${env[k] ? '<span class="muted small">Set in .env.</span>' : ''}</div>`;
  return `
        <div class="card" id="storageCard">
          <div class="row between"><h3 class="m-0">Video storage (Cloudflare R2)</h3><span class="badge ${cls}" id="r2Badge">${esc(chip)}</span></div>
          <p class="muted small">Copy this round's and last round's movie to a private Cloudflare R2 bucket, and play them from there, so movie night doesn't use your home upload. Storage costs about 2 cents per GB a month after the first 10 GB; watching is free.</p>
          <details class="how mb-2"><summary>How this works</summary>
            <p class="muted small">Once a movie is prepared, the app uploads its video to your bucket (the quality levels too). Members' players then get a <b>private link</b> to it, good for 6 hours, made only for signed-in members, and TVs are sent there too. Until the upload finishes, or if storage doesn't answer, video comes from the direct video address or the club's own address, as now. When a round ends, the movie from two rounds back is deleted from the bucket, just like cleanup does here. On the Streams page, viewers playing from storage are <b>estimated</b> from where they are in the movie, since their video doesn't pass through this server. Setup, step by step: docs/video-storage.md.</p>
          </details>
          <label class="check mb-2"><input type="checkbox" name="r2On" ${o.enabled ? 'checked' : ''} ${env.account ? 'disabled' : ''}> <span><b>Play movies from video storage</b></span></label>
          <div class="grid2">
            ${field('r2Account', 'r2Account', 'Account ID', o.account, 'account', 'placeholder="32 letters and numbers, from R2\'s overview page"')}
            ${field('r2Bucket', 'r2Bucket', 'Bucket name', o.bucket, 'bucket', 'placeholder="vhs-time"')}
            ${field('r2Key', 'r2Key', 'Access key ID', o.accessKey, 'accessKey')}
            <div class="field"><label for="r2Secret">Secret access key</label><input id="r2Secret" name="r2Secret" type="password" autocomplete="new-password" placeholder="${o.hasSecret ? '•••••••• saved. Type to replace' : 'Shown once when you make the API token'}" ${env.secret ? 'disabled' : ''}>${env.secret ? '<span class="muted small">Set in .env.</span>' : ''}</div>
          </div>
          <div class="row"><button type="button" data-act="checkStorage">Check storage</button>${failed.length ? '<button type="button" data-act="retryStorage">Try uploading again</button>' : ''}<span class="muted small" id="r2Info"></span></div>
          ${
            stored.length
              ? `<ul class="storage-list small">${stored.map((r) => `<li><b>${esc(r.title)}</b> · ${status(r)}</li>`).join('')}</ul>
          <p class="muted small mb-0">Using about ${size(used)} of storage.</p>`
              : o.enabled
                ? '<p class="muted small mt-2 mb-0">Nothing in storage yet. Movies are uploaded once they\'re picked and prepared.</p>'
                : ''
          }
        </div>`;
}
/** Settings > Video storage > Check: the server puts a file in the bucket and reads it back; this browser then opens
 * its private link, which needs the bucket's CORS policy to let the club's pages in (the computer player needs it). */
export async function checkStorage() {
  const info = $('#r2Info');
  const say = (t, bad) => {
    if (!info) return;
    info.textContent = t;
    info.classList.toggle('error', !!bad);
  };
  say('Checking...');
  const d = readAdminForm().storage || {};
  let r;
  try {
    r = await post('/api/admin/storage/test', d);
  } catch (e) {
    return say(e.message, true);
  }
  const saved = (state.adminSettings.storage || {}).origin;
  if (!saved || !r.link.startsWith(saved + '/'))
    return say('The bucket works from the server. Save, then check again to test it from browsers too.');
  try {
    const text = await (await fetch(r.link, { credentials: 'omit', cache: 'no-store' })).text();
    if (text !== r.expect) throw new Error();
  } catch {
    return say(
      "The server can use the bucket, but browsers can't read from it: add the CORS policy from docs/video-storage.md to the bucket.",
      true,
    );
  }
  say('Working: the server can upload, and browsers can play from it.');
}
function discordCardHTML(d) {
  const ev = d.events || {},
    labels = d.eventLabels || {};
  return `
        <div class="card">
          <div class="row between"><h3 class="m-0">Discord</h3><span class="badge ${d.ready ? 'good' : ''}">${d.ready ? 'Posting' : d.hasWebhook ? 'Off' : 'Not set up'}</span></div>
          <p class="muted small">Club updates are posted to a channel in your Discord server. Voting and picking still happen here; Discord is where people hear about it.
            To get a webhook: in Discord open <b>Server Settings &gt; Integrations &gt; Webhooks &gt; New Webhook</b>, choose the channel, then <b>Copy Webhook URL</b>.</p>
          <label class="check"><input type="checkbox" name="dEnabled" ${d.enabled ? 'checked' : ''}> Post club updates to Discord</label>
          <div class="grid2 mt-2">
            <div class="field"><label for="dWebhook">Webhook URL</label><input id="dWebhook" name="dWebhook" type="password" autocomplete="off" autocapitalize="off" ${d.webhookFromEnv ? 'disabled' : ''} placeholder="${d.webhookFromEnv ? 'Set in .env (DISCORD_WEBHOOK_URL)' : d.hasWebhook ? '•••••••• saved. Paste a new one to replace' : 'https://discord.com/api/webhooks/...'}">
              ${d.envWebhookBad ? '<span class="small error">DISCORD_WEBHOOK_URL in .env is not a valid webhook URL.</span>' : d.webhookFromEnv ? '<span class="muted small">Set in .env. To change it, edit DISCORD_WEBHOOK_URL and recreate the container.</span>' : ''}</div>
            <div class="field"><label for="dInvite">Invite link for members <span class="muted">(optional)</span></label><input id="dInvite" name="dInvite" value="${esc(d.invite || '')}" placeholder="https://discord.gg/..." autocapitalize="off" ${d.inviteFromEnv ? 'disabled' : ''}>
              <span class="muted small">${d.inviteFromEnv ? 'Set in .env (DISCORD_INVITE).' : 'Shown to members when they join and in My settings. In Discord, use <b>Invite People</b> and set the link to never expire.'}</span></div>
          </div>
          <fieldset class="choice events mt-1"><legend>Post when</legend>
            ${Object.keys(labels)
              .map(
                (k) =>
                  `<label class="check"><input type="checkbox" name="ev_${k}" ${ev[k] !== false ? 'checked' : ''}> <span>${esc(labels[k])}</span></label>`,
              )
              .join('')}
            <label class="check mt-2"><input type="checkbox" name="dPing" ${d.ping ? 'checked' : ''}> <span>Notify everyone online (<code>@here</code>) when voting opens and when the movie is ready</span></label>
          </fieldset>
          <div class="row"><button type="button" data-act="testDiscord">Save and send a test message</button></div>
        </div>`;
}
// ── Radarr card ──
// Radarr problems (from the 5-minute health check), shown wherever an admin would look
export function radarrProblemsHTML(list, checkBtn) {
  if (!list) return '';
  if (!list.length)
    return checkBtn
      ? `<p class="small mt-1 mb-3"><span class="badge good">No problems found</span> <button type="button" class="sm link" data-act="checkRadarr">Check now</button></p>`
      : '';
  return `<div class="problems">${list.map((p) => `<p class="${p.level === 'error' ? 'error' : 'warn'} small mt-1 mb-1">${p.level === 'error' ? '⚠' : '•'} ${esc(p.text)}</p>`).join('')}
      ${checkBtn ? '<button type="button" class="sm mt-2" data-act="checkRadarr">Check again</button>' : ''}</div>`;
}
/**
 * The Radarr card's lists (quality profiles, root folders) come from Radarr itself. They're fetched by themselves once
 * per visit, so the dropdowns show names ("VHS Time") rather than "Profile #5" without pressing Test connection first.
 * Only the dropdowns are refreshed, keeping whatever is chosen in them.
 */
let radarrListsTried = false;
async function loadRadarrLists() {
  const r = (state.adminSettings || {}).radarr || {};
  if (state.radarrMeta || radarrListsTried || !r.configured) return;
  radarrListsTried = true;
  try {
    state.radarrMeta = await post('/api/admin/radarr/test', {});
  } catch {
    return; // can't reach Radarr: the card's own problems list says so, and Test connection is still there
  }
  if (state.route !== 'settings' || !$('#radarrCard')) return;
  const fresh = document.createElement('div');
  fresh.innerHTML = radarrCardHTML({ ...r, ...radarrChoices() });
  for (const id of ['rProfile', 'rProfile2', 'rRoot', 'rLib']) {
    const now = $(`#${id}`),
      made = fresh.querySelector(`#${id}`);
    if (now && made) now.innerHTML = made.innerHTML;
  }
  const info = $('#radarrInfo');
  if (info) info.textContent = `Connected to Radarr ${state.radarrMeta.version}.`;
  const btn = $('#radarrCard [data-act="testRadarr"]');
  if (btn) btn.textContent = 'Test connection';
}
/** What's chosen in the Radarr card's dropdowns right now (kept when they're refilled). */
function radarrChoices() {
  const v = (id) => ($(`#${id}`) || {}).value;
  return {
    profileId: v('rProfile') || null,
    fallbackProfileId: v('rProfile2') || null,
    rootFolder: v('rRoot') || '',
    libraryPath: v('rLib') || '',
  };
}
function radarrCardHTML(r) {
  const meta = state.radarrMeta || {};
  const profiles = meta.profiles || [];
  const roots = meta.rootFolders || [];
  const opt = (list, val, label) =>
    list
      .map(
        (x) =>
          `<option value="${esc(x.id ?? x.path)}" ${String(x.id ?? x.path) === String(val ?? '') ? 'selected' : ''}>${esc(x.name ?? x.path)}</option>`,
      )
      .join('') +
    (val && !list.some((x) => String(x.id ?? x.path) === String(val))
      ? `<option value="${esc(val)}" selected>${esc(label(val))}</option>`
      : '');
  const lib = r.library || {};
  return `
        <div class="card" id="radarrCard">
          <div class="row between"><h3 class="m-0">Radarr (get movies automatically)</h3><span class="badge ${r.ready ? 'good' : ''}">${r.ready ? 'On' : r.configured ? 'Off' : 'Not set up'}</span></div>
          <p class="muted small">When a movie is picked, Radarr gets it for you. If it's already in your library, the file is copied over. If not, Radarr downloads it straight into the VHS Time folder, using the quality profile you choose here. A movie on your Radarr list without a file is searched with this profile too, then put back on its own.
            Then it's converted and the round opens by itself. You can always still add a file by hand, and that stops Radarr for that movie.</p>
          ${r.ready || (r.problems && r.problems.at) ? radarrProblemsHTML(r.problems && r.problems.at ? r.problems.list : null, true) : ''}
          <label class="check"><input type="checkbox" name="rEnabled" ${r.enabled ? 'checked' : ''}> Get picked movies with Radarr</label>
          <div class="grid2 mt-2">
            <div class="field"><label for="rUrl">Radarr address</label><input id="rUrl" name="rUrl" value="${esc(r.url || '')}" placeholder="http://192.168.1.50:7878" autocapitalize="off" ${r.urlFromEnv ? 'disabled' : ''}>
              <span class="muted small">${r.urlFromEnv ? 'Set in .env (RADARR_URL).' : 'The local address, not through Authentik. Include the port.'}</span></div>
            <div class="field"><label for="rKey">API key</label><input id="rKey" name="rKey" type="password" autocomplete="off" autocapitalize="off" ${r.keyFromEnv ? 'disabled' : ''} placeholder="${r.keyFromEnv ? 'Set in .env (RADARR_API_KEY)' : r.hasApiKey ? '•••••••• saved. Paste a new one to replace' : 'Radarr: Settings > General > Security'}"></div>
          </div>
          <div class="row"><button type="button" data-act="testRadarr">Test connection${profiles.length ? '' : ' and load profiles'}</button>
            <span class="muted small" id="radarrInfo">${meta.version ? `Connected to Radarr ${esc(meta.version)}.` : ''}</span></div>
          <div class="grid2">
            <div class="field"><label for="rProfile">Quality profile</label><select id="rProfile" name="rProfile"><option value="">Choose...</option>${opt(profiles, r.profileId, (v) => `Profile #${v}`)}</select>
              <span class="muted small">Used for club downloads. The guide suggests one named "VHS Time".</span></div>
            <div class="field"><label for="rProfile2">Second profile <span class="muted">(optional)</span></label><select id="rProfile2" name="rProfile2"><option value="">None</option>${opt(profiles, r.fallbackProfileId, (v) => `Profile #${v}`)}</select>
              <span class="muted small">Tried if the first finds nothing for a while.</span></div>
            <div class="field"><label for="rFallbackH">Switch to the second profile after (hours)</label><input id="rFallbackH" name="rFallbackH" type="number" min="1" max="168" value="${esc(r.fallbackAfterHours ?? 6)}"></div>
            <div class="field"><label for="rMax">Largest download allowed (GB)</label><input id="rMax" name="rMax" type="number" min="0" max="500" step="0.5" value="${esc(r.maxSizeGB ?? 16)}">
              <span class="muted small">Checked by the app as each club download starts: a bigger release (or a disc image) is cancelled and blocked, and Radarr looks for another. 0 means no limit.</span></div>
            <div class="field"><label for="rRoot">VHS Time folder, as Radarr sees it</label><select id="rRoot" name="rRoot"><option value="">Choose...</option>${opt(roots, r.rootFolder, (v) => v)}</select>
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
// ── notification switches card ──
function notifyCardHTML(n, pushOn = true) {
  if (!n) return '';
  const rows = Object.entries(n.events)
    .map(
      ([k, e]) => `<tr>
        <th scope="row">${esc(e.label)}<span class="muted small">${esc(e.who)}</span></th>
        <td><label class="ne-box"><input type="checkbox" name="ne_${k}_email" ${n.on[k].email ? 'checked' : ''} aria-label="${esc(e.label)}: email"></label></td>
        <td><label class="ne-box"><input type="checkbox" name="ne_${k}_push" ${n.on[k].push ? 'checked' : ''} aria-label="${esc(e.label)}: notification"></label></td>
      </tr>`,
    )
    .join('');
  return `<div class="card">
        <h3 class="mt-0">Notifications</h3>
        ${pushOn ? '' : '<p class="error small mt-0"><b>Phone notifications are off:</b> the server can\'t read its notification key (<code>.vapid.json</code> in the data folder). The container log says why. Email still works.</p>'}
        <p class="muted small mt-0">Choose which events send an email and which send a phone or browser notification. Changes apply from the next event. Members' own choices still count: email only goes to members with reminders on, and notifications only to devices that turned them on. <b>Email members</b>, <b>Notify members</b> and test messages always send. When the pick reminder goes out is set under <b>Time limits</b>.</p>
        <table class="ne-table">
          <thead><tr><th scope="col">Event</th><th scope="col">Email</th><th scope="col">Push</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
}
// ── movie info card ──
export const MI_NAMES = { tmdb: 'TMDB', omdb: 'OMDb', radarr: 'Radarr' };
const MI_LIMITS = {
  omdb: 'OMDb compared to TMDB: members have to type a title (no browsing popular movies in the genre), and a free key allows 1,000 lookups a day (each search uses about 11).',
  radarr:
    "Radarr compared to TMDB: members have to type a title (no browsing popular movies in the genre), results come as one list (no 'Show more'), and search stops working whenever Radarr is down or restarting. The movie data itself is TMDB's, and picks work the same.",
};
/** Top-right badge: green when the source in use works, amber while another stands in, red when it's failing. */
function miBadgeHTML(o) {
  const h = o.provider && (o.health || {})[o.provider];
  const [cls, text] = !o.provider
    ? ['', 'Not set up']
    : o.fallback
      ? ['warn', `${MI_NAMES[o.fallback.to]} standing in`]
      : h && !h.ok
        ? ['late', `${o.name} not working`]
        : ['good', `Using ${o.name}`];
  return `<span class="badge ${cls}" id="miBadge">${esc(text)}</span>`;
}
/** The live part of the Movie info card: which source is in use, whether it's working, and any fallback. */
function miLiveHTML(o) {
  if (!o.provider)
    return `<p class="mi-status"><span class="status-dot bad"></span><b>Not set up.</b> Add a key below${o.radarrOn ? '' : ', or switch on Radarr (Settings > Radarr) to search through it'}.</p>`;
  const h = (o.health || {})[o.provider];
  const state = !h
    ? '<span class="status-dot wait"></span>Checking...'
    : h.ok
      ? `<span class="status-dot ok"></span><b>Working</b> <span class="muted">· checked ${esc(ago(h.at))}</span>`
      : `<span class="status-dot bad"></span><b>Not working:</b> ${esc(h.error)}`;
  const wanted =
    o.choice !== 'auto' && o.choice !== o.provider
      ? `<p class="mi-note warn">You chose ${MI_NAMES[o.choice]}, but ${o.choice === 'radarr' ? 'Radarr is switched off or not set up (Settings > Radarr)' : `there's no ${MI_NAMES[o.choice]} key`}, so ${esc(o.name)} is used for now.</p>`
      : '';
  const fb = o.fallback
    ? `<p class="mi-note warn"><b>Fallback in effect:</b> ${MI_NAMES[o.fallback.to]} is answering searches because ${MI_NAMES[o.fallback.from]} stopped working (${esc(ago(o.fallback.at))}). ${MI_NAMES[o.fallback.from]} is tried again every couple of minutes, and this note clears by itself once it works. <span class="muted">${MI_NAMES[o.fallback.from]} said: ${esc(o.fallback.reason)}</span></p>`
    : '';
  return `<p class="mi-status">Using <b>${esc(o.name)}</b> · ${state}</p>${wanted}${fb}${MI_LIMITS[o.provider] ? `<p class="mi-note">${MI_LIMITS[o.provider]}</p>` : ''}`;
}
function movieInfoCardHTML(o) {
  if (!o) return '';
  const keyField = (
    id,
    label,
    has,
    fromEnv,
    envName,
    clearName,
  ) => `<div class="field"><label for="${id}">${label}</label>
      <input id="${id}" name="${id}" type="password" autocomplete="off" autocapitalize="off" ${fromEnv ? 'disabled' : ''} placeholder="${fromEnv ? `Set in .env (${envName})` : has ? 'Saved. Type a new one to replace it' : ''}">
      ${has && !fromEnv ? `<label class="check small mt-1"><input type="checkbox" name="${clearName}"> Remove the saved key</label>` : ''}</div>`;
  const av = o.available || {};
  const opt = (v, label, why) =>
    `<option value="${v}" ${o.choice === v ? 'selected' : ''}>${label}${why ? ` (${why})` : ''}</option>`;
  return `<div class="card" id="movieInfoCard">
        <div class="row between"><h3 class="m-0">Movie info</h3>${miBadgeHTML(o)}</div>
        <p class="muted small">Where movie search, posters, genres and runtimes come from. On <b>Automatic</b> it's TMDB, then OMDb, then Radarr: the first one that's set up. If the one in use stops working, the next one answers instead until it's back, and you'll see a note here.</p>
        <ul class="muted small plain-list">
          <li><b>TMDB (recommended):</b> a free key from themoviedb.org (<b>Settings &gt; API</b>). The only one that lets members browse popular movies in the round's genre, not just search by title.</li>
          <li><b>OMDb:</b> a free key from omdbapi.com/apikey.aspx (click the link in their email to switch it on). Title search only, 1,000 lookups a day.</li>
          <li><b>Radarr:</b> no key. Uses Radarr's own movie search when Radarr is switched on (Settings &gt; Radarr). Title search only.</li>
        </ul>
        <div class="field narrow"><label for="miSource">Use</label>
          <select id="miSource" name="miSource">
            ${opt('auto', 'Automatic: TMDB, then OMDb, then Radarr')}
            ${opt('tmdb', 'TMDB', av.tmdb ? '' : 'no key yet')}
            ${opt('omdb', 'OMDb', av.omdb ? '' : 'no key yet')}
            ${opt('radarr', 'Radarr', av.radarr ? '' : 'Radarr is off')}
          </select></div>
        <div id="miLive">${miLiveHTML(o)}</div>
        <div class="grid2">
          ${keyField('miTmdb', 'TMDB API key or read access token', o.hasTmdb, o.tmdbFromEnv, 'TMDB_API_KEY', 'miTmdbClear')}
          ${keyField('miOmdb', 'OMDb API key', o.hasOmdb, o.omdbFromEnv, 'OMDB_API_KEY', 'miOmdbClear')}
        </div>
        <p class="muted small">Movies picked through any of them keep working if you switch later.</p>
        <div class="row"><button type="button" data-act="testMovieInfo">Save and test</button><span class="muted small" id="movieInfoInfo" role="status"></span></div>
      </div>`;
}
export function movieInfoForm(fd) {
  const o = (state.adminSettings && state.adminSettings.movieInfo) || {};
  return {
    source: fd.get('miSource') || o.choice || 'auto',
    ...(o.tmdbFromEnv ? {} : { tmdbKey: (fd.get('miTmdb') || '').trim(), clearTmdb: fd.get('miTmdbClear') === 'on' }),
    ...(o.omdbFromEnv ? {} : { omdbKey: (fd.get('miOmdb') || '').trim(), clearOmdb: fd.get('miOmdbClear') === 'on' }),
  };
}
/** Shows the new Movie info state without redrawing the page (so nothing typed elsewhere is lost). */
export function showMovieInfo(v) {
  state.adminSettings.movieInfo = v;
  const live = $('#miLive');
  if (live) live.innerHTML = miLiveHTML(v);
  const b = $('#miBadge');
  if (b) b.outerHTML = miBadgeHTML(v);
  const sel = $('#miSource');
  if (sel)
    for (const op of sel.options) {
      const why =
        op.value === 'auto'
          ? ''
          : v.available && v.available[op.value]
            ? ''
            : op.value === 'radarr'
              ? ' (Radarr is off)'
              : ' (no key yet)';
      op.textContent = (op.value === 'auto' ? 'Automatic: TMDB, then OMDb, then Radarr' : MI_NAMES[op.value]) + why;
    }
  const warn = $('.warn-card');
  if (warn && v.provider) warn.remove();
  for (const k of ['miTmdb', 'miOmdb']) {
    const i = $('#' + k);
    if (i) i.value = '';
  }
}
/** On opening Settings: check the source in use if it hasn't been checked for a while, so the status is real. */
async function autoCheckMovieInfo() {
  const o = state.adminSettings && state.adminSettings.movieInfo;
  if (!o || !o.provider) return;
  const h = (o.health || {})[o.provider];
  if (h && Date.now() - Date.parse(h.at) < 10 * 60e3) return;
  try {
    const v = await post('/api/admin/movieinfo/test', {});
    if (state.route === 'settings') showMovieInfo(v);
  } catch {
    /* shown as "Checking..." until the next try */
  }
}
// ── subtitles card ──
function subsCardHTML(o) {
  if (!o) return '';
  return `<div class="card">
        <div class="row between"><h3 class="m-0">Subtitles (OpenSubtitles)</h3><span class="badge ${o.configured ? 'good' : ''}">${o.configured ? 'Set up' : 'Not set up'}</span></div>
        <p class="muted small">Lets you search OpenSubtitles from <b>Library > Subtitles</b>, closest match first, and adds the one you choose next to the video. You need a free account at opensubtitles.com: then <b>Profile > API consumers > New consumer</b> gives you an API key. Adding your username and password is recommended: downloads then count against your account (about 20 a day on a free one).</p>
        <div class="grid2">
          <div class="field"><label for="osKey">API key</label><input id="osKey" name="osKey" type="password" autocomplete="off" autocapitalize="off" ${o.keyFromEnv ? 'disabled' : ''} placeholder="${o.keyFromEnv ? 'Set in .env (OPENSUBTITLES_API_KEY)' : o.hasApiKey ? 'Saved. Type a new one to replace it' : ''}"></div>
          <div class="field"><label for="osUser">Username <span class="muted">(recommended)</span></label><input id="osUser" name="osUser" autocomplete="off" autocapitalize="off" value="${esc(o.username || '')}" ${o.userFromEnv ? 'disabled' : ''}></div>
          <div class="field"><label for="osPass">Password</label><input id="osPass" name="osPass" type="password" autocomplete="new-password" ${o.passFromEnv ? 'disabled' : ''} placeholder="${o.passFromEnv ? 'Set in .env (OPENSUBTITLES_PASSWORD)' : o.hasPassword ? 'Saved. Type a new one to replace it' : ''}"></div>
        </div>
        <label class="check mt-1 mb-3"><input type="checkbox" name="osAuto" ${o.auto ? 'checked' : ''}> Add English subtitles automatically when a movie is prepared</label>
        <p class="muted small mt-neg">Only when the movie has none, and only a close match: one OpenSubtitles recognizes as your exact file, or one made for the same kind of release (Blu-ray, WEB, DVD). Otherwise it's skipped and you can add subtitles yourself from the Library.</p>
        <div class="row"><button type="button" data-act="testSubs">Test connection</button><span class="muted small" id="subsInfo">${o.quota && o.quota.remaining != null ? `${plural(o.quota.remaining, 'download')} left today (as of the last download).` : ''}</span></div>
      </div>`;
}
// ── reading and saving the form ──
export function readAdminForm() {
  const f = $('#adminSettingsForm');
  const fd = new FormData(f);
  const envMail = state.adminSettings && state.adminSettings.mail && state.adminSettings.mail.fromEnv;
  return {
    ...(envMail
      ? {}
      : {
          mail: {
            host: fd.get('host').trim(),
            port: Number(fd.get('port')),
            secure: fd.get('secure') === 'true',
            user: fd.get('user').trim(),
            from: fd.get('from').trim(),
            fromName: fd.get('fromName').trim(),
          },
          password: fd.get('password'),
        }),
    timing: {
      voteHours: Number(fd.get('voteHours')),
      pickHours: Number(fd.get('pickHours')),
      remindHoursBefore: Number(fd.get('remindHoursBefore')),
      endEarly: fd.get('tEndEarly') === 'on',
    },
    ...(state.adminSettings.videoAddress && state.adminSettings.videoAddress.fromEnv
      ? {}
      : { videoUrl: (fd.get('videoUrl') || '').trim() }),
    storage: storageForm(fd),
    video: {
      maxMbps: Number(fd.get('maxMbps')),
      maxHeight: Number(fd.get('maxHeight')),
      ladder: fd.get('vLadder') === 'on',
    },
    radarr: {
      enabled: fd.get('rEnabled') === 'on',
      ...(state.adminSettings.radarr && state.adminSettings.radarr.urlFromEnv
        ? {}
        : { url: (fd.get('rUrl') || '').trim() }),
      apiKey: (fd.get('rKey') || '').trim(),
      profileId: Number(fd.get('rProfile')) || null,
      fallbackProfileId: Number(fd.get('rProfile2')) || null,
      fallbackAfterHours: Number(fd.get('rFallbackH')),
      maxSizeGB: Number(fd.get('rMax')),
      rootFolder: fd.get('rRoot') || '',
      libraryPath: fd.get('rLib') || '',
      retrySearchHours: Number(fd.get('rRetry')),
      alertAfterHours: Number(fd.get('rAlert')),
      autoStart: fd.get('rAuto') === 'on',
      useLibrary: fd.get('rUseLib') === 'on',
      deleteOriginal: fd.get('rDelete') === 'on',
      removeAfterImport: fd.get('rForget') === 'on',
    },
    movieInfo: movieInfoForm(fd),
    subtitles: {
      ...(state.adminSettings.subtitles && state.adminSettings.subtitles.keyFromEnv
        ? {}
        : { apiKey: (fd.get('osKey') || '').trim() }),
      ...(state.adminSettings.subtitles && state.adminSettings.subtitles.userFromEnv
        ? {}
        : { username: (fd.get('osUser') || '').trim() }),
      ...(state.adminSettings.subtitles && state.adminSettings.subtitles.passFromEnv
        ? {}
        : { password: fd.get('osPass') || '' }),
      auto: fd.get('osAuto') === 'on',
    },
    notifyEvents: Object.fromEntries(
      Object.keys((state.adminSettings.notifyEvents || {}).events || {}).map((k) => [
        k,
        { email: fd.get(`ne_${k}_email`) === 'on', push: fd.get(`ne_${k}_push`) === 'on' },
      ]),
    ),
    discord: {
      enabled: fd.get('dEnabled') === 'on',
      ...(state.adminSettings.discord && state.adminSettings.discord.inviteFromEnv
        ? {}
        : { invite: (fd.get('dInvite') || '').trim() }),
      webhook: (fd.get('dWebhook') || '').trim(),
      ping: fd.get('dPing') === 'on',
      events: Object.fromEntries(
        Object.keys((state.adminSettings.discord || {}).eventLabels || {}).map((k) => [k, fd.get('ev_' + k) === 'on']),
      ),
    },
  };
}
function storageForm(fd) {
  const env = ((state.adminSettings || {}).storage || {}).fromEnv || {};
  const out = {};
  if (!env.account) {
    out.enabled = fd.get('r2On') === 'on';
    out.account = (fd.get('r2Account') || '').trim();
  }
  if (!env.bucket) out.bucket = (fd.get('r2Bucket') || '').trim();
  if (!env.accessKey) out.accessKey = (fd.get('r2Key') || '').trim();
  if (!env.secret) out.secret = fd.get('r2Secret') || '';
  return out;
}
export async function saveAdminSettings() {
  const before = ((state.adminSettings || {}).videoAddress || {}).url || '';
  const beforeStore = ((state.adminSettings || {}).storage || {}).origin || '';
  state.adminSettings = await api('/api/admin/settings', { method: 'PUT', body: readAdminForm() });
  // a new video address or bucket: the page reloads, because the browser only lets the page reach addresses it was
  // opened with
  if ((state.adminSettings.videoAddress || {}).url !== before) return location.reload();
  if ((state.adminSettings.storage || {}).origin !== beforeStore) return location.reload();
  await refresh(); // the rest of the app shows whether email is ready
}
export const keepDraft = () => {
  const d = readAdminForm();
  if (d.mail) state.adminSettings.mail = { ...state.adminSettings.mail, ...d.mail };
  state.adminSettings.timing = d.timing;
  state.adminSettings.video = d.video;
  const { secret, ...sc } = d.storage;
  state.adminSettings.storage = { ...state.adminSettings.storage, ...sc };
  if (d.videoUrl !== undefined)
    state.adminSettings.videoAddress = { ...state.adminSettings.videoAddress, draft: d.videoUrl };
  if (state.adminSettings.notifyEvents)
    state.adminSettings.notifyEvents = { ...state.adminSettings.notifyEvents, on: d.notifyEvents };
  const { webhook, ...dc } = d.discord;
  state.adminSettings.discord = { ...state.adminSettings.discord, ...dc };
  const { apiKey, ...rc } = d.radarr;
  state.adminSettings.radarr = { ...state.adminSettings.radarr, ...rc };
};
