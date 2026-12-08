// Who may join, and who is an admin: by the provider's group (Authentik and the like), or by the email lists in .env
// (Google and other providers anyone can sign up to). The app must not start when a club would be open to everyone.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const ROOT = path.resolve(__dirname, '..');
const { createMembers, createRefusalLog } = require(path.join(ROOT, 'src', 'members.js'));

// ── start-up ──
const AUTHENTIK = {
  PUBLIC_URL: 'https://movies.example.com',
  OIDC_ISSUER: 'https://auth.example.com/application/o/vhs-time/',
  OIDC_CLIENT_ID: 'x',
  OIDC_CLIENT_SECRET: 'y',
  OIDC_ADMIN_GROUP: 'vhstime-admins',
};
const GOOGLE = { ...AUTHENTIK, OIDC_ISSUER: 'https://accounts.google.com', OIDC_ADMIN_GROUP: '' };

function start(env) {
  const r = spawnSync(
    process.execPath,
    ['-e', `const c = require(${JSON.stringify(path.join(ROOT, 'src', 'config.js'))}); console.log(JSON.stringify(c))`],
    { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' },
  );
  return r.status === 0 ? { started: true, config: JSON.parse(r.stdout) } : { started: false, log: r.stderr };
}

test('an Authentik setup like today starts as before, with no lists', () => {
  const r = start(AUTHENTIK);
  assert.ok(r.started, r.log);
  assert.deepEqual(r.config.ADMIN_EMAILS, []);
  assert.deepEqual(r.config.ALLOWED_EMAILS, []);
  assert.equal(r.config.OPEN_PROVIDER, false);
});

test("Google without the lists doesn't start, and says why", () => {
  for (const env of [
    GOOGLE,
    { ...GOOGLE, OIDC_ADMIN_GROUP: 'admins' }, // a group name doesn't help: Google sends no groups
    { ...GOOGLE, ADMIN_EMAILS: 'me@gmail.com' }, // admins alone: still open to everyone else
    { ...GOOGLE, ALLOWED_EMAILS: 'friend@gmail.com' },
    { ...GOOGLE, OIDC_ISSUER: 'https://login.microsoftonline.com/common/v2.0', OIDC_ADMIN_GROUP: 'admins' },
  ]) {
    const r = start(env);
    assert.equal(r.started, false, `started with ${JSON.stringify(env)}`);
    assert.match(r.log, /Set ADMIN_EMAILS and ALLOWED_EMAILS/);
  }
  assert.match(start(GOOGLE).log, /anyone can make an account/);
});

test('any provider without a group needs the lists too', () => {
  const r = start({ ...AUTHENTIK, OIDC_ADMIN_GROUP: '' });
  assert.equal(r.started, false);
  assert.match(r.log, /OIDC_ADMIN_GROUP is not set/);
});

test('Google with both lists starts; the lists ignore case, spaces and repeats', () => {
  const r = start({
    ...GOOGLE,
    ADMIN_EMAILS: ' Me@Gmail.com ',
    ALLOWED_EMAILS: 'a@gmail.com,b@gmail.com  A@gmail.com;c@x.org',
  });
  assert.ok(r.started, r.log);
  assert.equal(r.config.OPEN_PROVIDER, true);
  assert.deepEqual(r.config.ADMIN_EMAILS, ['me@gmail.com']);
  assert.deepEqual(r.config.ALLOWED_EMAILS, ['a@gmail.com', 'b@gmail.com', 'c@x.org']);
});

test('a typo in a list stops the start, so nobody is locked out or let in by mistake', () => {
  const r = start({ ...GOOGLE, ADMIN_EMAILS: 'me@gmail.com', ALLOWED_EMAILS: 'friend@gmail.com, friend2gmail.com' });
  assert.equal(r.started, false);
  assert.match(r.log, /don't look like email addresses: friend2gmail\.com/);
});

// ── signing in ──
function club(opts, db = new DatabaseSync(':memory:')) {
  db.exec(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL DEFAULT '!', is_admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
    turn_order INTEGER NOT NULL DEFAULT 0, email TEXT NOT NULL DEFAULT '', oidc_sub TEXT, onboarded INTEGER NOT NULL DEFAULT 0,
    contact_email TEXT NOT NULL DEFAULT '')`);
  const m = createMembers(db, { providerName: 'Google', ...opts });
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  return { m, count, db };
}
const google = (sub, email, verified = true) => ({ sub, email, email_verified: verified, name: 'Someone' });

test('Google: admins and listed members get in; anyone else is turned away before a member is made', () => {
  const { m, count } = club({ adminEmails: ['me@gmail.com'], allowedEmails: ['friend@gmail.com'] });
  assert.equal(m.signIn(google('1', 'Me@Gmail.com')).user.is_admin, 1, 'admin by email, any case');
  assert.equal(m.signIn(google('2', 'friend@gmail.com')).user.is_admin, 0);
  assert.throws(
    () => m.signIn(google('3', 'stranger@gmail.com')),
    (e) => {
      assert.equal(e.status, 403);
      assert.equal(e.message, 'This club is invite-only.', 'the page says only that: no address, no way to ask');
      assert.equal(e.email, 'stranger@gmail.com', 'the address is for the log');
      return true;
    },
  );
  assert.equal(count(), 2, 'no member record for the stranger');
});

test("an unverified address doesn't count, even if it's on a list", () => {
  const { m, count } = club({ adminEmails: ['me@gmail.com'], allowedEmails: ['friend@gmail.com'] });
  assert.throws(
    () => m.signIn(google('1', 'me@gmail.com', false)),
    (e) => /hasn't verified/.test(e.reason),
  );
  assert.throws(
    () => m.signIn({ sub: '2', email: 'friend@gmail.com' }),
    (e) => /hasn't verified/.test(e.reason),
  ); // no email_verified
  assert.equal(count(), 0);
});

test('someone taken off the list is turned away at their next sign-in', () => {
  const before = club({ adminEmails: ['me@gmail.com'], allowedEmails: ['friend@gmail.com'] });
  before.m.signIn(google('2', 'friend@gmail.com'));
  // the same database, after a restart with friend taken off the list
  const after = club({ adminEmails: ['me@gmail.com'], allowedEmails: ['other@gmail.com'] }, before.db);
  assert.throws(() => after.m.signIn(google('2', 'friend@gmail.com')), /invite-only/);
});

test('Authentik without lists works exactly as before: the provider decides, the group makes admins', () => {
  const { m } = club({ adminGroup: 'vhstime-admins' });
  assert.equal(m.signIn({ sub: '1', preferred_username: 'ann', groups: ['vhstime-admins'] }).user.is_admin, 1);
  assert.equal(m.signIn({ sub: '2', preferred_username: 'bob', email: 'bob@x.org' }).user.is_admin, 0);
});

test('Authentik with ALLOWED_EMAILS as an extra lock: group admins still get in', () => {
  const { m } = club({ adminGroup: 'vhstime-admins', allowedEmails: ['bob@x.org'] });
  assert.equal(m.signIn({ sub: '1', preferred_username: 'ann', groups: ['vhstime-admins'] }).user.is_admin, 1);
  assert.equal(
    m.signIn({ sub: '2', preferred_username: 'bob', email: 'bob@x.org', email_verified: true }).user.is_admin,
    0,
  );
  assert.throws(
    () => m.signIn({ sub: '3', preferred_username: 'eve', email: 'eve@x.org', email_verified: true }),
    /invite-only/,
  );
});

test('refused sign-ins: each address logged at most once a day, and only the last 20 remembered', () => {
  let t = 0;
  const lines = [];
  const refused = createRefusalLog({ log: (l) => lines.push(l), clock: () => t });
  for (let i = 0; i < 50; i++) refused('spam@gmail.com', 'not on ALLOWED_EMAILS'); // someone retrying
  assert.equal(lines.length, 1);
  assert.match(lines[0], /spam@gmail\.com: not on ALLOWED_EMAILS\. To let them in, add the address to ALLOWED_EMAILS/);
  t = 24 * 3600_000;
  refused('SPAM@gmail.com', 'x');
  assert.equal(lines.length, 2, 'again after a day, any case');

  for (let i = 0; i < 25; i++) refused(`p${i}@gmail.com`, 'x'); // 25 different addresses
  assert.equal(lines.length, 27);
  refused('p24@gmail.com', 'x'); // still remembered
  assert.equal(lines.length, 27);
  refused('p0@gmail.com', 'x'); // pushed out by newer ones, so logged again (memory stays at 20)
  assert.equal(lines.length, 28);
});
