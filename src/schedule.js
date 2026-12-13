'use strict';
// Suggested watch nights (alternating Thursday / Friday at 9 PM in the club's time zone) and calendar (.ics) files.
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function validZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock date and time of an instant in a time zone. */
function partsIn(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  });
  const p = {};
  for (const x of f.formatToParts(date)) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, wd: WEEKDAYS.indexOf(p.weekday) };
}

/** The instant at which the clock in `tz` shows y-m-d h:mi (daylight saving handled). */
function zonedInstant(y, m, d, h, mi, tz) {
  const want = Date.UTC(y, m - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const p = partsIn(new Date(t), tz);
    const diff = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - want;
    if (!diff) break;
    t -= diff;
  }
  return new Date(t);
}

/** The first `weekday` (0 = Sunday) at `hour`:00 in `tz` that is at or after `fromMs`. */
function nextNight(fromMs, weekday, hour, tz) {
  const p = partsIn(new Date(fromMs), tz);
  for (let i = 0; i < 15; i++) {
    const day = new Date(Date.UTC(p.y, p.m - 1, p.d + i));
    if (day.getUTCDay() !== weekday) continue;
    const at = zonedInstant(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hour, 0, tz);
    if (at.getTime() >= fromMs) return at;
  }
  return null;
}

/** "Thursday, December 3 at 9:00 PM" in the club's time zone. */
function describe(date, tz) {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' }).format(
    date,
  );
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(date);
  return `${day} at ${time}`;
}

const icsText = (t) =>
  String(t).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsTime = (d) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
/** Lines longer than 75 bytes are folded, as the format requires. */
function fold(line) {
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
    }
    cur += ch;
  }
  out.push(cur);
  return out.join('\r\n ');
}

function buildIcs({ uid, start, minutes = 150, summary, description, url }) {
  const end = new Date(start.getTime() + minutes * 60e3);
  return (
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//VHS Time//Movie club//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      // a newer version than any invite made before it (seconds count up), so a calendar that already has this event
      // moves it to the new time (the second watch night can be changed) instead of keeping the old one
      `SEQUENCE:${Math.floor(Date.now() / 1000)}`,
      `DTSTAMP:${icsTime(new Date())}`,
      `DTSTART:${icsTime(start)}`,
      `DTEND:${icsTime(end)}`,
      `SUMMARY:${icsText(summary)}`,
      `DESCRIPTION:${icsText(description)}`,
      ...(url ? [`URL:${url}`] : []),
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Movie night starts in 1 hour',
      'TRIGGER:-PT1H',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ]
      .map(fold)
      .join('\r\n') + '\r\n'
  );
}

module.exports = { validZone, partsIn, zonedInstant, nextNight, describe, buildIcs };
