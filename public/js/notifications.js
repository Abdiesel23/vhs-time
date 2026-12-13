// Notifications on this device (Web Push; the server side is src/push.js).
import { state } from './state.js';
import { api, esc, localStore, modal, toast } from './helpers.js';
import { isIOS, isStandalone } from './install.js';

const pushSupported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
/** 'on' | 'off' | 'denied' | 'ios-install' (iPhone in a Safari tab: Apple only allows it from the Home Screen) | 'unsupported' */
function pushState() {
  if (isIOS() && !isStandalone()) return 'ios-install';
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return state.pushOn ? 'on' : 'off';
}
export async function checkPush() {
  state.pushOn = false;
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    let sub = reg && (await reg.pushManager.getSubscription());
    if (sub) {
      const { publicKey } = await api('/api/push');
      if (!publicKey) return false; // notifications are off on the server
      if (!sameKey(sub, publicKey)) {
        // signed up with a key the server no longer has (it was replaced): sign up again, no prompt needed
        sub = await renew(reg, sub, publicKey);
        state.pushOn = true;
        return true;
      }
      state.pushOn = true;
      const last = Number(localStore.get('vhs-push-synced')) || 0;
      if (Date.now() - last > 86400e3) {
        // keep the server's copy fresh, at most once a day
        api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } }).then(
          () => localStore.set('vhs-push-synced', Date.now()),
          () => {},
        );
      }
    }
  } catch {
    /* leave it off */
  }
  return state.pushOn;
}
const keyBytes = (b64) => {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
/** Whether this device signed up with the server's current key (true when the browser can't tell us). */
function sameKey(sub, publicKey) {
  const k = sub.options && sub.options.applicationServerKey;
  if (!k) return true;
  const a = new Uint8Array(k),
    b = keyBytes(publicKey);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
/** Sign up again with the server's current key, and drop the old sign-up on the server. */
async function renew(reg, sub, publicKey) {
  const old = sub.endpoint;
  await sub.unsubscribe().catch(() => {});
  const fresh = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: old } }).catch(() => {});
  await api('/api/push/subscribe', { method: 'POST', body: { subscription: fresh.toJSON() } });
  localStore.set('vhs-push-synced', Date.now());
  return fresh;
}
/** Turn notifications on for this device. Call it straight from a tap: browsers only show the Allow prompt then. */
export function enablePush() {
  const perm =
    Notification.permission === 'granted'
      ? Promise.resolve('granted')
      : Promise.resolve(Notification.requestPermission());
  return (async () => {
    const answer = await perm;
    if (answer !== 'granted') {
      throw new Error(
        answer === 'denied'
          ? 'Notifications are blocked for this site. You can allow them in your browser or phone settings, then turn them on in My settings.'
          : "Notifications weren't turned on. You can do it any time in My settings.",
      );
    }
    const reg = await navigator.serviceWorker.register('/sw.js');
    try {
      Promise.resolve(reg.update()).catch(() => {});
    } catch {
      /* optional: pick up the newest version, which shows notifications */
    }
    await navigator.serviceWorker.ready;
    const { publicKey } = await api('/api/push');
    if (!publicKey)
      throw new Error('Notifications are off on the server right now. Let an admin know; email reminders still work.');
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub, publicKey)) sub = await renew(reg, sub, publicKey);
    if (!sub)
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
    localStore.set('vhs-push-synced', Date.now());
    state.pushOn = true;
  })();
}
export async function disablePush() {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && (await reg.pushManager.getSubscription());
  if (sub) {
    await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  state.pushOn = false;
}
export function pushFieldsHTML(first) {
  const st = pushState();
  const say = (t) => `<p class="muted small m-0">${t}</p>`;
  const body =
    st === 'ios-install'
      ? say(
          'On iPhone and iPad, notifications work once VHS Time is on your Home Screen. In <b>Safari</b>, tap <b>Share</b>, then <b>Add to Home Screen</b>, then open VHS Time from the new icon. It will offer to turn them on.',
        )
      : st === 'unsupported'
        ? say("This browser can't show notifications. Email reminders still work.")
        : st === 'denied'
          ? say(
              'Notifications are blocked for this site. To get them, allow notifications for this site in your browser or phone settings, then come back here.',
            )
          : `<input type="hidden" name="pushShown" value="1">
        <label class="check"><input type="checkbox" name="notifyPush" ${state.pushOn || first ? 'checked' : ''}> Notify me on this device</label>
        ${say(`The same moments as the emails: <b>voting opens</b>, <b>it's your turn</b>, and <b>the movie is ready</b>.${state.pushOn ? '' : ' Your browser will ask you to allow them.'}`)}
        ${state.pushOn ? '<p class="mt-2 mb-0"><button type="button" class="sm" data-act="testPush">Send a test notification</button></p>' : ''}`;
  return `<fieldset class="choice"><legend>Notifications on this device</legend>${body}</fieldset>`;
}
/** Once per device: offer notifications to members who joined before they existed, or who just added the app to their Home Screen. */
export function maybeOfferPush() {
  const seen = localStore.get('vhs-push-offered') === '1';
  localStore.set('vhs-push-offered', '1');
  if (seen || !state.me.onboarded || pushState() !== 'off' || Notification.permission !== 'default') return;
  modal(
    `<h3 class="mt-0">Get notifications${isIOS() ? ' on this iPhone' : ''}?</h3>
      <p class="muted">${esc(state.cfg.clubName)} can tell you when <b>genre voting opens</b>, when <b>it's your turn to pick</b>, and when <b>the movie is ready</b>. You can turn them off any time in My settings.</p>`,
    async () => {
      try {
        await enablePush();
        toast('Notifications are on for this device', 'ok');
      } catch (e) {
        toast(e.message, 'error', 7000);
      }
    },
    { submit: 'Turn on notifications', cancel: 'Not now' },
  );
}
export function installHTML() {
  const body = isStandalone()
    ? "You're using the installed app."
    : state.installPrompt
      ? '<button type="button" class="sm" data-act="installApp">Install VHS Time</button> It opens full screen from your home screen, like any other app.'
      : isIOS()
        ? 'On iPhone or iPad: open this site in <b>Safari</b>, tap the <b>Share</b> button, then <b>Add to Home Screen</b>.'
        : 'On Android: in Chrome, open the <b>⋮</b> menu and choose <b>Install app</b> (or <b>Add to Home screen</b>). On a computer, look for the install icon in the address bar.';
  return `<fieldset class="choice"><legend>Put it on your home screen</legend><p class="muted small m-0">${body}</p></fieldset>`;
}
