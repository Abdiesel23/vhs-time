'use strict';
// Live connections (Socket.IO): chat, group-watch sync, reactions and who's online.
// Playback commands only come from, and go to, people watching with the group; people watching solo can still chat.
const db = require('./db');
const { REACTIONS } = require('./config');

module.exports = function startRealtime(ctx) {
  const {
    broadcastPresence,
    currentWeek,
    io,
    now,
    parties,
    partyNow,
    presence,
    previousRound,
    sessionToken,
    userFromToken,
  } = ctx;

  io.use((socket, next) => {
    const token = sessionToken(socket.handshake.headers.cookie);
    const u = userFromToken(token);
    if (!u) return next(new Error('unauthorized'));
    socket.user = u;
    socket.data.token = token;
    next();
  });
  // A live connection ends when its sign-in does (signed out, session expired, or removed), not only when the tab closes.
  setInterval(() => {
    for (const s of io.sockets.sockets.values()) if (!userFromToken(s.data.token)) s.disconnect(true);
  }, 60_000).unref();

  function makeLimiter(max, windowMs) {
    let count = 0,
      reset = Date.now() + windowMs;
    return () => {
      const t = Date.now();
      if (t > reset) {
        count = 0;
        reset = t + windowMs;
      }
      return ++count <= max;
    };
  }

  /**
   * Two rooms per round: "party:<id>" is everyone on the watch page (chat, who's here) and "sync:<id>" is only the people
   * watching with the group. Playback commands come only from, and go only to, the sync room, so someone watching solo
   * can never move anyone else's player, but can still chat. Only people in the group are listed as watching.
   */
  function partyMembers(room) {
    const ids = io.sockets.adapter.rooms.get(room) || new Set();
    const syncRoom = room.replace(/^party:/, 'sync:');
    const seen = new Map();
    for (const sid of ids) {
      const s = io.sockets.sockets.get(sid);
      if (!s) continue;
      if (!s.rooms.has(syncRoom)) continue; // people watching solo aren't listed to anyone
      seen.set(s.user.id, { id: s.user.id, username: s.user.username, solo: false });
    }
    return [...seen.values()];
  }
  const syncCount = (weekId) => (io.sockets.adapter.rooms.get('sync:' + weekId) || new Set()).size;

  io.on('connection', (socket) => {
    const u = socket.user;
    if (!presence.has(u.id)) presence.set(u.id, new Set());
    presence.get(u.id).add(socket.id);
    broadcastPresence();

    let room = null; // party:<weekId> while on the watch page
    let syncing = false; // also in sync:<weekId> (watching with the group)
    const limiter = makeLimiter(40, 10_000);
    const weekIdOf = () => Number(room.split(':')[1]);

    /** Freeze the group's clock when the last person watching together leaves, so it resumes where they stopped. */
    function freezeIfEmpty(wid) {
      if (syncCount(wid)) return;
      const p = parties.get(wid),
        cur = partyNow(wid);
      if (p && cur) {
        p.playing = false;
        p.position = cur.position;
        p.ts = Date.now();
      }
    }

    function setSync(on) {
      if (!room || on === syncing) return;
      const wid = weekIdOf();
      syncing = on;
      socket.data.syncing = on;
      if (on) socket.join('sync:' + wid);
      else {
        socket.leave('sync:' + wid);
        freezeIfEmpty(wid);
      }
    }

    function leaveRoom() {
      if (!room) return;
      const r = room,
        wid = weekIdOf();
      setSync(false);
      room = null;
      socket.data.room = null;
      socket.leave(r);
      freezeIfEmpty(wid);
      io.to(r).emit('party:members', partyMembers(r));
    }

    // party:join([{ solo }], ack): enter the watch page's room, with the group (default) or solo
    socket.on('party:join', (opts, ack) => {
      if (typeof opts === 'function') {
        ack = opts;
        opts = {};
      }
      const reply = typeof ack === 'function' ? ack : () => {};
      let w = currentWeek();
      const want = opts && Number(opts.weekId);
      if (want && (!w || want !== w.id)) {
        // last round's movie: its own room, so its group, playback and chat never mix with this round's
        const prev = previousRound();
        if (!prev || prev.weekId !== want) return reply({ error: 'That movie is no longer available to watch' });
        w = db.prepare('SELECT * FROM weeks WHERE id = ?').get(want);
      } else if (!w || w.status !== 'watching' || !w.movie_id) return reply({ error: 'Nothing to watch yet' });
      leaveRoom();
      room = 'party:' + w.id;
      socket.data.room = room;
      socket.join(room);
      if (!parties.has(w.id)) parties.set(w.id, { playing: false, position: 0, ts: Date.now() });
      setSync(!(opts && opts.solo));
      const chat = db
        .prepare(
          `SELECT c.id, c.kind, c.body, c.created_at, u.username FROM chat c LEFT JOIN users u ON u.id = c.user_id
       WHERE c.week_id = ? ORDER BY c.id DESC LIMIT 100`,
        )
        .all(w.id)
        .reverse();
      const members = partyMembers(room);
      socket.to(room).emit('party:members', members);
      reply({ weekId: w.id, state: partyNow(w.id), chat, members });
    });

    // switch between group and solo without leaving the page (chat stays connected)
    socket.on('party:mode', (opts, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!room) return reply({ error: 'Not in the room' });
      setSync(!!(opts && opts.sync));
      const members = partyMembers(room);
      socket.to(room).emit('party:members', members);
      reply({ state: partyNow(weekIdOf()), members });
    });

    socket.on('party:get', (ack) => {
      if (room && typeof ack === 'function') ack(partyNow(weekIdOf()));
    });

    socket.on('party:leave', leaveRoom);

    socket.on('party:control', (msg) => {
      if (!room || !syncing || !limiter() || !msg) return; // solo viewers never control the group
      const wid = weekIdOf();
      const p = parties.get(wid);
      const t = Number(msg.time);
      if (!p || !Number.isFinite(t) || t < 0) return;
      if (msg.action === 'play') p.playing = true;
      else if (msg.action === 'pause') p.playing = false;
      else if (msg.action !== 'seek') return;
      p.position = t;
      p.ts = Date.now();
      socket.to('sync:' + wid).emit('party:state', { ...partyNow(wid), by: u.username, action: msg.action });
    });

    socket.on('chat:send', (body) => {
      if (!room || !limiter()) return;
      const text = String(body || '')
        .trim()
        .slice(0, 500);
      if (!text) return;
      const info = db
        .prepare("INSERT INTO chat(week_id, user_id, kind, body) VALUES (?,?,'msg',?)")
        .run(weekIdOf(), u.id, text);
      io.to(room).emit('chat:message', {
        id: info.lastInsertRowid,
        kind: 'msg',
        body: text,
        username: u.username,
        created_at: now(),
      });
    });

    socket.on('party:reaction', (emoji) => {
      if (!room || !limiter() || !REACTIONS.includes(emoji)) return;
      // reactions belong to a moment in the movie: the group sees each other's; a solo viewer only sees their own
      if (syncing) io.to('sync:' + weekIdOf()).emit('party:reaction', { emoji, username: u.username });
      else socket.emit('party:reaction', { emoji, username: u.username });
    });

    socket.on('disconnect', () => {
      leaveRoom();
      const set = presence.get(u.id);
      if (set) {
        set.delete(socket.id);
        if (!set.size) presence.delete(u.id);
      }
      broadcastPresence();
    });
  });

  // periodic drift correction for everyone who is watching together
  setInterval(() => {
    for (const [weekId, p] of parties) {
      if (p.playing) io.to('sync:' + weekId).emit('party:sync', partyNow(weekId));
    }
  }, 5000).unref();
};
