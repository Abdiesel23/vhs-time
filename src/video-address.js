'use strict';
// The direct video address: an optional second address (for example https://video.example.com) that serves only the
// video itself, straight from this server, while the pages, sign-in and chat stay on the club's own address.
//
// Why: Cloudflare's plans below Enterprise don't allow video through its proxy, so the club's address (proxied by
// Cloudflare) can carry the pages but shouldn't carry the movies. The video address points at the server directly
// ("DNS only"), and only answers /v/<pass>/... (and /cast/<pass>/... for TVs): a pass is a long random code that the
// app gives a signed-in member for one movie, so the address needs no sign-in of its own. See docs/reverse-proxy.md.

/**
 * Checks an address typed into Settings (or VIDEO_URL): https (http only when the club itself is on http), just the
 * address with nothing after it, and not the club's own address. Returns the clean address ('' for none) or throws a
 * message for the admin.
 */
function cleanVideoUrl(raw, publicUrl) {
  const text = String(raw || '')
    .trim()
    .replace(/\/+$/, '');
  if (!text) return '';
  let u = null;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    /* below */
  }
  if (!u || !/^https?:$/.test(u.protocol) || !u.hostname)
    throw new Error('The video address must be a web address, for example https://video.example.com');
  if (u.pathname !== '/' || u.search || u.hash || u.username || u.password)
    throw new Error(
      'The video address must be just the address, with nothing after it, for example https://video.example.com',
    );
  let club = null;
  try {
    club = new URL(publicUrl);
  } catch {
    /* no PUBLIC_URL */
  }
  if (u.protocol === 'http:' && !(club && club.protocol === 'http:'))
    throw new Error('The video address must start with https:// (the club itself is on https)');
  if (club && club.host === u.host)
    throw new Error(
      "The video address must be a different address from the club's own, for example video." + club.hostname,
    );
  return u.origin;
}

/** The address in use: VIDEO_URL in .env wins over the one saved in Settings. '' when there's none (video comes from the club's own address). */
function createVideoAddress({ settings, envUrl, publicUrl }) {
  let fromEnv = '';
  let envProblem = '';
  try {
    fromEnv = cleanVideoUrl(envUrl, publicUrl);
  } catch (e) {
    envProblem = `VIDEO_URL in .env isn't used: ${e.message}.`;
    console.warn(envProblem);
  }
  const saved = () => {
    try {
      return cleanVideoUrl((settings.get('videoAddress', {}) || {}).url, publicUrl);
    } catch {
      return '';
    }
  };
  const url = () => fromEnv || saved();
  const host = () => {
    const u = url();
    return u ? new URL(u).host.toLowerCase() : '';
  };
  return {
    url,
    host,
    fromEnv: !!fromEnv,
    envProblem,
    save(raw) {
      const clean = cleanVideoUrl(raw, publicUrl);
      settings.set('videoAddress', { url: clean });
      return clean;
    },
  };
}

module.exports = { cleanVideoUrl, createVideoAddress };
