// Turning a sign-in into a member: an old account is never handed to someone by name, names can't hide invisible
// characters, two first sign-ins with the same name at once both work, and refused addresses log on one line.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { db, ROOT } = require('./helpers/harness');
const { createMembers, createRefusalLog, clean, unlinkedMembers } = require(path.join(ROOT, 'src', 'members.js'));

const members = createMembers(db, { adminGroup: 'admins' });
const claims = (sub, name, extra = {}) => ({ sub, preferred_username: name, email: `${sub}@example.com`, ...extra });
const byId = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

test('an account from before sign-in went through the provider is never handed to a newcomer with the same name', () => {
  db.prepare("INSERT INTO users(username, turn_order, active, onboarded) VALUES ('Bo', 90, 1, 1)").run();
  const old = db.prepare("SELECT * FROM users WHERE username = 'Bo'").get();
  assert.deepEqual(unlinkedMembers(db), ['Bo'], 'listed for the log at start');

  const { user, created } = members.signIn(claims('sub-bo', 'bo'));
  assert.equal(created, true, 'a new member');
  assert.notEqual(user.id, old.id);
  assert.equal(user.username, 'bo 2', 'the old account keeps its name');
  assert.equal(byId(old.id).oidc_sub, null, 'the old account is untouched');

  // and signing in again finds the same new member, by the provider's id
  assert.equal(members.signIn(claims('sub-bo', 'bo')).user.id, user.id);
  db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(old.id, user.id);
  assert.deepEqual(unlinkedMembers(db), []);
});

test('names lose hidden characters, so nobody can look identical to another member', () => {
  assert.equal(clean('B​o'), 'Bo', 'zero-width space');
  assert.equal(clean('‮oB'), 'oB', 'right-to-left override');
  assert.equal(clean('Bo️⁠'), 'Bo', 'variation selector, word joiner');
  assert.equal(clean('ㅤ'), '', 'a blank "filler" letter only');
  assert.equal(clean('Ｂｏ'), 'Bo', 'full-width letters');
  assert.equal(clean(' Bo   Lee '), 'Bo Lee', 'odd and repeated spaces');
  assert.equal(clean('<b>Bo</b>'), 'bBo/b');
  assert.equal(clean('Zoë 🎬'), 'Zoë 🎬', 'ordinary accents and emoji stay');

  const real = members.signIn(claims('sub-real', 'Cy')).user;
  const fake = members.signIn(claims('sub-fake', 'C​y')).user;
  assert.equal(real.username, 'Cy');
  assert.equal(fake.username, 'Cy 2', 'the lookalike is told apart');
  const blank = members.signIn({ sub: 'sub-blank', preferred_username: 'ㅤ​' }).user;
  assert.equal(blank.username, 'member');
});

test('two first sign-ins with the same name at the same moment both work', () => {
  // The other sign-in saves "Dee" between this one checking the name is free and saving it.
  let raced = false;
  const racing = {
    prepare(sql) {
      const st = db.prepare(sql);
      if (!raced && /^INSERT INTO users/.test(sql))
        return {
          run: (...a) => {
            raced = true;
            db.prepare("INSERT INTO users(username, oidc_sub, turn_order) VALUES ('Dee', 'sub-other', 95)").run();
            return st.run(...a);
          },
        };
      return st;
    },
  };
  const { user } = createMembers(racing, {}).signIn(claims('sub-dee', 'Dee'));
  assert.ok(raced);
  assert.equal(user.username, 'Dee 2');
  assert.equal(user.oidc_sub, 'sub-dee');
});

test('a refused address is logged on one line', () => {
  const lines = [];
  const refused = createRefusalLog({ log: (l) => lines.push(l) });
  refused('eve@example.com\nFAKE: Sign-in refused for admin@example.com', 'not on ALLOWED_EMAILS');
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes('\n'));
  assert.match(lines[0], /^Sign-in refused for eve@example\.com fake: sign-in refused/);
});
