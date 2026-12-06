// My settings, and the first-visit cards (install, welcome, settings).
import { state } from './state.js';
import { $, api, esc, localStore, modal, toast } from './helpers.js';
import { isIOS, isStandalone, updateInstallUI } from './install.js';
import { disablePush, enablePush, pushFieldsHTML } from './notifications.js';
import { refresh } from './realtime.js';

export const isoDay = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const fmtDay = (iso) =>
  new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const CHAT_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg>';
function chatFieldsHTML() {
  const inv = state.S.club && state.S.club.discordInvite;
  if (!inv) return '';
  return `
      <fieldset class="choice">
        <legend>Club group chat</legend>
        <p class="muted small mt-0 mb-3">The club has a Discord server for chatting about movies. Voting, pick turns and "the movie is ready" are posted there too, so it's an easy way to keep up.</p>
        <a class="btn" href="${esc(inv)}" target="_blank" rel="noopener noreferrer">${CHAT_ICON} Join the club on Discord</a>
      </fieldset>`;
}
function breakFieldsHTML() {
  const tomorrow = new Date(Date.now() + 86400e3);
  const until = state.me.away && state.me.awayUntil ? isoDay(new Date(state.me.awayUntil)) : '';
  return `
      <fieldset class="choice">
        <legend>Take a break</legend>
        <input type="hidden" name="breakShown" value="1">
        <p class="muted small mt-0 mb-2">Busy stretch of shifts, a vacation, or just need some space? While you're on a break you're <b>skipped for picks</b> (you keep your place in line), you get <b>no reminders</b>, and nobody waits on your vote. You can still watch, vote and review whenever you like, and come back any time.</p>
        <label class="check"><input type="checkbox" name="away" ${state.me.away ? 'checked' : ''}> I'm taking a break</label>
        <div class="field mt-2 mb-0"><label for="pfUntil">Come back automatically on <span class="muted">(optional)</span></label>
          <input id="pfUntil" name="awayUntil" type="date" min="${isoDay(tomorrow)}" value="${until}">
          <span class="muted small">Leave it empty to stay on a break until you switch it off.</span></div>
      </fieldset>`;
}
export function breakBannerHTML() {
  if (!state.me.away) return '';
  return `<div class="callout away-banner"><div><b>You're taking a break${state.me.awayUntil ? ` until ${esc(fmtDay(state.me.awayUntil))}` : ''}.</b>
      <span class="muted">You're skipped for picks and won't get reminders. Watch, vote or review any time you like.</span></div>
      <button type="button" class="primary sm" data-act="endBreak">I'm back</button></div>`;
}
export function prefsFieldsHTML(first) {
  const n = state.S.notify || {};
  const emailNote = n.emailReady
    ? ''
    : '<p class="muted small mt-1 mb-0">Email reminders are not switched on yet. An admin can set them up in Settings, and yours will start working then.</p>';
  return `
      <fieldset class="choice">
        <legend>Do you want to take turns picking the movie?</legend>
        <label class="radio"><input type="radio" name="rot" value="yes" ${state.me.inRotation || first ? 'checked' : ''}><span><b>Yes, put me in the pick rotation</b><br><span class="muted small">You'll get a turn to choose a movie, and can skip any turn you don't want.</span></span></label>
        <label class="radio"><input type="radio" name="rot" value="no" ${!state.me.inRotation && !first ? 'checked' : ''}><span><b>No, I'll just watch, vote and review</b><br><span class="muted small">You still vote on genres and join the watch parties.</span></span></label>
      </fieldset>
      <fieldset class="choice">
        <legend>Email reminders</legend>
        <p class="muted small mt-0 mb-2">You'll get an email when <b>genre voting opens</b> for a new round, when <b>it's your turn to pick</b> a movie, and when <b>the movie is ready</b> to watch (with the suggested watch night).</p>
        <label class="check"><input type="checkbox" name="notifyEmail" ${state.me.notifyEmail || (first && state.me.contactEmail) ? 'checked' : ''}> Email me these reminders</label>
        <div class="field mt-2 mb-3"><label for="pfEmail">Email address</label><input id="pfEmail" name="contactEmail" type="email" autocomplete="email" value="${esc(state.me.contactEmail)}" placeholder="you@example.com"></div>${emailNote}
        </fieldset>
      ${pushFieldsHTML(first)}
      ${chatFieldsHTML()}
      ${first ? '' : breakFieldsHTML()}
      <p class="muted small mt-0">${first ? 'You can change any of this later, any time, from <b>My settings</b> at the top right.' : 'Changes apply right away. Leaving the rotation never affects your votes or reviews.'}</p>`;
}
export async function savePrefs(d) {
  let pushJob = null;
  const wantPush = d.notifyPush === 'on';
  if (d.pushShown && wantPush !== state.pushOn) {
    localStore.set('vhs-push-offered', '1');
    pushJob = (wantPush ? enablePush() : disablePush()).then(
      () => null,
      (e) => e,
    ); // the Allow prompt must open right away
  }
  const body = { inRotation: d.rot === 'yes', notifyEmail: d.notifyEmail === 'on', contactEmail: d.contactEmail };
  if (d.breakShown) {
    body.away = d.away === 'on';
    body.awayUntil = body.away ? d.awayUntil || '' : '';
  }
  const wasAway = state.me.away;
  await api('/api/me/prefs', { method: 'PUT', body });
  await refresh();
  if (pushJob) {
    const err = await pushJob;
    if (err) {
      toast(err.message, 'error', 7000);
      return true;
    }
    if (wantPush) {
      toast('Notifications are on for this device', 'ok');
      return true;
    }
  }
  if (d.breakShown && body.away && !wasAway) {
    toast('Enjoy your break. The club will be here when you get back', 'ok', 4000);
    return true;
  }
  if (d.breakShown && !body.away && wasAway) {
    toast('Welcome back!', 'ok');
    return true;
  }
  return false;
}
// ── first visit: install, welcome, then these settings ──
// first sign-in: a short "how the club works" card, then the settings questions
// First visit: on a phone that isn't using the installed app yet, ask them to install it before anything else.
const isPhone = () => isIOS() || /android/i.test(navigator.userAgent);
const needsInstall = () => isPhone() && !isStandalone();
const stepLabel = (n) => `<p class="step-of">Step ${needsInstall() ? n : n - 1} of ${needsInstall() ? 3 : 2}</p>`;
export function welcome() {
  if (needsInstall()) installFirst();
  else welcomeIntro();
}
let installDlg = null;
export function installFirst() {
  const dlg = document.createElement('dialog');
  dlg.className = 'wide intro install-first';
  installDlg = dlg;
  const shareIcon =
    '<svg class="ios-share" viewBox="0 0 20 24" aria-hidden="true"><path d="M10 15V2.5M5.5 7 10 2.5 14.5 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M6.5 10H4a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 4 22h12a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 16 10h-2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  const draw = () => {
    const ios = isIOS();
    const steps = ios
      ? [
          [
            'Tap the Share button',
            `It looks like ${shareIcon}. In Safari it's at the bottom of the screen (or tap <b>•••</b> first); in Chrome it's at the top right.`,
          ],
          ['Tap "Add to Home Screen"', "Scroll down the list if you don't see it, then tap <b>Add</b>."],
          [
            'Open VHS Time from your home screen',
            "Close this tab and tap the new <b>VHS Time</b> icon. You'll sign in once more, then carry on from there.",
          ],
        ]
      : state.installPrompt
        ? [
            ['Tap "Install VHS Time" below', 'Then tap <b>Install</b> when your phone asks.'],
            [
              'Open VHS Time from your home screen',
              'Close this tab and tap the new <b>VHS Time</b> icon, then carry on from there.',
            ],
          ]
        : [
            [
              'Open the browser menu',
              'In Chrome, tap <b>⋮</b> at the top right. In Samsung Internet, tap <b>≡</b> at the bottom.',
            ],
            ['Tap "Install app" or "Add to Home screen"', 'Then tap <b>Install</b> (or <b>Add</b>).'],
            [
              'Open VHS Time from your home screen',
              'Close this tab and tap the new <b>VHS Time</b> icon, then carry on from there.',
            ],
          ];
    dlg.innerHTML = `${stepLabel(1)}<h3 class="mt-0">Wait! Put ${esc(state.cfg.clubName)} on your home screen first</h3>
        <p class="muted">It opens full screen like a real app, it's easy to find on movie night, and${ios ? " on iPhone it's the <b>only way to get notifications</b>" : " it gets <b>notifications</b> when voting opens, when it's your turn, and when the movie is ready"}. It takes about 20 seconds.</p>
        <ol class="intro-steps">${steps.map(([t, d]) => `<li><b>${t}</b><span>${d}</span></li>`).join('')}</ol>
        <p class="muted small">Don't see it? You may be inside another app's browser (like Discord or Gmail). Open this page in ${ios ? 'Safari' : 'Chrome'} first.</p>
        <div class="row end gap-2 wrap">
          <button type="button" data-skip>Skip for now</button>
          ${!ios && state.installPrompt ? '<button type="button" class="primary" data-install>Install VHS Time</button>' : ''}
        </div>`;
    $('[data-skip]', dlg).onclick = () => {
      installDlg = null;
      dlg.close();
      dlg.remove();
      welcomeIntro();
    };
    const ib = $('[data-install]', dlg);
    if (ib)
      ib.onclick = async () => {
        const evt = state.installPrompt;
        state.installPrompt = null;
        updateInstallUI();
        evt.prompt();
        const { outcome } = await evt.userChoice.catch(() => ({ outcome: 'dismissed' }));
        if (outcome === 'accepted') {
          $('.intro-steps', dlg).outerHTML =
            '<p class="install-done"><b>Installed!</b> Close this tab and open <b>VHS Time</b> from your home screen to carry on.</p>';
          ib.remove();
          $('[data-skip]', dlg).textContent = 'Keep going here instead';
        } else draw();
      };
  };
  draw();
  installFirst.redraw = () => {
    if (installDlg === dlg && dlg.open) draw();
  };
  document.body.append(dlg);
  dlg.addEventListener('cancel', (e) => e.preventDefault());
  dlg.showModal();
}
function welcomeIntro() {
  const days = Number(state.cfg.intervalDays) || 14;
  const every = days === 14 ? 'two weeks' : days === 7 ? 'week' : `${days} days`;
  const steps = [
    [
      'A new movie every ' + every,
      `Each cycle, the whole club watches one movie. Once it's picked, everyone has ${every} to watch it, then the next cycle starts on its own.`,
    ],
    [
      'The group picks a genre',
      `At the start of every cycle, everyone votes on a genre. ${Number(state.cfg.voteHours) > 0 ? `Voting stays open for up to ${state.cfg.voteHours} hours, and the` : 'The'} genre with the most votes wins.`,
    ],
    [
      'Members take turns picking',
      'One member picks a movie from the winning genre. The turn rotates each cycle, and joining the rotation is optional. You can sit out and just watch.',
    ],
    [
      'Watch together, or whenever',
      'Each cycle has a suggested group watch night, sometimes two (you can add them to your calendar), but you can watch any time that fits your schedule. Afterward, rate and review the movie to see what everyone else thought.',
    ],
  ];
  const dlg = document.createElement('dialog');
  dlg.className = 'wide intro';
  dlg.innerHTML = `${stepLabel(2)}<h3 class="mt-0">Welcome to ${esc(state.cfg.clubName)}, ${esc(state.me.username)}!</h3>
      <p class="muted">Here's how the club works.</p>
      <ol class="intro-steps">${steps.map(([t, d]) => `<li><b>${esc(t)}</b><span>${esc(d)}</span></li>`).join('')}</ol>
      <div class="row end"><button type="button" class="primary" data-next>Got it, go to settings</button></div>`;
  document.body.append(dlg);
  dlg.addEventListener('cancel', (e) => e.preventDefault()); // read it first; the button moves on
  $('[data-next]', dlg).onclick = () => {
    dlg.close();
    dlg.remove();
    welcomeSettings();
  };
  dlg.showModal();
  $('[data-next]', dlg).focus();
}
function welcomeSettings() {
  modal(
    `${stepLabel(3)}<h3 class="mt-0">Your settings</h3>
      <p class="muted">A few quick questions before you join in. You can change these any time in <b>My settings</b>.</p>${prefsFieldsHTML(true)}`,
    async (d) => {
      if (!(await savePrefs(d))) toast("You're all set", 'ok');
    },
    { required: true, submit: 'Save and continue', wide: true },
  );
}
