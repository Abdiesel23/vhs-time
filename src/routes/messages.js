'use strict';
// Phone notifications for each member's own devices, and messages admins send to everyone.
const db = require('../db');
const { CLUB_NAME, PUBLIC_URL } = require('../config');
const { HttpError, ah, rateLimit } = require('../web');
const { deviceOf } = require('../stream-meter');

module.exports = function registerMessagesRoutes(ctx) {
  const { adminOnly, app, auth, notifier, push } = ctx;

  app.get('/api/push', auth, (req, res) => res.json({ publicKey: push.publicKey(), devices: push.count(req.user.id) }));

  app.post('/api/push/subscribe', auth, rateLimit(30, 3600e3), (req, res) => {
    try {
      push.save(req.user.id, req.body && req.body.subscription, deviceOf(req.get('user-agent')));
    } catch (e) {
      throw new HttpError(e.status || 400, e.message);
    }
    res.json({ ok: true, devices: push.count(req.user.id) });
  });

  app.post('/api/push/unsubscribe', auth, (req, res) => {
    push.remove(req.user.id, req.body && req.body.endpoint);
    res.json({ ok: true, devices: push.count(req.user.id) });
  });

  app.post(
    '/api/push/test',
    auth,
    rateLimit(10, 3600e3),
    ah(async (req, res) => {
      const r = await push.send([req.user.id], {
        title: `${CLUB_NAME} notifications are on`,
        body: "This is a test. You'll be told when voting opens, when it's your turn, and when the movie is ready.",
        url: '/',
        tag: 'test',
        urgency: 'high',
        ttl: 600,
      });
      res.json({ ok: true, ...r });
    }),
  );

  // Each member gets their own email (nobody sees who else got it). Replies go to the admin who sent it, if they have an
  // email address in My settings. Who gets it: members with email reminders on (default), everyone with an email address,
  // or members picked by hand. Members on a break are left out unless picked by hand.
  const memberEmail = (u) => (u.contact_email || u.email || '').trim();

  function emailAudience(audience, ids) {
    const all = db
      .prepare('SELECT id, username, contact_email, email, notify_email, away FROM users ORDER BY turn_order, id')
      .all();
    const pick = new Set((ids || []).map(Number));
    return all.filter(
      (u) =>
        memberEmail(u) &&
        (audience === 'selected' ? pick.has(u.id) : audience === 'all' ? !u.away : u.notify_email && !u.away),
    );
  }

  app.get('/api/admin/email/audience', auth, adminOnly, (req, res) => {
    const list = (a) => emailAudience(a).map((u) => u.id);
    res.json({
      ready: notifier.emailReady(),
      reminders: list('reminders'),
      all: list('all'),
      members: db
        .prepare('SELECT id, username, contact_email, email, away FROM users ORDER BY turn_order, id')
        .all()
        .map((u) => ({ id: u.id, username: u.username, hasEmail: !!memberEmail(u), away: !!u.away })),
    });
  });

  // An admin's own notification to members (like Email members). Only members with notifications on get it.
  const pushPeople = () =>
    db
      .prepare(
        'SELECT u.id, u.username, u.away, u.away_until, (SELECT COUNT(*) FROM push_subs p WHERE p.user_id = u.id) devices FROM users u ORDER BY u.turn_order, u.id',
      )
      .all();

  app.get('/api/admin/push/audience', auth, adminOnly, (req, res) => {
    const rows = pushPeople();
    res.json({
      all: rows.filter((u) => u.devices && !u.away).map((u) => u.id),
      members: rows.map((u) => ({
        id: u.id,
        username: u.username,
        devices: u.devices,
        away: !!u.away,
        awayUntil: u.away ? u.away_until || null : null,
      })),
    });
  });

  app.post(
    '/api/admin/push',
    auth,
    adminOnly,
    rateLimit(10, 3600e3),
    ah(async (req, res) => {
      const b = req.body || {};
      const title = String(b.title || '')
        .replace(/\s+/g, ' ')
        .trim();
      const body = String(b.body || '').trim();
      if (!title || title.length > 80) throw new HttpError(400, 'Add a title (up to 80 characters)');
      if (!body || body.length > 300) throw new HttpError(400, 'Add a message (up to 300 characters)');
      if (!['all', 'selected'].includes(b.audience)) throw new HttpError(400, 'Choose who to send it to');
      const pick = new Set((Array.isArray(b.userIds) ? b.userIds : []).map(Number));
      const ids = pushPeople()
        .filter((u) => u.devices && !u.away && (b.audience === 'all' || pick.has(u.id))) // a break turns them off
        .map((u) => u.id);
      if (!ids.length)
        throw new HttpError(
          400,
          b.audience === 'selected'
            ? 'None of them have notifications turned on (or they are on a break)'
            : 'Nobody has notifications turned on yet',
        );
      const r = await push.send(ids, {
        title,
        body: `${body}\n- ${req.user.username}`,
        url: '/',
        tag: `note-${Date.now()}`,
        urgency: 'high',
      });
      console.log(
        `${req.user.username} sent a notification to ${ids.length} member(s): ${r.sent} delivered, ${r.failed} failed`,
      );
      res.json({ ok: true, members: ids.length, ...r });
    }),
  );

  app.post(
    '/api/admin/email',
    auth,
    adminOnly,
    rateLimit(10, 3600e3),
    ah(async (req, res) => {
      if (!notifier.emailReady()) throw new HttpError(400, 'Email is not set up yet (Settings > Email)');
      const { subject, body, audience, userIds } = req.body || {};
      const subj = String(subject || '')
          .trim()
          .slice(0, 150),
        text = String(body || '')
          .trim()
          .slice(0, 5000);
      if (!subj) throw new HttpError(400, 'Add a subject');
      if (!text) throw new HttpError(400, 'Write a message');
      if (!['reminders', 'all', 'selected'].includes(audience)) throw new HttpError(400, 'Choose who gets it');
      const to = emailAudience(audience, userIds);
      if (!to.length) throw new HttpError(400, 'Nobody to send it to: none of those members have an email address');
      const replyTo = memberEmail(req.user) || undefined;
      const full = `${text}\n\n- ${req.user.username}, ${CLUB_NAME}\n${PUBLIC_URL}`;
      const results = await Promise.allSettled(
        to.map((u) => notifier.sendEmail(memberEmail(u), { subject: `${CLUB_NAME}: ${subj}`, text: full, replyTo })),
      );
      const failed = results.map((r, i) => (r.status === 'rejected' ? to[i].username : null)).filter(Boolean);
      console.log(
        `${req.user.username} emailed ${to.length - failed.length} member(s): "${subj}"${failed.length ? ` (failed: ${failed.join(', ')})` : ''}`,
      );
      res.json({ sent: to.length - failed.length, failed });
    }),
  );
};
