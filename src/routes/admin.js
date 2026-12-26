'use strict';
// Admin settings, the status card and saving a backup on the server.
const db = require('../db');
const { lockedSecretsAdvice } = require('../settings');
const fs = require('fs');
const { EMAIL_RE, cleanMailPassword } = require('../notify');
const {
  APP_VERSION,
  AUTO_CLEANUP,
  CLUB_NAME,
  CLUB_TZ,
  DATA_DIR,
  KEEP_ROUNDS,
  LIBRARY_DIR,
  MEDIA_DIR,
  REAL_IP_HEADER,
  STARTED,
  TRUST_PROXY,
  WATCH_HOUR,
} = require('../config');
const { HttpError, ah, clientIp, cloudflareIp, privateIp, rateLimit } = require('../web');

module.exports = function registerAdminRoutes(ctx) {
  const {
    NOTIFY_EVENTS,
    activeCasts,
    adminOnly,
    app,
    auth,
    backups,
    checkRadarrHealth,
    cleanupStatus,
    discord,
    getMovie,
    libraryMounted,
    movieInfo,
    notifier,
    notifyEventsView,
    push,
    radarr,
    radarrProblems,
    settings,
    subtitles,
    toolCheck,
    transcoder,
    storage,
    videoAddress,
    videoLimits,
  } = ctx;

  function settingsView() {
    const m = notifier.mailConfig();
    return {
      mail: {
        host: m.host,
        port: m.port,
        secure: !!m.secure,
        user: m.user,
        from: m.from,
        fromName: m.fromName,
        hasPassword: notifier.hasPassword(),
        fromEnv: notifier.usingEnv,
        problems: notifier.envProblems(), // SMTP settings in .env that can't be understood: email is off until fixed
      },
      timing: notifier.timing(),
      emailReady: notifier.emailReady(),
      discord: discord.view(),
      video: (({ maxMbps, maxHeight, ladder }) => ({ maxMbps, maxHeight, ladder }))(videoLimits()),
      videoAddress: { url: videoAddress.url(), fromEnv: videoAddress.fromEnv, envProblem: videoAddress.envProblem },
      storage: storage.view(),
      radarr: { ...radarr.view(), library: { path: LIBRARY_DIR, mounted: libraryMounted() }, problems: radarrProblems },
      subtitles: subtitles.view(),
      movieInfo: movieInfo.view(),
      notifyEvents: notifyEventsView(),
      pushOn: push.on(), // false: the notification key can't be read or made (the log says why)
      backups: backups.view(),
    };
  }

  app.get('/api/admin/settings', auth, adminOnly, (req, res) => res.json(settingsView()));

  // Settings > Video storage > Check: puts a small file in the bucket and reads it back (the browser then opens the
  // signed link, to check the bucket lets the club's pages in). Uses what's typed in, before it's saved.
  app.post(
    '/api/admin/storage/test',
    auth,
    adminOnly,
    rateLimit(20, 10 * 60_000),
    ah(async (req, res) => {
      try {
        res.json(await storage.test(req.body || {}));
      } catch (e) {
        throw new HttpError(400, e.message);
      }
    }),
  );
  // ... > Upload now: tries failed uploads again straight away (they're retried on their own every 10 minutes)
  app.post('/api/admin/storage/sync', auth, adminOnly, rateLimit(20, 10 * 60_000), (req, res) => {
    storage.sync({ force: true }).catch(() => {});
    res.json({ ok: true });
  });

  // Settings' Save sends every card at once. They're saved in one go (a database transaction): if any card has a value
  // that's refused, nothing at all is saved, and the error names that one; otherwise an earlier card would be saved and
  // a later one not, with "save failed" shown for both.
  app.put('/api/admin/settings', auth, adminOnly, (req, res) => {
    let radarrChanged = false;
    db.transaction(() => saveSettings(req.body || {}, () => (radarrChanged = true)))();
    if (radarrChanged) checkRadarrHealth().catch(() => {}); // re-check right away with the new settings, once saved
    res.json(settingsView());
  });

  function saveSettings(body, onRadarr) {
    const req = { body };
    const { mail, timing, password } = body;
    if (req.body && req.body.discord) {
      try {
        discord.save(req.body.discord);
      } catch (e) {
        throw new HttpError(400, e.message);
      }
    }
    if (req.body && req.body.notifyEvents && typeof req.body.notifyEvents === 'object') {
      const prev = settings.get('notifyEvents', {}) || {};
      const next = {};
      for (const k of Object.keys(NOTIFY_EVENTS)) {
        const v = req.body.notifyEvents[k] || {};
        next[k] = {
          email: typeof v.email === 'boolean' ? v.email : !(prev[k] && prev[k].email === false),
          push: typeof v.push === 'boolean' ? v.push : !(prev[k] && prev[k].push === false),
        };
      }
      settings.set('notifyEvents', next);
    }
    if (req.body && req.body.subtitles && typeof req.body.subtitles === 'object') subtitles.save(req.body.subtitles);
    if (req.body && req.body.movieInfo && typeof req.body.movieInfo === 'object') movieInfo.save(req.body.movieInfo);
    if (req.body && req.body.radarr) {
      try {
        radarr.save(req.body.radarr);
      } catch (e) {
        throw new HttpError(400, e.message);
      }
      onRadarr();
    }
    if ((mail || password || (req.body && req.body.clearPassword)) && notifier.usingEnv) {
      if (mail || password)
        throw new HttpError(
          400,
          "Email is set in the .env file (SMTP_HOST and the rest), so it can't be changed here. Edit .env and recreate the container.",
        );
    } else if (mail) {
      const host = String(mail.host || '').trim();
      const port = Number(mail.port);
      const user = String(mail.user || '').trim();
      const from = String(mail.from || '').trim();
      if (!host || !/^[A-Za-z0-9.-]+$/.test(host))
        throw new HttpError(400, 'Enter the SMTP server address, e.g. smtp.gmail.com');
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new HttpError(400, 'Port must be a number between 1 and 65535');
      if (from && !EMAIL_RE.test(from)) throw new HttpError(400, 'The "from" address does not look right');
      settings.set('mail', {
        host,
        port,
        secure: mail.secure === true,
        user,
        from,
        fromName: String(mail.fromName || '')
          .trim()
          .slice(0, 60),
      });
    }
    // Google shows app passwords in groups ("abcd efgh ijkl mnop"): those lose their spaces. Any other password is
    // saved exactly as typed, spaces and all.
    if (!notifier.usingEnv && typeof password === 'string' && password.length)
      settings.setSecret('mail.pass', cleanMailPassword(password));
    if (!notifier.usingEnv && req.body && req.body.clearPassword === true) settings.setSecret('mail.pass', '');
    if (req.body && typeof req.body.videoUrl === 'string' && !videoAddress.fromEnv) {
      try {
        videoAddress.save(req.body.videoUrl);
      } catch (e) {
        throw new HttpError(400, e.message);
      }
    }
    if (req.body && req.body.storage && typeof req.body.storage === 'object') {
      try {
        storage.save(req.body.storage);
      } catch (e) {
        throw new HttpError(400, e.message);
      }
    }
    if (req.body && req.body.video) {
      const maxMbps = Number(req.body.video.maxMbps),
        maxHeight = Number(req.body.video.maxHeight);
      if (!Number.isFinite(maxMbps) || maxMbps < 0 || maxMbps > 100 || (maxMbps > 0 && maxMbps < 1))
        throw new HttpError(400, 'The bitrate limit must be between 1 and 100 Mbps (or 0 for no limit)');
      if (![0, 480, 720, 1080, 1440, 2160].includes(maxHeight))
        throw new HttpError(400, 'Pick a maximum size from the list');
      const prev = settings.get('video', {}) || {};
      settings.set('video', {
        maxMbps: Math.round(maxMbps * 10) / 10,
        maxHeight,
        ladder: typeof req.body.video.ladder === 'boolean' ? req.body.video.ladder : prev.ladder !== false,
      });
    }
    if (timing) {
      const pickHours = Number(timing.pickHours);
      const remind = Number(timing.remindHoursBefore);
      const voteHours = timing.voteHours === undefined ? notifier.timing().voteHours : Number(timing.voteHours);
      if (!Number.isInteger(voteHours) || voteHours < 0 || voteHours > 24 * 14)
        throw new HttpError(400, 'Time to vote must be 0 (no limit) to 336 hours');
      if (!Number.isInteger(pickHours) || pickHours < 0 || pickHours > 24 * 30)
        throw new HttpError(400, 'Time to pick must be 0 (no limit) to 720 hours');
      if (!Number.isInteger(remind) || remind < 0 || (pickHours > 0 && remind >= pickHours))
        throw new HttpError(400, 'The reminder must come before the deadline (or be 0 for none)');
      const endEarly = typeof timing.endEarly === 'boolean' ? timing.endEarly : notifier.timing().endEarly !== false;
      settings.set('timing', { voteHours, pickHours, remindHoursBefore: remind, endEarly });
    }
  }

  app.post(
    '/api/admin/settings/test-email',
    auth,
    adminOnly,
    rateLimit(10, 10 * 60_000),
    ah(async (req, res) => {
      const to = String((req.body || {}).to || req.user.contact_email || req.user.email || '').trim();
      try {
        await notifier.sendEmail(to, {
          subject: `${CLUB_NAME}: test email`,
          text: `This is a test from ${CLUB_NAME}. If you can read this, email reminders are working.`,
          kind: 'none',
        });
        res.json({ ok: true, to });
      } catch (e) {
        throw new HttpError(400, e.message);
      }
    }),
  );

  app.post(
    '/api/admin/settings/test-discord',
    auth,
    adminOnly,
    rateLimit(10, 10 * 60_000),
    ah(async (req, res) => {
      try {
        await discord.test();
        res.json({ ok: true });
      } catch (e) {
        throw new HttpError(400, e.message);
      }
    }),
  );

  app.post(
    '/api/admin/movieinfo/test',
    auth,
    adminOnly,
    rateLimit(60, 3600e3),
    ah(async (req, res) => {
      // a typed key that works is kept (so Test works before Save); one that's refused is thrown away, keeping the old one
      res.json(req.body && typeof req.body === 'object' ? await movieInfo.tryTyped(req.body) : await movieInfo.test());
    }),
  );

  function diskOf(dir) {
    try {
      const s = fs.statfsSync(dir);
      return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
    } catch {
      return null;
    }
  }

  app.get('/api/admin/status', auth, adminOnly, (req, res) => {
    const q = transcoder.status();
    const active = q.activeId ? getMovie(q.activeId) : null;
    res.json({
      disk: { media: diskOf(MEDIA_DIR), data: diskOf(DATA_DIR) },
      conversion: {
        active: active
          ? {
              id: active.id,
              title: active.title,
              progress: Math.round((active.prep_progress || 0) * 100),
              note: active.prep_note,
            }
          : null,
        queued: q.queued,
        hwaccel: transcoder.hwaccel,
        limits: videoLimits(),
        ffmpeg: toolCheck.ffmpeg,
        gpu: toolCheck.gpu,
        failed: db
          .prepare("SELECT id, title, prep_error FROM movies WHERE prep_status = 'failed'")
          .all()
          .map((m) => ({ id: m.id, title: m.title, error: m.prep_error })),
      },
      lockedSecrets: settings.lockedSecrets(), // saved passwords the key can't unlock (see settings.js)
      lockedSecretsAdvice,
      email: { ready: notifier.emailReady(), last: notifier.lastResult(), problems: notifier.envProblems() },
      discord: { ready: discord.ready(), last: discord.lastResult() },
      casts: activeCasts(),
      radarr: {
        on: radarr.enabled(),
        configured: radarr.configured(),
        last: radarr.view().last,
        library: libraryMounted(),
        problems: radarrProblems,
      },
      cleanup: { enabled: AUTO_CLEANUP, keepRounds: KEEP_ROUNDS, last: cleanupStatus.last },
      movieSearch: movieInfo.enabled(),
      movieInfo: (({ name, choice, fallback, health, provider }) => ({
        name,
        choice,
        fallback,
        health: provider ? health[provider] || null : null,
      }))(movieInfo.view()),
      watchNight: { timezone: CLUB_TZ, hour: WATCH_HOUR },
      visitor: (() => {
        // what kind of address the app sees for the admin, never the address itself
        const ip = clientIp(req);
        return {
          private: privateIp(ip),
          cloudflareAddr: cloudflareIp(ip),
          viaCloudflare: !!req.get('cf-ray'),
          trustProxy: TRUST_PROXY,
          realIpHeader: REAL_IP_HEADER === 'x-forwarded-for' ? '' : REAL_IP_HEADER, // that one is ignored (see web.js)
          ignoredHeader: REAL_IP_HEADER === 'x-forwarded-for',
          hasCfHeader: !!req.get('cf-connecting-ip'),
        };
      })(),
      uptimeSec: Math.round((Date.now() - STARTED) / 1000),
      version: APP_VERSION,
    });
  });

  // Settings > Backups: saves a copy into the backups folder on the server (see backup.js). Nothing is downloaded.
  app.post('/api/admin/backups', auth, adminOnly, rateLimit(10, 3600e3), (req, res) => {
    try {
      const { backup, removed, tooBig } = backups.make(req.user.username);
      console.log(
        `${req.user.username} saved a backup: ${backup.name} (${Math.round(backup.bytes / 1024)} KB)${removed.length ? `, removed ${removed.length} older` : ''}`,
      );
      res.json({ ok: true, backup, removed: removed.length, tooBig, list: backups.list(), view: backups.view() });
    } catch (e) {
      console.error(`Backup failed: ${e.message}${e.cause ? ` (${e.cause.code || e.cause.message})` : ''}`);
      res.status(e.status === 409 ? 409 : 500).json({ error: e.message, list: backups.list() });
    }
  });

  // Settings > Backups > Schedule: a cron line, or empty to turn it off
  app.post('/api/admin/backups/schedule', auth, adminOnly, rateLimit(60, 3600e3), (req, res) => {
    const line = req.body && typeof req.body.schedule === 'string' ? req.body.schedule.slice(0, 200) : '';
    try {
      const view = backups.setSchedule(line);
      console.log(
        `${req.user.username} ${view.schedule ? `set the backup schedule to "${view.schedule}"` : 'turned off scheduled backups'}`,
      );
      res.json(view);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
};
