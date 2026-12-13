'use strict';
// Maps an identity-provider login (OIDC claims) to a club member row, creating it on first sign-in.
// The provider owns accounts and passwords. Who is an admin comes from its group, or from ADMIN_EMAILS; with
// ALLOWED_EMAILS set, only those addresses (and the admins) may join. The app keeps rotation order, votes, etc.

// Characters that don't show, or that flip the direction of the text around them: kept out of names so nobody can look
// identical to another member ("Bo" with a hidden character). Control and format characters, variation selectors, and
// the blank "filler" letters some scripts have.
const HIDDEN = /[\p{Cc}\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\ufe00-\ufe0f\uffa0]/gu;
const clean = (s) =>
  String(s == null ? '' : s)
    .normalize('NFKC') // e.g. full-width letters become ordinary ones
    .replace(HIDDEN, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ') // any kind of space, or several, becomes one ordinary space
    .trim()
    .slice(0, 32)
    .trim();
// Text from outside on one line, for the log.
const oneLine = (s) => String(s).replace(/[\p{Cc}\p{Cf}]+/gu, ' ');

function groupsOf(claims) {
  const g = claims && claims.groups;
  if (!Array.isArray(g)) return [];
  return g.map((x) => (typeof x === 'string' ? x : x && (x.name || x.slug)) || '').filter(Boolean);
}

/** Thrown when someone may not join. The page only says the club is invite-only; the log gets the address. */
class NotAllowed extends Error {
  constructor(email, reason) {
    super('This club is invite-only.');
    this.status = 403;
    this.expose = true;
    this.email = email;
    this.reason = reason;
  }
}

/**
 * Logs refused sign-ins without letting them fill the log: each address at most once a day, and only the last
 * `keep` addresses are remembered (in memory, gone on restart).
 */
function createRefusalLog({ keep = 20, quietMs = 24 * 3600_000, log = console.warn, clock = Date.now } = {}) {
  const seen = new Map(); // address -> when it was last logged, oldest first
  return function refused(email, reason) {
    const key = oneLine(email || '(no email)')
      .toLowerCase()
      .slice(0, 254);
    const last = seen.get(key);
    if (last !== undefined && clock() - last < quietMs) return false;
    seen.delete(key);
    seen.set(key, clock());
    while (seen.size > keep) seen.delete(seen.keys().next().value);
    log(`Sign-in refused for ${key}: ${reason}. To let them in, add the address to ALLOWED_EMAILS.`);
    return true;
  };
}

function createMembers(
  db,
  { adminGroup = '', adminEmails = [], allowedEmails = [], providerName = 'your sign-in provider' } = {},
) {
  const baseName = (claims) =>
    clean(claims.preferred_username) ||
    clean(String(claims.email || '').split('@')[0]) ||
    clean(claims.name) ||
    'member';

  function uniqueName(base, exceptId = 0) {
    const taken = db.prepare('SELECT 1 FROM users WHERE username = ? AND id != ?'); // column is COLLATE NOCASE
    for (let n = 1; ; n++) {
      const cand = n === 1 ? base : `${base.slice(0, 29)} ${n}`;
      if (!taken.get(cand, exceptId)) return cand;
    }
  }
  // Saves with a free name. If someone else took that name in the same instant (two first sign-ins at once), the
  // database refuses it, and this tries again with the next free one.
  const isNameClash = (e) => /UNIQUE/i.test(String(e && e.message)) && /username/i.test(String(e && e.message));
  function withFreeName(base, exceptId, save) {
    for (let tries = 0; ; tries++) {
      try {
        return save(uniqueName(base, exceptId));
      } catch (e) {
        if (!isNameClash(e) || tries >= 4) throw e;
      }
    }
  }

  /** Find or create the member for these claims. Admin status follows the identity provider group every time. */
  function signIn(claims) {
    const sub = String((claims && claims.sub) || '');
    if (!sub) throw new Error('No subject in identity claims');
    const base = baseName(claims);
    const email = String(claims.email || '').slice(0, 254);
    // An email address only counts when the provider says it's verified: otherwise anyone could type in someone else's
    const verified = claims.email_verified === true || claims.email_verified === 'true';
    const listed = (list) => verified && list.includes(email.toLowerCase());
    const admin = (adminGroup && groupsOf(claims).includes(adminGroup)) || listed(adminEmails);
    if (allowedEmails.length && !admin && !listed(allowedEmails)) {
      throw new NotAllowed(
        email,
        email && !verified ? `${providerName} hasn't verified this address` : 'not on ALLOWED_EMAILS',
      );
    }

    // A member is only ever found by the provider's permanent id for them, never by name: a new id is a new member,
    // even if an older account has the same name (that one keeps its name; the newcomer gets "name 2").
    let u = db.prepare('SELECT * FROM users WHERE oidc_sub = ?').get(sub);
    let created = false;
    if (!u) {
      const info = withFreeName(base, 0, (name) =>
        db
          .prepare(
            "INSERT INTO users(username, password_hash, is_admin, turn_order, oidc_sub, email, contact_email, active, onboarded) VALUES (?, '!', ?, (SELECT COALESCE(MAX(turn_order),0)+1 FROM users), ?, ?, ?, 0, 0)",
          )
          .run(name, admin ? 1 : 0, sub, email, email),
      ); // not in the rotation until they answer the welcome questions
      created = true;
      u = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    } else {
      const keep = u.username.toLowerCase() === base.toLowerCase();
      const save = (name) =>
        db
          .prepare('UPDATE users SET is_admin = ?, email = ?, username = ? WHERE id = ?')
          .run(admin ? 1 : 0, email, name, u.id);
      if (keep) save(u.username);
      else withFreeName(base, u.id, save);
      u = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);
    }
    return { user: u, created };
  }

  return { signIn, groupsOf };
}

/**
 * Members from before sign-in went through the provider, who have never signed in through it since. They can't sign in
 * any more (a member is only matched by the provider's id), so the log lists them at start for an admin to remove.
 */
function unlinkedMembers(db) {
  return db
    .prepare("SELECT username FROM users WHERE oidc_sub IS NULL OR oidc_sub = '' ORDER BY turn_order")
    .all()
    .map((r) => r.username);
}

module.exports = { createMembers, createRefusalLog, groupsOf, clean, NotAllowed, unlinkedMembers };
