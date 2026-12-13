'use strict';
// Sign-in with the OIDC provider (Authentik): login, callback, logout.
const db = require('../db');
const { ADMIN_GROUP, COOKIE_SECURE, OPEN_PROVIDER, PROVIDER_NAME } = require('../config');
const { ah, httpStatus, parseCookies, rateLimit, sha } = require('../web');
const { NotAllowed, createRefusalLog } = require('../members');

module.exports = function registerSignInRoutes(ctx) {
  const { app, broadcastState, clearSessionCookies, createSession, io, memberStore, oidc, reconcile, sessionToken } =
    ctx;

  const pendingLogins = new Map(); // state -> { nonce, verifier, exp }
  const logRefusal = createRefusalLog(); // the last 20 refused addresses, each logged at most once a day

  setInterval(() => {
    const t = Date.now();
    for (const [k, v] of pendingLogins) if (v.exp < t) pendingLogins.delete(k);
  }, 60_000).unref();

  function authPage(res, status, title, message) {
    res.status(httpStatus(status)).type('html')
      .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)}</title><link rel="stylesheet" href="/style.css"></head><body><main style="max-width:30rem;margin:12vh auto;padding:0 1rem">
<div class="card"><h2 style="margin-top:0">${escHtml(title)}</h2><p class="muted">${escHtml(message)}</p>
<p><a class="btn primary" href="/auth/login">Try again</a></p></div></main></body></html>`);
  }

  const ADMIN_HINT = 'If you run this club, the container log says why.';
  // Text from outside (a link, the provider) on one line, so it can't fake extra lines in the log.
  const oneLine = (t) =>
    String(t)
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .slice(0, 200);
  const escHtml = (t) =>
    String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  app.get(
    '/auth/login',
    rateLimit(120, 15 * 60_000),
    ah(async (req, res) => {
      try {
        const b = await oidc.begin();
        pendingLogins.set(b.state, { nonce: b.nonce, verifier: b.verifier, exp: Date.now() + 10 * 60_000 });
        res.cookie('mc_oidc', b.state, {
          httpOnly: true,
          sameSite: 'lax',
          secure: COOKIE_SECURE,
          maxAge: 10 * 60_000,
          path: '/auth',
        });
        res.redirect(b.url);
      } catch (e) {
        console.error('Sign-in start failed:', e.message);
        authPage(res, 502, `Can't reach ${PROVIDER_NAME}`, `Sign-in isn't working right now. ${ADMIN_HINT}`);
      }
    }),
  );

  app.get(
    '/auth/callback',
    rateLimit(120, 15 * 60_000),
    ah(async (req, res) => {
      const { code, state, error, error_description: desc } = req.query;
      const cookieState = parseCookies(req.headers.cookie).mc_oidc;
      res.clearCookie('mc_oidc', { path: '/auth' });
      if (error) {
        // The provider's own words go to the log, not the page: text in the link could be written by anyone.
        console.warn(`${PROVIDER_NAME} sent the sign-in back unfinished: ${oneLine(desc || error)}`);
        return authPage(
          res,
          403,
          'Sign-in was not completed',
          error === 'access_denied'
            ? `Sign-in was cancelled, or your ${PROVIDER_NAME} account doesn't have access to this club.`
            : `${PROVIDER_NAME} didn't finish the sign-in. ${ADMIN_HINT}`,
        );
      }
      const p = typeof state === 'string' ? pendingLogins.get(state) : null;
      if (p) pendingLogins.delete(state);
      if (!code || !p || p.exp < Date.now() || cookieState !== state) {
        return authPage(
          res,
          400,
          'That sign-in link expired',
          'Start again from the sign-in page. If this keeps happening, check that PUBLIC_URL is the address you open the site at.',
        );
      }
      try {
        const claims = await oidc.finish({ code: String(code), verifier: p.verifier, nonce: p.nonce });
        if (ADMIN_GROUP && !OPEN_PROVIDER && !Array.isArray(claims.groups))
          console.warn(
            `The sign-in for ${claims.preferred_username || claims.sub} had no "groups" claim, so they are not an admin. Authentik sends groups with the "profile" scope mapping; Authelia and Pocket ID need the "groups" scope allowed for this client (see docs/authentication.md).`,
          );
        const { user, created } = memberStore.signIn(claims);
        createSession(res, user.id);
        if (created) {
          reconcile();
          broadcastState();
        }
        res.redirect('/?signed_in=1'); // the app strips this; if it is still there after a failed session check, the cookie did not stick
      } catch (e) {
        if (e instanceof NotAllowed) {
          logRefusal(e.email, e.reason);
          return authPage(res, 403, 'Invite only', e.message);
        }
        console.error('Sign-in failed:', e.message);
        authPage(res, e.status || 502, 'Sign-in failed', `Something went wrong. Try again in a moment. ${ADMIN_HINT}`);
      }
    }),
  );

  app.post('/api/logout', (req, res) => {
    const token = sessionToken(req.headers.cookie);
    if (token) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(sha(token));
      for (const s of io.sockets.sockets.values()) if (s.data.token === token) s.disconnect(true); // and its live connections
    }
    clearSessionCookies(res);
    res.json({ ok: true });
  });
};
