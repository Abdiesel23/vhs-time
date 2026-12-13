'use strict';
// Health check (for Docker) and the settings the sign-in page needs.
const db = require('../db');
const {
  AUTO_CLEANUP,
  CLUB_NAME,
  INTERVAL_DAYS,
  KEEP_ROUNDS,
  LEAVE_URL,
  OIDC_SIGNOUT_URL,
  OIDC_INSECURE,
  PROVIDER_NAME,
  REACTIONS,
} = require('../config');

module.exports = function registerPublicRoutes(ctx) {
  const { app, notifier } = ctx;

  // Health check for Docker (compose healthcheck / Dockerfile HEALTHCHECK): the app answers and its database works.
  app.get('/healthz', (req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.send('ok');
    } catch (e) {
      res.status(503).send('database error');
    }
  });

  app.get('/api/config', (req, res) =>
    res.json({
      clubName: CLUB_NAME,
      reactions: REACTIONS,
      intervalDays: INTERVAL_DAYS,
      authName: PROVIDER_NAME,
      leaveDeletesAccount: !!LEAVE_URL, // so the Leave button can say what happens
      voteHours: notifier.timing().voteHours,
      keepRounds: AUTO_CLEANUP ? KEEP_ROUNDS : 0,
      insecureSignIn: OIDC_INSECURE, // every page then warns that sign-in isn't encrypted
      signOutUrl: OIDC_SIGNOUT_URL, // the provider's sign-out page: Sign out goes there after signing out of the club
    }),
  );
};
