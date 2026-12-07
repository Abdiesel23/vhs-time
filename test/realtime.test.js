// The live side (chat, group watch, reactions, who's online), driven by many simulated viewers at once through a
// small stand-in for Socket.IO's rooms and events. The real src/realtime.js runs unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const h = require('./helpers/harness'); // loads the database (and its stand-ins) first
const startRealtime = require(path.join(h.ROOT, 'src', 'realtime.js'));

// ── a stand-in for Socket.IO: rooms, events, middleware ──
class Server {
  constructor() {
    this.mw = [];
    this.handlers = {};
    this.sockets = { sockets: new Map(), adapter: { rooms: new Map() } };
    this.broadcasts = [];
  }
  use(fn) {
    this.mw.push(fn);
  }
  on(ev, fn) {
    this.handlers[ev] = fn;
  }
  emit(ev, data) {
    this.broadcasts.push([ev, data]);
  }
  to(room) {
    return { emit: (ev, data) => this.deliver(room, ev, data, null) };
  }
  deliver(room, ev, data, except) {
    for (const sid of this.sockets.adapter.rooms.get(room) || [])
      if (sid !== except) this.sockets.sockets.get(sid).inbox.push([ev, data]);
  }
  connect(cookie) {
    const sock = new Socket(this, cookie);
    let err = null;
    for (const fn of this.mw) fn(sock, (e) => (err = e));
    if (err) return null;
    this.sockets.sockets.set(sock.id, sock);
    this.handlers.connection(sock);
    return sock;
  }
}
let nextId = 0;
class Socket {
  constructor(io, cookie) {
    this.io = io;
    this.id = `s${++nextId}`;
    this.handshake = { headers: { cookie, 'user-agent': 'test' } };
    this.data = {};
    this.rooms = new Set([this.id]);
    this.handlers = {};
    this.inbox = [];
    this.connected = true;
  }
  on(ev, fn) {
    this.handlers[ev] = fn;
  }
  join(room) {
    this.rooms.add(room);
    const rooms = this.io.sockets.adapter.rooms;
    if (!rooms.has(room)) rooms.set(room, new Set());
    rooms.get(room).add(this.id);
  }
  leave(room) {
    this.rooms.delete(room);
    const set = this.io.sockets.adapter.rooms.get(room);
    if (set) {
      set.delete(this.id);
      if (!set.size) this.io.sockets.adapter.rooms.delete(room);
    }
  }
  emit(ev, data) {
    this.inbox.push([ev, data]);
  }
  to(room) {
    return { emit: (ev, data) => this.io.deliver(room, ev, data, this.id) };
  }
  disconnect() {
    if (!this.connected) return;
    this.connected = false;
    if (this.handlers.disconnect) this.handlers.disconnect();
    for (const r of [...this.rooms]) this.leave(r);
    this.io.sockets.sockets.delete(this.id);
  }
  /** What the browser would send; returns the server's answer, if it gives one. */
  send(ev, ...args) {
    let answer;
    const fn = this.handlers[ev];
    if (!fn) throw new Error(`no handler for ${ev}`);
    fn(...args, (r) => (answer = r));
    return answer;
  }
  got(ev) {
    return this.inbox.filter((x) => x[0] === ev).map((x) => x[1]);
  }
}

// ── the round being watched, and last round's ──
const db = h.db;
const ann = h.addUser('Ann', { admin: true });
const viewers = [ann, ...Array.from({ length: 29 }, (_, i) => h.addUser(`V${i + 1}`))];
const prevMovie = Number(
  db.prepare("INSERT INTO movies (tmdb_id, title, used) VALUES (1, 'Old', 1)").run().lastInsertRowid,
);
const prevWeek = Number(
  db.prepare("INSERT INTO weeks (status, movie_id) VALUES ('done', ?)").run(prevMovie).lastInsertRowid,
);
const curMovie = Number(
  db.prepare("INSERT INTO movies (tmdb_id, title, used) VALUES (2, 'New', 1)").run().lastInsertRowid,
);
const curWeek = Number(
  db.prepare("INSERT INTO weeks (status, movie_id) VALUES ('watching', ?)").run(curMovie).lastInsertRowid,
);

