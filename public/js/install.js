// Installing the site as an app.
import { state } from './state.js';
import { $ } from './helpers.js';

export const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
export const isIOS = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export function updateInstallUI() {
  const b = $('#installBtn');
  if (b) b.classList.toggle('hidden', !state.installPrompt || isStandalone());
}
