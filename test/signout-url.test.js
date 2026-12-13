// OIDC_SIGNOUT_URL: the sign-in provider's own sign-out page, passed to the page so Sign out can send the browser
// there after signing out of the club.
process.env.OIDC_SIGNOUT_URL = 'https://auth.example.com/flows/-/default/invalidation/';
const test = require('node:test');
const assert = require('node:assert/strict');
const { call } = require('./helpers/harness');

test('the sign-in screen is given the sign-out page, without signing in', async () => {
  const r = await call(null, 'GET', '/api/config');
  assert.equal(r.status, 200);
  assert.equal(r.body.signOutUrl, 'https://auth.example.com/flows/-/default/invalidation/');
});
