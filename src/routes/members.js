'use strict';
// The Members page for admins: edit, reorder and remove members.
const db = require('../db');
const { HttpError } = require('../web');

module.exports = function registerMembersRoutes(ctx) {
  const { adminOnly, app, auth, currentWeek, getUser, ok, removeMember, unlockIfPicker } = ctx;

  app.patch('/api/members/:id', auth, adminOnly, (req, res) => {
    const u = getUser(req.params.id);
    if (!u) throw new HttpError(404, 'Member not found');
    const { active } = req.body || {};
    if (typeof active === 'boolean') {
      db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, u.id);
      if (!active) unlockIfPicker(u.id);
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
    removeMember(u);
    console.log(`${req.user.username} removed ${u.username} from the club.`);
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
      const w = currentWeek();
      db.transaction(() => {
        ids.forEach((id, idx) => upd.run(idx + 1, id));
        // Someone is picking right now: they keep their turn, and the new order starts with the next round. Their turn
        // still ends as usual when they pick, skip, run out of time, go on a break, leave the rotation or are removed.
        if (w && w.status === 'picking' && w.picker_id && !w.picker_locked)
          db.prepare('UPDATE weeks SET picker_locked = 1 WHERE id = ?').run(w.id);
      })();
    }
    ok(res);
  });
};
