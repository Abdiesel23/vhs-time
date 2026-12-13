// Reordering the pick line while someone is picking doesn't take the turn away from them: the new order starts with
// the next round. Their turn still ends the usual ways (here: skipping, and leaving the rotation).
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser, db } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
const cy = addUser('Cy');
const week = () => db.prepare('SELECT * FROM weeks ORDER BY id DESC LIMIT 1').get();
const order = () =>
  db
    .prepare('SELECT username FROM users ORDER BY turn_order, id')
    .all()
    .map((u) => u.username);

async function nextAfterAnn() {
  db.prepare("UPDATE weeks SET status = 'done'").run();
  db.prepare("INSERT INTO weeks (status, genre) VALUES ('picking', 'Horror')").run();
  await call(ann, 'POST', '/api/week/skip'); // nudge the app to choose a picker
  await call(ann, 'POST', '/api/week/reset-skips');
  assert.equal(week().picker_id, ann.id);
  await call(ann, 'POST', '/api/week/skip'); // Ann steps aside, so the next in line picks
}

test("moving someone above the picker mid-pick keeps the picker's turn", async () => {
  await nextAfterAnn();
  assert.equal(week().picker_id, bo.id);
  assert.equal((await call(ann, 'POST', `/api/members/${cy.id}/move`, { dir: 'up' })).status, 200);
  assert.deepEqual(order(), ['Ann', 'Cy', 'Bo'], 'the new order is saved');
  assert.equal(week().picker_id, bo.id, 'Bo is still picking');
  // his turn still ends the usual way: he skips, and the next in the new order picks
  assert.equal((await call(bo, 'POST', '/api/week/skip')).status, 200);
  assert.equal(week().picker_id, cy.id);
});

test('a picker kept this way still loses the turn when taken out of the rotation', async () => {
  await nextAfterAnn(); // the line is now Ann, Cy, Bo, so after Ann steps aside it's Cy's turn
  assert.equal(week().picker_id, cy.id);
  await call(ann, 'POST', `/api/members/${cy.id}/move`, { dir: 'down' });
  assert.deepEqual(order(), ['Ann', 'Bo', 'Cy']);
  assert.equal(week().picker_id, cy.id, 'Cy keeps the turn');
  await call(ann, 'PATCH', `/api/members/${cy.id}`, { active: false });
  assert.equal(week().picker_id, bo.id, 'taken out of the rotation: the turn moved on');
});
