// Subtitles on or off, as the member last chose with the player's CC button, kept on this device.
// The browser alone can't be trusted with it: on iPhones the video's source is set after the page draws (and again on a
// quality change), and Safari then decides afresh which subtitles to show, sometimes leaving its menu saying "on" while
// none show. So the app remembers the choice and applies it each time the video loads. Never chosen on this device:
// the browser's own default (off, unless the device's accessibility settings ask for captions).
import { localStore } from './helpers.js';

const SETTLE_MS = 1500; // after a load, changes are the browser's own choices, not the member's

export function keepSubsChoice(vid) {
  const el = vid && vid.querySelector('track');
  if (!el || vid.dataset.subsKept) return;
  vid.dataset.subsKept = '1';
  const track = el.track;
  let loadedAt = Date.now();
  let applying = false;
  const chosen = () => localStore.get('vhs-subs'); // 'on', 'off', or null (never chosen here)
  const apply = () => {
    const c = chosen();
    if (!c) return;
    const want = c === 'on' ? 'showing' : 'disabled';
    if (track.mode === want) return;
    applying = true;
    track.mode = want;
    applying = false;
  };
  const loaded = () => {
    loadedAt = Date.now();
    apply();
  };
  for (const ev of ['loadstart', 'loadedmetadata', 'canplay', 'webkitbeginfullscreen'])
    vid.addEventListener(ev, loaded);
  vid.textTracks.addEventListener('change', () => {
    if (applying) return;
    if (Date.now() - loadedAt < SETTLE_MS) return apply(); // the browser re-deciding after a load: keep the choice
    localStore.set('vhs-subs', track.mode === 'showing' ? 'on' : 'off'); // the member pressed CC
  });
  apply(); // the video may have loaded already
}
