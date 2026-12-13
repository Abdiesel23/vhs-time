// An admin re-running the genre vote throws out everyone's votes, so members are told: "Genre reset, vote again".
process.env.SMTP_HOST = 'smtp.example.com';
process.env.SMTP_USER = 'club@example.com';
process.env.SMTP_PASSWORD = 'app password';
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser, db, sent } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
db.prepare("UPDATE users SET contact_email = lower(username) || '@example.com', notify_email = 1").run();
const settle = () => new Promise((r) => setTimeout(r, 50));

test('re-running the vote emails members to vote again', async () => {
  assert.equal((await call(ann, 'POST', '/api/week/start')).status, 200);
  await call(bo, 'POST', '/api/week/vote', { genre: 'Horror' });
  assert.equal((await call(ann, 'POST', '/api/week/close-voting')).status, 200);
  await settle();
  sent.length = 0;

  assert.equal((await call(ann, 'POST', '/api/week/reopen-voting')).status, 200);
  await settle();
  const toBo = sent.find((m) => m.to === 'bo@example.com');
  assert.ok(toBo, 'Bo was emailed');
  assert.match(toBo.subject, /genre reset, vote again$/);
  assert.match(toBo.text, /^Hi Bo, the genre was reset, so earlier votes no longer count\. Vote again/);
  const votes = db.prepare('SELECT COUNT(*) n FROM genre_votes').get().n;
  assert.equal(votes, 0, 'the earlier votes are gone, as the message says');
});

test('a new round still says voting is open', async () => {
  db.prepare("UPDATE weeks SET status = 'done'").run();
  sent.length = 0;
  assert.equal((await call(ann, 'POST', '/api/week/start')).status, 200);
  await settle();
  const toBo = sent.find((m) => m.to === 'bo@example.com');
  assert.match(toBo.subject, /genre voting is open$/);
  assert.match(toBo.text, /^Hi Bo, a new round has started/);
});
