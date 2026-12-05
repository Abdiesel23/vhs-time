'use strict';
// Maps an identity-provider login (OIDC claims) to a club member row, creating it on first sign-in.
// Authentik owns who exists, passwords and who is an admin; the app only keeps rotation order, votes, etc.

const clean = (s) =>
  String(s == null ? '' : s)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 32);

function groupsOf(claims) {
  const g = claims && claims.groups;
  if (!Array.isArray(g)) return [];
  return g.map((x) => (typeof x === 'string' ? x : x && (x.name || x.slug)) || '').filter(Boolean);
}

function createMembers(db, { adminGroup = '' } = {}) {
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

  /** Find or create the member for these claims. Admin status follows the identity provider group every time. */
  function signIn(claims) {
    const sub = String((claims && claims.sub) || '');
    if (!sub) throw new Error('No subject in identity claims');
    const base = baseName(claims);
    const email = String(claims.email || '').slice(0, 254);
    const admin = adminGroup ? groupsOf(claims).includes(adminGroup) : false;

    let u = db.prepare('SELECT * FROM users WHERE oidc_sub = ?').get(sub);
    let created = false;
    if (!u) {
      // An account made before Authentik was added: link it by username so votes and reviews carry over.
      const old = db.prepare('SELECT * FROM users WHERE username = ? AND oidc_sub IS NULL').get(base);
      if (old) {
        db.prepare('UPDATE users SET oidc_sub = ? WHERE id = ?').run(sub, old.id);
        u = { ...old, oidc_sub: sub };
      }
    }
    if (!u) {
      const info = db
        .prepare(
          "INSERT INTO users(username, password_hash, is_admin, turn_order, oidc_sub, email, contact_email, active, onboarded) VALUES (?, '!', ?, (SELECT COALESCE(MAX(turn_order),0)+1 FROM users), ?, ?, ?, 0, 0)",
        )
        .run(uniqueName(base), admin ? 1 : 0, sub, email, email); // not in the rotation until they answer the welcome questions
      created = true;
      u = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    } else {
      const name = u.username.toLowerCase() === base.toLowerCase() ? u.username : uniqueName(base, u.id);
      db.prepare('UPDATE users SET is_admin = ?, email = ?, username = ? WHERE id = ?').run(
        admin ? 1 : 0,
        email,
        name,
        u.id,
      );
      u = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);
    }
    return { user: u, created };
  }

  return { signIn, groupsOf };
}

module.exports = { createMembers, groupsOf, clean };
