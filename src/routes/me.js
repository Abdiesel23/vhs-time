'use strict';
// Each member's own settings: pick rotation, breaks, reminders.
const db = require('../db');
const schedule = require('../schedule');
const { EMAIL_RE } = require('../notify');
const { CLUB_TZ } = require('../config');
const { HttpError } = require('../web');

module.exports = function registerMeRoutes(ctx) {
  const { app, auth, ok } = ctx;

  app.put('/api/me/prefs', auth, (req, res) => {
    const b = req.body || {};
    const inRotation = b.inRotation === true;
    const contactEmail = String(b.contactEmail || '').trim();
    const notifyEmail = b.notifyEmail === true;
    if (contactEmail && !EMAIL_RE.test(contactEmail))
      throw new HttpError(400, 'That email address does not look right');
    if (notifyEmail && !contactEmail) throw new HttpError(400, 'Enter an email address to get email reminders');
    // away mode (optional in the request, so older screens keep working)
    let away = !!req.user.away,
      awayUntil = req.user.away_until || null;
    if (b.away !== undefined) {
      away = b.away === true;
      awayUntil = null;
      if (away && b.awayUntil) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(b.awayUntil));
        if (!m) throw new HttpError(400, 'Pick a valid date to come back');
        const at = schedule.zonedInstant(+m[1], +m[2], +m[3], 0, 0, CLUB_TZ);
        if (at.getTime() <= Date.now()) throw new HttpError(400, 'The date to come back has to be in the future');
        if (at.getTime() > Date.now() + 366 * 86400e3)
          throw new HttpError(400, 'Pick a date within the next year, or choose "until I turn it off"');
        awayUntil = at.toISOString();
      }
    }
    db.prepare(
      'UPDATE users SET onboarded = 1, active = ?, notify_email = ?, contact_email = ?, away = ?, away_until = ? WHERE id = ?',
    ).run(inRotation ? 1 : 0, notifyEmail ? 1 : 0, contactEmail, away ? 1 : 0, away ? awayUntil : null, req.user.id);
    if (!inRotation || away)
      db.prepare('UPDATE weeks SET picker_locked = 0 WHERE picker_id = ? AND id = (SELECT MAX(id) FROM weeks)').run(
        req.user.id,
      );
    ok(res);
  });

  app.get('/api/me', auth, (req, res) =>
    res.json({ id: req.user.id, username: req.user.username, isAdmin: !!req.user.is_admin }),
  );
};