const io = new Server();
const parties = new Map();
const presence = new Map();
const partyNow = (wid) => {
  const p = parties.get(wid);
  return p ? { playing: p.playing, position: p.position + (p.playing ? (Date.now() - p.ts) / 1000 : 0) } : null;
};
const tokens = new Map(viewers.map((u) => [u.token, db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)]));
startRealtime({
  broadcastPresence: () => io.emit('presence', [...presence.keys()]),
  currentWeek: () => db.prepare('SELECT * FROM weeks ORDER BY id DESC LIMIT 1').get(),
  getWeek: (id) => db.prepare('SELECT * FROM weeks WHERE id = ?').get(id),
  io,
  now: () => new Date().toISOString(),
  parties,
  partyNow,
  presence,
  previousRound: () => ({ weekId: prevWeek, movie: { id: prevMovie } }),
  sessionToken: (cookie) => (String(cookie || '').match(/vhs_session=([^;]+)/) || [])[1],
  userFromToken: (t) => tokens.get(t),
});
const connect = (u) => io.connect(`vhs_session=${u.token}`);

test('a stranger with no sign-in is turned away', () => {
  assert.equal(io.connect('vhs_session=made-up'), null);
  assert.equal(io.connect(''), null);
});

test('joining: the current round, last round in its own room, and nothing else', () => {
  const s = connect(ann);
  const cur = s.send('party:join', {});
  assert.equal(cur.weekId, curWeek);
  const prev = s.send('party:join', { weekId: prevWeek });
  assert.equal(prev.weekId, prevWeek);
  assert.ok(s.rooms.has(`party:${prevWeek}`) && !s.rooms.has(`party:${curWeek}`), 'moved rooms, not both');
  for (const weekId of [9999, -1, 'abc', prevWeek - 1])
    assert.ok(
      s.send('party:join', { weekId }).error || s.send('party:join', { weekId }).weekId === curWeek,
      String(weekId),
    );
  s.disconnect();
});

test('solo viewers never move the group, and never see its controls', () => {
  const a = connect(viewers[1]),
    b = connect(viewers[2]),
    solo = connect(viewers[3]);
  a.send('party:join', {});
  b.send('party:join', {});
  solo.send('party:join', { solo: true });
  solo.send('party:control', { action: 'seek', time: 5000 });
  assert.ok(partyNow(curWeek).position < 100, 'the solo seek did nothing');
  a.send('party:control', { action: 'play', time: 60 });
  assert.equal(b.got('party:state').length, 1, 'the other group member heard it');
  assert.equal(solo.got('party:state').length, 0, 'the solo viewer did not');
  const members = a.send('party:mode', { sync: true }).members.map((m) => m.username);
  assert.deepEqual(members.sort(), ['V1', 'V2'], 'only the group is listed');
  for (const s of [a, b, solo]) s.disconnect();
});

test('when the last group viewer leaves, the room pauses where they were', async () => {
  const a = connect(viewers[4]);
  a.send('party:join', {});
  a.send('party:control', { action: 'play', time: 100 });
  await new Promise((r) => setTimeout(r, 120));
  a.disconnect();
  const p = partyNow(curWeek);
  assert.equal(p.playing, false);
  assert.ok(p.position >= 100 && p.position < 101, `paused at ${p.position}`);
  const late = connect(viewers[5]);
  const st = late.send('party:join', {}).state;
  assert.equal(st.playing, false, 'a late joiner finds it paused, not running on alone');
  late.disconnect();
});

test('bad playback commands are ignored', () => {
  const a = connect(viewers[6]);
  a.send('party:join', {});
  a.send('party:control', { action: 'pause', time: 50 });
  for (const msg of [
    null,
    {},
    { action: 'play', time: -1 },
    { action: 'play', time: 'NaN' },
    { action: 'play', time: Infinity },
    { action: 'explode', time: 10 },
    { action: 'seek' },
  ])
    a.send('party:control', msg);
  assert.deepEqual(partyNow(curWeek), { playing: false, position: 50 });
  a.disconnect();
});

