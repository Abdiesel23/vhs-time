'use strict';
// The Members page for admins: edit, reorder and remove members.
const db = require('../db');
const { HttpError } = require('../web');

module.exports = function registerMembersRoutes(ctx) {
  const { adminOnly, app, auth, getUser, ok, removeMember } = ctx;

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
      db.transaction(() => ids.forEach((id, idx) => upd.run(idx + 1, id)))();
    }
    ok(res);
  });
};
