// Radarr problems are only emailed when they last: 3 checks in a row (about 15 minutes), so a nightly backup or update
// that restarts Radarr for a few minutes doesn't send an email every morning.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAlertGate } = require('../src/radarr');

const down = (why = 'connect ECONNREFUSED') => [{ level: 'error', text: `Can't reach Radarr: ${why}` }];
const MIN = 60e3;

test('a restart that lasts one or two checks is never told', () => {
  const g = createAlertGate();
  let t = 0;
  for (let night = 0; night < 3; night++) {
    assert.deepEqual(g.check(down(), (t += 5 * MIN)), []);
    assert.deepEqual(g.check(down(), (t += 5 * MIN)), []);
    assert.deepEqual(g.check([], (t += 5 * MIN)), [], 'back: the count starts over');
    t += 24 * 60 * MIN;
  }
});

test('down for 15 minutes is told once, on the third check, even if the reason changes', () => {
  const g = createAlertGate();
  assert.equal(g.check(down('connect ECONNREFUSED'), 5 * MIN).length, 0);
  assert.equal(g.check(down('timed out'), 10 * MIN).length, 0);
  const told = g.check(down('HTTP 503'), 15 * MIN);
  assert.equal(told.length, 1);
  assert.match(told[0].text, /HTTP 503/, 'the latest reason');
  assert.equal(g.check(down(), 20 * MIN).length, 0, 'not again while it lasts');
});

test('the same problem is told again only after 12 hours', () => {
  const g = createAlertGate();
  const run = (start) => [0, 1, 2].map((i) => g.check(down(), start + i * 5 * MIN).length).reduce((a, b) => a + b);
  assert.equal(run(0), 1);
  g.check([], 30 * MIN);
  assert.equal(run(2 * 3600e3), 0, 'two hours later: still quiet');
  g.check([], 3 * 3600e3);
  assert.equal(run(13 * 3600e3), 1, 'thirteen hours later: told again');
});

test('warnings are never emailed', () => {
  const g = createAlertGate();
  const w = [{ level: 'warning', text: 'Your movie library is not mounted' }];
  for (let i = 1; i <= 5; i++) assert.equal(g.check(w, i * 5 * MIN).length, 0);
});
