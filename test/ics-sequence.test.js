// Calendar invites carry a version (SEQUENCE) that only goes up, so when the second watch night moves, a calendar that
// already has the event takes the new time instead of keeping the old one. The event's ID stays the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildIcs } = require('../src/schedule');

const field = (ics, name) => (ics.match(new RegExp(`^${name}:(.*)$`, 'm')) || [])[1];
const invite = (start) =>
  buildIcs({
    uid: 'round-7-2@movies.example.com',
    start,
    summary: 'VHS Time: Heat (1995)',
    description: 'Movie night!',
  });

test('a moved night: same event, newer version, new time', (t) => {
  const realNow = Date.now;
  t.after(() => (Date.now = realNow));
  Date.now = () => Date.parse('2026-12-01T12:00:00Z');
  const first = invite(new Date('2026-12-10T02:00:00Z'));
  Date.now = () => Date.parse('2026-12-03T09:30:00Z');
  const moved = invite(new Date('2026-12-11T02:00:00Z'));

  assert.equal(field(first, 'UID'), field(moved, 'UID'));
  assert.ok(Number(field(moved, 'SEQUENCE')) > Number(field(first, 'SEQUENCE')), 'the moved one is newer');
  assert.equal(field(moved, 'DTSTART'), '20261211T020000Z');
  assert.ok(Number(field(moved, 'SEQUENCE')) < 2 ** 31, 'fits the number size calendar apps expect');
});

test('the version sits inside the event, in the order calendars expect', () => {
  const lines = invite(new Date('2026-12-10T02:00:00Z')).split('\r\n');
  const at = (k) => lines.findIndex((l) => l.startsWith(k));
  assert.ok(at('BEGIN:VEVENT') < at('UID:') && at('UID:') < at('SEQUENCE:') && at('SEQUENCE:') < at('END:VEVENT'));
  assert.match(lines[at('SEQUENCE:')], /^SEQUENCE:\d+$/);
});