test('chat: trimmed, length-capped, rate-limited, and only to the room', () => {
  const a = connect(viewers[7]),
    b = connect(viewers[8]),
    outside = connect(viewers[9]);
  a.send('party:join', {});
  b.send('party:join', { solo: true }); // solo viewers still chat
  a.send('chat:send', '   ');
  a.send('chat:send', 'x'.repeat(2000));
  a.send('chat:send', '<script>alert(1)</script>');
  const msgs = b.got('chat:message');
  assert.equal(msgs.length, 2, 'the blank one was dropped');
  assert.equal(msgs[0].body.length, 500);
  assert.equal(msgs[1].body, '<script>alert(1)</script>', 'stored as text; the page shows it as text');
  assert.equal(outside.got('chat:message').length, 0);
  for (let i = 0; i < 100; i++) a.send('chat:send', `spam ${i}`);
  assert.ok(b.got('chat:message').length <= 40, `flood capped (${b.got('chat:message').length})`);
  for (const s of [a, b, outside]) s.disconnect();
});

test('reactions: only the club emoji, and a solo reaction stays with its viewer', () => {
  const a = connect(viewers[10]),
    b = connect(viewers[11]),
    solo = connect(viewers[12]);
  for (const s of [a, b]) s.send('party:join', {});
  solo.send('party:join', { solo: true });
  a.send('party:reaction', '🔥');
  a.send('party:reaction', '<img src=x>');
  solo.send('party:reaction', '😂');
  assert.deepEqual(
    b.got('party:reaction').map((r) => r.emoji),
    ['🔥'],
  );
  assert.deepEqual(
    solo.got('party:reaction').map((r) => r.emoji),
    ['😂'],
  );
  for (const s of [a, b, solo]) s.disconnect();
});

test('thirty viewers doing random things for a while: the rules hold the whole time', () => {
  let seed = 42;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const live = [];
  for (let step = 0; step < 5000; step++) {
    const r = rand();
    if (r < 0.1 || !live.length) {
      const s = connect(viewers[Math.floor(rand() * viewers.length)]);
      live.push(s);
    } else {
      const s = live[Math.floor(rand() * live.length)];
      if (r < 0.15) {
        s.disconnect();
        live.splice(live.indexOf(s), 1);
      } else if (r < 0.3)
        s.send('party:join', rand() < 0.2 ? { weekId: prevWeek, solo: rand() < 0.5 } : { solo: rand() < 0.4 });
      else if (r < 0.4) s.send('party:mode', { sync: rand() < 0.6 });
      else if (r < 0.65)
        s.send('party:control', { action: ['play', 'pause', 'seek'][Math.floor(rand() * 3)], time: rand() * 7000 });
      else if (r < 0.8) s.send('chat:send', `hi ${step}`);
      else if (r < 0.9) s.send('party:reaction', '👏');
      else if (r < 0.95) s.send('party:leave');
      else s.send('party:get');
    }
    // rules
    for (const wid of [curWeek, prevWeek]) {
      const p = partyNow(wid);
      if (p) assert.ok(Number.isFinite(p.position) && p.position >= 0, `step ${step}: position ${p.position}`);
      const sync = io.sockets.adapter.rooms.get(`sync:${wid}`) || new Set();
      const room = io.sockets.adapter.rooms.get(`party:${wid}`) || new Set();
      for (const sid of sync) assert.ok(room.has(sid), `step ${step}: in the group without being in the room`);
      if (!sync.size && p)
        assert.equal(p.playing, false, `step ${step}: room ${wid} plays on with nobody in the group`);
    }
    for (const s of live) {
      const inRooms = [...s.rooms].filter((x) => x.startsWith('party:'));
      assert.ok(inRooms.length <= 1, `step ${step}: one viewer in two rooms`);
    }
    const online = new Set(live.map((s) => s.handshake.headers.cookie));
    assert.equal(
      presence.size,
      new Set([...online].map((c) => tokens.get(c.split('=')[1]).id)).size,
      `step ${step}: who's online`,
    );
  }
  for (const s of live) s.disconnect();
  assert.equal(presence.size, 0, 'everyone left');
  assert.equal(io.sockets.adapter.rooms.size, 0, 'no rooms left over');
});

test('chat keeps the right round', () => {
  const rows = db.prepare('SELECT week_id, COUNT(*) c FROM chat GROUP BY week_id').all();
  for (const r of rows) assert.ok([curWeek, prevWeek].includes(r.week_id));
});
