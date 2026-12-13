// Leaving the club: confirmed by typing "leave", the same clean-up as an admin removing someone, and the hand-off to
// LEAVE_URL (an Authentik unenrollment flow) to delete the sign-in account too.
process.env.LEAVE_URL = 'https://auth.example.com/if/flow/vhs-time-leave/';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { call, addUser, db, ROOT } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
db.prepare('UPDATE users SET active = 1').run();
const mid = Number(db.prepare("INSERT INTO movies (tmdb_id, title, used) VALUES (1, 'Jaws', 1)").run().lastInsertRowid);
const done = Number(db.prepare("INSERT INTO weeks (status, movie_id) VALUES ('done', ?)").run(mid).lastInsertRowid);
const wk = Number(db.prepare("INSERT INTO weeks (status, genre) VALUES ('picking', 'Horror')").run().lastInsertRowid);

test('the page is told whether leaving also deletes the sign-in account', async () => {
  const cfg = (await call(null, 'GET', '/api/config')).body;
  assert.equal(cfg.leaveDeletesAccount, true);
  assert.ok(!JSON.stringify(cfg).includes('auth.example.com'), 'the address itself is only given to someone leaving');
});

test('leaving needs "leave" typed, and admins leave by losing the admin group instead', async () => {
  for (const confirm of [undefined, '', 'yes', 'LEAVE NOW'])
    assert.equal((await call(bo, 'POST', '/api/me/leave', { confirm })).status, 400, String(confirm));
  const r = await call(ann, 'POST', '/api/me/leave', { confirm: 'leave' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /admin group/);
  assert.equal((await call(null, 'POST', '/api/me/leave', { confirm: 'leave' })).status, 401);
});

test("a member leaves in the middle of their turn: their data goes, the turn moves on, and they're signed out", async () => {
  db.prepare('UPDATE weeks SET picker_id = ?, turn_user_id = ? WHERE id = ?').run(bo.id, bo.id, wk);
  db.prepare("INSERT INTO reviews (user_id, movie_id, rating, body) VALUES (?, ?, 4, 'ok')").run(bo.id, mid);
  db.prepare("INSERT INTO positions (user_id, movie_id, seconds, updated_at) VALUES (?, ?, 30, datetime('now'))").run(
    bo.id,
    mid,
  );
  db.prepare(
    "INSERT INTO chat (week_id, user_id, kind, body, created_at) VALUES (?, ?, 'msg', 'bye', datetime('now'))",
  ).run(done, bo.id);
  db.prepare(
    "INSERT INTO stream_sessions (stream_key, week_id, movie_id, user_id, username, started_at, last_at) VALUES ('k', ?, ?, ?, 'Bo', datetime('now'), datetime('now'))",
  ).run(wk, mid, bo.id);
  const r = await call(bo, 'POST', '/api/me/leave', { confirm: ' Leave ' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.leaveUrl, 'https://auth.example.com/if/flow/vhs-time-leave/');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM users WHERE id = ?').get(bo.id).c, 0);
  for (const t of ['reviews', 'positions', 'sessions', 'stream_sessions'])
    assert.equal(db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE user_id = ?`).get(bo.id).c, 0, t);
  assert.equal(
    db.prepare("SELECT user_id FROM chat WHERE body = 'bye'").get().user_id,
    null,
    'chat stays, without the name',
  );
  assert.equal(db.prepare('SELECT picker_id FROM weeks WHERE id = ?').get(wk).picker_id, ann.id, 'the turn moved on');
  assert.equal((await call(bo, 'GET', '/api/state')).status, 401, 'signed out');
});

test('without LEAVE_URL, leaving just leaves; something that is not a web address stops the app instead', () => {
  const run = (v) =>
    spawnSync(
      process.execPath,
      ['-e', `console.log(JSON.stringify(require(${JSON.stringify(path.join(ROOT, 'src', 'config.js'))}).LEAVE_URL))`],
      {
        env: {
          PATH: process.env.PATH,
          PUBLIC_URL: 'https://x.example.com',
          OIDC_ISSUER: 'https://a/',
          OIDC_CLIENT_ID: 'x',
          OIDC_CLIENT_SECRET: 'y',
          OIDC_ADMIN_GROUP: 'g',
          LEAVE_URL: v,
        },
        encoding: 'utf8',
      },
    );
  assert.equal(JSON.parse(run('').stdout), '');
  // never used as a link, and never quietly dropped either (see config-values.test.js)
  for (const v of ['javascript:alert(1)', 'auth.example.com/x', 'https://']) {
    const r = run(v);
    assert.notEqual(r.status, 0, JSON.stringify(v));
    assert.match(r.stderr, /LEAVE_URL must be a web address/);
  }
});

test('emails end with a link to the right settings page, and carry an unsubscribe header', async () => {
  const { createNotifier } = require(path.join(ROOT, 'src', 'notify.js'));
  const mails = [];
  const n = createNotifier({
    settings: { get: (k, d) => d, set() {} },
    makeTransport: () => ({ sendMail: async (m) => mails.push(m) }),
    env: { SMTP_HOST: 'smtp.example.com', SMTP_USER: 'club@example.com', SMTP_PASSWORD: 'p' },
    publicUrl: 'https://movies.example.com/',
    log: {},
  });
  await n.sendEmail('bo@example.com', { subject: 'Your turn', text: 'Pick a movie.' });
  await n.sendEmail('ann@example.com', { subject: 'Picked', text: 'Load the file.', kind: 'admin' });
  await n.sendEmail('ann@example.com', { subject: 'Test', text: 'Hello.', kind: 'none' });
  assert.equal(
    mails[0].text,
    "Pick a movie.\n\nDon't want these emails? Turn them off in My settings: https://movies.example.com/#/me",
  );
  assert.deepEqual(mails[0].list, {
    unsubscribe: { url: 'https://movies.example.com/#/me', comment: 'Email settings' },
  });
  assert.match(
    mails[1].text,
    /Choose which admin emails you get in Settings: https:\/\/movies\.example\.com\/#\/settings$/,
  );
  assert.equal(mails[1].list.unsubscribe.url, 'https://movies.example.com/#/settings');
  assert.equal(mails[2].text, 'Hello.', 'the test email has no footer');
  assert.equal(mails[2].list, undefined);
});
