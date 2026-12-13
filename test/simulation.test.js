// A whole club living through many rounds, with members and admins doing random (but possible) things, and the
// clock moved on through the server's own once-a-minute job. After every step the club's rules are checked.
// SIM_CYCLES (default 12) and SIM_SEED change the length and the random choices: SIM_CYCLES=60 SIM_SEED=7 npm test
process.env.AUTO_CLEANUP = 'true';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path'),
  http = require('http'),
  { execFileSync } = require('child_process');
const realCreate = http.createServer;

const CYCLES = Number(process.env.SIM_CYCLES) || 12;
const SEED = Number(process.env.SIM_SEED) || 1;
// a small, repeatable random number generator (mulberry32)
let s = SEED >>> 0;
const rand = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const chance = (p) => rand() < p;
const pickOne = (a) => a[Math.floor(rand() * a.length)];

// ── a fake movie database: 25 movies in every genre ──
const { GENRES } = require('../src/tmdb');
const catalogue = new Map();
for (const g of GENRES)
  for (let i = 1; i <= 25; i++) {
    const id = g.id * 100 + i;
    catalogue.set(id, {
      id,
      title: `${g.name} Movie ${i}`,
      release_date: `${1970 + i}-01-01`,
      runtime: 90 + i,
      genres: [{ id: g.id }, ...(i % 3 ? [] : [{ id: 18 }])], // some are dramas too
      imdb_id: `tt${String(id).padStart(7, '0')}`,
      overview: 'x',
    });
  }
const json = (res, code, o) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(o));
};
const tmdb = realCreate((req, res) => {
  const u = new URL(req.url, 'http://x');
  const m = /^\/movie\/(\d+)$/.exec(u.pathname);
  if (m) return catalogue.has(+m[1]) ? json(res, 200, catalogue.get(+m[1])) : json(res, 404, {});
  if (u.pathname === '/discover/movie' || u.pathname === '/search/movie') {
    const gid = Number(u.searchParams.get('with_genres'));
    const list = [...catalogue.values()].filter((x) => !gid || x.genres.some((g) => g.id === gid));
    return json(res, 200, {
      page: 1,
      total_pages: 1,
      results: list.map((x) => ({ ...x, genre_ids: x.genres.map((g) => g.id) })),
    });
  }
  json(res, 200, {});
});

// ── what the server says while the club runs ──
const problems = [];
const origError = console.error;
console.error = (...a) => {
  const text = a.map(String).join(' ');
  if (!/ExperimentalWarning/.test(text)) problems.push(text); // Node's note about its own SQLite, used by the tests
  origError(...a);
};
process.on('unhandledRejection', (e) => problems.push(`unhandled rejection: ${e && e.stack}`));
const quiet = { log: console.log, warn: console.warn };

let h, media, sample;
const hoursAgo = (hrs) => new Date(Date.now() - hrs * 3600e3).toISOString();
const week = () => h.db.prepare('SELECT * FROM weeks ORDER BY id DESC LIMIT 1').get();
const minute = () => h.tick(60_000);
const users = () => h.db.prepare('SELECT * FROM users ORDER BY turn_order, id').all();
const asUser = (u) => h.members.get(u.id);
const stats = {
  rounds: 0,
  votes: 0,
  autoClosedVotes: 0,
  skips: 0,
  timeouts: 0,
  picks: 0,
  adminPicks: 0,
  unpicks: 0,
  setPicker: 0,
  reviews: 0,
  breaks: 0,
  removed: 0,
  joined: 0,
  earlyFinish: 0,
  rejected: 0,
  chaos: 0,
  cancelledPreps: 0,
  prepAgain: 0,
  emails: 0,
};

