// The messages a round sends that the other tests don't reach: the pick reminder and "your turn was skipped" emails,
// and the Discord post when the picker adds a second watch night once the movie is out.
Object.assign(process.env, {
  SMTP_HOST: 'smtp.example.com',
  SMTP_USER: 'club@example.com',
  SMTP_PASSWORD: 'secret',
  DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/123456/abcdefghijklmnopqrstuvwxyz',
});
const posts = [];
global.fetch = async (url, opts = {}) => {
  if (String(url).includes('discord.com')) posts.push(JSON.parse(opts.body || '{}'));
  return { ok: true, status: 204, json: async () => ({}), text: async () => '' };
};
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser, db, sent, tick } = require('./helpers/harness');

const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const week = () => db.prepare('SELECT * FROM weeks ORDER BY id DESC LIMIT 1').get();
const settle = () => new Promise((r) => setTimeout(r, 50));
const mailsTo = (addr) => sent.filter((m) => m.to === addr);

const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
db.prepare("UPDATE users SET active = 1, notify_email = 1, contact_email = lower(username) || '@example.com'").run();
db.prepare('UPDATE users SET turn_order = 1 WHERE id = ?').run(bo.id);
db.prepare('UPDATE users SET turn_order = 2 WHERE id = ?').run(ann.id);

test('the picker gets a reminder email before their time runs out', async () => {
  db.prepare(
    "INSERT INTO weeks (status, genre, picker_id, turn_user_id, turn_since, turn_notified_at) VALUES ('picking', 'Comedy', ?, ?, ?, ?)",
  ).run(bo.id, bo.id, hoursAgo(25), hoursAgo(25));
  await tick(60_000);
  await settle();
  const m = mailsTo('bo@example.com').find((x) => /hours left to pick/.test(x.subject));
  assert.ok(m, 'reminder sent');
  assert.match(m.subject, /about 23 hours left/);
  assert.match(m.text, /genre: Comedy/);
});

test('when time runs out the picker is told their turn was skipped, and the next person is told it is theirs', async () => {
  db.prepare('UPDATE weeks SET turn_since = ? WHERE id = ?').run(hoursAgo(49), week().id);
  await tick(60_000);
  await settle();
  assert.ok(
    mailsTo('bo@example.com').some((x) => /your turn was skipped/.test(x.subject)),
    'skipped email',
  );
  assert.equal(week().picker_id, ann.id);
  assert.ok(
    mailsTo('ann@example.com').some((x) => /your turn to pick/.test(x.subject)),
    "Ann's turn email",
  );
});

test('a second watch night added after the movie is out is posted to Discord', async () => {
  db.prepare("UPDATE weeks SET status = 'done' WHERE id = ?").run(week().id);
  const mid = Number(
    db.prepare("INSERT INTO movies (tmdb_id, title, year, used) VALUES (9, 'Heat', 1995, 1)").run().lastInsertRowid,
  );
  db.prepare(
    "INSERT INTO weeks (status, genre, picker_id, movie_id, picked_at, watch_night) VALUES ('watching', 'Crime', ?, ?, ?, ?)",
  ).run(bo.id, mid, hoursAgo(8 * 24), hoursAgo(6 * 24));
  const at = new Date(Date.now() + 2 * 864e5).toISOString();
  const r = await call(bo, 'PUT', '/api/week/second-night', { at });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await settle();
  const post = posts.find((p) => JSON.stringify(p).includes('Second watch night'));
  assert.ok(post, 'Discord post');
  assert.match(JSON.stringify(post), /Heat \(1995\)/);
  const ics = await call(bo, 'GET', '/api/week/watch-night.ics?n=2');
  assert.equal(ics.status, 200);
  assert.match(String(ics.body), /BEGIN:VCALENDAR/);
});
