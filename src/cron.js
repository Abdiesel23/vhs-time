'use strict';
// The backup schedule: a standard 5-field cron line ("minute hour day-of-month month day-of-week"), read in the club's
// time zone. Supports *, numbers, ranges (1-5), lists (1,15), steps (*/2, 1-10/3), month and weekday names (jan, mon),
// and @hourly, @daily (@midnight), @weekly, @monthly, @yearly (@annually). As in standard cron, when both day fields are
// restricted (neither starts with *), either one may match; when one starts with * (*, */2), both must.
const { partsIn, zonedInstant } = require('./schedule');

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of the month', min: 1, max: 31 },
  {
    name: 'month',
    min: 1,
    max: 12,
    names: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'],
  },
  { name: 'day of the week', min: 0, max: 7, names: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
];
const SHORTCUTS = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
};

function field(text, f) {
  const values = new Set();
  const num = (s) => {
    const i = f.names ? f.names.indexOf(s.toLowerCase()) : -1;
    if (i >= 0) return i + (f.name === 'month' ? 1 : 0);
    if (!/^\d+$/.test(s)) throw new Error(`"${s}" isn't a valid ${f.name}`);
    const n = Number(s);
    if (n < f.min || n > f.max) throw new Error(`The ${f.name} must be from ${f.min} to ${f.max} (got ${n})`);
    return n;
  };
  for (const part of text.split(',')) {
    // one range and one step at most: "1-5-7" or "*/5/2" are refused, not read as "1-5" or "*/5"
    if (part.split('/').length > 2) throw new Error(`"${part}" has more than one step in the ${f.name}`);
    const [range, stepText] = part.split('/');
    if (range.split('-').length > 2)
      throw new Error(`"${range}" isn't a valid range in the ${f.name} (use from-to, like 1-5)`);
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`"${part}" has an invalid step in the ${f.name}`);
    let lo, hi;
    if (range === '*') [lo, hi] = [f.min, f.max];
    else if (range.includes('-')) {
      const [a, b] = range.split('-');
      [lo, hi] = [num(a), num(b)];
      if (lo > hi) throw new Error(`"${range}" runs backwards in the ${f.name}`);
    } else {
      lo = num(range);
      hi = stepText === undefined ? lo : f.max; // "5/10" means from 5, every 10
    }
    for (let v = lo; v <= hi; v += step) values.add(f.name === 'day of the week' && v === 7 ? 0 : v);
  }
  return values;
}

/** Reads a cron line; throws an Error with a plain explanation when it's not valid. */
function parse(expr) {
  const line = String(expr || '').trim();
  if (line.startsWith('@') && !SHORTCUTS[line.toLowerCase()])
    throw new Error(
      `"${line}" isn't a shortcut this knows: use ${Object.keys(SHORTCUTS).join(', ')}, or a 5-part schedule like "0 4 * * *"`,
    );
  const text = SHORTCUTS[line.toLowerCase()] || line;
  const parts = text.split(/\s+/);
  if (parts.length !== 5)
    throw new Error(
      `A schedule has 5 parts (minute hour day month weekday), like "0 4 * * *"; this one has ${parts.length}`,
    );
  const [minute, hour, dom, month, dow] = parts.map((p, i) => field(p, FIELDS[i]));
  // as in standard cron: a day field starting with * (*, */2) doesn't turn on "either day may match"
  return { minute, hour, dom, month, dow, domAll: parts[2].startsWith('*'), dowAll: parts[4].startsWith('*') };
}

/** Whether the clock reading `p` ({ m, d, h, mi, wd }, as partsIn gives it) is a scheduled minute. */
function matches(c, p) {
  if (!c.minute.has(p.mi) || !c.hour.has(p.h) || !c.month.has(p.m)) return false;
  const dom = c.dom.has(p.d),
    dow = c.dow.has(p.wd);
  return c.domAll || c.dowAll ? dom && dow : dom || dow;
}

/** The next `count` scheduled times after `fromMs`, in milliseconds, looking up to about a year ahead. */
function nextRuns(c, fromMs, tz, count = 3) {
  const out = [];
  const seen = new Set(); // the night the clocks go back, a time happens twice; it runs once, so it's listed once
  let t = Math.floor(fromMs / 60_000) * 60_000 + 60_000;
  const end = fromMs + 400 * 864e5;
  while (out.length < count && t < end) {
    const p = partsIn(new Date(t), tz);
    const dayOk =
      c.month.has(p.m) &&
      (c.domAll || c.dowAll ? c.dom.has(p.d) && c.dow.has(p.wd) : c.dom.has(p.d) || c.dow.has(p.wd));
    if (!dayOk) {
      // nothing today: go to the start of tomorrow, by the club's clock (a day can be 23 or 25 hours long)
      t = Math.max(t + 60_000, zonedInstant(p.y, p.m, p.d + 1, 0, 0, tz).getTime());
      continue;
    }
    if (!c.hour.has(p.h)) {
      t += (60 - p.mi) * 60_000; // nothing this hour: go to the start of the next one
      continue;
    }
    const key = `${p.y}-${p.m}-${p.d} ${p.h}:${p.mi}`;
    if (c.minute.has(p.mi) && !seen.has(key)) {
      seen.add(key);
      out.push(t);
    }
    t += 60_000;
  }
  return out;
}

/**
 * Checks a schedule an admin typed: valid, runs at some point, and no more than once an hour (each backup is a full
 * copy of the database, so more often would fill the backups folder, or push out older backups when there's a limit).
 * Returns the parsed schedule; throws with the reason otherwise.
 */
function checkSchedule(expr, tz, now = Date.now()) {
  const c = parse(expr);
  const runs = nextRuns(c, now, tz, 12);
  if (!runs.length) throw new Error('That schedule never runs (no such date). Check the day and month.');
  for (let i = 1; i < runs.length; i++)
    if (runs[i] - runs[i - 1] < 3600e3)
      throw new Error('Backups can run at most once an hour. Try "0 * * * *" or less often.');
  return c;
}

module.exports = { parse, matches, nextRuns, checkSchedule };