async function call(u, method, url, body) {
  const r = await h.call(u, method, url, body);
  if (r.status >= 500) problems.push(`${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r;
}

let nextName = 0;
function join(admin = false) {
  const u = h.addUser(`M${++nextName}`, { admin });
  // most members want email reminders
  if (chance(0.8))
    h.db
      .prepare('UPDATE users SET contact_email = ?, notify_email = 1 WHERE id = ?')
      .run(`m${nextName}@example.com`, u.id);
  // like a real first sign-in: at the back of the line, and out of the rotation until the welcome cards are done
  h.db
    .prepare(
      'UPDATE users SET turn_order = (SELECT COALESCE(MAX(turn_order), 0) + 1 FROM users), active = 0 WHERE id = ?',
    )
    .run(u.id);
  h.members.set(u.id, u);
  stats.joined++;
  return u;
}
/** My settings, as the page sends it: the member's email choices stay as they are. */
function prefs(u, fields) {
  const row = h.db.prepare('SELECT notify_email, contact_email FROM users WHERE id = ?').get(u.id);
  return call(u, 'PUT', '/api/me/prefs', {
    notifyEmail: !!row.notify_email,
    contactEmail: row.contact_email,
    ...fields,
  });
}
/** A new member finishes the welcome cards (through the app, so the round reacts). */
async function onboard(u) {
  const r = await call(u, 'PUT', '/api/me/prefs', {
    inRotation: chance(0.85),
    notifyEmail: !!h.db.prepare('SELECT notify_email FROM users WHERE id = ?').get(u.id).notify_email,
    contactEmail: h.db.prepare('SELECT contact_email FROM users WHERE id = ?').get(u.id).contact_email,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}

/** Something disruptive in the middle of a phase: the picker leaves, goes on a break, or is removed; people join. */
async function chaos(admin) {
  const w = week();
  const r = rand();
  stats.chaos++;
  if (process.env.SIM_DEBUG)
    quiet.log('chaos', r.toFixed(2), JSON.stringify({ status: w.status, picker: w.picker_id }));
  if (r < 0.25 && w.picker_id && w.picker_id !== admin.id) {
    const res = await call(admin, 'DELETE', `/api/members/${w.picker_id}`);
    assert.equal(res.status, 200);
    h.members.delete(w.picker_id);
    stats.removed++;
  } else if (r < 0.5 && w.picker_id) {
    const p = asUser(users().find((u) => u.id === w.picker_id));
    const res = await prefs(p, { inRotation: chance(0.5), away: true });
    assert.equal(res.status, 200);
  } else if (r < 0.7) {
    const u = pickOne(users());
    await prefs(asUser(u), { inRotation: !u.active, away: false });
  } else if (r < 0.85) await onboard(join());
  else {
    const u = pickOne(users().filter((x) => x.away));
    if (u) await prefs(asUser(u), { inRotation: true, away: false });
  }
}

/** The club's rules, checked after every step. */
async function check(where) {
  const all = h.db.prepare('SELECT * FROM weeks ORDER BY id').all();
  const open = all.filter((w) => w.status !== 'done');
  assert.ok(open.length <= 1, `${where}: more than one round open`);
  if (open.length) assert.equal(open[0].id, all[all.length - 1].id, `${where}: the open round isn't the newest`);
  const w = week();
  const us = users();
  if (w && w.status === 'picking' && w.picker_id) {
    const p = us.find((u) => u.id === w.picker_id);
    assert.ok(p, `${where}: the picker no longer exists`);
    assert.ok(!p.away, `${where}: the picker is on a break`);
    if (!w.picker_locked) {
      const skipped = new Set(
        h.db
          .prepare('SELECT user_id FROM week_skips WHERE week_id = ?')
          .all(w.id)
          .map((r) => r.user_id),
      );
      const first = us.find((u) => u.active && !u.away && !skipped.has(u.id));
      assert.equal(
        w.picker_id,
        first && first.id,
        `${where}: the picker isn't the first one in line\n${JSON.stringify({ week: w, skipped: [...skipped], line: us.map((u) => ({ id: u.id, active: u.active, away: u.away, order: u.turn_order })) })}`,
      );
    }
    assert.equal(w.turn_user_id, w.picker_id, `${where}: the turn timer belongs to someone else`);
  }
  if (w && w.status === 'watching') {
    const m = h.db.prepare('SELECT * FROM movies WHERE id = ?').get(w.movie_id);
    assert.ok(m && m.file && m.prep_status === 'ready', `${where}: watching a movie that isn't ready`);
  }
  // no movie picked twice
  const dup = h.db
    .prepare('SELECT movie_id, COUNT(*) c FROM weeks WHERE movie_id IS NOT NULL GROUP BY movie_id HAVING c > 1')
    .all();
  assert.deepEqual(dup, [], `${where}: a movie was picked twice`);
  // only the newest two rounds keep their files (automatic cleanup)
  const keep = new Set(
    all
      .slice(-2)
      .map((x) => x.movie_id)
      .filter(Boolean),
  );
  const withFiles = h.db.prepare('SELECT id, title FROM movies WHERE file IS NOT NULL AND used = 1').all();
  for (const m of withFiles) assert.ok(keep.has(m.id), `${where}: "${m.title}" still has its file`);
  const onDisk = fs.readdirSync(media).filter((f) => f.endsWith('.mp4'));
  assert.ok(onDisk.length <= 3, `${where}: ${onDisk.length} movie files left in the media folder`);
  // every member's page works
  for (const u of us) {
    const r = await call(asUser(u), 'GET', '/api/state');
    assert.equal(r.status, 200, `${where}: /api/state for ${u.username}`);
  }
  assert.deepEqual(problems, [], `${where}: the server reported errors`);
}

async function attachAndWait(w) {
  const name = `movie-${w.id}-${Math.floor(rand() * 1e6)}.mp4`;
  fs.copyFileSync(sample, path.join(media, name));
  const admin = asUser(users().find((u) => u.is_admin));
  const r = await call(admin, 'PUT', `/api/movies/${w.movie_id}`, { file: name });
  assert.equal(r.status, 200, `attach: ${JSON.stringify(r.body)}`);
  for (let i = 0; i < 600 && week().status === 'awaiting'; i++) await new Promise((res) => setTimeout(res, 50));
  assert.equal(week().status, 'watching', 'the movie never became ready');
}

async function randomLife(admin) {
  // members come and go, take breaks, and step in and out of the rotation
  const plain = users().filter((u) => !u.is_admin);
  if (chance(0.15)) await onboard(join());
  if (chance(0.08) && plain.length > 4) {
    const gone = pickOne(plain);
    const r = await call(admin, 'DELETE', `/api/members/${gone.id}`);
    assert.equal(r.status, 200);
    h.members.delete(gone.id);
    stats.removed++;
  }
  for (const u of users()) {
    if (!chance(0.1)) continue;
    const away = chance(0.5);
    const until = away && chance(0.5) ? new Date(Date.now() + (1 + Math.floor(rand() * 20)) * 864e5) : null;
    const body = { inRotation: chance(0.85), away };
    if (until) body.awayUntil = until.toISOString().slice(0, 10);
    const r = await prefs(asUser(u), body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    if (away) stats.breaks++;
  }
  // some breaks with an end date run out
  if (chance(0.3))
    h.db.prepare('UPDATE users SET away_until = ? WHERE away = 1 AND away_until IS NOT NULL').run(hoursAgo(1));
}

async function cycle(n) {
  const admin = asUser(users().find((u) => u.is_admin));
  await randomLife(admin);
  await check(`round ${n} start`);

  // ── 1. the genre vote ──
  assert.equal(week().status, 'voting');
  for (const u of users())
    if (chance(0.7)) {
      await call(asUser(u), 'POST', '/api/week/vote', { genre: pickOne(GENRES).name });
      stats.votes++;
    }
  if (chance(0.3) && week().status === 'voting') await chaos(admin);
  if (chance(0.1) && week().status === 'voting') await call(admin, 'POST', '/api/week/close-voting');
  if (week().status === 'voting') {
    h.db.prepare('UPDATE weeks SET voting_since = ? WHERE id = ?').run(hoursAgo(49), week().id);
    await minute();
    stats.autoClosedVotes++;
  }
  assert.equal(week().status, 'picking');
  if (chance(0.1)) {
    await call(admin, 'POST', '/api/week/reopen-voting');
    assert.equal(week().status, 'voting');
    await call(admin, 'POST', '/api/week/close-voting');
  }
  await check(`round ${n} vote`);

  // ── 2. picking ──
  for (let step = 0; step < 40 && week().status === 'picking'; step++) {
    const w = week();
    if (!w.picker_id) {
      // everyone skipped or ran out of time: an admin steps in (or clears the skips)
      if (chance(0.5)) await call(admin, 'POST', '/api/week/reset-skips');
      else await pickMovie(admin, w, true);
      continue;
    }
    if (chance(0.15)) {
      await chaos(asUser(users().find((u) => u.is_admin)));
      await check(`round ${n} picking chaos ${step}`);
      continue;
    }
    const picker = asUser(users().find((u) => u.id === w.picker_id));
    const r = rand();
    if (r < 0.15) {
      assert.equal((await call(picker, 'POST', '/api/week/skip')).status, 200);
      stats.skips++;
    } else if (r < 0.3) {
      h.db.prepare('UPDATE weeks SET turn_since = ? WHERE id = ?').run(hoursAgo(25), w.id);
      await minute(); // reminder
      h.db.prepare('UPDATE weeks SET turn_since = ? WHERE id = ?').run(hoursAgo(49), w.id);
      await minute(); // time's up
      stats.timeouts++;
    } else if (r < 0.37) {
      const others = users().filter((u) => !u.away && u.id !== w.picker_id);
      if (others.length) {
        const res = await call(admin, 'POST', '/api/week/set-picker', { userId: pickOne(others).id });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        stats.setPicker++;
      }
    } else if (r < 0.42) {
      // someone else tries to pick out of turn
      const other = users().find((u) => u.id !== w.picker_id && !u.is_admin);
      if (other) {
        const res = await call(asUser(other), 'POST', '/api/week/pick', { ref: `tmdb:${[...catalogue.keys()][0]}` });
        assert.equal(res.status, 403);
        stats.rejected++;
      }
    } else await pickMovie(picker, w, false);
    await check(`round ${n} picking step ${step}`);
  }
  assert.equal(week().status, 'awaiting', 'nobody managed to pick in 40 steps');

  // sometimes the pick is changed before the file arrives
  if (chance(0.12)) {
    assert.equal((await call(admin, 'POST', '/api/week/unpick')).status, 200);
    stats.unpicks++;
    await check(`round ${n} unpick`);
    for (let step = 0; step < 10 && week().status === 'picking'; step++) {
      const w = week();
      const who = w.picker_id ? asUser(users().find((u) => u.id === w.picker_id)) : admin;
      await pickMovie(who, w, !w.picker_id);
    }
  }

  // chaos while waiting for the file
  if (chance(0.2)) {
    await chaos(admin);
    await check(`round ${n} awaiting chaos`);
  }
  // an admin attaches a file, then changes the pick while it's still being prepared
  if (chance(0.1)) {
    const name = `cancel-${week().id}.mp4`;
    fs.copyFileSync(sample, path.join(media, name));
    await call(admin, 'PUT', `/api/movies/${week().movie_id}`, { file: name });
    if (week().status === 'awaiting') {
      assert.equal((await call(admin, 'POST', '/api/week/unpick')).status, 200);
      stats.cancelledPreps++;
      fs.rmSync(path.join(media, name), { force: true }); // a file added by hand is the admin's to remove
      for (let step = 0; step < 10 && week().status === 'picking'; step++) {
        const w2 = week();
        const who = w2.picker_id ? asUser(users().find((u) => u.id === w2.picker_id)) : admin;
        await pickMovie(who, w2, !w2.picker_id);
      }
      await check(`round ${n} cancelled prep`);
    }
  }

  // ── 3. the file arrives and is prepared ──
  if (week().status === 'awaiting') await attachAndWait(week());
  await check(`round ${n} ready`);

  // ── 4. watching ──
  const w = week();
  for (const u of users()) {
    if (chance(0.5)) {
      await call(asUser(u), 'PUT', `/api/movies/${w.movie_id}/position`, { seconds: Math.floor(rand() * 7000) });
    }
    if (chance(0.6)) {
      const r = await call(asUser(u), 'PUT', `/api/movies/${w.movie_id}/review`, {
        rating: 1 + Math.floor(rand() * 5),
        body: chance(0.5) ? 'Great <b>fun</b> & "scary"' : '',
      });
      assert.equal(r.status, 200);
      stats.reviews++;
    }
    if (chance(0.2)) await call(asUser(u), 'POST', `/api/cast/${w.movie_id}`, { device: 'TV' });
  }
  if (chance(0.1)) {
    assert.equal((await call(admin, 'POST', `/api/movies/${w.movie_id}/prepare`)).status, 200);
    stats.prepAgain++;
    for (let i = 0; i < 600; i++) {
      const m = h.db.prepare('SELECT prep_status FROM movies WHERE id = ?').get(w.movie_id);
      if (m.prep_status === 'ready') break;
      await new Promise((res) => setTimeout(res, 50));
    }
  }
  // last round's movie should still be watchable, as long as it has its file
  const prev = (await call(admin, 'GET', '/api/state')).body.previous;
  if (prev) assert.ok(prev.movie && prev.movie.hasFile, 'last round is offered without its file');
  await randomLife(admin);
  await check(`round ${n} watching`);

  // ── 5. the round ends ──
  if (chance(0.15)) {
    assert.equal((await call(admin, 'POST', '/api/week/finish')).status, 200);
    stats.earlyFinish++;
  } else {
    // the round lasts 14 days from when the movie was ready to watch
    h.db
      .prepare('UPDATE weeks SET picked_at = ?, ready_at = ? WHERE id = ?')
      .run(hoursAgo(14 * 24 + 2), hoursAgo(14 * 24 + 1), w.id);
    await minute();
  }
  assert.equal(h.db.prepare('SELECT status FROM weeks WHERE id = ?').get(w.id).status, 'done');
  stats.rounds++;
  await check(`round ${n} end`);
}

/** The picker (or an admin stepping in) searches and picks a movie in the round's genre the club hasn't seen. */
async function pickMovie(who, w, admin) {
  const r = await call(who, 'GET', `/api/movies/search?q=${encodeURIComponent('movie')}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const options = r.body.results.filter((m) => m.state !== 'watched');
  assert.ok(options.length, `nothing left to pick in ${w.genre}`);
  const choice = pickOne(options);
  const res = await call(who, 'POST', '/api/week/pick', { ref: choice.ref });
  assert.equal(res.status, 200, `pick ${choice.ref}: ${JSON.stringify(res.body)}`);
  stats.picks++;
  if (admin) stats.adminPicks++;
  // the same movie can't be picked again
  const again = await call(who, 'GET', '/api/movies/search?q=movie');
  if (again.status === 200)
    assert.equal(
      again.body.results.find((m) => m.ref === choice.ref) &&
        again.body.results.find((m) => m.ref === choice.ref).state,
      undefined,
    );
}

/** Every email, checked as it's sent: club emails only to members who want them and aren't on a break. */
function watchEmails() {
  const push = h.sent.push.bind(h.sent);
  h.sent.push = (m) => {
    stats.emails++;
    const u = h.db.prepare('SELECT * FROM users WHERE contact_email = ?').get(m.to);
    const adminMail = /was picked|Radarr|test email/.test(m.subject);
    if (!u) problems.push(`email to someone who isn't a member: ${m.to} (${m.subject})`);
    else if (adminMail && !u.is_admin) problems.push(`admin email to a member: ${m.to} (${m.subject})`);
    else if (!adminMail && !u.notify_email)
      problems.push(`email to someone with reminders off: ${m.to} (${m.subject})`);
    else if (!adminMail && u.away) problems.push(`email to someone on a break: ${m.to} (${m.subject})`);
    return push(m);
  };
}

test.before(async () => {
  await new Promise((r) => tmdb.listen(0, '127.0.0.1', r));
  process.env.TMDB_BASE_URL = `http://127.0.0.1:${tmdb.address().port}`;
  h = require('./helpers/harness');
  h.members = new Map();
  media = process.env.MEDIA_DIR;
  sample = path.join(h.tmp, 'sample.mp4');
  execFileSync('ffmpeg', [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=d=1:s=320x180:r=24',
    '-f',
    'lavfi',
    '-i',
    'sine=d=1',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-ac',
    '2',
    '-shortest',
    sample,
  ]);
  console.log = () => {};
  console.warn = () => {};
});
test.after(() => {
  Object.assign(console, quiet);
  tmdb.close();
});

test(`${CYCLES} rounds of club life (seed ${SEED})`, { timeout: 30 * 60e3 }, async () => {
  const admin = join(true);
  await onboard(admin);
  for (let i = 0; i < 7; i++) await onboard(join());
  await call(admin, 'PUT', '/api/admin/settings', { movieInfo: { tmdbKey: 'k' } });
  const mail = await call(admin, 'PUT', '/api/admin/settings', {
    mail: { host: 'smtp.example.com', port: 587, user: 'club@example.com' },
    password: 'secret',
  });
  assert.equal(mail.body.emailReady, true);
  watchEmails();
  assert.equal((await call(admin, 'POST', '/api/week/start')).status, 200);
  for (let n = 1; n <= CYCLES; n++) await cycle(n);
  // the history lists every finished round, oldest picks first in line again, and nothing broke
  const hist = await call(admin, 'GET', '/api/history');
  assert.equal(hist.body.length, stats.rounds);
  quiet.log(`\n  ${CYCLES} rounds, seed ${SEED}: ${JSON.stringify(stats)}\n`);
});
