'use strict';
// The Members page for admins: edit, reorder and remove members.
const db = require('../db');
const { HttpError } = require('../web');

module.exports = function registerMembersRoutes(ctx) {
  const { adminOnly, app, auth, broadcastState, currentWeek, getUser, io, ok, reconcile } = ctx;

  app.patch('/api/members/:id', auth, adminOnly, (req, res) => {
    const u = getUser(req.params.id);
    if (!u) throw new HttpError(404, 'Member not found');
    const { active } = req.body || {};
    if (typeof active === 'boolean') {
      db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, u.id);
      if (!active)
        db.prepare('UPDATE weeks SET picker_locked = 0 WHERE picker_id = ? AND id = (SELECT MAX(id) FROM weeks)').run(
          u.id,
        );
    }
    ok(res);
  });

  // Removing a member for good. Their votes, reviews, skips, saved spots, sign-ins and TV links go with them (the database
  // cascades those); chat messages stay without a name, and rounds they picked keep the movie. If they still have access
  // in Authentik, signing in again makes them a brand-new member, so access should be taken away there too.
  app.delete('/api/members/:id', auth, adminOnly, (req, res) => {
    const u = getUser(req.params.id);
    if (!u) throw new HttpError(404, 'Member not found');
    if (u.id === req.user.id) throw new HttpError(400, "You can't remove yourself");
    const w = currentWeek();
    db.transaction(() => {
      if (w && w.picker_id === u.id && w.status === 'picking')
        db.prepare('UPDATE weeks SET picker_locked = 0, turn_user_id = NULL WHERE id = ?').run(w.id); // the turn moves on
      db.prepare('UPDATE weeks SET turn_user_id = NULL WHERE turn_user_id = ?').run(u.id);
      // explicit deletes: databases created before the foreign-key cascades existed don't have them
      for (const t of ['push_subs', 'cast_passes', 'genre_votes', 'week_skips', 'reviews', 'positions', 'sessions'])
        db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(u.id);
      db.prepare('UPDATE chat SET user_id = NULL WHERE user_id = ?').run(u.id);
      db.prepare('UPDATE weeks SET picker_id = NULL WHERE picker_id = ?').run(u.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
    })();
    for (const sock of io.sockets.sockets.values()) if (sock.user && sock.user.id === u.id) sock.disconnect(true);
    console.log(`${req.user.username} removed ${u.username} from the club.`);
    reconcile();
    broadcastState();
    ok(res);
  });

  app.post('/api/members/:id/move', auth, adminOnly, (req, res) => {
    const u = getUser(req.params.id);
    if (!u) throw new HttpError(404, 'Member not found');
    const dir = (req.body || {}).dir === 'up' ? -1 : 1;
    const ids = db
      .prepare('SELECT id FROM users ORDER BY turn_order, id')
      .all()
      .map((r) => r.id);
    const i = ids.indexOf(u.id),
      j = i + dir;
    if (j >= 0 && j < ids.length) {
      [ids[i], ids[j]] = [ids[j], ids[i]];
      const upd = db.prepare('UPDATE users SET turn_order = ? WHERE id = ?');
      db.transaction(() => ids.forEach((id, idx) => upd.run(idx + 1, id)))();
    }
    ok(res);
  });
};
