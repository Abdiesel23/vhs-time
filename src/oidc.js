'use strict';
// Minimal OpenID Connect client (authorization code flow + PKCE) for Authentik, Authelia, Pocket ID or any OIDC provider.
// No dependencies. The ID token arrives straight from the token endpoint over TLS, so (per the OIDC spec,
// section 3.1.3.7) its claims are validated but its signature need not be. Profile/group claims are
// then merged from the userinfo endpoint.
const crypto = require('crypto');

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest();

class OidcError extends Error {
  constructor(message, { status = 502, expose = true } = {}) {
    super(message);
    this.status = status;
    this.expose = expose;
  }
}

function decodeJwtPayload(jwt) {
  const parts = String(jwt || '').split('.');
  if (parts.length < 2) throw new OidcError('The identity provider returned an invalid ID token');
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new OidcError('The identity provider returned an unreadable ID token');
  }
}

function createOidc({
  issuer,
  clientId,
  clientSecret,
  redirectUri,
  scopes = '', // empty: openid profile email, plus groups when the provider offers that scope (see scopeFor)
  fetchImpl,
  timeoutMs = 8000,
}) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const enabled = Boolean(issuer && clientId && clientSecret && redirectUri);
  let meta = null;
  let metaAt = 0;

  async function http(url, opts = {}) {
    let res;
    try {
      res = await doFetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new OidcError(
        `Could not reach the identity provider (${e && e.name === 'TimeoutError' ? 'timed out' : (e && e.cause && e.cause.code) || (e && e.message) || 'network error'})`,
      );
    }
    return res;
  }

  async function discover() {
    if (meta && Date.now() - metaAt < 3600e3) return meta;
    const url = issuer.replace(/\/+$/, '') + '/.well-known/openid-configuration';
    const res = await http(url);
    if (!res.ok)
      throw new OidcError(
        `The identity provider's discovery document was not found (${res.status}). Check OIDC_ISSUER.`,
      );
    let doc = null;
    try {
      doc = await res.json();
    } catch {
      /* handled below */
    }
    if (!doc || typeof doc !== 'object')
      throw new OidcError(
        `${url} didn't return the provider's OpenID settings (it sent something else, such as a web page or a Cloudflare check). Check OIDC_ISSUER.`,
      );
    for (const k of ['issuer', 'authorization_endpoint', 'token_endpoint']) {
      if (!doc[k]) throw new OidcError(`The identity provider's discovery document has no ${k}`);
    }
    // The provider must call itself by the address the app was given (OpenID Connect Discovery, section 4.3). Only a
    // trailing slash may differ. This also catches an OIDC_ISSUER for another application before anyone signs in.
    const bare = (s) => String(s).trim().replace(/\/+$/, '');
    if (bare(doc.issuer) !== bare(issuer))
      throw new OidcError(
        `OIDC_ISSUER is ${issuer}, but the provider at that address calls itself ${doc.issuer}. Set OIDC_ISSUER to ${doc.issuer}.`,
      );
    meta = doc;
    metaAt = Date.now();
    return meta;
  }

  // Authelia and Pocket ID only send the groups an admin is recognized by when the "groups" scope is asked for;
  // Authentik sends them with "profile". Asking for "groups" only when the provider lists it keeps every provider happy.
  function scopeFor(m) {
    if (scopes) return scopes;
    const offered = Array.isArray(m.scopes_supported) ? m.scopes_supported : [];
    return offered.includes('groups') ? 'openid profile email groups' : 'openid profile email';
  }

  /** Start a login: returns the URL to send the browser to, plus the secrets to remember until the callback. */
  async function begin() {
    const m = await discover();
    const state = b64url(crypto.randomBytes(24));
    const nonce = b64url(crypto.randomBytes(24));
    const verifier = b64url(crypto.randomBytes(32));
    const u = new URL(m.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: scopeFor(m),
      state,
      nonce,
      code_challenge: b64url(sha256(verifier)),
      code_challenge_method: 'S256',
    }).toString();
    return { url: u.toString(), state, nonce, verifier };
  }

  /** Finish a login: swap the code for tokens, validate the ID token, merge userinfo. Returns the claims. */
  async function finish({ code, verifier, nonce }) {
    const m = await discover();
    const res = await http(m.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret,
        code_verifier: verifier,
      }).toString(),
    });
    let tok = null;
    try {
      tok = await res.json();
    } catch {
      /* handled below */
    }
    if (!res.ok || !tok || !tok.id_token) {
      const why = tok && (tok.error_description || tok.error);
      // Authelia only accepts the way of sending the secret that the client is registered with; the app sends it in
      // the request body.
      const hint =
        tok && tok.error === 'invalid_client'
          ? " With Authelia, set token_endpoint_auth_method: 'client_secret_post' for this client."
          : '';
      throw new OidcError(
        `The identity provider refused the sign-in${why ? ` (${String(why).slice(0, 120)})` : ''}. Check the client ID, client secret and redirect URL.${hint}`,
      );
    }
    const claims = decodeJwtPayload(tok.id_token);
    const aud = [].concat(claims.aud || []);
    const skew = 60;
    if (claims.iss !== m.issuer)
      throw new OidcError(
        'The ID token came from an unexpected issuer. Check OIDC_ISSUER matches the provider exactly.',
      );
    if (!aud.includes(clientId)) throw new OidcError('The ID token was issued for a different application');
    if (aud.length > 1 && claims.azp && claims.azp !== clientId)
      throw new OidcError('The ID token was issued for a different application');
    if (!claims.exp || claims.exp * 1000 < Date.now() - skew * 1000) throw new OidcError('The ID token has expired');
    if (!claims.sub) throw new OidcError('The ID token has no subject');
    if (nonce && claims.nonce !== nonce)
      throw new OidcError('Sign-in could not be verified (nonce mismatch). Please try again.');

    let merged = claims;
    if (m.userinfo_endpoint && tok.access_token) {
      try {
        const ures = await http(m.userinfo_endpoint, {
          headers: { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/json' },
        });
        if (ures.ok) {
          const info = await ures.json();
          if (info && info.sub === claims.sub) merged = { ...claims, ...info };
        }
      } catch {
        /* the ID token alone is enough to sign in */
      }
    }
    return merged;
  }

  return { enabled, begin, finish, discover };
}

module.exports = { createOidc, OidcError, decodeJwtPayload };
