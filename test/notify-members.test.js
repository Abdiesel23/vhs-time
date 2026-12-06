// Notify members (admin): who counts as on or off, and members on a break are off until it ends.
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser, db } = require('./helpers/harness');

const admin = addUser('ann', { admin: true });
const one = addUser('bo');
const two = addUser('cy');
const none = addUser('di');
const awayUntil = addUser('ed');
const awayOpen = addUser('fay');
let n = 0;
const device = (u) =>
  db
    .prepare(
      "INSERT INTO push_subs (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, 'k', 'a', datetime('now'))",
    )
    .run(`http://127.0.0.1:9/push/${++n}`, u.id);
for (const u of [one, two, two, awayUntil, awayOpen]) device(u);
db.prepare("UPDATE users SET away = 1, away_until = '2026-12-20T05:00:00.000Z' WHERE id = ?").run(awayUntil.id);
db.prepare('UPDATE users SET away = 1, away_until = NULL WHERE id = ?').run(awayOpen.id);

test('the list says on or off for everyone, with the break end date', async () => {
  const r = await call(admin, 'GET', '/api/admin/push/audience');
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.body.members.map((m) => [m.username, m]));
  assert.deepEqual([by.bo.devices, by.bo.away], [1, false]);
  assert.deepEqual([by.cy.devices, by.cy.away], [2, false]);
  assert.deepEqual([by.di.devices, by.di.away], [0, false]);
  assert.deepEqual([by.ed.away, by.ed.awayUntil], [true, '2026-12-20T05:00:00.000Z']);
  assert.deepEqual([by.fay.away, by.fay.awayUntil], [true, null]);
  assert.deepEqual(r.body.all.sort(), [one.id, two.id].sort(), 'everyone with notifications on, minus breaks');
});

test('members on a break are skipped even when picked one by one', async () => {
  const r = await call(admin, 'POST', '/api/admin/push', {
    title: 'Hi',
    body: 'Test',
    audience: 'selected',
    userIds: [awayUntil.id, awayOpen.id, none.id],
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /None of them have notifications turned on \(or they are on a break\)/);
});

test('members cannot see the list', async () => {
  const r = await call(one, 'GET', '/api/admin/push/audience');
  assert.equal(r.status, 403);
});
