// Sign-in against simulated Authentik, Authelia and Pocket ID servers: the scopes asked for, where the groups come from,
// and the hint when Authelia refuses the way the client secret is sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { createOidc } = require(path.join(ROOT, 'src', 'oidc.js'));
const { groupsOf } = require(path.join(ROOT, 'src', 'members.js'));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = (claims) => `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`;

/** A fake provider. `groupsIn` says where it puts groups: the ID token, userinfo, or nowhere. */
function provider({ issuer, scopesSupported, groupsIn, authMethod = 'post', groups = ['vhstime-admins'] }) {
  const seen = { scope: null, tokenAuth: null };
  let nonce = '';
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/.well-known/openid-configuration'))
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        scopes_supported: scopesSupported,
      });
    if (u.pathname.endsWith('/token')) {
      const body = new URLSearchParams(opts.body);
      seen.tokenAuth = body.get('client_secret') ? 'post' : 'none';
      if (authMethod !== seen.tokenAuth)
        return json(401, {
          error: 'invalid_client',
          error_description:
            'Client authentication failed (e.g., unknown client, no client authentication included, or unsupported authentication method).',
        });
      const claims = { iss: issuer, aud: 'vhs', sub: 'u1', exp: Math.floor(Date.now() / 1000) + 300, nonce };
      if (groupsIn === 'id_token' && seen.scope.split(' ').includes('groups')) claims.groups = groups;
      if (groupsIn === 'profile') claims.groups = groups; // Authentik: groups come with the profile scope
      return json(200, { id_token: idToken(claims), access_token: 'at' });
    }
    if (u.pathname.endsWith('/userinfo')) {
      const info = { sub: 'u1', preferred_username: 'alice', email: 'alice@example.com' };
      if (groupsIn === 'userinfo' && seen.scope.split(' ').includes('groups')) info.groups = groups;
      return json(200, info);
    }
    return json(404, {});
  };
  return { fetchImpl, seen, setNonce: (n) => (nonce = n) };
}

async function signIn(p, opts = {}) {
  const oidc = createOidc({
    issuer: opts.issuer,
    clientId: 'vhs',
    clientSecret: 's',
    redirectUri: 'https://movies.example.com/auth/callback',
    scopes: opts.scopes || '',
    fetchImpl: p.fetchImpl,
  });
  const start = await oidc.begin();
  p.seen.scope = new URL(start.url).searchParams.get('scope');
  p.setNonce(start.nonce);
  return oidc.finish({ code: 'c', verifier: start.verifier, nonce: start.nonce });
}

test('Authentik: no "groups" scope is asked for, and groups arrive with the profile', async () => {
  const issuer = 'https://auth.example.com/application/o/vhs-time';
  const p = provider({ issuer, scopesSupported: ['openid', 'email', 'profile'], groupsIn: 'profile' });
  const claims = await signIn(p, { issuer });
  assert.equal(p.seen.scope, 'openid profile email', 'exactly as before this change');
  assert.ok(groupsOf(claims).includes('vhstime-admins'));
});

test('Authelia: "groups" is asked for, and the groups come from userinfo', async () => {
  const issuer = 'https://auth.example.com';
  const p = provider({
    issuer,
    scopesSupported: ['openid', 'offline_access', 'profile', 'email', 'groups'],
    groupsIn: 'userinfo',
  });
  const claims = await signIn(p, { issuer });
  assert.equal(p.seen.scope, 'openid profile email groups');
  assert.equal(p.seen.tokenAuth, 'post');
  assert.ok(groupsOf(claims).includes('vhstime-admins'));
  assert.equal(claims.preferred_username, 'alice');
});

test('Authelia with the default client_secret_basic: the error says what to change', async () => {
  const issuer = 'https://auth.example.com';
  const p = provider({ issuer, scopesSupported: ['openid', 'groups'], groupsIn: 'userinfo', authMethod: 'basic' });
  await assert.rejects(signIn(p, { issuer }), /token_endpoint_auth_method: 'client_secret_post'/);
});

test('Pocket ID: "groups" is asked for, and the groups come in the ID token', async () => {
  const issuer = 'https://id.example.com';
  const p = provider({ issuer, scopesSupported: ['openid', 'profile', 'email', 'groups'], groupsIn: 'id_token' });
  const claims = await signIn(p, { issuer });
  assert.equal(p.seen.scope, 'openid profile email groups');
  assert.ok(groupsOf(claims).includes('vhstime-admins'));
});

test('OIDC_SCOPES still overrides the choice', async () => {
  const issuer = 'https://id.example.com';
  const p = provider({ issuer, scopesSupported: ['openid', 'profile', 'email', 'groups'], groupsIn: 'id_token' });
  const claims = await signIn(p, { issuer, scopes: 'openid profile email' });
  assert.equal(p.seen.scope, 'openid profile email');
  assert.deepEqual(groupsOf(claims), [], 'without the groups scope, no groups (the app then warns in its log)');
});
