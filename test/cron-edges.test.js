// The backup schedule's edge cases: typos with a second range or step are refused (not read as something else), a
// day field starting with * works as in standard cron, the usual shortcuts all work, and the night the clocks go back,
// a time that happens twice is listed once (it runs once).
const test = require('node:test');
const assert = require('node:assert/strict');
const cron = require('../src/cron');
const NY = 'America/New_York';

test('a second range or step is refused, not quietly dropped', () => {
  for (const [bad, why] of [
    ['0 4 1-5-7 * *', /"1-5-7" isn't a valid range in the day of the month/],
    ['0-30/5/2 * * * *', /"0-30\/5\/2" has more than one step in the minute/],
    ['*/5/2 * * * *', /has more than one step/],
    ['0 4 * * mon-fri-sat', /isn't a valid range in the day of the week/],
  ])
    assert.throws(() => cron.parse(bad), why, bad);
  assert.deepEqual([...cron.parse('0-30/10 * * * *').minute], [0, 10, 20, 30], 'one of each is still fine');
});

test('a day field starting with * means both day fields must match, as in standard cron', () => {
  const c = cron.parse('0 4 */2 * mon'); // odd-dated Mondays
  const at = (d, wd) => cron.matches(c, { mi: 0, h: 4, d, m: 3, wd });
  assert.equal(at(3, 1), true, 'the 3rd, a Monday');
  assert.equal(at(4, 1), false, 'a Monday, but an even date');
  assert.equal(at(5, 3), false, 'an odd date, but not a Monday');
  // both restricted, neither starting with *: either may match (as before)
  const either = cron.parse('0 0 13 * fri');
  assert.equal(cron.matches(either, { mi: 0, h: 0, d: 13, m: 3, wd: 2 }), true);
  assert.equal(cron.matches(either, { mi: 0, h: 0, d: 6, m: 3, wd: 5 }), true);
});

test('the usual shortcuts work, and an unknown one says which ones do', () => {
  assert.deepEqual([...cron.parse('@yearly').month], [1]);
  assert.deepEqual([...cron.parse('@annually').dom], [1]);
  assert.deepEqual([...cron.parse('@midnight').hour], [0]);
  assert.deepEqual([...cron.parse('@MONTHLY').dom], [1], 'any case');
  assert.throws(() => cron.parse('@reboot'), /"@reboot" isn't a shortcut this knows: use @hourly, @daily, @midnight/);
});

test('the night the clocks go back, a time that happens twice is listed once', () => {
  // 2026-11-01: in New York, 1:00 to 1:59 happens twice (clocks go back from 2:00 EDT to 1:00 EST)
  const from = Date.UTC(2026, 9, 31, 12); // the day before, 8 AM in New York
  const runs = cron.nextRuns(cron.parse('30 1 * * *'), from, NY, 3);
  const days = runs.map((t) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: NY, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' }).format(
      t,
    ),
  );
  assert.deepEqual(days, ['2026-11-01, 01:30', '2026-11-02, 01:30', '2026-11-03, 01:30']);
});
