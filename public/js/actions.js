// What every button with data-act="..." does.
import { state } from './state.js';
import {
  MI_NAMES,
  backupCardHTML,
  checkStorage,
  checkVideoAddress,
  foldSettings,
  keepDraft,
  loadStatus,
  movieInfoForm,
  readAdminForm,
  renderAdminSettings,
  saveAdminSettings,
  showMovieInfo,
} from './admin-settings.js';
import { loadState } from './boot.js';
import { cast, castEnded, castRouteOk, castSubStyle, drawCast, startCast } from './cast.js';
import { $, $$, api, ask, esc, modal, plural, post, sessionStore, toast } from './helpers.js';
import { editMyReview, fillFileSelect, readyNote, reviewsHTML, runSearch, snForm } from './home.js';
import { updateInstallUI } from './install.js';
import { renderLibrary } from './library.js';
import { fmtDay, prefsFieldsHTML, savePrefs } from './my-settings.js';
import { installHTML } from './notifications.js';
import { setMode } from './party.js';
import { refresh } from './realtime.js';
import { manageSubs } from './subtitles.js';
import { findReviewItem, reviewFormHTML } from './reviews.js';
import { memberCard } from './club.js';

let moving = false; // a member move is on its way to the server (see move)

export const actions = {
  async logout() {
    await post('/api/logout');
    // the provider's own sign-out page, when the admin set one (OIDC_SIGNOUT_URL): signs out of the provider too
    if (state.cfg.signOutUrl) return location.assign(state.cfg.signOutUrl);
    sessionStore.set('vhs-signed-out', '1');
    location.reload();
  },
  async startWeek() {
    await post('/api/week/start');
    await refresh();
  },
  memberCard(el) {
    memberCard(Number(el.dataset.id));
  },
  async vote(el) {
    await post('/api/week/vote', { genre: el.dataset.genre });
    await refresh();
  },
  async closeVoting() {
    await post('/api/week/close-voting');
    await refresh();
  },
  async reopenVoting() {
    if (
      await ask({
        title: 'Vote again?',
        body: 'This throws out the current genre and votes. Members are told "Genre reset, vote again".',
        ok: 'Vote again',
        danger: true,
      })
    ) {
      await post('/api/week/reopen-voting');
      await refresh();
    }
  },
  gmailPreset() {
    $('#sHost').value = 'smtp.gmail.com';
    $('#sPort').value = 587;
    $('#sSecure').value = 'false';
    toast('Gmail settings filled in. Add your address and app password', 'ok');
  },
  async testEmail() {
    const to = $('#tEmail').value.trim();
    await saveAdminSettings();
    await renderAdminSettings();
    const r = await post('/api/admin/settings/test-email', { to });
    toast(`Test email sent to ${r.to}. Check the inbox`, 'ok', 6000);
  },
  async testDiscord() {
    await saveAdminSettings();
    await renderAdminSettings();
    await post('/api/admin/settings/test-discord');
    toast('Test message posted. Check your Discord channel', 'ok', 6000);
  },
  async testRadarr() {
    const d = readAdminForm().radarr;
    keepDraft();
    const info = $('#radarrInfo');
    if (info) info.textContent = 'Connecting...';
    try {
      state.radarrMeta = await post('/api/admin/radarr/test', {
        ...(d.url !== undefined ? { url: d.url } : {}),
        apiKey: d.apiKey,
      });
    } catch (e) {
      if (info) info.textContent = '';
      throw e;
    }
    state.adminSettings = {
      ...state.adminSettings,
      radarr: {
        ...state.adminSettings.radarr,
        hasApiKey: true,
        configured: true,
        problems: { at: new Date().toISOString(), list: state.radarrMeta.health || [] },
      },
    };
    renderAdminSettings();
    toast(`Connected to Radarr ${state.radarrMeta.version}. Choose the profile and folders, then Save`, 'ok', 5000);
  },
  async checkRadarr() {
    const r = await post('/api/admin/radarr/health');
    if (state.adminSettings && state.adminSettings.radarr) state.adminSettings.radarr.problems = r;
    if (state.route === 'settings') {
      keepDraft();
      renderAdminSettings();
    } else await refresh();
    toast(
      r.list.length
        ? `Radarr: ${r.list.length} problem${r.list.length === 1 ? '' : 's'} found`
        : 'Radarr: no problems found',
      r.list.length ? 'err' : 'ok',
      4000,
    );
  },
  async fetchMovie(el) {
    const r = await post(`/api/movies/${el.dataset.id}/fetch`);
    const f = r && r.fetch;
    if (f && f.status === 'failed') toast(`Radarr couldn't get it: ${f.error}`, 'error', 8000);
    else toast('Radarr is on it', 'ok');
    await refresh();
  },
  async stopFetch(el) {
    if (
      !(await ask({
        title: 'Stop Radarr for this movie?',
        body: 'Any download in progress is cancelled and removed from Radarr. You can add the file by hand, or start Radarr again.',
        ok: 'Stop',
        danger: true,
      }))
    )
      return;
    await post(`/api/movies/${el.dataset.id}/fetch/stop`);
    await refresh();
  },
  async testCastRoute() {
    const ok = await castRouteOk();
    if (ok) toast('TV links work: /cast/ reaches the app without the login', 'ok', 5000);
    else if (ok === false)
      await ask({
        title: 'TV links are blocked',
        body: '/cast/ links are being sent to the sign-in page, so TVs can\'t play anything. Add the /cast/ exception to your reverse proxy (docs/reverse-proxy.md, "Cast links").',
        ok: 'OK',
        cancel: false,
      });
    else
      toast(
        "Couldn't test TV links from here (the request didn't reach the app). Check the /cast/ rule in Nginx Proxy Manager.",
        'err',
        6000,
      );
  },
  async revokeCasts() {
    if (
      !(await ask({
        title: 'Revoke all cast links?',
        body: 'Anything playing on a TV stops within seconds. Members can start casting again.',
        ok: 'Revoke all',
        danger: true,
      }))
    )
      return;
    const r = await post('/api/admin/cast/revoke-all');
    toast(`Revoked ${plural(r.revoked, 'link')}`, 'ok');
    await loadStatus();
  },
  async refreshStatus() {
    await loadStatus();
    toast('Status updated', 'ok', 1500);
  },
  addToCalendar(el, e) {
    if (!window.__demo) return; // the real app just follows the link; phones open their calendar
    e.preventDefault();
    toast('In the real app this downloads a calendar file (.ics) with a reminder an hour before', 'ok', 5000);
  },
  libSubs(el) {
    manageSubs(Number(el.dataset.id));
  },
  checkVideoAddress() {
    checkVideoAddress();
  },
  checkStorage() {
    checkStorage();
  },
  async retryStorage() {
    await post('/api/admin/storage/sync', {});
    toast('Uploading again. This card shows how far it gets when you come back.', 'ok', 4000);
  },
  async testSubs() {
    const info = $('#subsInfo');
    info.textContent = 'Checking...';
    try {
      const body = {
        apiKey: ($('#osKey') && $('#osKey').value.trim()) || undefined,
        username: $('#osUser') && !$('#osUser').disabled ? $('#osUser').value.trim() : undefined,
        password: ($('#osPass') && $('#osPass').value) || undefined,
      };
      const r = await post('/api/admin/subtitles/test', body);
      info.textContent = `Connected${r.signedIn ? `, signed in${r.level ? ` (${r.level})` : ''}` : ' (not signed in: fewer downloads a day)'}${r.remaining != null ? `. ${plural(r.remaining, 'download')} left today.` : '.'}`;
      state.adminSettings.subtitles = { ...(state.adminSettings.subtitles || {}), configured: true, hasApiKey: true };
    } catch (e) {
      info.textContent = e.message;
    }
  },
  async testMovieInfo() {
    const info = $('#movieInfoInfo');
    info.textContent = 'Checking...';
    try {
      const v = await post('/api/admin/movieinfo/test', movieInfoForm(new FormData($('#adminSettingsForm'))));
      const h = v.health || {};
      const refused = v.refused || {};
      const parts = ['tmdb', 'omdb', 'radarr']
        .filter((k) => h[k] || refused[k])
        .map((k) =>
          refused[k]
            ? `${MI_NAMES[k]}: the key you typed was refused, so it wasn't saved${refused[k].keptPrevious ? ` (your previous key is still in use${h[k] ? ` and ${h[k].ok ? 'works' : 'failed too'}` : ''})` : ''}`
            : `${MI_NAMES[k]} ${h[k].ok ? 'works' : 'failed'}`,
        );
      info.textContent = parts.length
        ? `${parts.join(' · ')}.`
        : 'Nothing to test yet. Paste a key above, or switch on Radarr.';
      showMovieInfo(v);
      try {
        await loadState();
      } catch {
        /* the pick screen catches up on its next refresh */
      }
    } catch (e) {
      info.textContent = e.message;
    }
  },
  async saveBackup(btn) {
    const info = $('#backupInfo');
    if (btn) btn.disabled = true;
    if (info) {
      info.className = 'small muted';
      info.textContent = 'Saving the backup...';
    }
    const show = (list, problem, note) => {
      if (state.adminSettings) state.adminSettings.backups = { ...state.adminSettings.backups, list, problem };
      const card = $('#backupCard');
      if (card && state.adminSettings) {
        card.outerHTML = backupCardHTML(state.adminSettings.backups, note);
        foldSettings();
      }
    };
    try {
      const r = await post('/api/admin/backups');
      const mb =
        r.backup.bytes >= 1048576
          ? `${(r.backup.bytes / 1048576).toFixed(1)} MB`
          : `${Math.max(1, Math.round(r.backup.bytes / 1024))} KB`;
      const text = `Backup saved: ${r.backup.name} (${mb}).${r.removed ? ` Removed ${plural(r.removed, 'older backup')}.` : ''}${r.tooBig ? " This backup is bigger than BACKUP_MAX_TOTAL_MB on its own, so it's the only one kept. Raise the limit to keep older ones." : ''}`;
      if (state.adminSettings && r.view) state.adminSettings.backups = r.view;
      show(r.list, '', { ok: true, text });
      toast('Backup saved.', 'ok');
    } catch (e) {
      // the server says why (no permission, disk full...); keep it on the card, not just in a toast
      let list = state.adminSettings?.backups?.list || [];
      let problem = '';
      try {
        const s2 = await api('/api/admin/settings');
        list = s2.backups.list;
        problem = s2.backups.problem;
      } catch {
        /* keep what's shown */
      }
      show(list, problem, { ok: false, text: `Backup failed. ${e.message}` });
      toast('Backup failed.', 'err');
    }
  },
  async saveBackupSchedule(form) {
    const show = (note) => {
      const card = $('#backupCard');
      if (card && state.adminSettings) {
        card.outerHTML = backupCardHTML(state.adminSettings.backups, null, note);
        foldSettings();
      }
    };
    try {
      const v = await post('/api/admin/backups/schedule', { schedule: form.schedule.value });
      if (state.adminSettings) state.adminSettings.backups = v;
      show({ ok: true, text: v.schedule ? 'Schedule saved.' : 'Scheduled backups turned off.' });
    } catch (e) {
      // keep what they typed, with the reason it was refused
      const typed = form.schedule.value;
      show({ ok: false, text: e.message });
      const input = $('#bkCron');
      if (input) {
        input.value = typed;
        input.focus();
      }
    }
  },
  async testPush() {
    try {
      const r = await api('/api/push/test', { method: 'POST' });
      toast(
        r.sent
          ? 'Sent. It should pop up in a few seconds'
          : "Couldn't send it. Turn notifications off and on again in My settings",
        r.sent ? 'ok' : 'error',
        5000,
      );
    } catch (e) {
      toast(e.message, 'error');
    }
  },
  async installApp() {
    if (!state.installPrompt) return;
    state.installPrompt.prompt();
    const choice = await state.installPrompt.userChoice.catch(() => null);
    state.installPrompt = null;
    updateInstallUI();
    if (choice && choice.outcome === 'accepted') toast('Installed. Look for VHS Time on your home screen', 'ok');
  },
  async endBreak() {
    await api('/api/me/prefs', {
      method: 'PUT',
      body: {
        inRotation: state.me.inRotation,
        notifyEmail: state.me.notifyEmail,
        contactEmail: state.me.contactEmail,
        away: false,
      },
    });
    await refresh();
    toast('Welcome back!', 'ok');
  },
  mySettings() {
    const leave = state.me.isAdmin
      ? ''
      : `<div class="leave-club"><h4 class="mb-1">Leave the club</h4>
          <p class="muted small mt-0">Removes you from the club: your reviews, votes, saved spots and devices are deleted.${state.cfg.leaveDeletesAccount ? ` You'll then be taken to ${esc(state.cfg.authName || 'the sign-in page')} to delete your sign-in account too, so you can sign up again from scratch later.` : ' You can sign in again any time to rejoin.'}</p>
          <button type="button" class="danger sm" data-act="leaveClub">Leave the club...</button></div>`;
    modal(
      `<h3 class="mt-0">My settings</h3>${prefsFieldsHTML(false)}${installHTML()}${leave}`,
      async (d) => {
        if (!(await savePrefs(d))) toast('Saved', 'ok');
      },
      { wide: true, sheet: true },
    );
  },
  leaveClub() {
    $$('dialog[open]').forEach((d) => d.close());
    modal(
      `<h3 class="mt-0">Leave ${esc(state.cfg.clubName || 'the club')}?</h3>
       <p class="muted">Your reviews, scores, votes, saved spots and devices are deleted, and you're signed out. This can't be undone.${state.cfg.leaveDeletesAccount ? ` Next, ${esc(state.cfg.authName || 'the sign-in page')} will ask you to confirm deleting your sign-in account.` : ''}</p>
       <label>Type <b>leave</b> to confirm<input name="confirm" autocomplete="off" required></label>`,
      async (d) => {
        if (
          String(d.confirm || '')
            .trim()
            .toLowerCase() !== 'leave'
        )
          throw new Error('Type "leave" to confirm');
        const r = await post('/api/me/leave', { confirm: d.confirm });
        sessionStore.set('vhs-left', '1');
        location.href = r.leaveUrl || '/';
      },
      { submit: 'Leave the club', danger: true },
    );
  },
  async setPicker() {
    const sel = $('#handTo');
    if (!sel || !sel.value) {
      toast('Choose who should pick', 'err');
      return;
    }
    const name = sel.options[sel.selectedIndex].dataset.name;
    if (
      !(await ask({
        title: `Make it ${name}'s turn to pick?`,
        body: `They'll be notified, and get a fresh ${(state.S.week.picking && state.S.week.picking.pickHours) || 48} hours.`,
        ok: 'Hand over',
      }))
    )
      return;
    await post('/api/week/set-picker', { userId: Number(sel.value) });
    state.handToChoice = '';
    toast(`It's ${name}'s turn`, 'ok');
    await refresh();
  },
  async resetSkips() {
    await post('/api/week/reset-skips');
    await refresh();
  },
  async skip() {
    if (await ask({ title: 'Skip your turn?', body: 'You keep your place in line for next time.', ok: 'Skip' })) {
      await post('/api/week/skip');
      await refresh();
    }
  },
  async pick(el) {
    const card = el.closest('.mcard');
    const poster = card && card.querySelector('.poster');
    const meta = card && card.querySelector('.muted.small');
    const ok = await ask({
      title: 'Pick this movie?',
      html:
        poster || meta
          ? `<div class="ask-movie">${poster ? poster.outerHTML : ''}<div><b>${esc(el.dataset.title)}</b>${meta ? `<div class="muted small">${meta.innerHTML}</div>` : ''}</div></div>`
          : `<p class="m-0"><b>${esc(el.dataset.title)}</b></p>`,
      ok: 'Pick',
    });
    if (!ok) return;
    await post('/api/week/pick', { ref: el.dataset.id });
    await refresh();
    await ask({ title: 'Great pick!', body: readyNote(), ok: 'OK', cancel: false });
  },
  async loadMore() {
    await runSearch(false);
  },
  async unpick() {
    if (
      !(await ask({
        title: 'Change the pick?',
        body: 'The same person gets to choose again. A movie with no file is dropped from the library.',
        ok: 'Change the pick',
        danger: true,
      }))
    )
      return;
    await post('/api/week/unpick');
    state.attachChoice = '';
    await refresh();
  },
  async prepareAgain(el) {
    const live =
      state.S.week &&
      state.S.week.status === 'watching' &&
      state.S.week.movie &&
      String(state.S.week.movie.id) === String(el.dataset.id);
    if (
      live &&
      !(await ask({
        title: 'Prepare it again?',
        body: 'The club is watching this movie right now. Checking it again stops playback for everyone until it is ready.',
        ok: 'Prepare again',
        danger: true,
      }))
    )
      return;
    await post(`/api/movies/${el.dataset.id}/prepare`);
    toast('Checking the video...', 'ok', 1800);
    if (state.route === 'library') await renderLibrary();
    else await refresh();
  },
  async rescanAttach() {
    await fillFileSelect('attachFile');
    toast('Media folder rescanned', 'ok', 1500);
  },
  async finishWeek() {
    if (
      !(await ask({
        title: 'Finish the current round now?',
        body: 'Voting opens for the next one right away.',
        ok: 'Finish round',
      }))
    )
      return;
    await post('/api/week/finish');
    await refresh();
  },

  // "Your rating" on the round and watch pages: open the saved review for editing, or close it unchanged
  rvEdit() {
    editMyReview(true);
  },
  rvEditCancel() {
    editMyReview(false);
  },
  star(el) {
    state.draft.rating = Number(el.dataset.v);
    $$('.starpick button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) <= state.draft.rating));
  },
  // the Reviews tab: open, close and fill in the rating form under one movie
  rvOpen(el) {
    const box = $('#rf-' + el.dataset.id);
    const r = findReviewItem(el.dataset.id);
    if (!box || !r) return;
    if (box.innerHTML) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = reviewFormHTML(r);
    const t = box.querySelector('textarea');
    if (t) t.focus();
  },
  rvClose(el) {
    const box = $('#rf-' + el.dataset.id);
    if (box) box.innerHTML = '';
  },
  rvStar(el) {
    const form = el.closest('form');
    form.dataset.rating = el.dataset.v;
    form
      .querySelectorAll('.starpick button')
      .forEach((b) => b.classList.toggle('on', Number(b.dataset.v) <= Number(el.dataset.v)));
  },
  react(el) {
    if (state.socket && state.party) state.socket.emit('party:reaction', el.dataset.e);
  },

  async toggleReviews(el) {
    const box = $('#hr-' + el.dataset.id);
    if (box.innerHTML) {
      box.innerHTML = '';
      el.textContent = 'Show reviews';
      return;
    }
    const r = await api(`/api/movies/${el.dataset.id}/reviews`);
    box.innerHTML = `<div class="mt-2">${reviewsHTML(r)}</div>`;
    el.textContent = 'Hide reviews';
  },

  mode(el) {
    setMode(el.dataset.mode);
  },
  async cast() {
    await startCast();
  },
  castToggle() {
    if (cast.rc) cast.rc.playOrPause();
  },
  castSeek(el) {
    if (!cast.rp) return;
    cast.rp.currentTime = Math.max(0, (cast.rp.currentTime || 0) + Number(el.dataset.s));
    cast.rc.seek();
  },
  castSubs() {
    const s = window.cast && window.cast.framework.CastContext.getInstance().getCurrentSession();
    const media = s && s.getMediaSession();
    if (!media) return;
    cast.subs = !cast.subs;
    media.editTracksInfo(
      new window.chrome.cast.media.EditTracksInfoRequest(cast.subs ? [1] : [], castSubStyle()),
      () => drawCast(),
      () => {
        cast.subs = !cast.subs;
        toast("Subtitles couldn't be changed on the TV", 'err');
      },
    );
    drawCast();
  },
  castStop() {
    const s = window.cast && window.cast.framework.CastContext.getInstance();
    if (s) s.endCurrentSession(true);
    castEnded();
  },
  libFile(el) {
    const cur = el.dataset.file;
    const opts = state.lib.files.videos.filter((f) => !f.inLibrary || f.file === cur);
    const w = state.S && state.S.week;
    const live = w && w.status === 'watching' && w.movie && String(w.movie.id) === String(el.dataset.id);
    modal(
      `<h3>${esc(el.dataset.title)}</h3>
        ${live ? '<p class="error small">The club is watching this movie right now. Changing its file stops playback for everyone until the new one is ready.</p>' : ''}
        <div class="field"><label for="mfile">Video file</label>
          <select id="mfile" name="file" required><option value="">Choose a file...</option>${opts.map((f) => `<option value="${esc(f.file)}" ${f.file === cur ? 'selected' : ''}>${esc(f.file)}</option>`).join('')}</select></div>`,
      async (f) => {
        if (f.file === cur) return; // unchanged: nothing to save (and nothing to prepare again)
        await api('/api/movies/' + el.dataset.id, { method: 'PUT', body: { file: f.file } });
        toast('Saved', 'ok');
        await renderLibrary();
        await refresh();
      },
    );
  },
  async toggleActive(el) {
    try {
      await api('/api/members/' + el.dataset.id, { method: 'PATCH', body: { active: el.checked } });
    } catch (e) {
      el.checked = !el.checked;
      throw e;
    }
  },
  async emailMembers() {
    const a = await api('/api/admin/email/audience');
    if (!a.ready) {
      await ask({
        title: 'Email is not set up yet',
        body: 'Add the SMTP details first (Settings > Email, or SMTP_ in .env).',
        ok: 'OK',
        cancel: false,
      });
      return;
    }
    const none = a.members.filter((m) => !m.hasEmail).map((m) => m.username);
    modal(
      `<h3 class="mt-0">Email members</h3>
        <fieldset class="choice"><legend>Send to</legend>
          <label class="check"><input type="radio" name="audience" value="reminders" checked> <span>Members with email reminders on <span class="muted">(${a.reminders.length})</span></span></label>
          <label class="check"><input type="radio" name="audience" value="all"> <span>Everyone with an email address <span class="muted">(${a.all.length}, not counting anyone on a break)</span></span></label>
          <label class="check"><input type="radio" name="audience" value="selected"> <span>Choose members...</span></label>
          <div id="emailPick" class="email-pick hidden">${a.members.map((m) => `<label class="check"><input type="checkbox" value="${m.id}" ${m.hasEmail ? '' : 'disabled'}> ${esc(m.username)}${m.hasEmail ? '' : ' <span class="muted small">(no email address)</span>'}${m.away ? ' <span class="muted small">(on a break)</span>' : ''}</label>`).join('')}</div>
        </fieldset>
        <div class="field"><label for="eSubj">Subject</label><input id="eSubj" name="subject" maxlength="150" required placeholder="e.g. Movie night moved to Saturday"></div>
        <div class="field"><label for="eBody">Message</label><textarea id="eBody" name="body" rows="7" maxlength="5000" required></textarea>
          <span class="muted small">Each member gets their own copy, so nobody sees who else got it. Your name and the club's link are added at the end${state.me.contactEmail ? ', and replies come to you' : ''}.</span></div>
        ${none.length ? `<p class="muted small m-0">No email address on file: ${esc(none.join(', '))}. They can add one in My settings.</p>` : ''}`,
      async (d) => {
        const ids = $$('#emailPick input:checked').map((x) => Number(x.value));
        const n = d.audience === 'selected' ? ids.length : d.audience === 'all' ? a.all.length : a.reminders.length;
        if (!n)
          throw new Error(
            d.audience === 'selected' ? 'Choose at least one member' : 'Nobody in that group has an email address',
          );
        if (!(await ask({ title: `Send to ${plural(n, 'member')}?`, body: `"${d.subject}"`, ok: 'Send' })))
          throw new Error('Not sent');
        const r = await post('/api/admin/email', {
          subject: d.subject,
          body: d.body,
          audience: d.audience,
          userIds: ids,
        });
        toast(
          r.failed.length
            ? `Sent to ${r.sent}; couldn't reach ${r.failed.join(', ')}`
            : `Sent to ${plural(r.sent, 'member')}`,
          r.failed.length ? 'err' : 'ok',
          5000,
        );
      },
      { wide: true, submit: 'Send...' },
    );
    for (const r of $$('input[name="audience"]'))
      r.addEventListener('change', () =>
        $('#emailPick').classList.toggle('hidden', $('input[name="audience"]:checked').value !== 'selected'),
      );
  },
  async pushMembers() {
    const a = await api('/api/admin/push/audience');
    const off = a.members.filter((m) => !m.devices && !m.away).map((m) => m.username);
    // Every name says on or off. A break turns notifications off until it ends.
    const status = (m) =>
      m.away
        ? m.awayUntil
          ? `notifications off until ${fmtDay(m.awayUntil)}`
          : 'notifications off, on a break'
        : m.devices > 1
          ? `notifications on, ${m.devices} devices`
          : m.devices
            ? 'notifications on'
            : 'notifications off';
    const canPick = (m) => m.devices && !m.away;
    modal(
      `<h3 class="mt-0">Notify members</h3>
        <fieldset class="choice"><legend>Send to</legend>
          <label class="check"><input type="radio" name="audience" value="all" checked> <span>Everyone with notifications on <span class="muted">(${a.all.length})</span></span></label>
          <label class="check"><input type="radio" name="audience" value="selected"> <span>Choose members...</span></label>
          <div id="pushPick" class="email-pick hidden">${a.members.map((m) => `<label class="check"><input type="checkbox" value="${m.id}" ${canPick(m) ? '' : 'disabled'}> ${esc(m.username)} <span class="muted small">(${esc(status(m))})</span></label>`).join('')}</div>
        </fieldset>
        <div class="field"><label for="pTitle">Title</label><input id="pTitle" name="title" maxlength="80" required placeholder="e.g. Movie night moved to Saturday"></div>
        <div class="field"><label for="pBody">Message</label><textarea id="pBody" name="body" rows="3" maxlength="300" required></textarea>
          <span class="muted small">It pops up on their phone or computer like any app's notification, and tapping it opens the club. Keep it short: phones show the first line or two. Your name is added at the end.</span></div>
        ${off.length ? `<p class="muted small m-0">Notifications off: ${esc(off.join(', '))}. They can turn them on in My settings.</p>` : ''}`,
      async (d) => {
        const ids = $$('#pushPick input:checked').map((x) => Number(x.value));
        const n = d.audience === 'selected' ? ids.length : a.all.length;
        if (!n)
          throw new Error(
            d.audience === 'selected' ? 'Choose at least one member' : 'Nobody has notifications turned on yet',
          );
        if (!(await ask({ title: `Notify ${plural(n, 'member')}?`, body: `"${d.title}"`, ok: 'Send' })))
          throw new Error('Not sent');
        const r = await post('/api/admin/push', { title: d.title, body: d.body, audience: d.audience, userIds: ids });
        const bad = r.failed ? ` ${plural(r.failed, 'device')} couldn't be reached.` : '';
        toast(
          `Sent to ${plural(r.members, 'member')} (${plural(r.sent, 'device')}).${bad}`,
          r.failed ? 'err' : 'ok',
          6000,
        );
      },
      { wide: true, submit: 'Send...' },
    );
    for (const r of $$('input[name="audience"]'))
      r.addEventListener('change', () =>
        $('#pushPick').classList.toggle('hidden', $('input[name="audience"]:checked').value !== 'selected'),
      );
  },
  async removeMember(el) {
    const name = el.dataset.name;
    const ok = await ask({
      title: `Remove ${name} from the club?`,
      body: `This deletes ${name}'s votes, reviews and saved spots in movies, and signs them out everywhere. Their chat messages stay, without a name. This can't be undone.\n\nIf ${name} can still sign in with ${state.cfg.authName || 'Authentik'}, they'll come back as a brand-new member, so also remove or deactivate them there.`,
      ok: `Remove ${name}`,
      danger: true,
    });
    if (!ok) return;
    await api(`/api/members/${el.dataset.id}`, { method: 'DELETE' });
    toast(`${name} was removed`, 'ok');
    await refresh();
  },
  async move(el) {
    if (moving) return; // a quick double tap moves once, not twice
    moving = true;
    try {
      await post(`/api/members/${el.dataset.id}/move`, { dir: el.dataset.dir });
      await refresh();
    } finally {
      moving = false;
    }
  },
  async secondNightSet(el) {
    await api('/api/week/second-night', { method: 'PUT', body: { at: el.dataset.at } });
    toast('Second watch night added', 'ok');
    await refresh();
  },
  secondNightEdit() {
    const f = $('#secondNightForm');
    if (f) {
      snForm.open = true;
      snForm.value = '';
      f.classList.remove('hidden');
      $('#sn2', f).focus();
    }
  },
  secondNightCancel() {
    const f = $('#secondNightForm');
    snForm.open = false;
    if (f) f.classList.add('hidden');
  },
  async secondNightRemove() {
    if (!(await ask({ title: 'Remove the second watch night?', ok: 'Remove', danger: true }))) return;
    await api('/api/week/second-night', { method: 'PUT', body: { at: null } });
    toast('Second watch night removed', 'ok');
    await refresh();
  },
};
